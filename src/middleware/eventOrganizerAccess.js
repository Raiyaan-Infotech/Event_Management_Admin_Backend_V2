const {
    Event, WebsiteClient, EventAgendaItem, EventNotification, EventFamilyMember,
    EventGalleryItem, EventGalleryCategory, EventParticipant, EventWish, EventWishComment,
    EventLiveStream, EventLiveStreamType, EventSocialLink, EventDownload, EventNearbyPlace,
    EventMenu, Sequelize,
} = require('../models');
const mobileProof = require('../services/mobileProof.service');
const { MENU_OF, OPEN } = require('../config/contactMenuRoutes');

/**
 * Lets an event's ORGANIZER manage it (Jamal, 2026-10-13).
 *
 * An event has one owner (`website_client_id`, the client) and may have one
 * organizer (`organizer_client_id` — see eventOrganizer.service). The
 * organizer has full control of THAT event, except deleting it; they create no
 * events, and the owner's billing, plan and guest phone book stay the owner's.
 *
 * ── HOW, AND WHY NOT IN EVERY SERVICE ───────────────────────────────────────
 * The services ask "is the caller this event's owner?" in about 180 places,
 * and every row they write carries the owner's id. Rather than teach each of
 * them a second kind of caller, this runs once, after authentication:
 *
 *   when the request is about an event the caller ORGANISES, it continues as
 *   that event's OWNER (`req.websiteClient` = the owner), with the real caller
 *   kept on `req.organizerClient`.
 *
 * So the organizer sees and writes exactly what the owner would — the owner's
 * plan limits apply, new rows belong to the owner — and no service changed.
 *
 * ── THE REQUEST MUST NAME THE EVENT ─────────────────────────────────────────
 * Acting as the owner is only safe while it is pinned to ONE event: the owner
 * has other events the organizer has no business in. So the swap happens only
 * when the event can be read off the request itself —
 *   /events/:id/…                       the id in the path
 *   /agenda/:id, /gallery/:id, …        the row is looked up for ITS event
 *   /participants, /rsvps (?event_id=)  the id in the query or the body
 * — and that event is one the caller organises. Anything else runs as the
 * caller themselves, who owns nothing and so gets nothing: the events list,
 * billing, settings, the guest phone book, a list call without an event id.
 *
 * ⚠ Adding a route that works on an event's data? If its path is not one of
 * the shapes above, the organizer is locked out of it (safe, but a bug): add
 * it to [ITEM_ROUTES] / [QUERY_ROUTES], and to config/contactMenuRoutes.js.
 *
 * ── 2026-12-24, SECURITY REVIEW ─────────────────────────────────────────────
 * - Only a number the caller PROVED by a delivered code counts, compared whole with its country
 *   code (mobileProof.service). A number somebody typed opens nothing.
 * - The menus the owner allows the contact person hold here, not only on the screen.
 * - A request may name one event only: any other `event_id` in it is refused.
 */

const TTL_MS = 60 * 1000;

/** clientId -> { at, events: Map(eventId -> ownerId) }. Empty for most callers. */
const organisedCache = new Map();
/** ownerId -> { at, client }. */
const ownerCache = new Map();

/** Called when a link changes, so a new organizer is not kept out for a minute. */
const forget = () => {
    organisedCache.clear();
    ownerCache.clear();
};

/**
 * The events [caller] is the CONTACT PERSON of (and does not own), as
 * eventId -> ownerId — matched on the event's contact mobile (2026-10-26; no
 * client link any more). [caller] = a client, or the id-0 stand-in of a contact
 * person with no account, whose sign-in code went to that very number.
 */
const organisedBy = async (caller) => {
    if (!caller) return new Map();
    const full = caller.is_contact_person ? caller.mobile_full : mobileProof.provedNumberOf(caller);
    if (!full) return new Map();
    const { eventsForNumber } = require('../services/eventOrganizer.service');
    const key = `${caller.vendor_id}:${full}:${caller.id}`;
    const hit = organisedCache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.events;

    const rows = await eventsForNumber(full, caller.vendor_id);
    const events = new Map(
        rows
            .filter((r) => Number(r.website_client_id) !== Number(caller.id))
            .map((r) => [Number(r.id), Number(r.website_client_id)]),
    );
    organisedCache.set(key, { at: Date.now(), events });
    return events;
};

const ownerOf = async (ownerId) => {
    const hit = ownerCache.get(ownerId);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.client;
    const client = await WebsiteClient.findByPk(ownerId);
    if (client) ownerCache.set(ownerId, { at: Date.now(), client });
    return client;
};

/** Paths that are one row of an event's data: the row says which event. */
const ITEM_ROUTES = [
    [/^\/agenda\/(\d+)/, EventAgendaItem],
    [/^\/event-notifications\/(\d+)/, EventNotification],
    [/^\/family-members\/(\d+)/, EventFamilyMember],
    [/^\/wishes\/(\d+)/, EventWish],
    [/^\/wish-comments\/(\d+)/, EventWishComment],
    [/^\/live-streams\/(\d+)/, EventLiveStream],
    [/^\/live-stream-types\/(\d+)/, EventLiveStreamType],
    [/^\/social-links\/(\d+)/, EventSocialLink],
    [/^\/downloads\/(\d+)/, EventDownload],
    [/^\/nearby-places\/(\d+)/, EventNearbyPlace],
    [/^\/gallery\/categories\/(\d+)/, EventGalleryCategory],
    [/^\/gallery\/(\d+)/, EventGalleryItem],
    [/^\/participants\/(\d+)/, EventParticipant],
    // An RSVP is a participant row.
    [/^\/rsvps\/(\d+)/, EventParticipant],
];

/** List / stats calls that take the event as `event_id`. */
const QUERY_ROUTES = /^\/(participants|rsvps)(\/(stats|capacity|export))?\/?$/;

/** The number in a path only when it is the WHOLE piece: "/gallery/1e3" is row 1000 to a service. */
const wholeId = (pattern, path) => {
    const m = pattern.exec(path);
    return m && (path[m[0].length] === undefined || path[m[0].length] === '/') ? Number(m[1]) : null;
};

const EVENT_PATH = /^\/events\/(\d+)(\/.*)?$/;
/** Under /events/:id but the CALLER's own, not the event's. */
const PERSONAL = /^\/events\/\d+\/wishlist\/?$/;
const SPLASH_FOR_EVENT = /^\/splash-screens\/for-event\/(\d+)/;

/** The event a request is about, when the request itself says so. */
const targetEvent = async (req, path, organised) => {
    const direct = Number(EVENT_PATH.exec(path)?.[1]) || wholeId(SPLASH_FOR_EVENT, path);
    if (direct) return PERSONAL.test(path) ? null : direct;

    for (const [pattern, Model] of ITEM_ROUTES) {
        const id = wholeId(pattern, path);
        if (id) {
            // eslint-disable-next-line no-await-in-loop
            const row = await Model.findByPk(id, { attributes: ['event_id'] });
            return row ? Number(row.event_id) : null;
        }
    }

    if (QUERY_ROUTES.test(path)) {
        return Number(req.query?.event_id ?? req.body?.event_id) || null;
    }

    /*
      The wizard's catalogue (templates, menus, limits) is the OWNER's plan's.
      The call names no event, so an organizer with no plan of their own gets
      the catalogue of the newest event they organise.
    */
    // Plans are per event (2026-12-16): a call that names the caller's own booked date is theirs.
    if (path === '/event-options' && !req.websiteClient.subscription_plan_id && !req.query?.booking_id) {
        if (req.query?.event_id) return Number(req.query.event_id) || null;
        return Math.max(...organised.keys());
    }
    return null;
};

const refuse = (res, message, code) => res.status(403).json({ success: false, message, ...(code ? { code } : {}) });

const asList = (value) => {
    if (typeof value !== 'string') return Array.isArray(value) ? value : null;
    try { return asList(JSON.parse(value)); } catch { return null; }
};

/**
 * Whether the owner lets the contact person use the menu this path belongs to: no list = every
 * menu; Default menus always; an additional one only when it is on the list — the rule the event
 * itself is shown with (clientEvent.service limitForContactPerson).
 */
const menuAllowed = async (eventId, path) => {
    const pieces = path.split('/');
    const section = pieces[1] === 'events' ? (pieces[3] || '') : pieces[1];
    if (OPEN.has(section)) return true;

    const event = await Event.findByPk(eventId, { attributes: ['id', 'event_category_id', 'contact_menu_ids'], raw: true });
    const allowed = asList(event?.contact_menu_ids);
    if (!allowed) return true;
    const slug = MENU_OF[section];
    if (!slug) return false;

    const ids = new Set(allowed.map(Number));
    const menus = await EventMenu.findAll({
        where: {
            is_active: 1,
            // A category's own copy of a menu is "gallery-2".
            slug: { [Sequelize.Op.like]: `${slug}%` },
        },
        attributes: ['id', 'slug', 'is_default', 'event_category_id'],
        raw: true,
    });
    // Default holds for its own event category only (the rule of clientQuickActions organisedMenuIds).
    const isDefault = (m) => Number(m.is_default) === 1
        && (!m.event_category_id || !event.event_category_id || Number(m.event_category_id) === Number(event.event_category_id));
    return menus.some((m) => m.slug.replace(/-\d+$/, '') === slug && (isDefault(m) || ids.has(Number(m.id))));
};

/** Pins every `event_id` of the request to [eventId]; false when it names another event. */
const pinEvent = (req, eventId) => {
    for (const from of [req.query, req.body]) {
        for (const key of ['event_id', 'eventId']) {
            if (!from || typeof from !== 'object' || !(key in from)) continue;
            const value = from[key];
            if (value !== null && value !== '' && value !== undefined && Number(value) !== eventId) return false;
            from[key] = eventId;
        }
    }
    return true;
};

const eventOrganizerAccess = async (req, res, next) => {
    try {
        const caller = req.websiteClient;
        if (!caller) return next();

        // Routes ignore upper and lower case, so the checks below must too.
        const path = req.path.toLowerCase();
        const organised = await organisedBy(caller);
        // Nearly everybody: organises nothing, nothing to do, no extra query.
        if (!organised.size) return next();

        // An organizer creates no events — only a client (who holds a plan) does.
        // A client with a booked date has no account plan any more (2026-12-16): creating from
        // their own booking is allowed (createEvent checks the booking is theirs).
        if (req.method === 'POST' && /^\/events\/?$/.test(path) && !caller.subscription_plan_id && !req.body?.booking_id) {
            return refuse(res, 'Only the client can create events.');
        }

        const eventId = await targetEvent(req, path, organised);
        const ownerId = eventId ? organised.get(eventId) : null;
        if (!ownerId) return next();

        // Full control of the event, short of removing it.
        if (req.method === 'DELETE' && /^\/events\/\d+\/?$/.test(path)) {
            return refuse(res, 'Only the client who owns this event can delete it.');
        }

        if (!pinEvent(req, eventId)) {
            return refuse(res, 'This request names another event. Please open that event and try again.', 'event_not_allowed');
        }

        if (!await menuAllowed(eventId, path)) {
            // Somebody who is also a participant of the event keeps what every participant has.
            const participant = Number(caller.id) > 0 && await EventParticipant.count({
                where: { event_id: eventId, participant_client_id: caller.id, is_blocked: false },
            });
            if (participant) return next();
            return refuse(res, 'The event owner has not given you access to this section.', 'menu_not_allowed');
        }

        const owner = await ownerOf(ownerId);
        if (!owner || Number(owner.is_active) !== 1) return next();

        req.organizerClient = caller;
        req.organizerEventId = eventId;
        req.websiteClient = owner;
        req.companyId = owner.company_id ?? null;
        return next();
    } catch (err) {
        return next(err);
    }
};

module.exports = { eventOrganizerAccess, organisedBy, forget };
