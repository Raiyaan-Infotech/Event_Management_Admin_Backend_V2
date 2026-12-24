const crypto = require('crypto');
const {
    Sequelize,
    sequelize,
    Event,
    EventParticipant,
    GuestGroup,
    Guest,
    InvitationSend,
    WebsiteClient,
} = require('../models');
const { Op } = Sequelize;
const ApiError = require('../utils/apiError');
const notifications = require('./clientNotification.service');
const mediaService = require('./media.service');
// The same two catalogues the guest's own registration form reads — see
// getGuestFormOptions for why the host cannot go through the admin routes.
const relationshipOptions = require('./guestRelationshipOption.service');
const foodOptions = require('./guestFoodPreferenceOption.service');
const {
    PERSON_FIELDS,
    composeName,
    mobileKey,
    normalisePerson,
    planLimitFor,
} = require('./guestFields');

/**
 * Guests = the client's PHONE BOOK (`guests`, §581).
 *
 * The client adds the people they know, organises them in groups, and SHARES
 * an event's invitation with them. Sharing writes nothing — a guest is never
 * attached to an event by being invited. Somebody who scans the QR becomes a
 * PARTICIPANT (`event_participants`, see clientParticipant.service), linked back here
 * by `guest_id` when their mobile matches.
 *
 * So a guest has no RSVP, party size or table number: those are answers about
 * one event and live on the participant.
 *
 * The routes are still `/client/guests` — the portal and the app call them that
 * and "guest" is the word on every screen. Only the table changed.
 *
 * ── OWNERSHIP ────────────────────────────────────────────────────────────────
 * `website_client_id` comes off the session, never the body, and every read is
 * scoped by it. An id from another account is a 404, not a 403.
 */

/** Kept exported for any caller that listed the writable fields. */
const WRITABLE_FIELDS = PERSON_FIELDS;

/**
 * ── GUESTS WEB DESIGN (portal, 2026-11-04) ─────────────────────────────────
 * Guest-only fields of the Add Guest form and the row actions: Guest Type,
 * Family Side, Invite Count, RSVP Required, Visibility (Hide Guest: reason +
 * internal note), VIP (Mark as VIP: category, label, where to highlight) and
 * the last Send Invitation's channels + message. All optional on the API — the
 * app's guest form does not send them and keeps the defaults.
 */
const GUEST_TYPES = ['individual', 'couple', 'family', 'group'];
const VIP_HIGHLIGHTS = ['organizer_list', 'app_directory', 'invitation_contacts'];
const INVITE_CHANNELS = ['whatsapp', 'email', 'in_app'];
const flag = (v) => v === true || v === 1 || v === '1' || v === 'true';
const text = (v, max) => {
    const t = typeof v === 'string' ? v.trim() : '';
    return t ? t.slice(0, max) : null;
};
const listOf = (v, allowed) => {
    const arr = Array.isArray(v) ? v : (typeof v === 'string' && v ? v.split(',') : []);
    return [...new Set(arr.map((x) => String(x).trim().toLowerCase()).filter((x) => allowed.includes(x)))];
};

const designFields = (body = {}) => {
    const has = (f) => Object.prototype.hasOwnProperty.call(body, f);
    const data = {};
    if (has('guest_type')) {
        const t = String(body.guest_type || 'individual').trim().toLowerCase();
        if (!GUEST_TYPES.includes(t)) throw ApiError.badRequest('Please choose a valid guest type.');
        data.guest_type = t;
    }
    if (has('side')) {
        const side = String(body.side || '').trim().toLowerCase();
        if (side && !['groom', 'bride'].includes(side)) throw ApiError.badRequest('Please choose the family side.');
        data.side = side || null;
    }
    if (has('invite_count')) {
        const n = Number(body.invite_count);
        if (!Number.isInteger(n) || n < 1 || n > 50) throw ApiError.badRequest('The invite count must be between 1 and 50.');
        data.invite_count = n;
    }
    if (has('rsvp_required')) data.rsvp_required = flag(body.rsvp_required);
    if (has('is_visible')) data.is_visible = flag(body.is_visible);
    if (has('hidden_reason')) data.hidden_reason = text(body.hidden_reason, 60);
    if (has('hidden_note')) data.hidden_note = text(body.hidden_note, 500);
    if (has('is_vip')) data.is_vip = flag(body.is_vip);
    if (has('vip_category')) data.vip_category = text(body.vip_category, 60);
    if (has('vip_label')) data.vip_label = text(body.vip_label, 60);
    if (has('vip_highlight')) data.vip_highlight = listOf(body.vip_highlight, VIP_HIGHLIGHTS);
    if (has('invite_channels')) data.invite_channels = listOf(body.invite_channels, INVITE_CHANNELS);
    if (has('invite_message')) data.invite_message = text(body.invite_message, 1000);
    // Showing a guest again clears why they were hidden.
    if (data.is_visible === true) { data.hidden_reason = null; data.hidden_note = null; }
    return data;
};

/** The list's sort menu ("Sort by Name (A – Z)"). Default: newest first, as before. */
const SORTS = {
    name_asc: [['name', 'ASC'], ['id', 'ASC']],
    name_desc: [['name', 'DESC'], ['id', 'DESC']],
    recent: [['created_at', 'DESC'], ['id', 'DESC']],
    oldest: [['created_at', 'ASC'], ['id', 'ASC']],
    invite_count: [['invite_count', 'DESC'], ['name', 'ASC']],
};

const GUEST_INCLUDE = [
    {
        model: GuestGroup, as: 'group',
        attributes: ['id', 'name', 'color'],
        required: false,
    },
];

/**
 * Events this guest has joined, as a SQL expression — so the list can show
 * "joined" without a second query per row.
 */
const joinedCount = Sequelize.literal(
    '(SELECT COUNT(*) FROM event_participants g WHERE g.guest_id = `Guest`.`id` AND g.deleted_at IS NULL)'
);

/**
 * ── STATUS OF AN EVENT GUEST (Jamal, 2026-10-28) ──────────────────────────
 * Worked out on read, never stored, so it is always current:
 *   joined that event (a participant matched by guest_id or the last 10
 *   digits of the mobile):  RSVP Yes -> confirmed, No -> declined,
 *                            Maybe / not answered yet -> pending
 *                            (event with RSVP off: joined -> confirmed — join
 *                            writes rsvp_status 'invited' + no answer there,
 *                            and nobody is asked, so joining is the yes)
 *   (Jamal, 2026-11-03: only an RSVP Yes is Confirmed; was "joined = confirmed")
 *   not joined:              not invited -> added, invited < 24h ago -> invited,
 *                            invited 24h+ ago -> pending
 * A guest with no event (older rows) has no status (NULL).
 * `invited_at` is UTC (Sequelize writes UTC), hence UTC_TIMESTAMP().
 */
const GUEST_STATUSES = ['added', 'invited', 'pending', 'confirmed', 'declined'];
const statusSql = (a) => `(CASE WHEN ${a}.event_id IS NULL THEN NULL ELSE COALESCE(
    (SELECT CASE WHEN p.response_type = 'no' OR p.rsvp_status = 'declined' THEN 'declined'
                 WHEN p.response_type = 'yes' OR p.rsvp_status = 'accepted' THEN 'confirmed'
                 WHEN p.response_type = 'none' AND p.rsvp_status = 'invited' AND p.participant_client_id IS NOT NULL THEN 'confirmed'
                 ELSE 'pending' END
       FROM event_participants p
      WHERE p.event_id = ${a}.event_id AND p.deleted_at IS NULL
        AND (p.guest_id = ${a}.id
             OR (CHAR_LENGTH(REGEXP_REPLACE(IFNULL(${a}.mobile, ''), '[^0-9]', '')) >= 7
                 AND RIGHT(REGEXP_REPLACE(IFNULL(p.mobile, ''), '[^0-9]', ''), 10)
                   = RIGHT(REGEXP_REPLACE(${a}.mobile, '[^0-9]', ''), 10)))
      ORDER BY p.id DESC LIMIT 1),
    CASE WHEN ${a}.invited_at IS NULL THEN 'added'
         WHEN ${a}.invited_at > UTC_TIMESTAMP() - INTERVAL 24 HOUR THEN 'invited'
         ELSE 'pending' END) END)`;
const guestStatus = Sequelize.literal(statusSql('`Guest`'));

/** The host's own event id, null when none was sent, or a clear refusal. */
const ownEventId = async (clientId, rawEventId, transaction) => {
    const id = Number(rawEventId) || 0;
    if (!id) return null;
    const event = await Event.findOne({
        where: { id, website_client_id: clientId },
        attributes: ['id'],
        transaction,
    });
    if (!event) throw ApiError.badRequest('That event is not on your account.');
    return event.id;
};

/** The row as the portal and the app read it. */
const present = (guest) => {
    const plain = guest.toJSON ? guest.toJSON() : guest;
    const joined = Number(plain.events_joined ?? 0);
    return {
        ...plain,
        full_name: plain.name,
        event_id: plain.event_id ?? null,
        status: plain.status ?? null,
        is_imported: plain.source === 'import',
        invite_source: plain.source,
        events_joined: joined,
        // Whether this person has joined ANY event by scanning its QR.
        has_joined: joined > 0,
    };
};

/**
 * Same mobile as an existing guest of this client? (last 10 digits)
 * With `eventId` the check is within ONE event (null = the guests with no
 * event): the same person may be a guest of two events (2026-10-28).
 */
const findByMobile = (clientId, mobile, { excludeId = null, transaction, eventId } = {}) => {
    const key = mobileKey(mobile);
    if (!key) return null;
    return Guest.findOne({
        where: {
            website_client_id: clientId,
            ...(eventId !== undefined ? { event_id: eventId ?? null } : {}),
            ...(excludeId ? { id: { [Op.ne]: excludeId } } : {}),
            // guests.mobile_key = these same last 10 digits, kept by MySQL and indexed
            // (ensureGuestMobileKey.js) — the old RIGHT(REGEXP_REPLACE(mobile)) read every row.
            mobile_key: key,
        },
        attributes: ['id', 'name'],
        transaction,
    });
};

/**
 * The list. Tabs: `all`, `imported`, `joined` (has joined at least one event),
 * `not_joined`. RSVP tabs moved to the RSVP screen with the RSVP data.
 */
const listGuests = async (clientId, query = {}) => {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 8));
    const tab = String(query.status || 'all').toLowerCase();
    const search = String(query.search || '').trim();
    const groupId = Number(query.group_id) || null;

    const where = { website_client_id: clientId };
    const eventId = Number(query.event_id) || null;
    if (eventId) where.event_id = eventId;
    const and = [];
    if (tab === 'imported') where.source = 'import';
    if (GUEST_STATUSES.includes(tab)) and.push(Sequelize.where(guestStatus, tab));
    if (tab === 'joined') and.push(Sequelize.where(joinedCount, Op.gt, 0));
    if (tab === 'not_joined') and.push(Sequelize.where(joinedCount, 0));
    if (and.length) where[Op.and] = and;

    // `group_id=0` is the UI's "Ungrouped" option — a real filter.
    if (groupId) where.group_id = groupId;
    else if (String(query.group_id) === '0') where.group_id = null;

    // The design's tabs (2026-11-04): Bride Side / Groom Side / VIP / Hidden.
    const side = String(query.side || '').toLowerCase();
    if (['groom', 'bride'].includes(side)) where.side = side;
    if (flag(query.vip)) where.is_vip = true;
    const visibility = String(query.visibility || '').toLowerCase();
    if (visibility === 'hidden') where.is_visible = false;
    if (visibility === 'visible') where.is_visible = true;

    if (search) {
        where[Op.or] = [
            { name: { [Op.like]: `%${search}%` } },
            { email: { [Op.like]: `%${search}%` } },
            { mobile: { [Op.like]: `%${search}%` } },
            { company: { [Op.like]: `%${search}%` } },
            { relationship: { [Op.like]: `%${search}%` } },
        ];
    }

    const { rows, count } = await Guest.findAndCountAll({
        where,
        attributes: { include: [[joinedCount, 'events_joined'], [guestStatus, 'status']] },
        include: GUEST_INCLUDE,
        order: SORTS[String(query.sort || '')] || SORTS.recent,
        limit,
        offset: (page - 1) * limit,
        distinct: true,
    });

    return {
        rows: rows.map(present),
        pagination: {
            page, limit, totalItems: count,
            totalPages: Math.max(1, Math.ceil(count / limit)),
        },
    };
};

/** The tiles above the list; `event_id` narrows them to one event's guests. */
const getGuestStats = async (clientId, query = {}) => {
    const eventId = Number(query.event_id) || null;
    const [row] = await sequelize.query(
        `SELECT COUNT(*) AS total,
                SUM(x.group_id IS NOT NULL) AS grouped_n,
                SUM(x.source = 'import') AS imported,
                SUM(x.joined_any) AS joined,
                SUM(x.status = 'added') AS s_added,
                SUM(x.status = 'invited') AS s_invited,
                SUM(x.status = 'pending') AS s_pending,
                SUM(x.status = 'confirmed') AS s_confirmed,
                SUM(x.status = 'declined') AS s_declined,
                SUM(x.side = 'bride') AS bride,
                SUM(x.side = 'groom') AS groom,
                SUM(x.is_vip = 1) AS vip,
                SUM(x.is_visible = 0) AS hidden
           FROM (SELECT c.group_id, c.source, c.side, c.is_vip, c.is_visible,
                        EXISTS (SELECT 1 FROM event_participants g
                                 WHERE g.guest_id = c.id AND g.deleted_at IS NULL) AS joined_any,
                        ${statusSql('c')} AS status
                   FROM guests c
                  WHERE c.website_client_id = :clientId AND c.deleted_at IS NULL
                        ${eventId ? 'AND c.event_id = :eventId' : ''}) x`,
        { replacements: { clientId, eventId }, type: Sequelize.QueryTypes.SELECT },
    );
    const statuses = Object.fromEntries(GUEST_STATUSES.map((k) => [k, Number(row?.[`s_${k}`]) || 0]));
    const total = Number(row?.total) || 0;
    const grouped = Number(row?.grouped_n) || 0;
    const joined = Number(row?.joined) || 0;
    const pct = (n) => (total > 0 ? Math.round((n / total) * 1000) / 10 : 0);

    return {
        grouped, grouped_pct: pct(grouped),
        ungrouped: total - grouped, ungrouped_pct: pct(total - grouped),
        imported: Number(row?.imported) || 0,
        joined, joined_pct: pct(joined),
        // Per-event status counts (2026-10-28): added / invited / pending / confirmed / declined.
        statuses,
        // The design's tabs (2026-11-04).
        bride: Number(row?.bride) || 0,
        groom: Number(row?.groom) || 0,
        vip: Number(row?.vip) || 0,
        hidden: Number(row?.hidden) || 0,
        // Older readers: one guest is one row and one person.
        total_guests: total,
        total_rows: total,
    };
};

const getGuestById = async (clientId, guestId) => {
    const guest = await Guest.findOne({
        where: { id: guestId, website_client_id: clientId },
        attributes: { include: [[joinedCount, 'events_joined'], [guestStatus, 'status']] },
        include: GUEST_INCLUDE,
    });
    if (!guest) return null;
    return { ...present(guest), rsvp: await rsvpOf(guest) };
};

/**
 * The guest's answer on their event (View RSVP Response, 2026-11-04): the
 * participant matched the same way the status is — by guest_id, else the last
 * 10 digits of the mobile. null when they have not joined.
 */
const rsvpOf = async (guest) => {
    if (!guest.event_id) return null;
    const key = mobileKey(guest.mobile);
    const p = await EventParticipant.findOne({
        where: {
            event_id: guest.event_id,
            [Op.or]: [
                { guest_id: guest.id },
                ...(key.length >= 7 ? [Sequelize.where(
                    Sequelize.fn('RIGHT', Sequelize.fn('REGEXP_REPLACE', Sequelize.col('mobile'), '[^0-9]', ''), 10), key,
                )] : []),
            ],
        },
        attributes: ['id', 'rsvp_status', 'response_type', 'party_size', 'dietary_preference',
            'special_requirements', 'notes', 'responded_at', 'invite_source', 'created_at'],
        order: [['id', 'DESC']],
    });
    if (!p) return null;
    return {
        participant_id: p.id,
        rsvp_status: p.rsvp_status,
        response_type: p.response_type,
        attending_count: p.party_size,
        meal_preference: p.dietary_preference,
        special_requests: p.special_requirements,
        notes: p.notes,
        responded_at: p.responded_at,
        joined_at: p.created_at,
        source: p.invite_source,
    };
};

// ── Plan limit: Max Guests = guests in the phone book, in total (§569) ────

const guestLimitFor = (holder, transaction) => planLimitFor(holder, 'max_guests_per_event', transaction);

/** Guests on the account. Soft-deleted ones are excluded, so removing frees a place. */
const countHostGuests = (hostId, transaction) =>
    Guest.count({ where: { website_client_id: hostId }, transaction });

/**
 * PER EVENT (Jamal, 2026-12-09: "make that per event count"). Each event is
 * booked with its own plan, so its guest limit is THAT plan's Max Guests and
 * only THAT event's guests count — before, a new empty event showed 7/50
 * because every guest on the account was counted. The event's plan is the one
 * copied from its booking (`events.subscription_plan_id`); an older event
 * without one falls back to the account's plan.
 */
const eventGuestUsage = async (hostId, eventId, transaction) => {
    const { Event: EventModel, SubscriptionPlan } = require('../models');
    const event = await EventModel.findOne({
        where: { id: Number(eventId) || 0, website_client_id: hostId },
        attributes: ['id', 'subscription_plan_id'],
        transaction,
    });
    if (!event) return null;
    let limit;
    const plan = event.subscription_plan_id
        ? await SubscriptionPlan.findByPk(event.subscription_plan_id, { attributes: ['id', 'max_guests_per_event'], transaction })
        : null;
    if (plan) {
        const n = Number(plan.max_guests_per_event);
        limit = Number.isInteger(n) && n > 0 ? n : null;
    } else {
        limit = await guestLimitFor({ website_client_id: hostId }, transaction);
    }
    const used = await Guest.count({ where: { website_client_id: hostId, event_id: event.id }, transaction });
    return { limit, used };
};

/**
 * Refuse when adding `adding` guests would take the account past its plan's
 * guest limit. Pass a transaction to lock the host row: without it two quick
 * saves both read "9 of 10" and both insert.
 */
const assertGuestCapacity = async (hostId, adding = 1, { transaction, message, eventId = null } = {}) => {
    if (transaction) {
        await WebsiteClient.findByPk(hostId, {
            attributes: ['id'], transaction, lock: transaction.LOCK.UPDATE,
        });
    }
    // With an event: that event's plan and that event's guests (see eventGuestUsage).
    const usage = eventId ? await eventGuestUsage(hostId, eventId, transaction) : null;
    const maxGuests = usage ? usage.limit : await guestLimitFor({ website_client_id: hostId }, transaction);
    if (maxGuests === null) return;

    const used = usage ? usage.used : await countHostGuests(hostId, transaction);
    const scope = usage ? 'for this event' : 'in total';
    if (used + adding > maxGuests) {
        const left = Math.max(0, maxGuests - used);
        throw ApiError.badRequest(
            message ?? (left === 0
                ? `Your plan allows ${maxGuests} guest${maxGuests === 1 ? '' : 's'} ${scope} and you have reached that limit. Please upgrade your plan to add more guests.`
                : `Your plan allows ${maxGuests} guests ${scope} and you can add only ${left} more. Please add fewer guests or upgrade your plan.`)
        );
    }
};

/** For the Add Guest gate — the guest twin of `events_used` on event-options. */
const getGuestCapacity = async (clientId, eventId = null) => {
    // Read-only, no transaction — the limit and the count go out together.
    const usage = eventId ? await eventGuestUsage(clientId, eventId) : null;
    const [limit, used] = usage ? [usage.limit, usage.used] : await Promise.all([
        guestLimitFor({ website_client_id: clientId }),
        countHostGuests(clientId),
    ]);
    return {
        limit,
        used,
        full: limit !== null && used >= limit,
        remaining: limit === null ? null : Math.max(0, limit - used),
    };
};

// ── Writes ─────────────────────────────────────────────────────────────────

const createGuest = async (clientId, companyId, body) => {
    const data = {
        ...await normalisePerson(clientId, body, { partial: false, checkMobileCountry: true, emailRequired: true }),
        ...designFields(body),
    };

    const guest = await sequelize.transaction(async (transaction) => {
        // Optional until the client portal sends it too (2026-10-28).
        const eventId = await ownEventId(clientId, body?.event_id, transaction);
        await assertGuestCapacity(clientId, 1, { transaction, eventId });
        const clash = await findByMobile(clientId, data.mobile, { transaction, eventId });
        if (clash) {
            throw ApiError.conflict(eventId
                ? `${clash.name} is already a guest of this event with this mobile number.`
                : `${clash.name} is already in your guest list with this mobile number.`);
        }

        // No group chosen → the default group, which is what "New guests will
        // be added to this group by default" means.
        if (data.group_id === undefined) {
            const fallback = await GuestGroup.findOne({
                where: { website_client_id: clientId, is_default: 1 },
                attributes: ['id'],
                transaction,
            });
            if (fallback) data.group_id = fallback.id;
        }

        return Guest.create({
            ...data,
            event_id: eventId,
            website_client_id: clientId,
            company_id: companyId ?? null,
            source: 'manual',
        }, { transaction });
    });

    // Fire and forget — a failed feed row must never fail a save. No `guestId`:
    // client_notifications.guest_id points at event_participants (participants), and
    // a guest id there would name the wrong row.
    notifications.notify(clientId, {
        type: 'guest_added',
        title: 'New guest added',
        body: `${guest.name} was added to your guest list.`,
        companyId: companyId ?? null,
        link: `/dashboard/guests/${guest.id}`,
    });

    return getGuestById(clientId, guest.id);
};

const updateGuest = async (clientId, guestId, body) => {
    const guest = await Guest.findOne({ where: { id: guestId, website_client_id: clientId } });
    if (!guest) return null;

    const data = {
        ...await normalisePerson(clientId, body, { partial: true, existing: guest.toJSON(), checkMobileCountry: true, emailRequired: true }),
        ...designFields(body),
    };
    // Moving a guest to another of the host's events (2026-10-28).
    if (body?.event_id !== undefined && body.event_id !== null && body.event_id !== '') {
        data.event_id = await ownEventId(clientId, body.event_id);
    }
    const eventId = data.event_id !== undefined ? data.event_id : guest.event_id;
    if (data.mobile || data.event_id !== undefined) {
        const clash = await findByMobile(clientId, data.mobile || guest.mobile, { excludeId: guest.id, eventId });
        if (clash) throw ApiError.conflict(`${clash.name} is already a guest of this event with this mobile number.`);
    }
    await guest.update(data);
    return getGuestById(clientId, guestId);
};

/**
 * Store a guest's photo and hand back its URL — the form saves the URL with the
 * guest (`photo`), as the agenda and gallery-cover uploads do.
 */
const uploadGuestPhoto = async (clientId, companyId, file) => {
    if (!file || !file.buffer) throw ApiError.badRequest('Please choose an image to upload.');
    const stored = await mediaService.upload(file, { folder: `guests/${clientId}` }, companyId || 1);
    if (!stored || !stored.url) throw ApiError.badRequest('That image could not be stored.');
    return { url: stored.url };
};

/**
 * Remove a guest from the phone book. Their participations stay — somebody
 * who attended an event still attended it — and keep pointing at the
 * (soft-deleted) guest.
 */
const deleteGuest = async (clientId, guestId) => {
    const guest = await Guest.findOne({ where: { id: guestId, website_client_id: clientId } });
    if (!guest) return false;
    await guest.destroy();
    return true;
};

/**
 * Every "Send Invitation" outside the Invitations flow (Share Event popup,
 * Guests → Send Invitation, RSVPs → Send Invitation) also lands in the
 * Invitation page's Track list (Jamal, 2026-11-18: "I sent an invitation and
 * can't see the guest in the track list"). One `invitation_sends` row per guest
 * per channel, status `recorded` — nothing is delivered yet, same as the flow.
 * Only WhatsApp / Email are listed there; In-App alone records nothing.
 */
const recordInvitationSends = async (clientId, ids, value, now) => {
    const asked = value && typeof value === 'object' && Array.isArray(value.channels) ? value.channels : null;
    const channels = asked ? [...new Set(asked.filter((c) => c === 'whatsapp' || c === 'email'))] : ['whatsapp'];
    if (!channels.length) return;
    const guests = await Guest.findAll({
        where: { website_client_id: clientId, id: { [Op.in]: ids }, event_id: { [Op.ne]: null } },
        attributes: ['id', 'event_id'],
    });
    if (!guests.length) return;
    const message = String((value && value.message) || '').trim().slice(0, 1000) || 'Invitation shared.';
    const batchKey = crypto.randomBytes(12).toString('hex');
    await InvitationSend.bulkCreate(guests.flatMap((g) => channels.map((channel) => ({
        website_client_id: clientId,
        event_id: g.event_id,
        guest_id: g.id,
        batch_key: batchKey,
        channel,
        subject: null,
        message,
        status: 'recorded',
        sent_at: now,
    }))));
};

/**
 * The list screen's checkbox column. One statement per action, not a loop —
 * a 200-row selection would otherwise be 200 round trips.
 */
const bulkUpdate = async (clientId, guestIds, action, value) => {
    const ids = [...new Set((Array.isArray(guestIds) ? guestIds : []).map(Number).filter(Boolean))];
    if (ids.length === 0) throw ApiError.badRequest('No guests selected.');
    if (ids.length > 500) throw ApiError.badRequest('Select 500 guests or fewer at a time.');

    const scope = { website_client_id: clientId, id: { [Op.in]: ids } };

    if (action === 'delete') {
        const affected = await Guest.destroy({ where: scope });
        return { action, affected };
    }

    if (action === 'group') {
        const groupId = value === null || value === '' ? null : Number(value);
        if (groupId) {
            const group = await GuestGroup.findOne({
                where: { id: groupId, website_client_id: clientId }, attributes: ['id'],
            });
            if (!group) throw ApiError.badRequest('That guest group is not on your account.');
        }
        const [affected] = await Guest.update({ group_id: groupId }, { where: scope });
        return { action, affected };
    }

    // "Send Invitation" (2026-10-28): stamps invited_at, so the guest shows
    // Invited, then Pending after 24 hours without joining. Sending again
    // restarts the 24 hours. Only guests on an event can be invited.
    if (action === 'invite') {
        // Send Invitation panel (2026-11-04): `value` = { channels, message } — kept on the guest.
        const extra = value && typeof value === 'object'
            ? designFields({ invite_channels: value.channels, invite_message: value.message })
            : {};
        const now = new Date();
        const [affected] = await Guest.update(
            { invited_at: now, ...extra },
            { where: { ...scope, event_id: { [Op.ne]: null } } },
        );
        await recordInvitationSends(clientId, ids, value, now);
        return { action, affected };
    }

    if (action === 'status') {
        // RSVP status belongs to a participant of one event, not to a guest.
        throw ApiError.badRequest('RSVP status is set per event — change it on the RSVP screen.');
    }

    throw ApiError.badRequest('Unknown bulk action.');
};

/**
 * The Add/Edit form's dropdowns (Relationship, Food Preference, gender).
 *
 * Client-scoped on purpose — the admin option routes answer 401 for a website
 * client. The event is optional: a guest has none, so without one the
 * category-less default lists apply.
 */
const getGuestFormOptions = async (clientId, rawEventId) => {
    const eventId = Number(rawEventId) || null;
    const event = eventId
        ? await Event.findOne({
            where: { id: eventId, website_client_id: clientId },
            attributes: ['id', 'event_category_id'],
        })
        : null;
    if (eventId && !event) throw ApiError.notFound('Event not found.');
    const categoryId = event?.event_category_id ?? null;

    const [relationships, foods] = await Promise.all([
        relationshipOptions.listForCategory(categoryId, 1),
        foodOptions.listForCategory(categoryId, 1),
    ]);

    return {
        relationship_options: relationships.map((r) => ({ id: r.id, name: r.name })),
        food_preference_options: foods.map((r) => ({ id: r.id, name: r.name })),
        genders: ['male', 'female', 'other'],
    };
};

/**
 * The guest with this mobile, for linking a participant (§581): the guest of
 * THAT event first (2026-10-28), then any guest of the host with the number.
 */
const guestForMobile = async (hostId, mobile, transaction, eventId = null) => {
    if (eventId) {
        const own = await findByMobile(hostId, mobile, { transaction, eventId });
        if (own) return own;
    }
    return findByMobile(hostId, mobile, { transaction });
};

/**
 * The guest of THIS event with this mobile — created when there is none
 * (Jamal, 2026-11-03): someone who joins by the event QR, or a participant the
 * organizer adds, is also put in the Guests module, under the name they gave.
 * An existing guest is reused as it is (never renamed — the host's name stays).
 *
 * Max Guests applies: when the plan's guest limit is full this THROWS, so the
 * join / Add Participant is refused (Jamal's choice). Run it inside the
 * caller's transaction so the participant is not saved without its guest.
 */
const ensureEventGuest = async (hostId, eventId, person, { transaction, companyId = null, message, source = 'manual' } = {}) => {
    const found = await findByMobile(hostId, person.mobile, { transaction, eventId });
    if (found) return found;

    await assertGuestCapacity(hostId, 1, { transaction, message, eventId });

    const group = await GuestGroup.findOne({
        where: { website_client_id: hostId, is_default: 1 },
        attributes: ['id'],
        transaction,
    });
    const digits = String(person.mobile || '').replace(/\D/g, '');
    const name = String(person.name || '').trim() || digits;
    return Guest.create({
        website_client_id: hostId,
        company_id: companyId,
        event_id: eventId,
        group_id: group?.id ?? null,
        name: name.slice(0, 200),
        first_name: String(person.first_name || name).slice(0, 100),
        last_name: person.last_name ? String(person.last_name).slice(0, 100) : null,
        title: person.title ? String(person.title).slice(0, 30) : null,
        gender: ['male', 'female', 'other'].includes(person.gender) ? person.gender : null,
        email: person.email ? String(person.email).trim().toLowerCase().slice(0, 255) : null,
        dial_code: person.dial_code || '+91',
        mobile: digits.length > 10 ? digits.slice(-10) : digits,
        relationship: person.relationship ? String(person.relationship).slice(0, 60) : null,
        relationship_option_id: person.relationship_option_id || null,
        photo: person.photo ? String(person.photo).slice(0, 500) : null,
        // 'qr' = they registered themselves by scanning the event QR (2026-12-16).
        source: ['manual', 'import', 'qr'].includes(source) ? source : 'manual',
    }, { transaction });
};

/** This event's guest with this mobile (last 10 digits), or null. */
const eventGuestFor = (hostId, mobile, eventId) => findByMobile(hostId, mobile, { eventId });

/**
 * The guest of one event invited at this email address, for somebody who PROVED the address.
 * Null unless exactly one guest has it and nobody on the event is that guest already.
 */
const eventGuestForEmail = async (hostId, email, eventId) => {
    const wanted = String(email || '').trim().toLowerCase();
    if (!wanted) return null;
    const rows = (await Guest.findAll({
        where: { website_client_id: hostId, event_id: eventId, email: wanted },
        attributes: ['id', 'name', 'email', 'mobile'],
        limit: 5,
    })).filter((g) => String(g.email).trim().toLowerCase() === wanted); // the collation says é = e
    if (rows.length !== 1) return null;
    const [guest] = rows;
    const key = mobileKey(guest.mobile);
    const taken = await EventParticipant.count({
        where: { event_id: eventId, [Op.or]: [{ guest_id: guest.id }, ...(key ? [{ mobile: key }] : [])] },
    });
    return taken ? null : guest;
};

module.exports = {
    WRITABLE_FIELDS,
    designFields,
    ensureEventGuest,
    eventGuestFor,
    eventGuestForEmail,
    GUEST_STATUSES,
    getGuestFormOptions,
    listGuests,
    getGuestStats,
    getGuestById,
    createGuest,
    updateGuest,
    deleteGuest,
    uploadGuestPhoto,
    bulkUpdate,
    present,
    composeName,
    assertGuestCapacity,
    guestLimitFor,
    getGuestCapacity,
    eventGuestUsage,
    guestForMobile,
};
