const {
    Sequelize,
    sequelize,
    Event,
    WebsiteClient,
    SubscriptionPlan,
    EventParticipant,
    EventCategory,
    EventMenu,
    EventTemplate,
    HomeScreenTemplate,
    AppStudioTheme,
    FrameStyle,
    Decoration,
} = require('../models');
const { Op } = Sequelize;
const ApiError = require('../utils/apiError');
const eventQr = require('../utils/eventQr');
const clientPortalService = require('./clientPortal.service');
const mediaService = require('./media.service');
const subscriptionPlanService = require('./subscriptionPlan.service');
const galleryService = require('./clientGallery.service');
const wishService = require('./clientWish.service');
const liveStreamService = require('./clientLiveStream.service');
const socialLinkService = require('./clientSocialLink.service');
const downloadService = require('./clientDownload.service');
const nearbyPlaceService = require('./clientNearbyPlace.service');
const eventAvailability = require('./eventAvailability.service');

/**
 * Events belonging to a signed-in website client.
 *
 * ── TWO RULES THIS FILE EXISTS TO ENFORCE ────────────────────────────────────
 *
 * 1. OWNERSHIP COMES FROM THE SESSION, NEVER THE BODY.
 *    `website_client_id`, `vendor_id`, `company_id` and `subscription_plan_id`
 *    are read off the authenticated client row. A request that POSTs them is
 *    ignored — `WRITABLE_FIELDS` does not contain them, so there is no path by
 *    which a client can file an event under another tenant.
 *
 * 2. THE PLAN IS THE GATEKEEPER, ON WRITE AS WELL AS ON READ.
 *    `/client/event-options` already narrows what the wizard may OFFER, but a
 *    hand-rolled POST bypasses the UI entirely. Every taxonomy id and every
 *    menu id on the way in is checked back against that same plan-scoped set,
 *    so the API grants exactly what the UI shows and not one row more.
 * ─────────────────────────────────────────────────────────────────────────────
 */

/**
 * The only fields a client may set. Everything about ownership and every QR
 * column is absent on purpose.
 *
 * Whitelists in this codebase have failed twice by omission rather than by
 * being too broad (a field silently dropped with no error), so this list is
 * kept in the same order as the wizard steps that fill it.
 */
const WRITABLE_FIELDS = [
    // Category only: event type and religion were removed from the project.
    'event_category_id',
    'name', 'host_one', 'host_two', 'tagline', 'description',
    'start_date', 'end_date', 'start_time', 'end_time', 'timezone',
    'venue_name', 'venue_address',
    'venue_landmark', 'venue_map_link', 'venue_image', 'venue_lat', 'venue_lng',
    'menu_order',
    'ceremony_title', 'ceremony_venue', 'ceremony_description',
    'organizer', 'organizer_image', 'contact_phone', 'contact_email', 'footer_note',
    'privacy', 'status',
    'menu_ids', 'disabled_app_menu_ids',
    'theme_id', 'primary_color', 'secondary_color',
    'home_screen_template_id', 'home_day_order',
    'cover_image', 'custom_image', 'logo_image',
    'components', 'component_order',
    'qr_style',
];

/**
 * The invitation components a template can offer, and therefore the only keys a
 * per-event override may name.
 *
 * Kept in the canonical order the admin panel stores, so an override that
 * supplies no order at all still renders in the order everything else uses.
 * MUST match COMPONENT_KEYS in eventTemplate.service.js — an unknown key is
 * dropped rather than stored, so a typo silently does nothing instead of
 * writing a component nothing will ever render.
 */
const COMPONENT_KEYS = [
    'event_title', 'host_names', 'date_time', 'venue', 'event_qr_code', 'organizer',
    'event_photos', 'contact_details', 'invitation_message',
    'footer_note', 'decoration_elements',
];

const PRIVACY_VALUES = ['private', 'public', 'unlisted'];
const STATUS_VALUES = ['draft', 'upcoming', 'cancelled'];

const HEX_COLOR = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/i;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/** The form's <input type="time"> gives HH:MM; a re-read row gives HH:MM:SS. */
const TIME_ONLY = /^\d{2}:\d{2}(:\d{2})?$/;

/** What the list and detail endpoints join in. Kept in one place so every
 *  endpoint answers the same shape — the §178 lesson, where a single shared
 *  include meant the action endpoints needed no extra work. */
const EVENT_INCLUDE = [
    { model: SubscriptionPlan, as: 'plan', attributes: ['id', 'name', 'plan_code'], required: false },
    { model: EventCategory, as: 'category', attributes: ['id', 'name', 'color', 'icon'], required: false },
];

/**
 * Whether an event reads as draft / cancelled / past / live / upcoming.
 *
 * NONE of past, live or upcoming is a stored status — they are this function,
 * and only this function. Storing them would need a nightly job to flip rows
 * and would leave a window where the database disagrees with the calendar;
 * deriving them means an event goes live and then ends exactly when it should.
 *
 * A draft or cancelled event stays draft or cancelled after its date: those are
 * statements about the event, not about the clock.
 *
 *   ended already ............ past      (the UI calls this "Completed")
 *   started, not yet ended ... live
 *   not started .............. upcoming
 *   no dates at all .......... upcoming  — an event with nothing filled in is
 *                                          not "happening now"
 */
const todayString = () => {
    // Built from local parts, never toISOString(). An event must not tick over
    // to "past" at 05:30 local because UTC has already rolled the date.
    const today = new Date();
    return [
        today.getFullYear(),
        String(today.getMonth() + 1).padStart(2, '0'),
        String(today.getDate()).padStart(2, '0'),
    ].join('-');
};

const deriveStatus = (event) => {
    if (event.status === 'draft' || event.status === 'cancelled') return event.status;

    // A one-day event fills only start_date; each end falls back to the other.
    const start = event.start_date || event.end_date;
    const end = event.end_date || event.start_date;
    if (!start && !end) return 'upcoming';

    // Compare date STRINGS, not Date objects. These are DATEONLY columns, and
    // parsing one into a Date drags the server's timezone into a value that
    // never had one — which is how an event goes past a few hours early.
    const today = todayString();
    if (String(end) < today) return 'past';
    if (String(start) <= today) return 'live';
    return 'upcoming';
};

/** The row as the portal reads it: joins flattened, derived status attached. */
const present = (event) => {
    const plain = event.toJSON ? event.toJSON() : event;
    return {
        ...plain,
        menu_ids: Array.isArray(plain.menu_ids) ? plain.menu_ids : [],
        disabled_app_menu_ids: Array.isArray(plain.disabled_app_menu_ids) ? plain.disabled_app_menu_ids : [],
        derived_status: deriveStatus(plain),
    };
};

/** Every event runs 1 to 7 days, start to end inclusive (Jamal, 2026-12-12). */
const assertEventLength = (start, end) => {
    if (!start || !end) return;
    const homeThemes = require('./homeScreenTemplate.service');
    if (homeThemes.eventDays(start, end) > homeThemes.MAX_EVENT_DAYS) {
        throw ApiError.badRequest(`An event can run for at most ${homeThemes.MAX_EVENT_DAYS} days. Please choose an end date within ${homeThemes.MAX_EVENT_DAYS} days of the start date.`);
    }
};

/**
 * The home_day_order to store for an event: the client's pick of design days when the
 * theme is Multi Day (one distinct design per event day), else NULL. `raw` undefined =
 * not submitted: keep `current` while it still matches the days, else back to in-order.
 */
const resolveDayOrder = async (templateId, start, end, raw, current = null) => {
    const homeThemes = require('./homeScreenTemplate.service');
    const id = Number(templateId);
    if (!id) return null;
    const theme = await HomeScreenTemplate.findByPk(id, { attributes: ['screen_type'], raw: true });
    if ((theme?.screen_type || 'single') !== 'multi') return null;
    const days = homeThemes.eventDays(start, end);
    if (raw !== undefined) return homeThemes.toDayOrder(raw, days);
    let list = current;
    if (typeof list === 'string') { try { list = JSON.parse(list); } catch { list = null; } }
    return Array.isArray(list) && list.length === days ? list : null;
};

/** Trim a string field, mapping '' to null so an empty box is not stored as ''. */
const str = (value, max) => {
    if (value === undefined || value === null) return null;
    const trimmed = String(value).trim();
    if (!trimmed) return null;
    return trimmed.slice(0, max);
};

/**
 * Validate and normalise one submitted body against the client's plan.
 *
 * Throws ApiError.badRequest on the first problem, with a message written for
 * the person filling the form rather than for a log.
 */
const normalise = async (clientId, body, { partial = false, bookingId = null, eventId = null, currentTemplateId = null } = {}) => {
    // The same call the wizard's dropdowns were populated from. Re-running it
    // here is what makes the check authoritative: if the plan changed between
    // the form loading and the submit, the submit is judged against the plan as
    // it is NOW.
    // An EDIT is judged against the event's own plan (per-event plans): without `eventId` it fell
    // back to the account plan, and once account Free plans were reset (2026-12-16) every save on an
    // existing event failed with "Book your event date first".
    const options = await clientPortalService.getEventOptions(clientId, { bookingId, eventId });

    if (!options.plan) {
        throw ApiError.badRequest(
            options.reason || 'No subscription plan is assigned to your account yet.'
        );
    }

    const data = {};
    const picked = {};
    for (const field of WRITABLE_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(body, field)) picked[field] = body[field];
    }

    const has = (field) => Object.prototype.hasOwnProperty.call(picked, field);
    const required = (field) => !partial || has(field);

    // ── Step 1 — category, checked against the plan's own scope ─────────────
    const allowedCategories = new Set(options.categories.map((r) => r.id));

    if (required('event_category_id')) {
        const id = Number(picked.event_category_id);
        if (!id) throw ApiError.badRequest('Please select an event category.');
        if (!allowedCategories.has(id)) {
            throw ApiError.badRequest('That event category is not included in your subscription plan.');
        }
        data.event_category_id = id;
    }

    // ── Step 2 — details ────────────────────────────────────────────────────
    if (required('name')) {
        const name = str(picked.name, 200);
        if (!name) throw ApiError.badRequest('Please enter an event name.');
        data.name = name;
    }
    if (has('tagline')) data.tagline = str(picked.tagline, 150);
    if (has('description')) data.description = str(picked.description, 5000);
    if (has('venue_name')) data.venue_name = str(picked.venue_name, 255);
    if (has('venue_address')) data.venue_address = str(picked.venue_address, 500);
    if (has('venue_landmark')) data.venue_landmark = str(picked.venue_landmark, 255);
    // The single ceremony. No dates: it happens within the event's.
    if (has('ceremony_title')) data.ceremony_title = str(picked.ceremony_title, 150);
    if (has('ceremony_venue')) data.ceremony_venue = str(picked.ceremony_venue, 255);
    if (has('ceremony_description')) data.ceremony_description = str(picked.ceremony_description, 2000);

    // Links and images are rendered/opened by every app and portal, so only
    // http(s) (and our own /uploads for the image) — never javascript: etc.
    if (has('venue_map_link')) {
        const value = str(picked.venue_map_link, 500);
        if (value && !/^https?:\/\//i.test(value)) {
            throw ApiError.badRequest('Please enter a valid map link starting with http:// or https://.');
        }
        data.venue_map_link = value;
    }
    if (has('venue_image')) {
        const value = str(picked.venue_image, 500);
        if (value && !/^(https?:\/\/|\/uploads\/)/i.test(value)) {
            throw ApiError.badRequest('Invalid venue image.');
        }
        data.venue_image = value;
    }

    // The pin is a pair: both or neither.
    if (has('venue_lat') || has('venue_lng')) {
        const blank = (v) => v === null || v === undefined || v === '';
        if (blank(picked.venue_lat) && blank(picked.venue_lng)) {
            data.venue_lat = null;
            data.venue_lng = null;
        } else {
            const lat = Number(picked.venue_lat);
            const lng = Number(picked.venue_lng);
            if (!Number.isFinite(lat) || !Number.isFinite(lng)
                || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
                throw ApiError.badRequest('Invalid map location.');
            }
            data.venue_lat = Number(lat.toFixed(7));
            data.venue_lng = Number(lng.toFixed(7));
        }
    }
    if (has('timezone')) data.timezone = str(picked.timezone, 80);

    // The invitation's own detail fields. Each backs a template component; all
    // are optional, because a template that switches the component off has no
    // use for the value and should not force one.
    if (has('host_one')) data.host_one = str(picked.host_one, 120);
    if (has('host_two')) data.host_two = str(picked.host_two, 120);
    if (has('organizer')) data.organizer = str(picked.organizer, 200);
    if (has('footer_note')) data.footer_note = str(picked.footer_note, 300);

    if (has('contact_phone')) {
        const value = str(picked.contact_phone, 30);
        // Deliberately permissive: digits plus the punctuation international
        // numbers actually use. Anything stricter rejects a legitimate number
        // from some country, and this is printed on an invitation rather than
        // dialled by the system.
        if (value && !/^[\d\s+()-]{6,30}$/.test(value)) {
            throw ApiError.badRequest('Please enter a valid contact number.');
        }
        data.contact_phone = value;
    }

    if (has('contact_email')) {
        const value = str(picked.contact_email, 150);
        if (value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
            throw ApiError.badRequest('Please enter a valid contact email address.');
        }
        data.contact_email = value;
    }

    for (const field of ['start_date', 'end_date']) {
        if (!required(field)) continue;
        const value = str(picked[field], 10);
        if (!value) throw ApiError.badRequest('Please fill in the event start and end dates.');
        if (!DATE_ONLY.test(value)) throw ApiError.badRequest('Dates must be in YYYY-MM-DD format.');
        data[field] = value;
    }

    for (const field of ['start_time', 'end_time']) {
        if (!required(field)) continue;
        const value = str(picked[field], 8);
        if (!value) throw ApiError.badRequest('Please fill in the event start and end times.');
        if (!TIME_ONLY.test(value)) throw ApiError.badRequest('Times must be in HH:MM format.');
        // Normalise HH:MM to HH:MM:SS so a stored value and a re-submitted one
        // compare equal instead of looking like an edit.
        data[field] = value.length === 5 ? `${value}:00` : value;
    }

    if (data.start_date && data.end_date && data.end_date < data.start_date) {
        throw ApiError.badRequest('The end date cannot be before the start date.');
    }
    assertEventLength(data.start_date, data.end_date);

    // Multi Day theme: which day designs the event uses. Checked against the event's
    // days and theme in create / update (a partial edit may not carry the dates).
    if (has('home_day_order')) data.home_day_order = picked.home_day_order;

    if (has('privacy')) {
        const value = String(picked.privacy || '').toLowerCase();
        if (!PRIVACY_VALUES.includes(value)) throw ApiError.badRequest('Invalid event privacy.');
        data.privacy = value;
    }

    if (has('status')) {
        const value = String(picked.status || '').toLowerCase();
        // 'past' is deliberately not accepted: it is derived, and letting it be
        // set would create rows whose stored status contradicts their dates.
        if (!STATUS_VALUES.includes(value)) throw ApiError.badRequest('Invalid event status.');
        data.status = value;
    }

    // ── Step 3 — menus, checked against what the plan grants ────────────────
    if (has('menu_ids')) {
        const allowedMenus = new Set(options.menus.map((m) => m.id));
        const raw = Array.isArray(picked.menu_ids) ? picked.menu_ids : [];
        const ids = [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n > 0))];

        const forbidden = ids.filter((id) => !allowedMenus.has(id));
        if (forbidden.length) {
            throw ApiError.badRequest('One or more selected menus are not included in your subscription plan.');
        }

        // A menu tagged for another category does not belong on this event (the
        // wizard hides those). Menus carry a category only; NULL = suits all.
        // Checked only when the category is in this request, so a partial update
        // that leaves the taxonomy alone is not judged against a guess.
        if (data.event_category_id) {
            const byId = new Map(options.menus.map((m) => [m.id, m]));
            const offScope = ids.filter((id) => {
                const cat = byId.get(id).event_category_id;
                return cat && Number(cat) !== Number(data.event_category_id);
            });
            if (offScope.length) {
                throw ApiError.badRequest('One or more selected menus do not match the event category.');
            }
        }

        // Default menus are added back rather than refused: the client did not
        // choose to drop them (the switch is disabled), so a payload without one
        // is a stale or hand-made request, not an instruction. Only the ones
        // that suit this event's category, same rule as the check above.
        const defaults = options.menus
            .filter((m) => Number(m.is_default) === 1)
            .filter((m) => !data.event_category_id || !m.event_category_id
                || Number(m.event_category_id) === Number(data.event_category_id))
            .map((m) => m.id);
        data.menu_ids = [...new Set([...ids, ...defaults])];

        // Every menu is now chosen in `menu_ids`; the separate OFF list for app
        // features is retired. Cleared on every menu save so an old entry can
        // never hide a menu the client just switched on.
        data.disabled_app_menu_ids = [];
    }

    // The host's menu order. Ids the plan does not grant are dropped rather
    // than refused (an order is presentation, not entitlement); null resets
    // to the admin's sort_order.
    if (has('menu_order')) {
        const raw = picked.menu_order;
        if (raw === null || raw === undefined || raw === '') {
            data.menu_order = null;
        } else if (!Array.isArray(raw)) {
            throw ApiError.badRequest('Invalid menu order.');
        } else {
            const allowed = new Set(options.menus.map((m) => m.id));
            data.menu_order = [...new Set(raw.map(Number))].filter((id) => allowed.has(id));
        }
    }

    // ── Step 4 — design ─────────────────────────────────────────────────────
    if (has('theme_id')) {
        const value = str(picked.theme_id, 64);
        // The theme catalogue is a frontend constant, so the backend validates
        // the SHAPE rather than the membership — hardcoding the list here would
        // mean a new theme needs a backend deploy.
        if (value && !SLUG.test(value)) throw ApiError.badRequest('Invalid theme.');
        data.theme_id = value;
    }

    // Step 1 — the mobile app home screen theme. Must be an active theme shown to
    // organizers; NULL / '' clears it. The event's OWN current theme stays allowed
    // after the admin deactivates or hides it (existing events keep their theme).
    if (has('home_screen_template_id')) {
        const raw = picked.home_screen_template_id;
        if (raw === null || raw === undefined || raw === '') {
            data.home_screen_template_id = null;
        } else {
            const id = Number(raw);
            if (!Number.isInteger(id) || id <= 0) throw ApiError.badRequest('Invalid home screen theme.');
            if (id !== Number(currentTemplateId)) {
                const template = await HomeScreenTemplate.findOne({
                    where: { id, is_active: 1, show_to_organizer: 1 },
                    attributes: ['id'],
                });
                if (!template) throw ApiError.badRequest('That home screen theme is no longer available.');
            }
            data.home_screen_template_id = id;
        }
    }

    if (has('primary_color')) {
        const value = str(picked.primary_color, 9);
        if (value && !HEX_COLOR.test(value)) {
            throw ApiError.badRequest('Primary colour must be a hex value like #2457D6.');
        }
        data.primary_color = value;
    }

    if (has('secondary_color')) {
        const value = str(picked.secondary_color, 9);
        if (value && !HEX_COLOR.test(value)) {
            throw ApiError.badRequest('Secondary colour must be a hex value like #F59E0B.');
        }
        data.secondary_color = value;
    }

    // The event's own photo — a URL `uploadCoverImage` returned. Only a stored
    // upload is accepted (absolute http(s), or our own root-relative /uploads
    // path), so the field cannot be pointed at `javascript:` or a data URI
    // that every app and portal would then render. Null clears it.
    if (has('cover_image')) {
        const value = str(picked.cover_image, 500);
        if (value && !/^(https?:\/\/|\/uploads\/)/i.test(value)) {
            throw ApiError.badRequest('Invalid event image.');
        }
        data.cover_image = value;
    }
    // The organizer's photo or logo — the same rule as the cover.
    if (has('organizer_image')) {
        const value = str(picked.organizer_image, 500);
        if (value && !/^(https?:\/\/|\/uploads\/)/i.test(value)) {
            throw ApiError.badRequest('Invalid organizer image.');
        }
        data.organizer_image = value;
    }
    // The host's own picture for a custom-type template — the same rule as
    // the cover. Stored whatever the template's type: the event may be moved
    // to a custom template later, and a picture that is not used costs
    // nothing. Null clears it (back to the template's own picture).
    if (has('custom_image')) {
        const value = str(picked.custom_image, 500);
        if (value && !/^(https?:\/\/|\/uploads\/)/i.test(value)) {
            throw ApiError.badRequest('Invalid custom image.');
        }
        data.custom_image = value;
    }
    // The host's own event logo — drawn where the template's Event Logo sits,
    // and on the splash. Null clears it (back to the template's sample logo).
    if (has('logo_image')) {
        const value = str(picked.logo_image, 500);
        if (value && !/^(https?:\/\/|\/uploads\/)/i.test(value)) {
            throw ApiError.badRequest('Invalid logo image.');
        }
        data.logo_image = value;
    }

    /**
     * ── The client's per-event component override ───────────────────────────
     *
     * NULL means "inherit from the template", so an explicit null is accepted
     * and is how the UI resets back to the template's own design. Anything else
     * is normalised to a full 0/1 map over the known keys, because a partial
     * map would leave the reader guessing whether a missing key means off or
     * inherit — and those are different answers.
     *
     * Unknown keys are DROPPED rather than rejected: the catalogue can gain a
     * component, and an older client sending a stale key should not have its
     * whole save fail over a field it cannot render anyway.
     */
    if (has('components')) {
        const raw = picked.components;
        if (raw === null || raw === undefined || raw === '') {
            data.components = null;
        } else if (typeof raw !== 'object' || Array.isArray(raw)) {
            throw ApiError.badRequest('Invalid invitation component settings.');
        } else {
            const map = {};
            for (const key of COMPONENT_KEYS) {
                // Absent means ON, matching how every renderer reads a template's
                // own map — a key that was never stored is not "switched off".
                map[key] = raw[key] === undefined ? 1 : (Number(raw[key]) ? 1 : 0);
            }
            // `event_qr_code` is stored as sent. It was forced to 1 here for a
            // few hours on 2026-10-05; Jamal then chose "on by default, the
            // client may switch it off", so the default lives in the app and
            // the portal and an off sent on purpose is kept.
            data.components = map;
        }
    }

    if (has('component_order')) {
        const raw = picked.component_order;
        if (raw === null || raw === undefined || raw === '') {
            data.component_order = null;
        } else if (!Array.isArray(raw)) {
            throw ApiError.badRequest('Invalid invitation component order.');
        } else {
            // De-duplicated, unknown keys dropped, then anything the client
            // omitted appended in canonical order — so the stored order is
            // always the complete list and a renderer never has to guess where
            // a missing component belongs.
            const seen = [];
            for (const key of raw) {
                if (COMPONENT_KEYS.includes(key) && !seen.includes(key)) seen.push(key);
            }
            data.component_order = [...seen, ...COMPONENT_KEYS.filter((k) => !seen.includes(k))];
        }
    }

    // How the invitation draws the QR: 0 classic, 1 rounded, 2 heart.
    if (has('qr_style')) {
        const style = Number(picked.qr_style);
        if (![0, 1, 2].includes(style)) throw ApiError.badRequest('Invalid QR code style.');
        data.qr_style = style;
    }

    return { data, plan: options.plan };
};

/**
 * Create an event and issue its QR code.
 *
 * Both halves run in ONE transaction. The QR payload needs the event id, which
 * only exists after the insert — so without the transaction a failure between
 * the two steps would leave an event with no code, which every downstream
 * reader would then have to handle.
 */
const createEvent = async (clientId, body) => {
    const client = await WebsiteClient.findByPk(clientId);
    if (!client) throw ApiError.notFound('Account not found.');

    // Per-event plans (2026-11-19): an event made from a booked date carries that booking's
    // plan (its categories / menus / templates too), uses the slot the booking already holds,
    // and is not counted against the account's max_events (the plan was chosen for THIS
    // event). Without a booking: the old rules.
    const bookingService = require('./clientBooking.service');
    const booking = body.booking_id != null && body.booking_id !== ''
        ? await bookingService.getReservedBooking(client.id, body.booking_id)
        : null;

    const { data, plan } = await normalise(clientId, body, { partial: false, bookingId: booking?.id ?? null });

    // No theme picked: the category's default theme (Home Screen Themes → Set as Default),
    // else the default for all categories, when it suits the event's days (a Multi Day default is skipped for a one-day event).
    const homeThemes = require('./homeScreenTemplate.service');
    if (!data.home_screen_template_id && data.event_category_id) {
        data.home_screen_template_id = await homeThemes.defaultThemeId(data.event_category_id, data.start_date, data.end_date);
    } else if (data.home_screen_template_id) {
        // Single Day / Multi Day (2026-12-12): a Multi Day theme needs a design for every event day.
        await homeThemes.assertThemeFits(data.home_screen_template_id, data.start_date, data.end_date);
    }
    data.home_day_order = await resolveDayOrder(
        data.home_screen_template_id, data.start_date, data.end_date, data.home_day_order,
    );

    if (booking && String(data.start_date) !== String(booking.start_date)) {
        throw ApiError.badRequest(`This booking is for ${booking.start_date}. Please keep the booked event date.`);
    }

    // Event Availability: the dates must be configured and not full (only when enforced).
    const availability = await eventAvailability.assertEventDatesBookable({
        categoryId: data.event_category_id ?? null,
        startDate: data.start_date,
        endDate: data.end_date,
        clientId: client.id,
        excludeBookingId: booking?.id ?? null,
    });

    // Plan limit — see LIMIT_FIELDS in subscriptionPlan.service.js. Checked
    // against the client's CURRENT plan (same one `normalise` just validated the
    // rest of the body against), not the plan any existing event was created under.
    const maxEvents = booking ? null : await subscriptionPlanService.getPlanLimit(plan.id, 'max_events');
    if (maxEvents !== null) {
        // `paranoid: false` — a DELETED event still spends its slot. Counting
        // only live rows made the limit meaningless: create, delete, repeat, and
        // a one-event plan creates events for ever. Deleting is how you tidy the
        // list, not how you buy another event.
        const eventCount = await Event.count({
            where: { website_client_id: client.id },
            paranoid: false,
        });
        if (eventCount >= maxEvents) {
            throw ApiError.badRequest(
                `Your plan allows a maximum of ${maxEvents} event${maxEvents === 1 ? '' : 's'}. Please upgrade your plan to create more.`
            );
        }
    }

    const created = await sequelize.transaction(async (transaction) => {
        const event = await Event.create(
            {
                ...data,
                // Ownership from the session, not from the body. Nothing the
                // caller sent can reach these four columns.
                website_client_id: client.id,
                vendor_id: client.vendor_id,
                company_id: client.company_id ?? null,
                subscription_plan_id: booking ? booking.subscription_plan_id : (client.subscription_plan_id ?? null),
            },
            { transaction }
        );

        // The booked date is spent by this event. Re-read under a lock so two tabs cannot
        // both create an event from the same booking.
        if (booking) {
            const locked = await bookingService.getReservedBooking(client.id, booking.id, { transaction });
            await bookingService.markUsed(locked, event.id, transaction);
        }

        // The QR is bound to the event id and made ONCE — editing the event never
        // changes it. See utils/eventQr.js.
        const issuedAt = eventQr.issuedNow();
        await event.update(
            {
                qr_token: eventQr.issueToken(event, issuedAt),
                qr_version: eventQr.QR_VERSION,
                qr_issued_at: issuedAt,
            },
            { transaction }
        );

        return event;
    });

    // The organizer's number decides who else may manage the event.
    if (created.contact_phone) await require('./eventOrganizer.service').syncEvent(created);

    // An approved allocation exception this booking used is spent now (one event per approval).
    await eventAvailability.markExceptionsUsed(availability.usedRequestIds, created.id);

    // A draft is not "created" for the organizer yet.
    if (created.status !== 'draft') {
        const mail = require('./notificationEmail.service');
        mail.notifyEmail('event_created', {
            to: client.email,
            clientId: client.id,
            eventId: created.id,
            eventCategoryId: created.event_category_id,
            values: {
                client_name: client.name,
                event_name: created.title || created.name,
                event_date: created.end_date && created.end_date !== created.start_date
                    ? `${created.start_date} to ${created.end_date}` : created.start_date,
                event_link: `${mail.portalUrl()}/dashboard/events/${created.id}`,
            },
        });
    }

    return getEventById(clientId, created.id);
};

/**
 * One event, scoped to its owner.
 *
 * The `website_client_id` in the WHERE is what makes an id from another
 * client's account a 404 rather than a read — the id alone is guessable.
 */
const getEventById = async (clientId, eventId, opts = {}) => {
    const event = await Event.findOne({
        where: { id: eventId, website_client_id: clientId },
        include: EVENT_INCLUDE,
    });
    if (!event) return null;
    return presentOne(event, opts);
};

/**
 * What a guest may NOT read on an event they were invited to.
 *
 * `website_client_id` and `subscription_plan_id` are the two fields
 * `clientEvent.controller.js` already names as the reason its `decodeQr` sits
 * behind a session; `plan` is the host's billing tier by another name, and
 * `qr_token` is the capability that admits somebody to the event — a guest
 * holds their own copy already, but the server should not be the thing that
 * hands out a second one.
 */
const HOST_ONLY_FIELDS = [
    'website_client_id',
    'subscription_plan_id',
    'plan',
    'qr_token',
    'qr_issued_at',
];

/**
 * One event as a PARTICIPANT may read it, falling back to the owner read.
 *
 * `getEventById` alone answers 404 for a guest, because the event belongs to
 * the host and `website_client_id` is the host's id — so every event-scoped
 * screen was blank for anyone who joined by QR rather than creating the event.
 *
 * Membership is the guest row itself: `participant_client_id` is set only by
 * the join flow, which is gated on an OTP-verified number and a QR token that
 * decrypts. It is NOT `website_client_id` — that column names the host, and
 * reading it here would let every guest read every event of their own host.
 */
const getEventForViewer = async (clientId, eventId, opts = {}) => {
    const found = await loadForViewer(clientId, eventId, opts, { include: EVENT_INCLUDE });
    if (!found) return null;
    const { event, isOwner } = found;

    const presented = await presentOne(event, { ...opts, isOwner });
    if (!isOwner) {
        for (const field of HOST_ONLY_FIELDS) delete presented[field];
        await dropBlockedWishesMenu(clientId, [presented]);
    }
    /*
      Whether THIS caller owns the event, stated outright.

      The app cannot work it out for itself: `website_client_id` is the field
      that would answer it and it is stripped just above, precisely because a
      guest may not read it. Without this flag every client had to assume it was
      the host, so a guest was shown Edit and Delete controls that the server
      then refused — the guest list scopes writes by `website_client_id`, which
      is the host's id, so a participant's call matches no row.

      Safe to send: it tells the caller something about themselves that they
      already know, and names nobody else.
    */
    presented.is_owner = isOwner;
    return presented;
};

/**
 * The event, only when this person may read it: `{ event, isOwner }`, or null. The one
 * place the rule lives; `query` = what to read of the event (attributes / include).
 */
const loadForViewer = async (clientId, eventId, opts = {}, query = {}) => {
    /*
      ── ONE READ OF THE EVENT, AUTHORISED IN JS ────────────────────────
      This used to read the event owner-scoped, and then — for a guest, which is
      who the mobile app mostly is — read the guest row and read the event AGAIN
      unscoped: three serial round trips before any presentation work began. The
      event row and the membership row do not depend on each other, so they are
      fetched together and the ownership decision is made here. A guest open is
      two round trips instead of three, and an owner open pays nothing in time
      (the membership probe rides alongside).

      The rule is unchanged and still explicit: the event is returned ONLY to its
      owner, or to someone with a guest row naming them as the participant.
      `participant_client_id` is set only by the join flow, which is gated on an
      OTP-verified number and a QR token that decrypts. It is NOT
      `website_client_id` — that column names the HOST, and reading it here would
      let every guest read every event of their own host.
    */
    // `opts.viewer` is the row the auth middleware already read for this
    // request — reused when it is the same client, saving a round trip on
    // every event open. Anything else falls back to reading it.
    const client = opts.viewer && Number(opts.viewer.id) === Number(clientId)
        ? opts.viewer
        : await WebsiteClient.findByPk(clientId, { attributes: ['id', 'mobile'] });
    const mobileDigits = String(client?.mobile || '').replace(/\D/g, '');
    const candidates = mobileDigits ? [...new Set([mobileDigits, mobileDigits.slice(-10)])].filter((d) => d.length >= 7) : [];

    const participantWhere = candidates.length > 0
        ? {
            event_id: eventId, is_blocked: false,
            [Op.or]: [
                { participant_client_id: clientId },
                { mobile: { [Op.in]: candidates } },
            ],
        }
        : { event_id: eventId, participant_client_id: clientId, is_blocked: false };

    const [event, membership] = await Promise.all([
        Event.findOne({ where: { id: eventId }, ...query }),
        EventParticipant.findOne({
            where: participantWhere,
            attributes: ['id'],
        }),
    ]);

    if (!event) return null;

    const isOwner = Number(event.website_client_id) === Number(clientId);
    if (!isOwner && !membership) return null;
    return { event, isOwner };
};

/**
 * The PUBLISHED App Studio design each event is drawn with: Map(event id → { id, version }).
 * It is the design of the event's home theme (2026-12-23); without one, the design set on the
 * event itself (events.app_studio_theme_id, older events). A switched-off theme still applies
 * to the events already using it; a deleted or never published design does not.
 * Two queries for any number of events.
 */
const eventDesigns = async (events) => {
    const homeIds = [...new Set(events.map((e) => Number(e.home_screen_template_id)).filter(Boolean))];
    const homes = homeIds.length
        ? await HomeScreenTemplate.findAll({ where: { id: { [Op.in]: homeIds } }, attributes: ['id', 'app_studio_theme_id'], raw: true })
        : [];
    const designOf = new Map(homes.map((h) => [Number(h.id), Number(h.app_studio_theme_id)]));
    const wanted = events.map((e) => [
        e.id, [designOf.get(Number(e.home_screen_template_id)), Number(e.app_studio_theme_id)].filter(Boolean),
    ]);
    const ids = [...new Set(wanted.flatMap(([, list]) => list))];
    const rows = ids.length
        ? await AppStudioTheme.findAll({ where: { id: { [Op.in]: ids }, version: { [Op.gt]: 0 } }, attributes: ['id', 'version'], raw: true })
        : [];
    const published = new Map(rows.map((r) => [Number(r.id), r]));
    return new Map(wanted.map(([id, list]) => [id, published.get(list.find((n) => published.has(n))) ?? null]));
};

/**
 * The event's App Studio home page for the app: `{ id, version, schema() }`.
 * undefined = no such event for this person; null = the event uses no App Studio theme.
 * The design (up to 1 MB) is only read when `schema()` is called, so a 304 never loads it.
 */
const getAppTheme = async (clientId, eventId, opts = {}) => {
    const found = await loadForViewer(clientId, eventId, opts, {
        attributes: ['id', 'website_client_id', 'home_screen_template_id', 'app_studio_theme_id'],
    });
    if (!found) return undefined;
    const theme = (await eventDesigns([found.event])).get(found.event.id);
    if (!theme) return null;
    return {
        id: theme.id,
        version: theme.version,
        schema: async () => {
            const row = await AppStudioTheme.scope('withSchema').findOne({
                where: { id: theme.id }, attributes: ['version', 'published_schema'], raw: true,
            });
            const raw = row?.published_schema;
            return { version: row?.version, schema: typeof raw === 'string' ? JSON.parse(raw) : raw };
        },
    };
};

/**
 * The shared tail of both reads: menus resolved and the design attached.
 *
 * ── `menus` IS GATED BY THE PLAN AS IT IS NOW ───────────────────────────────
 * `menu_ids` is what was chosen when the event was saved and is returned
 * untouched (the portal's edit form reads it). `menus` — what the event SHOWS —
 * is those ids plus the plan's default menus, narrowed to what the owner's plan
 * grants today. The same on every platform (`opts.platform` is accepted but no
 * longer changes the answer). So:
 *   - a menu the admin removes from the plan disappears from existing events
 *   - adding the menu back to the plan brings it back, because nothing was
 *     deleted from the event.
 */
/**
 * Menus whose SCREEN is the host's guest register under another name.
 *
 * All three read `GET /client/guests`, which the server scopes to the caller's
 * own `website_client_id` — so for somebody who merely joined the event they
 * answer with an empty list, correctly and permanently. The app still drew the
 * tiles, because a tile comes from the HOST's plan (see the block in
 * `presentOne` below) and nothing narrowed that by who is asking: an invited
 * guest got Guests, Family and Participants, all three blank, no way to act on
 * any of them, and no explanation.
 *
 * Not a column on `event_menus` on purpose: "needs the owner's guest register"
 * is a fact about what these three SCREENS read, not a property an admin
 * should be able to toggle per menu in Menu Management.
 */
// The host's private guest register — mobiles, emails, notes included.
// `participants` has its own guest-safe directory (participantsDirectory) and
// `family` is the event's own family list (clientFamily.service) — neither
// needs hiding from a participant, which only ever READS them. Reaching this
// function as a non-owner already proves the viewer joined the event.
const HOST_ONLY_MENU_SLUGS = new Set(['guests']);

/**
 * Menus switched off for PARTICIPANTS in every event, until the app has Report and
 * Block (Jamal, 2026-12-28). Only what a participant is sent changes: the event's
 * `menu_ids`, the plan and everything the host and the contact person see stay as
 * they are. To bring a menu back, take its slug out of this list.
 *
 * Not Menu Management's own switch: that one also drops the menu from an event or
 * plan the next time it is saved.
 */
const PAUSED_FOR_PARTICIPANTS = new Set(['wishes', 'chat']);

/**
 * A participant blocked from Wed Wishes WITH "Hide Wed Wishes menu" does not
 * see the menu at all (Jamal's Block Participant screen, 2026-10-16). Removes
 * the `wishes` menu from [presented] events where that applies.
 */
const dropBlockedWishesMenu = async (clientId, presented) => {
    const hidden = await wishService.menuHiddenFor(clientId, presented.map((p) => p.id));
    if (!hidden.size) return;
    for (const p of presented) {
        if (hidden.has(Number(p.id)) && Array.isArray(p.menus)) {
            p.menus = p.menus.filter((m) => m.slug !== 'wishes');
        }
    }
};

/**
 * Every Contact Person responsibility for [event]'s category — admin Menu
 * Management → Responsibilities (Jamal, 2026-10-27; was a field on the Contact
 * Person menu). Active rows, in order; the NULL-category (fallback) list when
 * the category has none. [{ id, name, description }].
 */
const categoryResponsibilities = async (event) => {
    const { EventResponsibility } = require('../models');
    const companyId = event.company_id ?? 1;
    const query = (categoryId) => EventResponsibility.findAll({
        where: { company_id: companyId, is_active: 1, event_category_id: categoryId },
        attributes: ['id', 'name', 'description'],
        order: [['sort_order', 'ASC'], ['name', 'ASC']],
        raw: true,
    });
    try {
        const cat = event.event_category_id ? Number(event.event_category_id) : null;
        const rows = (cat ? await query(cat) : []);
        const list = rows.length ? rows : await query(null);
        return list.map((r) => ({ id: Number(r.id), name: r.name, description: r.description || null }));
    } catch (_) {
        // Table not created yet (migration not run): the app shows its own six.
        return [];
    }
};

/**
 * The owner's pick for the contact person (`contact_responsibility_ids`,
 * Add Responsibility flow 2026-10-27) as numbers; null = no pick yet (all).
 */
const pickedResponsibilityIds = (event) => {
    let ids = event.contact_responsibility_ids;
    if (typeof ids === 'string') {
        try { ids = JSON.parse(ids); } catch { ids = null; }
    }
    return Array.isArray(ids) ? ids.map(Number) : null;
};

/** The responsibilities the contact person handles — the category's, narrowed to the pick. */
const contactResponsibilities = async (event) => {
    const all = await categoryResponsibilities(event);
    const picked = pickedResponsibilityIds(event);
    return picked === null ? all : all.filter((r) => picked.includes(r.id));
};

/**
 * `isOwner` — whether the CALLER hosts this event. Defaults to true because
 * the two owner-scoped readers (`getEventById`, the portal) cannot be anything
 * else; `getEventForViewer` and the wishlist pass the real answer.
 */

const presentOne = async (event, { platform = 'website', isOwner = true } = {}) => {
    const presented = present(event);

    // The event's OWN plan (per-event plans); an older event without one uses the owner's.
    const grantedIds = await clientPortalService.eventGrantedMenuIds(presented);

    /*
      ── ONE LIST, DECIDED BY THE PLAN AND THE EVENT ─────────────────────
      Every menu the host's plan grants is an event menu (Jamal, 2026-09-25 —
      no slug lists deciding placement). The event shows:
        - the menus it switched ON (`menu_ids`), and
        - every DEFAULT menu, which cannot be switched off — also covers an
          event saved before a menu became default,
      both narrowed to what the plan grants TODAY, so a menu the admin removes
      from the plan disappears from existing events and comes back with it.
      Same list for the portal and the app; the app decides which of them it
      draws as tiles (the splash, for one, plays on open instead).

      Resolved here rather than through an association because menu_ids is a
      JSON array — see the model comment. The design and the guest stats go in
      the same Promise.all: ~200–374ms a round trip in production.
    */
    const chosen = new Set(presented.menu_ids.map(Number));

    const [menuRows] = await Promise.all([
        grantedIds.length
            ? EventMenu.findAll({
                where: {
                    id: { [Op.in]: grantedIds },
                    is_active: 1,
                    // Home Quick Action menus are not event menus.
                    menu_group: { [Op.ne]: 'quick_action' },
                },
                // name / icon / color / sort_order: the app draws its Explore
                // tiles straight from these (Menu Management is the source of
                // the label, icon and order — nothing about a tile is hardcoded).
                attributes: ['id', 'name', 'slug', 'icon', 'color', 'sort_order', 'is_default', 'event_category_id'],
                order: [['sort_order', 'ASC'], ['id', 'ASC']],
                raw: true,
            })
            : [],
        // Same design block the list attaches, so the detail screen and the
        // card it was opened from cannot disagree about what the invitation
        // looks like.
        attachDesign([presented], presented.company_id ?? null),
        attachHomeThemeCode(presented),
        attachAppStudioTheme(presented),
        guestStatsFor(presented.id).then((stats) => { presented.stats = stats; }),
        contactResponsibilities(presented).then((items) => {
            presented.contact_responsibilities = items.map((r) => r.name);
            presented.contact_responsibility_items = items;
        }),
    ]);

    const categoryId = presented.event_category_id ? Number(presented.event_category_id) : null;
    const menus = [];
    for (const row of menuRows) {
        const on = chosen.has(Number(row.id))
            // A default menu is always on — but only where it suits the
            // event's category, the same rule the wizard and the save apply.
            || (Number(row.is_default) === 1
                && (!row.event_category_id || !categoryId || Number(row.event_category_id) === categoryId));
        if (!on) continue;
        if (!isOwner) {
            // See HOST_ONLY_MENU_SLUGS: this opens the host's guest register,
            // which answers a participant with an empty list.
            if (HOST_ONLY_MENU_SLUGS.has(row.slug)) continue;
            // The same menu in another category is `wishes-2`, `wishes-3`…
            if (PAUSED_FOR_PARTICIPANTS.has(row.slug.replace(/-\d+$/, ''))) continue;
            // `family` and `participants` need no extra check: reaching this function as a
            // non-owner already proves the viewer joined the event.
        }
        // `is_default` goes out as a boolean: the organizer's event page files
        // Default menus under Quick Links and add-ons under Additional Menus.
        const { event_category_id: _c, ...menu } = row;
        menu.is_default = Number(row.is_default) === 1;
        menus.push(menu);
    }

    // The host's own order when they set one; menus it does not mention keep
    // the admin sort_order, after the ordered ones.
    const hostOrder = Array.isArray(presented.menu_order) ? presented.menu_order.map(Number) : [];
    if (hostOrder.length) {
        const rank = (id) => {
            const i = hostOrder.indexOf(Number(id));
            return i < 0 ? hostOrder.length : i;
        };
        menus.sort((a, b) => rank(a.id) - rank(b.id));
    }

    presented.menus = menus;

    return presented;
};

/**
 * The app's Event Info tiles: Invited Guests / Guests Joined / Invitations Sent.
 *
 *   invited_guests    guest ROWS on the event — one invitation each, however
 *                     many people it covers (the portal's "Total Invitations")
 *   guests_joined     rows with `participant_client_id` — the guest opened the
 *                     app and joined by QR, not merely listed by the host
 *   invitations_sent  `event_messages` of kind `invite` that actually left
 *                     (`sent`/`delivered`). Counted from the send log, NOT from
 *                     `event_participants.invited_at`: the QR join stamps that too,
 *                     with nothing sent.
 *
 * ONE round trip of three sub-selects rather than three queries — production
 * is ~370ms a query, and this runs on every event open.
 *
 * Null on failure, never a thrown error: a count is decoration on the event,
 * and the app shows "—" rather than losing the whole screen.
 */
const guestStatsFor = async (eventId) => {
    try {
        const [row] = await sequelize.query(
            `SELECT
                (SELECT COUNT(*) FROM event_participants
                  WHERE event_id = :id AND deleted_at IS NULL) AS invited_guests,
                (SELECT COUNT(*) FROM event_participants
                  WHERE event_id = :id AND deleted_at IS NULL
                    AND participant_client_id IS NOT NULL) AS guests_joined,
                (SELECT COUNT(*) FROM event_participants
                  WHERE event_id = :id AND deleted_at IS NULL
                    AND response_type = 'yes') AS confirmed,
                (SELECT COUNT(*) FROM event_participants
                  WHERE event_id = :id AND deleted_at IS NULL
                    AND response_type IN ('none', 'maybe')) AS pending,
                (SELECT COUNT(*) FROM event_messages
                  WHERE event_id = :id AND deleted_at IS NULL
                    AND kind = 'invite' AND status IN ('sent', 'delivered')) AS invitations_sent`,
            { replacements: { id: eventId }, type: Sequelize.QueryTypes.SELECT },
        );
        return {
            invited_guests: Number(row?.invited_guests) || 0,
            guests_joined: Number(row?.guests_joined) || 0,
            // Organizer Event Details stat row: answered yes / not answered
            // yet (no answer or "maybe").
            confirmed: Number(row?.confirmed) || 0,
            pending: Number(row?.pending) || 0,
            invitations_sent: Number(row?.invitations_sent) || 0,
        };
    } catch (err) {
        // eslint-disable-next-line no-console
        console.error('[clientEvent] guest stats not computed', { event_id: eventId, error: err.message });
        return null;
    }
};

/**
 * The SQL half of `deriveStatus`, for the three date-derived buckets.
 *
 * These have to be expressed twice — once in JS for a row already loaded, once
 * in SQL so the LIST can filter and paginate in the database. Paginating in
 * JS would mean fetching every event to show six of them.
 *
 * COALESCE both ways round so a one-day event, which fills only `start_date`,
 * still lands in a bucket instead of being dropped by a NULL comparison. The
 * IS NOT NULL guard keeps a dateless row out of `live` and `past` — matching
 * the JS, which calls it upcoming.
 */
const DATE_BUCKET_SQL = {
    past:
        '(`Event`.`start_date` IS NOT NULL OR `Event`.`end_date` IS NOT NULL) AND ' +
        'COALESCE(`Event`.`end_date`, `Event`.`start_date`) < CURDATE()',
    live:
        '(`Event`.`start_date` IS NOT NULL OR `Event`.`end_date` IS NOT NULL) AND ' +
        'COALESCE(`Event`.`end_date`, `Event`.`start_date`) >= CURDATE() AND ' +
        'COALESCE(`Event`.`start_date`, `Event`.`end_date`) <= CURDATE()',
    upcoming:
        '(`Event`.`start_date` IS NULL AND `Event`.`end_date` IS NULL) OR ' +
        'COALESCE(`Event`.`start_date`, `Event`.`end_date`) > CURDATE()',
};

/**
 * What the Filter menu's Sort options mean.
 *
 * A whitelist rather than a column name off the query string: letting the
 * caller name the ORDER BY column is how an ordering parameter turns into an
 * injection point. `id` is the tiebreak in every one of them, so two events
 * sharing a date never swap places between page loads.
 */
const SORT_ORDERS = {
    date_asc: [['start_date', 'ASC'], ['id', 'ASC']],
    date_desc: [['start_date', 'DESC'], ['id', 'DESC']],
    name_asc: [['name', 'ASC'], ['id', 'ASC']],
    name_desc: [['name', 'DESC'], ['id', 'DESC']],
    created_desc: [['created_at', 'DESC'], ['id', 'DESC']],
};

/**
 * Soonest-first when looking forward, most recent first otherwise.
 *
 * A "what's next" list sorted newest-first puts the furthest-away event on top,
 * which is backwards for the only question that list answers.
 */
const defaultOrder = (status) =>
    status === 'upcoming' || status === 'live' ? SORT_ORDERS.date_asc : SORT_ORDERS.date_desc;


/**
 * Attach each event's DESIGN so a client can draw the invitation.
 *
 * ── WHY THE LIST NEEDS THIS ─────────────────────────────────────────────────
 * An event stores only `theme_id` (the template's `code`) and `primary_color`.
 * Everything that makes an invitation look like itself — background, frame
 * artwork, decorations, fonts — lives on `event_templates`. Without this, a list
 * row can draw a coloured rectangle and nothing else, which is exactly the
 * §277 gap: the admin drew an arch and a toran while the client got a flat
 * swatch, and it read as a styling bug rather than a missing SELECT.
 *
 * ── COST ────────────────────────────────────────────────────────────────────
 * THREE queries for the whole page, not three per row: templates, then frames
 * and decorations resolved in one round each. At ~374ms per round trip to
 * production, per-row lookups on a 12-row page would be twenty seconds.
 *
 * ── theme_id MAY NOT BE A TEMPLATE AT ALL ───────────────────────────────────
 * It also holds legacy built-in slugs (`floral-bliss`) from before the admin
 * catalogue existed, and a code whose template was since deleted. Both resolve
 * to `design: null`, which the client renders as its own fallback rather than
 * as an error — an old event keeps working.
 */
const TEMPLATE_DESIGN_ATTRS = [
    'id', 'code', 'name', 'orientation', 'layout_style',
    'background_type', 'background_color', 'background_image',
    'gradient_from', 'gradient_via', 'gradient_to', 'gradient_type', 'gradient_direction',
    'overlay_enabled', 'overlay_color', 'overlay_opacity',
    'secondary_color', 'primary_font', 'secondary_font', 'border_style',
    'primary_font_size', 'secondary_font_size', 'frame_color', 'decoration_color',
    // The template's sample Event Logo and where it sits (2026-11-17).
    'logo_image', 'logo_position', 'logo_size',
    // A custom template's shape (heart / circle / arch): the app cuts an
    // event's card and its list thumbnail to it.
    'image_shape', 'corner_radius',
    'frame_style_id', 'decoration_ids',
    // The template's default sections and order; the event's own
    // `components` / `component_order` override them when set.
    'components', 'component_order',
];

/**
 * The event's home screen Theme ID (`home_theme_code`, e.g. "THM-002") — the mobile
 * app codes each theme's design and picks it by this id. A deactivated theme still
 * applies to the events already using it. Null when none is picked.
 */
const attachHomeThemeCode = async (row) => {
    row.home_theme_code = null;
    // 'single' | 'multi' (2026-12-12): multi = the app shows one home screen per event day.
    row.home_screen_type = 'single';
    // Multi only: the day designs the app pages through — one per event day, at most
    // as many as the theme has: [{ day, date: 'YYYY-MM-DD', image_url }].
    row.home_day_images = [];
    const id = Number(row.home_screen_template_id);
    if (!id) return row;
    const t = await HomeScreenTemplate.findOne({ where: { id }, attributes: ['theme_code', 'screen_type', 'day_images'], raw: true });
    row.home_theme_code = t?.theme_code ?? null;
    row.home_screen_type = t?.screen_type || 'single';
    if (row.home_screen_type === 'multi') {
        let list = t.day_images;
        if (typeof list === 'string') { try { list = JSON.parse(list); } catch { list = []; } }
        const homeThemes = require('./homeScreenTemplate.service');
        const days = Math.min(homeThemes.eventDays(row.start_date, row.end_date), homeThemes.MAX_EVENT_DAYS);
        const start = row.start_date ? Date.parse(`${String(row.start_date).slice(0, 10)}T00:00:00Z`) : NaN;
        const byDay = new Map((Array.isArray(list) ? list : [])
            .filter((d) => d && d.image_url)
            .map((d) => [Number(d.day), d.image_url]));
        // Event day i shows the design the client picked for it (home_day_order),
        // else design i. `design_day` is the theme day the app draws (1..7).
        const order = homeThemes.dayOrderFor(row.home_day_order, days, Math.max(byDay.size, 1));
        row.home_day_images = order
            .map((designDay, i) => ({
                day: i + 1,
                design_day: designDay,
                date: Number.isNaN(start) ? null : new Date(start + i * 86400000).toISOString().slice(0, 10),
                image_url: byDay.get(designDay) ?? null,
            }))
            .filter((d) => d.image_url);
    }
    return row;
};

/**
 * `app_studio_theme` = `{ id, version }`: the app draws that published design as the event's
 * home page (GET /client/events/:id/app-theme) instead of the home theme. Null = none.
 */
const attachAppStudioTheme = async (row) => {
    row.app_studio_theme = (await eventDesigns([row])).get(row.id);
    delete row.app_studio_theme_id;
    return row;
};

const attachDesign = async (rows, companyId) => {
    const codes = [...new Set(rows.map((r) => r.theme_id).filter(Boolean))];
    if (!codes.length) {
        for (const row of rows) row.design = null;
        return rows;
    }

    const templates = await EventTemplate.findAll({
        where: {
            code: { [Op.in]: codes },
            ...(companyId ? { company_id: companyId } : {}),
        },
        attributes: TEMPLATE_DESIGN_ATTRS,
        raw: true,
    });

    const frameIds = [...new Set(templates.map((t) => t.frame_style_id).filter(Boolean))];
    const decoIds = [...new Set(templates.flatMap((t) => t.decoration_ids ?? []))];

    const [frames, decos] = await Promise.all([
        frameIds.length
            ? FrameStyle.findAll({
                where: { id: frameIds, is_active: 1 },
                attributes: ['id', 'name', 'file_url'],
                raw: true,
            })
            : [],
        decoIds.length
            ? Decoration.findAll({
                where: { id: decoIds, is_active: 1 },
                attributes: ['id', 'name', 'type', 'file_url'],
                raw: true,
            })
            : [],
    ]);

    const frameById = new Map(frames.map((f) => [f.id, f]));
    const decoById = new Map(decos.map((d) => [d.id, d]));

    const byCode = new Map(
        templates.map((t) => {
            // Same field names the existing preview components already read, so
            // nothing has to be re-mapped on the client.
            const { frame_style_id: frameId, decoration_ids: decoList, ...rest } = t;
            return [t.code, {
                ...rest,
                frame_url: frameById.get(frameId)?.file_url ?? null,
                decorationItems: (decoList ?? [])
                    .map((id) => decoById.get(id))
                    .filter(Boolean),
            }];
        })
    );

    for (const row of rows) row.design = byCode.get(row.theme_id) ?? null;
    return rows;
};

/**
 * The client's events, filtered the way the My Events tabs filter them.
 *
 * `past`, `live` and `upcoming` cannot be plain WHERE clauses, because none of
 * them is stored — each translates into a date comparison plus "not a draft and
 * not cancelled". `published` means everything a guest could see: anything that
 * is neither a draft nor cancelled, whatever its dates.
 */
/**
 * Contact person boundaries (2026-10-26): the event as its CONTACT PERSON
 * (organizer login) sees it — additional menus the owner did not allow
 * (`contact_menu_ids`) are taken out of `menus`, and `menu_slugs` follows.
 * Default menus always stay. NULL list = no limit. Mutates and returns [event].
 */
const limitForContactPerson = (event) => {
    if (!event) return event;
    let allowed = event.contact_menu_ids;
    if (typeof allowed === 'string') {
        try { allowed = JSON.parse(allowed); } catch { allowed = null; }
    }
    if (Array.isArray(allowed) && Array.isArray(event.menus)) {
        const ok = new Set(allowed.map(Number));
        event.menus = event.menus.filter((m) => m.is_default || ok.has(Number(m.id)));
    }
    if (Array.isArray(event.menus)) event.menu_slugs = event.menus.map((m) => m.slug);
    return event;
};

const listEvents = async (clientId, query = {}) => {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 12));
    const status = String(query.status || 'all').toLowerCase();
    const search = String(query.search || '').trim();
    const categoryId = Number(query.category_id) || null;
    const privacy = String(query.privacy || '').toLowerCase();
    const sort = String(query.sort || '').toLowerCase();

    const where = { website_client_id: clientId };

    if (status === 'draft' || status === 'cancelled') {
        where.status = status;
    } else if (status === 'published') {
        where.status = 'upcoming';
    } else if (DATE_BUCKET_SQL[status]) {
        where.status = 'upcoming';
        where[Op.and] = [Sequelize.literal(`(${DATE_BUCKET_SQL[status]})`)];
    }

    // Plan-gated on the way IN, so no membership check is needed here: an id
    // outside the plan simply matches nothing this client owns.
    if (categoryId) where.event_category_id = categoryId;

    // Whitelisted, not passed through. An unrecognised value is ignored rather
    // than reaching the query, so a junk filter shows everything instead of
    // erroring or, worse, matching nothing and reading as "you have no events".
    if (PRIVACY_VALUES.includes(privacy)) where.privacy = privacy;

    // Date range (dashboard "Events Overview"): events whose days touch [from, to].
    // A one-day event may fill only start_date. Bad dates are ignored, like the filters above.
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(query.from || '')) ? String(query.from) : null;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(query.to || '')) ? String(query.to) : null;
    if (from || to) {
        const range = [];
        if (to) range.push(Sequelize.literal(`COALESCE(\`Event\`.\`start_date\`, \`Event\`.\`end_date\`) <= ${sequelize.escape(to)}`));
        if (from) range.push(Sequelize.literal(`COALESCE(\`Event\`.\`end_date\`, \`Event\`.\`start_date\`) >= ${sequelize.escape(from)}`));
        where[Op.and] = [...(where[Op.and] || []), ...range];
    }

    if (search) {
        where[Op.or] = [
            { name: { [Op.like]: `%${search}%` } },
            { tagline: { [Op.like]: `%${search}%` } },
            { venue_name: { [Op.like]: `%${search}%` } },
        ];
    }

    const { rows, count } = await Event.findAndCountAll({
        where,
        include: EVENT_INCLUDE,
        order: SORT_ORDERS[sort] ?? defaultOrder(status),
        limit,
        offset: (page - 1) * limit,
        distinct: true,
    });

    // The organizer's list card shows "245 Guests · 180 Confirmed", and the
    // app's organizer dashboard totals Pending and Messages over the list too.
    // ONE query for the whole page — never per event (prod is ~370ms a query).
    // Same meanings as guestStatsFor: Guests = participants; Confirmed =
    // answered yes; Pending = no answer or "maybe"; Messages = invitations
    // that actually left.
    const ids = rows.map((r) => r.id);
    const counts = new Map();
    // Which menus are ON for each event (`menu_slugs`), by the same rule as
    // presentOne: plan-granted, active, not a Home Quick Action, and either
    // switched on (menu_ids) or Default for the event's category. Home's Quick
    // Actions / Quick View hide a menu that is off, and the event picker
    // offers only the events it is on for (Jamal, 2026-10-26). Started now,
    // awaited after the counts query, so it costs no extra round trip time.
    // Each event's menus come from ITS plan (per-event plans, 2026-12-16): grants per event,
    // then one read of every menu any of them grants.
    const grantsByEventP = Promise.all(rows.map(async (r) => [Number(r.id), new Set((await clientPortalService.eventGrantedMenuIds(r)).map(Number))]))
        .then((pairs) => new Map(pairs));
    const menuDefsP = ids.length
        ? grantsByEventP.then((byEvent) => [...new Set([...byEvent.values()].flatMap((s) => [...s]))]).then((granted) => (granted.length
            ? EventMenu.findAll({
                where: {
                    id: { [Op.in]: granted },
                    is_active: 1,
                    menu_group: { [Op.ne]: 'quick_action' },
                },
                attributes: ['id', 'slug', 'is_default', 'event_category_id'],
                raw: true,
            })
            : []))
        : Promise.resolve([]);
    if (ids.length) {
        const found = await sequelize.query(
            `SELECT e.id AS event_id,
                    (SELECT COUNT(*) FROM event_participants p
                      WHERE p.event_id = e.id AND p.deleted_at IS NULL) AS guest_count,
                    (SELECT COUNT(*) FROM event_participants p
                      WHERE p.event_id = e.id AND p.deleted_at IS NULL
                        AND p.response_type = 'yes') AS confirmed_count,
                    (SELECT COUNT(*) FROM event_participants p
                      WHERE p.event_id = e.id AND p.deleted_at IS NULL
                        AND p.response_type IN ('none', 'maybe')) AS pending_count,
                    (SELECT COUNT(*) FROM event_participants p
                      WHERE p.event_id = e.id AND p.deleted_at IS NULL
                        AND p.response_type = 'no') AS declined_count,
                    (SELECT COALESCE(SUM(d.download_count), 0) FROM event_downloads d
                      WHERE d.event_id = e.id) AS downloads_count,
                    (SELECT COUNT(*) FROM event_messages m
                      WHERE m.event_id = e.id AND m.deleted_at IS NULL
                        AND m.kind = 'invite' AND m.status IN ('sent', 'delivered')) AS messages_count
               FROM events e
              WHERE e.id IN (:ids)`,
            { replacements: { ids }, type: Sequelize.QueryTypes.SELECT },
        );
        for (const c of found) counts.set(Number(c.event_id), c);
    }
    const [menuDefs, grantsByEvent] = await Promise.all([menuDefsP, grantsByEventP]);
    const presented = rows.map((r) => {
        const row = present(r);
        const chosen = new Set(row.menu_ids.map(Number));
        const cat = row.event_category_id ? Number(row.event_category_id) : null;
        const granted = grantsByEvent.get(Number(row.id)) || new Set();
        row.menu_slugs = menuDefs
            .filter((m) => granted.has(Number(m.id)))
            .filter((m) => chosen.has(Number(m.id))
                || (Number(m.is_default) === 1
                    && (!m.event_category_id || !cat || Number(m.event_category_id) === cat)))
            .map((m) => m.slug);
        const c = counts.get(Number(row.id));
        row.guest_count = Number(c?.guest_count) || 0;
        row.confirmed_count = Number(c?.confirmed_count) || 0;
        row.pending_count = Number(c?.pending_count) || 0;
        row.messages_count = Number(c?.messages_count) || 0;
        row.declined_count = Number(c?.declined_count) || 0;
        row.downloads_count = Number(c?.downloads_count) || 0;
        return row;
    });

    // The app opens an event offline from its list row: the row names the design too.
    const designs = await eventDesigns(presented);
    for (const row of presented) row.app_studio_theme_id = designs.get(row.id)?.id ?? null;

    return {
        rows: await attachDesign(presented, rows[0]?.company_id ?? null),
        pagination: {
            page,
            limit,
            totalItems: count,
            totalPages: Math.max(1, Math.ceil(count / limit)),
        },
    };
};

/**
 * The four dashboard tiles.
 *
 * Guests and RSVPs are reported as 0 with `available: false` beside them: there
 * is no guest table in this system yet, and a tile that silently shows 0 is
 * indistinguishable from a tile whose real answer is 0. The flag lets the UI
 * say which it is instead of guessing.
 */
const getDashboardStats = async (clientId, query = {}) => {
    const events = await Event.findAll({
        where: { website_client_id: clientId },
        attributes: ['id', 'status', 'start_date', 'end_date'],
    });

    const counts = { total: events.length, upcoming: 0, live: 0, past: 0, draft: 0, cancelled: 0 };
    let upcomingSoon = 0;

    const horizon = new Date();
    horizon.setDate(horizon.getDate() + 30);
    // Local parts again, for the same reason as todayString().
    const horizonStr = [
        horizon.getFullYear(),
        String(horizon.getMonth() + 1).padStart(2, '0'),
        String(horizon.getDate()).padStart(2, '0'),
    ].join('-');

    for (const event of events) {
        const derived = deriveStatus(event);
        counts[derived] = (counts[derived] || 0) + 1;
        if (derived === 'upcoming') {
            const start = event.start_date ? String(event.start_date) : null;
            if (start && start <= horizonStr) upcomingSoon += 1;
        }
    }

    // Guests = participants of the client's events — the same count each event
    // row shows as "N Guests (M Confirmed)" — in ONE grouped query.
    let guests = { total: 0, yes: 0, pending: 0, no: 0 };
    if (events.length) {
        const [g] = await sequelize.query(
            `SELECT COUNT(*) AS total,
                    SUM(response_type = 'yes') AS yes,
                    SUM(response_type IN ('none', 'maybe')) AS pending,
                    SUM(response_type = 'no') AS no
               FROM event_participants
              WHERE deleted_at IS NULL AND event_id IN (:ids)`,
            { replacements: { ids: events.map((e) => e.id) }, type: Sequelize.QueryTypes.SELECT },
        );
        guests = {
            total: Number(g?.total) || 0,
            yes: Number(g?.yes) || 0,
            pending: Number(g?.pending) || 0,
            no: Number(g?.no) || 0,
        };
    }

    // Dashboard (2026-11-13 design): Messages = invitations that actually left (same as the
    // event rows), Downloads = every file download across the events, and a per-month
    // count of events + guests for the chosen year (by the event's start date).
    const year = /^\d{4}$/.test(String(query.year || '')) ? Number(query.year) : new Date().getFullYear();
    const byMonth = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, events: 0, guests: 0 }));
    let totalMessages = 0;
    let totalDownloads = 0;
    if (events.length) {
        const ids = events.map((e) => e.id);
        const [[t], months] = await Promise.all([
            sequelize.query(
                `SELECT
                    (SELECT COUNT(*) FROM event_messages m
                      WHERE m.deleted_at IS NULL AND m.event_id IN (:ids)
                        AND m.kind = 'invite' AND m.status IN ('sent', 'delivered')) AS messages,
                    (SELECT COALESCE(SUM(d.download_count), 0) FROM event_downloads d
                      WHERE d.event_id IN (:ids)) AS downloads`,
                { replacements: { ids }, type: Sequelize.QueryTypes.SELECT },
            ).then((r) => [r]),
            sequelize.query(
                `SELECT MONTH(e.start_date) AS month, COUNT(*) AS events,
                        SUM((SELECT COUNT(*) FROM event_participants p
                              WHERE p.event_id = e.id AND p.deleted_at IS NULL)) AS guests
                   FROM events e
                  WHERE e.id IN (:ids) AND e.deleted_at IS NULL AND YEAR(e.start_date) = :year
                  GROUP BY MONTH(e.start_date)`,
                { replacements: { ids, year }, type: Sequelize.QueryTypes.SELECT },
            ),
        ]);
        totalMessages = Number(t?.[0]?.messages) || 0;
        totalDownloads = Number(t?.[0]?.downloads) || 0;
        for (const m of months) {
            const slot = byMonth[Number(m.month) - 1];
            if (slot) { slot.events = Number(m.events) || 0; slot.guests = Number(m.guests) || 0; }
        }
    }

    return {
        total_messages: totalMessages,
        total_downloads: totalDownloads,
        year,
        events_by_month: byMonth,
        total_events: counts.total,
        // Everything a guest could see. Live, upcoming and completed alike are
        // published; only a draft and a cancellation are not.
        published_events: counts.live + counts.upcoming + counts.past,
        live_events: counts.live,
        upcoming_events: counts.upcoming,
        past_events: counts.past,
        draft_events: counts.draft,
        cancelled_events: counts.cancelled,
        upcoming_next_30_days: upcomingSoon,
        // Participants across the client's events (V2, 2026-10-31).
        total_guests: guests.total,
        rsvps_received: guests.yes + guests.no,
        rsvp_going: guests.yes,
        rsvp_pending: guests.pending,
        rsvp_declined: guests.no,
        guests_available: true,
    };
};

/**
 * Analytics over the client's own events.
 *
 * ── WHAT THIS DELIBERATELY DOES NOT RETURN ───────────────────────────────────
 * Guests, RSVPs, message sends, open rates and click rates. There is no guest
 * table and no client-messaging table in this system — `company_templates` and
 * the `mail*` tables belong to the Website Builder and the vendor portal, not
 * to a client's event. Rather than invent those numbers, the payload carries
 * `guests_available` / `messaging_available` as false and the UI states it.
 *
 * Everything that IS here is a real aggregate over the `events` table.
 *
 * Computed in JS rather than as five GROUP BY queries: three of the groupings
 * key off `deriveStatus`, which is a date comparison the DB would have to
 * re-express, and a client owns tens of events, not millions. One SELECT beats
 * five round trips — at ~374ms each against production (§103) that is the
 * difference between instant and noticeable.
 */
const getAnalytics = async (clientId, query = {}) => {
    const months = Math.min(24, Math.max(3, Number(query.months) || 6));

    const events = await Event.findAll({
        where: { website_client_id: clientId },
        attributes: [
            'id', 'name', 'status', 'start_date', 'end_date', 'created_at',
            'privacy', 'theme_id', 'menu_ids', 'event_category_id',
        ],
        include: [
            { model: EventCategory, as: 'category', attributes: ['id', 'name', 'color'], required: false },
        ],
        order: [['start_date', 'DESC'], ['id', 'DESC']],
    });

    const byStatus = { live: 0, upcoming: 0, past: 0, draft: 0, cancelled: 0 };
    const byPrivacy = { private: 0, public: 0, unlisted: 0 };
    const categoryCounts = new Map();
    const themeCounts = new Map();
    const menuCounts = new Map();

    for (const event of events) {
        byStatus[deriveStatus(event)] += 1;
        if (byPrivacy[event.privacy] !== undefined) byPrivacy[event.privacy] += 1;

        const categoryName = event.category?.name || 'Uncategorised';
        const existing = categoryCounts.get(categoryName) || { name: categoryName, color: event.category?.color || null, count: 0 };
        existing.count += 1;
        categoryCounts.set(categoryName, existing);

        const theme = event.theme_id || 'unset';
        themeCounts.set(theme, (themeCounts.get(theme) || 0) + 1);

        for (const menuId of Array.isArray(event.menu_ids) ? event.menu_ids : []) {
            menuCounts.set(menuId, (menuCounts.get(menuId) || 0) + 1);
        }
    }

    // A dense month axis — built from the calendar, not from the data. Deriving
    // it from the rows would silently drop empty months and draw a trend line
    // that skips from March to June as though they were adjacent.
    const now = new Date();
    const buckets = [];
    for (let i = months - 1; i >= 0; i -= 1) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        buckets.push({
            key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
            label: d.toLocaleString('en', { month: 'short' }),
            year: d.getFullYear(),
            created: 0,
            scheduled: 0,
        });
    }
    const bucketByKey = new Map(buckets.map((b) => [b.key, b]));

    for (const event of events) {
        const created = event.created_at ? new Date(event.created_at) : null;
        if (created) {
            const key = `${created.getFullYear()}-${String(created.getMonth() + 1).padStart(2, '0')}`;
            const bucket = bucketByKey.get(key);
            if (bucket) bucket.created += 1;
        }
        // start_date is a DATEONLY string; slicing beats parsing it into a Date,
        // which would apply the server's timezone to a value that has none.
        if (event.start_date) {
            const bucket = bucketByKey.get(String(event.start_date).slice(0, 7));
            if (bucket) bucket.scheduled += 1;
        }
    }

    const menuIds = [...menuCounts.keys()];
    const menuRows = menuIds.length
        ? await EventMenu.findAll({ where: { id: { [Op.in]: menuIds } }, attributes: ['id', 'name'] })
        : [];
    const menuNames = new Map(menuRows.map((m) => [m.id, m.name]));

    const published = byStatus.live + byStatus.upcoming + byStatus.past;

    /**
     * Period-over-period, for the tiles' delta line.
     *
     * Only CREATION has an honest delta. "Completed" and "Upcoming" are
     * point-in-time counts — comparing them across periods would compare two
     * snapshots taken at different times, which is not a trend, and dressing
     * that up with a green arrow would be inventing a claim.
     *
     * The window is the same `months` the timeline uses, compared against the
     * `months` immediately before it.
     */
    const periodStart = new Date(now.getFullYear(), now.getMonth() - (months - 1), 1);
    const previousStart = new Date(now.getFullYear(), now.getMonth() - (months * 2 - 1), 1);

    let createdThisPeriod = 0;
    let createdPreviousPeriod = 0;
    for (const event of events) {
        if (!event.created_at) continue;
        const at = new Date(event.created_at);
        if (at >= periodStart) createdThisPeriod += 1;
        else if (at >= previousStart) createdPreviousPeriod += 1;
    }

    // Growth from zero is not "infinity percent" — it is reported as null and
    // the UI says "no prior activity" rather than printing ∞ or a bare 100%.
    const changePct = createdPreviousPeriod === 0
        ? null
        : Math.round(((createdThisPeriod - createdPreviousPeriod) / createdPreviousPeriod) * 1000) / 10;

    const busiest = buckets.reduce(
        (best, b) => (b.scheduled > (best?.scheduled ?? 0) ? b : best),
        null
    );

    return {
        period: {
            months,
            created_this_period: createdThisPeriod,
            created_previous_period: createdPreviousPeriod,
            created_change_pct: changePct,
            busiest_month: busiest && busiest.scheduled > 0
                ? { label: busiest.label, year: busiest.year, count: busiest.scheduled }
                : null,
        },
        totals: {
            total_events: events.length,
            published_events: published,
            live_events: byStatus.live,
            upcoming_events: byStatus.upcoming,
            past_events: byStatus.past,
            draft_events: byStatus.draft,
            cancelled_events: byStatus.cancelled,
            // Of everything published, how much has already happened. Guarded:
            // a client with nothing published would otherwise divide by zero and
            // report NaN, which renders as a blank tile rather than a 0.
            completion_rate: published ? Math.round((byStatus.past / published) * 1000) / 10 : 0,
        },
        by_status: Object.entries(byStatus).map(([key, count]) => ({ key, count })),
        by_privacy: Object.entries(byPrivacy).map(([key, count]) => ({ key, count })),
        by_category: [...categoryCounts.values()].sort((a, b) => b.count - a.count),
        by_theme: [...themeCounts.entries()]
            .map(([theme_id, count]) => ({ theme_id, count }))
            .sort((a, b) => b.count - a.count),
        top_menus: [...menuCounts.entries()]
            .map(([id, count]) => ({ id, name: menuNames.get(id) || `Menu #${id}`, count }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 6),
        timeline: buckets,
        recent_events: events.slice(0, 5).map((event) => ({
            id: event.id,
            name: event.name,
            start_date: event.start_date,
            theme_id: event.theme_id,
            derived_status: deriveStatus(event),
            category: event.category?.name || null,
            menu_count: Array.isArray(event.menu_ids) ? event.menu_ids.length : 0,
        })),
    };
};

/** Soft-delete, scoped to the owner. */
const deleteEvent = async (clientId, eventId) => {
    const event = await Event.findOne({ where: { id: eventId, website_client_id: clientId } });
    if (!event) return false;
    await event.destroy();
    // The event is soft-deleted, so nothing cascades: its gallery files would
    // stay public and keep filling the account's storage. Best effort — the
    // event is already gone, a storage hiccup must not undo that.
    await galleryService.purgeEvent(event.id).catch(() => null);
    await wishService.purgeEvent(event.id).catch(() => null);
    await liveStreamService.purgeEvent(event.id).catch(() => null);
    await socialLinkService.purgeEvent(event.id).catch(() => null);
    await downloadService.purgeEvent(event.id).catch(() => null);
    await nearbyPlaceService.purgeEvent(event.id).catch(() => null);
    return true;
};

/**
 * Update an event, then REISSUE its QR code.
 *
 * The payload is a snapshot of the event's details, so leaving the old token in
 * place would make a scan report the pre-edit name and dates. Reissuing means
 * any code printed before the edit stops matching what is stored — correct, but
 * worth knowing before printing invitations early.
 */
const updateEvent = async (clientId, eventId, body) => {
    const event = await Event.findOne({ where: { id: eventId, website_client_id: clientId } });
    if (!event) return null;

    const { data } = await normalise(clientId, body, { partial: true, eventId: event.id, currentTemplateId: event.home_screen_template_id });

    // A newly picked home theme must suit the event's days (Single Day / Multi Day, 2026-12-12).
    if (data.home_screen_template_id && Number(data.home_screen_template_id) !== Number(event.home_screen_template_id)) {
        await require('./homeScreenTemplate.service').assertThemeFits(
            data.home_screen_template_id, data.start_date ?? event.start_date, data.end_date ?? event.end_date,
        );
    }
    // Another theme was picked: it decides the design, not one set on the event by hand before.
    if ('home_screen_template_id' in data && Number(data.home_screen_template_id) !== Number(event.home_screen_template_id)) {
        data.app_studio_theme_id = null;
    }

    // Event Availability: re-checked only when the dates or the category actually change.
    const nextStart = data.start_date ?? event.start_date;
    const nextEnd = data.end_date ?? event.end_date;
    assertEventLength(nextStart, nextEnd);

    // Multi Day day designs: re-checked when the theme, the dates or the pick change.
    const nextTemplate = data.home_screen_template_id !== undefined ? data.home_screen_template_id : event.home_screen_template_id;
    if ('home_day_order' in data || 'home_screen_template_id' in data || 'start_date' in data || 'end_date' in data) {
        data.home_day_order = await resolveDayOrder(
            nextTemplate, nextStart, nextEnd,
            'home_day_order' in data ? data.home_day_order : undefined,
            event.home_day_order,
        );
    }
    const nextCat = data.event_category_id !== undefined ? data.event_category_id : event.event_category_id;
    if (nextStart !== event.start_date || (nextEnd || null) !== (event.end_date || null) || nextCat !== event.event_category_id) {
        const availability = await eventAvailability.assertEventDatesBookable({
            categoryId: nextCat ?? null, startDate: nextStart, endDate: nextEnd, excludeEventId: event.id, clientId,
        });
        await eventAvailability.markExceptionsUsed(availability.usedRequestIds, event.id);
    }

    const statusBefore = event.status;
    // What the guests were told: date / time / venue, to tell them when it changes.
    const GUEST_FIELDS = ['start_date', 'start_time', 'end_date', 'end_time', 'venue_name', 'venue_address'];
    const guestBefore = GUEST_FIELDS.map((f) => String(event[f] ?? ''));
    // Editing does NOT reissue the QR: it is bound to the event id, a scan reads
    // the live event, and a code already printed or shared must keep matching.
    // Only an event that somehow has no code yet is given one.
    await event.update(data);
    // The organizer's number decides who else may manage the event.
    if ('contact_phone' in data) await require('./eventOrganizer.service').syncEvent(event);
    if (!event.qr_token) {
        const issuedAt = eventQr.issuedNow();
        await event.update({
            qr_token: eventQr.issueToken(event, issuedAt),
            qr_version: eventQr.QR_VERSION,
            qr_issued_at: issuedAt,
        });
    }

    // Status changed: draft -> live = event_published; -> cancelled = event_cancelled_organizer.
    if (event.status !== statusBefore) notifyEventStatus(clientId, event, statusBefore);

    // Guest templates (in-app / push as ticked): cancelled, or date / time / venue changed.
    const guestTrigger = require('./notificationTrigger.service');
    if (event.status === 'cancelled' && statusBefore !== 'cancelled') {
        guestTrigger.notifyGuests('event_cancelled', { eventId: event.id });
    } else if (event.status !== 'draft' && event.status !== 'cancelled'
        && GUEST_FIELDS.some((f, i) => String(event[f] ?? '') !== guestBefore[i])) {
        const LABEL = { start_date: 'Date', start_time: 'Time', end_date: 'End date', end_time: 'End time', venue_name: 'Venue', venue_address: 'Venue address' };
        const changed = GUEST_FIELDS.filter((f, i) => String(event[f] ?? '') !== guestBefore[i]).map((f) => LABEL[f]);
        guestTrigger.notifyGuests('event_updated', { eventId: event.id, values: { changes: [...new Set(changed)].join(', ') } });
    }

    return getEventById(clientId, eventId);
};

const notifyEventStatus = (clientId, event, statusBefore) => {
    const key = event.status === 'cancelled'
        ? 'event_cancelled_organizer'
        : statusBefore === 'draft' && event.status === 'upcoming' ? 'event_published' : null;
    if (!key) return;
    const mail = require('./notificationEmail.service');
    const link = `${mail.portalUrl()}/dashboard/events/${event.id}`;
    mail.notifyClient(key, clientId, {
        eventId: event.id,
        eventCategoryId: event.event_category_id,
        values: {
            event_name: event.title || event.name,
            event_date: event.end_date && event.end_date !== event.start_date
                ? `${event.start_date} to ${event.end_date}` : event.start_date,
            event_link: link,
            qr_link: link,
        },
    });
};

/**
 * Decrypt a scanned QR string.
 *
 * The token carries only the event id (and when it was issued); the event itself
 * is read LIVE, so a scanner always sees the current details. `payload` and
 * `event` are returned side by side.
 *
 * Anybody signed in may scan any invitation, so only what the invitation itself shows goes out
 * (2026-12-24): no contact number or email, owner, plan or tenant.
 */
const resolveQrToken = async (token) => {
    const payload = eventQr.decrypt(token);
    if (!payload) return null;

    const {
        company_id: _c, vendor_id: _v, website_client_id: _w, subscription_plan_id: _p, ...expanded
    } = eventQr.expandPayload(payload);
    if (!expanded.event_id) return { payload: expanded, event: null };

    const event = await Event.findOne({
        where: { id: expanded.event_id },
        include: EVENT_INCLUDE,
    });

    // Required here: that service needs this one.
    const { publicEvent } = require('./guestRegistration.service');
    return { payload: expanded, event: event ? publicEvent(event) : null };
};

/**
 * Store an event's cover photo and return its URL.
 *
 * Uploaded on pick, before the event is saved — the wizard's final step then
 * sends the URL as `cover_image`, the same shape as the splash-screen uploader.
 * Not tied to an event id for that reason: a new event has no id yet.
 */
const uploadCoverImage = async (companyId, file) => {
    if (!file || !file.buffer) throw ApiError.badRequest('Please choose an image to upload.');

    const result = await mediaService.upload(file, { folder: 'event-covers' }, companyId || 1);
    if (!result || !result.url) throw ApiError.badRequest('That image could not be stored.');
    return { url: result.url };
};

/**
 * Store the finished invitation, rendered to PNG by the portal wizard after a
 * save (see `events.invitation_image`). Owner only — the row is looked up by
 * the caller's own `website_client_id`, so a guest's call matches nothing.
 *
 * Every save uploads under a fresh name (a CDN never serves the old picture),
 * and the previous file is left in storage: `mediaService.deleteFile` wants a
 * storage path, and deriving one from a URL is a guess that could delete the
 * wrong object.
 */
const uploadInvitationImage = async (clientId, companyId, rawEventId, file) => {
    if (!file || !file.buffer) throw ApiError.badRequest('Please choose an image to upload.');

    const event = await Event.findOne({
        where: { id: Number(rawEventId) || 0, website_client_id: clientId },
        attributes: ['id', 'invitation_image'],
    });
    if (!event) throw ApiError.notFound('Event not found.');

    const result = await mediaService.upload(file, { folder: 'event-invitations' }, companyId || 1);
    if (!result || !result.url) throw ApiError.badRequest('That image could not be stored.');

    await event.update({ invitation_image: result.url });

    return { url: result.url };
};


/* ── Wishlist ────────────────────────────────────────────────────────────────
 *
 * The client's hearted events, stored as an array of ids in
 * `website_clients.favourite_events` (see the model, and
 * tools/apply-event-wishlist.js for why a JSON column rather than a table).
 *
 * ⚠ THE STORED IDS ARE INPUT, NOT AUTHORITY.
 * They are whatever the client sent, so nothing here may fetch an event just
 * because its id is in the list. Both functions re-apply the SAME rule
 * [getEventForViewer] uses — the caller owns the event, or has a guest row
 * naming them as the participant. Without that, hearting id 1, 2, 3… would be
 * a way to read every event on the platform.
 */

/** Ids the client has hearted, normalised: positive ints, no duplicates. */
const readWishlistIds = (client) => {
    const raw = client?.favourite_events;
    const list = Array.isArray(raw) ? raw : [];
    return [...new Set(
        list
            .map((id) => Number(id))
            .filter((id) => Number.isInteger(id) && id > 0),
    )].slice(0, 500); // a bounded list cannot be used to stuff the row
};

/**
 * Every event the client may still see, out of the ones they hearted.
 *
 * Ids that no longer resolve — the event was deleted, or they were removed as
 * a guest — are dropped from the RESPONSE but deliberately left in the column.
 * A transient read failure must not quietly empty somebody's wishlist; the
 * only thing that removes an id is the client un-hearting it.
 */
const getWishlist = async (clientId, { platform = 'website', viewer = null } = {}) => {
    // `viewer`: the row the auth middleware already read — reused when it is
    // this client (it carries `favourite_events`), saving a round trip.
    const client = viewer && Number(viewer.id) === Number(clientId) && viewer.favourite_events !== undefined
        ? viewer
        : await WebsiteClient.findByPk(clientId, { attributes: ['id', 'favourite_events'] });
    if (!client) return [];

    const ids = readWishlistIds(client);
    if (ids.length === 0) return [];

    // Two queries, not one per id: the events, and the caller's guest rows on
    // them. Production is ~374ms per round trip (see the prod-latency note), so
    // a per-id loop here would take seconds on a list of twenty.
    const [events, memberships] = await Promise.all([
        Event.findAll({ where: { id: { [Op.in]: ids } }, include: EVENT_INCLUDE }),
        EventParticipant.findAll({
            where: { event_id: { [Op.in]: ids }, participant_client_id: clientId, is_blocked: false },
            attributes: ['event_id'],
        }),
    ]);

    const membershipByEvent = new Map(memberships.map((m) => [Number(m.event_id), m]));
    const joined = new Set(membershipByEvent.keys());

    const visible = events.filter((event) => (
        Number(event.website_client_id) === Number(clientId)
        || joined.has(Number(event.id))
    ));

    // Presented in the order the client hearted them, not the order MySQL
    // happened to return rows in.
    const order = new Map(ids.map((id, index) => [id, index]));
    visible.sort((a, b) => (order.get(Number(a.id)) ?? 0) - (order.get(Number(b.id)) ?? 0));

    return Promise.all(visible.map(async (event) => {
        const isOwner = Number(event.website_client_id) === Number(clientId);
        const presented = await presentOne(event, { platform, isOwner });
        if (!isOwner) {
            for (const field of HOST_ONLY_FIELDS) delete presented[field];
            await dropBlockedWishesMenu(clientId, [presented]);
        }
        return { ...presented, wishlisted: true };
    }));
};

/**
 * Heart or un-heart one event. Returns the new state.
 *
 * ADDING is authorised, removing is not: you may always take something off
 * your own list, even an event you can no longer see — otherwise a stale id
 * would be stuck there forever with no way to clear it.
 */
const setWishlisted = async (clientId, eventId, wishlisted) => {
    const id = Number(eventId);
    if (!Number.isInteger(id) || id <= 0) {
        throw new ApiError(400, 'A valid event id is required');
    }

    const client = await WebsiteClient.findByPk(clientId);
    if (!client) throw new ApiError(404, 'Client not found');

    const ids = readWishlistIds(client);

    if (wishlisted) {
        const [event, membership] = await Promise.all([
            Event.findOne({ where: { id }, attributes: ['id', 'website_client_id'] }),
            EventParticipant.findOne({
                where: { event_id: id, participant_client_id: clientId, is_blocked: false },
                attributes: ['id'],
            }),
        ]);

        // Same answer for "does not exist" and "not yours": a 404 that only
        // fired for real events would confirm which ids exist.
        const isOwner = event && Number(event.website_client_id) === Number(clientId);
        if (!event || (!isOwner && !membership)) {
            throw new ApiError(404, 'Event not found');
        }

        if (!ids.includes(id)) ids.push(id);
    } else {
        const at = ids.indexOf(id);
        if (at !== -1) ids.splice(at, 1);
    }

    await client.update({ favourite_events: ids });
    return { event_id: id, wishlisted: Boolean(wishlisted), count: ids.length };
};

module.exports = {
    limitForContactPerson,
    WRITABLE_FIELDS,
    uploadCoverImage,
    uploadInvitationImage,
    deriveStatus,
    createEvent,
    getEventById,
    getEventForViewer,
    getAppTheme,
    listEvents,
    getDashboardStats,
    getAnalytics,
    updateEvent,
    deleteEvent,
    resolveQrToken,
    getWishlist,
    setWishlisted,
    readWishlistIds,
    attachDesign,
    categoryResponsibilities,
    pickedResponsibilityIds,
};
