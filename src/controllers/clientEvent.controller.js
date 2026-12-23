const { asyncHandler } = require('../utils/helpers');
const ApiResponse = require('../utils/apiResponse');
const ApiError = require('../utils/apiError');
const clientEventService = require('../services/clientEvent.service');
const clientAnalyticsService = require('../services/clientAnalytics.service');
const { organisedBy } = require('../middleware/eventOrganizerAccess');

/**
 * Events, for the signed-in website client.
 *
 * Every handler reads `req.websiteClient.id` and passes it into the service as
 * the scope. No handler takes an owner id from the request — that is what stops
 * one client's event id from being readable by another.
 */

/** The dashboard's event grid. Paginated, tab-filtered, searchable. */
const list = asyncHandler(async (req, res) => {
    /*
      The events this account ORGANISES for somebody else go on the same list
      (first page), read as their owner would read them and marked
      `is_organizer` — the app hides Delete on those. A client who is also an
      organizer sees both. Looked up beside the client's own page: neither read
      needs the other.
    */
    const [{ rows, pagination }, organised] = await Promise.all([
        clientEventService.listEvents(req.websiteClient.id, req.query),
        organisedBy(req.websiteClient),
    ]);
    if (organised.size && (Number(req.query.page) || 1) === 1) {
        const theirs = await Promise.all(
            [...organised.entries()].map(([eventId, ownerId]) =>
                clientEventService.getEventById(ownerId, eventId)),
        );
        for (const event of theirs) {
            // Only the menus the owner allows this contact person (Menu Config).
            if (event) {
                rows.push(clientEventService.limitForContactPerson({ ...event, is_organizer: true }));
            }
        }
        pagination.totalItems += theirs.filter(Boolean).length;
    }

    return ApiResponse.paginated(res, rows, pagination, 'Events retrieved');
});

/** The four dashboard tiles. */
const stats = asyncHandler(async (req, res) => {
    const data = await clientEventService.getDashboardStats(req.websiteClient.id, req.query);
    return ApiResponse.success(res, data, 'Dashboard stats retrieved');
});

/**
 * The Analytics screen.
 *
 * Real aggregates over the client's events. Guest, RSVP and messaging figures
 * are absent by design — there are no such tables — and the payload says so
 * with `guests_available` / `messaging_available` rather than returning zeroes
 * that would read as "nobody replied".
 */
const analytics = asyncHandler(async (req, res) => {
    // Two services, one payload. clientAnalytics owns the guest/message figures
    // the design leads with; clientEvent owns the event aggregates, because
    // three of those key off deriveStatus and that lives with the events.
    const [guestSide, eventSide] = await Promise.all([
        clientAnalyticsService.getAnalytics(req.websiteClient.id, req.query),
        clientEventService.getAnalytics(req.websiteClient.id, { months: 6 }),
    ]);

    return ApiResponse.success(res, {
        ...guestSide,
        event_totals: eventSide.totals,
        by_status: eventSide.by_status,
        by_category: eventSide.by_category,
        by_theme: eventSide.by_theme,
        top_menus: eventSide.top_menus,
        timeline: eventSide.timeline,
        recent_events: eventSide.recent_events,
        // Now that both tables exist, these are simply true.
        guests_available: true,
        messaging_available: true,
    }, 'Analytics retrieved');
});

const clientPortalService = require('../services/clientPortal.service');

const getById = asyncHandler(async (req, res) => {
    // getEventForViewer, not getEventById: a guest who joined by QR does not
    // OWN the event, and the owner-scoped read answered 404 for them — which is
    // what left every event screen blank after joining.
    //
    // `platform` gates `event.menus`: the app sees the plan's mobile menus, the
    // portal its website menus — see presentOne.
    const event = await clientEventService.getEventForViewer(req.websiteClient.id, req.params.id, {
        platform: clientPortalService.platformFromHeader(req.get('x-client')),
        viewer: req.websiteClient,
    });
    if (!event) throw ApiError.notFound('Event not found.');
    // Read by the event's organizer (see eventOrganizerAccess), not its owner.
    if (req.organizerClient) {
        event.is_organizer = true;
        clientEventService.limitForContactPerson(event);
    }
    return ApiResponse.success(res, { event }, 'Event retrieved');
});

/**
 * GET /events/:id/app-theme — the PUBLISHED App Studio design the mobile app draws as this
 * event's home page; `theme: null` when the event uses none. Same access rule as the event.
 *
 * The ETag is the theme's id + version, checked before the design is read: a phone that
 * already has this version gets a 304 and no body.
 */
const appTheme = asyncHandler(async (req, res) => {
    const theme = await clientEventService.getAppTheme(req.websiteClient.id, req.params.id, {
        viewer: req.websiteClient,
    });
    if (theme === undefined) throw ApiError.notFound('Event not found.');
    if (theme === null) return ApiResponse.success(res, { theme: null }, 'This event uses no App Studio theme');

    const tag = (version) => `W/"app-theme-${theme.id}-v${version}"`;
    res.set('ETag', tag(theme.version));
    if (req.fresh) return res.status(304).end();

    const { version, schema } = await theme.schema();
    if (!schema) return ApiResponse.success(res, { theme: null }, 'This event uses no App Studio theme');
    res.set('ETag', tag(version)); // published again between the two reads
    return ApiResponse.success(res, { theme: { id: theme.id, version, schema } }, 'Theme retrieved');
});

/**
 * Create an event. The QR code is issued in the same transaction, so the
 * response always carries a `qr_token` — the wizard's success step can render
 * the code immediately without a second request.
 */
const create = asyncHandler(async (req, res) => {
    const event = await clientEventService.createEvent(req.websiteClient.id, req.body);
    return ApiResponse.created(res, { event }, 'Event created successfully');
});

const update = asyncHandler(async (req, res) => {
    const event = await clientEventService.updateEvent(
        req.websiteClient.id,
        req.params.id,
        req.body
    );
    if (!event) throw ApiError.notFound('Event not found.');
    return ApiResponse.success(res, { event }, 'Event updated successfully');
});

const remove = asyncHandler(async (req, res) => {
    const ok = await clientEventService.deleteEvent(req.websiteClient.id, req.params.id);
    if (!ok) throw ApiError.notFound('Event not found.');
    return ApiResponse.success(res, null, 'Event deleted successfully');
});

/**
 * Turn a scanned QR string back into event details.
 *
 * POST rather than GET on purpose: the token is long and is the secret itself,
 * and a GET would write it into access logs, browser history and any proxy in
 * between.
 *
 * Deliberately behind the client session. The token is a capability — whoever
 * holds it can read the event — so an open endpoint would let anyone who
 * photographed an invitation pull the client id and plan id out of it. If
 * venue-side scanning by non-clients is needed later, that wants its own
 * endpoint returning a narrowed payload, not this one made public.
 */
const decodeQr = asyncHandler(async (req, res) => {
    const token = req.body?.token ?? req.body?.qr_token;
    if (!token) throw ApiError.badRequest('No QR token supplied.');

    const result = await clientEventService.resolveQrToken(String(token));
    // A wrong key, a truncated scan and a hand-edited code are indistinguishable
    // here and all mean the same thing to the caller.
    if (!result) throw ApiError.badRequest('This QR code is not valid.');

    return ApiResponse.success(res, result, 'QR code decoded');
});

/** Upload an event cover photo; the wizard saves the returned URL with the event. */
const uploadCover = asyncHandler(async (req, res) => {
    const result = await clientEventService.uploadCoverImage(req.websiteClient.company_id, req.file);
    return ApiResponse.success(res, result, 'Image uploaded');
});

/** Store the invitation PNG the portal rendered after saving the event. */
const uploadInvitationImage = asyncHandler(async (req, res) => {
    const result = await clientEventService.uploadInvitationImage(
        req.websiteClient.id, req.websiteClient.company_id, req.params.id, req.file,
    );
    return ApiResponse.success(res, result, 'Invitation image saved');
});


/**
 * The client's hearted events.
 *
 * `platform` matters here for the same reason it does on getById — a mobile
 * caller gets the app's menu set, a portal caller the portal's.
 */
const wishlist = asyncHandler(async (req, res) => {
    const platform = clientPortalService.platformFromHeader(req.get('x-client'));
    const events = await clientEventService.getWishlist(req.websiteClient.id, { platform, viewer: req.websiteClient });
    // `{ events }`, matching /events/joined — the app reads data.events for
    // every list endpoint, and a bare array here would be the one exception.
    return ApiResponse.success(res, { events }, 'Wishlist retrieved');
});

/** Heart an event. Idempotent — hearting twice is not an error. */
const addToWishlist = asyncHandler(async (req, res) => {
    const data = await clientEventService.setWishlisted(
        req.websiteClient.id,
        req.params.id,
        true,
    );
    return ApiResponse.success(res, data, 'Added to wishlist');
});

/** Un-heart an event. Idempotent — removing what is not there is not an error. */
const removeFromWishlist = asyncHandler(async (req, res) => {
    const data = await clientEventService.setWishlisted(
        req.websiteClient.id,
        req.params.id,
        false,
    );
    return ApiResponse.success(res, data, 'Removed from wishlist');
});

module.exports = { list, stats, analytics, getById, appTheme, create, update, remove, decodeQr, uploadCover, uploadInvitationImage,
    wishlist, addToWishlist, removeFromWishlist };
