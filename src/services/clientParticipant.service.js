const {
    Sequelize,
    sequelize,
    Event,
    EventParticipant,
    Guest,
    WebsiteClient,
} = require('../models');
const { Op } = Sequelize;
const ApiError = require('../utils/apiError');
const notifications = require('./clientNotification.service');
const notificationTrigger = require('./notificationTrigger.service');
const { shownMobile, isUnverified, withoutUnverifiedMobile } = require('../utils/participantMobile');
const guests = require('./clientGuest.service');
const {
    RSVP_STATUSES,
    normalisePerson,
    normaliseAttendance,
    planLimitFor,
} = require('./guestFields');

/**
 * PARTICIPANTS — the people attending ONE event (`event_participants`, §581).
 *
 * Mostly created by scanning the event's QR (guestRegistration.join); the host
 * can also add one by hand. A participant may be one of the host's phone-book
 * guests (`guest_id` set) or a stranger who scanned the invitation — both
 * are participants.
 *
 * Same person fields as a guest (guestFields.normalisePerson) plus the
 * answers about this event (normaliseAttendance): RSVP, party size, table.
 *
 * HOST-only: every read is scoped by `website_client_id`, which on a
 * participant row is the HOST (denormalised from the event). Another
 * participant reads the directory instead
 * (guestRegistration.participantsDirectory), which carries no contact details.
 */

const INCLUDE = [
    {
        model: Event, as: 'event',
        attributes: ['id', 'name', 'start_date', 'start_time', 'theme_id'],
        required: false,
    },
    {
        model: Guest, as: 'guest',
        // + the guest's side / VIP / invitation for the Linked Guest + Invite Status columns (2026-11-04).
        attributes: ['id', 'name', 'side', 'is_vip', 'vip_label', 'invited_at', 'invite_channels'],
        required: false,
    },
];

/**
 * ── ACCESS (Participants web design, 2026-11-04) ───────────────────────────
 * blocked (is_blocked) > active (joined through the app) > pending (added by
 * the host, not joined yet). Hidden (is_hidden) rows leave the main list for
 * the Hidden tab. Block / Hide come in on the normal update (accessFields).
 */
const accessOf = (p) => (p.is_blocked ? 'blocked' : p.participant_client_id ? 'active' : 'pending');
const ACCESS_WHERE = {
    active: { participant_client_id: { [Op.ne]: null }, is_blocked: false, is_hidden: false },
    pending: { participant_client_id: null, is_blocked: false, is_hidden: false },
    blocked: { is_blocked: true, is_hidden: false },
    hidden: { is_hidden: true },
};
const PARTICIPANT_SORTS = {
    joined_desc: [['created_at', 'DESC'], ['id', 'DESC']],
    joined_asc: [['created_at', 'ASC'], ['id', 'ASC']],
    name_asc: [['name', 'ASC'], ['id', 'ASC']],
    name_desc: [['name', 'DESC'], ['id', 'DESC']],
};

const accessFields = (body = {}) => {
    const has = (f) => Object.prototype.hasOwnProperty.call(body, f);
    const on = (v) => v === true || v === 1 || v === '1' || v === 'true';
    const str = (v, max) => { const t = typeof v === 'string' ? v.trim() : ''; return t ? t.slice(0, max) : null; };
    const data = {};
    if (has('is_blocked')) {
        data.is_blocked = on(body.is_blocked);
        if (data.is_blocked && !str(body.block_reason, 60)) throw ApiError.badRequest('Please choose a block reason.');
        data.block_reason = data.is_blocked ? str(body.block_reason, 60) : null;
        data.block_note = data.is_blocked ? str(body.block_note, 500) : null;
        data.blocked_at = data.is_blocked ? new Date() : null;
    }
    if (has('is_hidden')) {
        data.is_hidden = on(body.is_hidden);
        if (data.is_hidden && has('hide_reason') && !str(body.hide_reason, 60)) throw ApiError.badRequest('Please choose a hide reason.');
        data.hide_reason = data.is_hidden ? str(body.hide_reason, 60) : null;
        data.hide_note = data.is_hidden ? str(body.hide_note, 500) : null;
    }
    return data;
};

const present = (guest) => {
    const plain = guest.toJSON ? guest.toJSON() : guest;
    const side = plain.rsvp_side ?? plain.side ?? null;
    return {
        ...plain,
        full_name: plain.name,
        mobile: shownMobile(plain),
        mobile_unverified: isUnverified(plain),
        is_imported: plain.invite_source === 'import',
        // Joined through the app (scanned + verified) vs added by the host.
        // A boolean, never the id — the id names another person's account.
        has_joined: Boolean(plain.participant_client_id),
        access: accessOf(plain),
        // 'direct' = joined by scanning the event QR with no guest row behind
        // them — nobody invited them (Jamal, 2026-12-17: "Direct Join").
        // Otherwise: invitation sent (to them or their guest row) or they joined.
        invite_status: plain.participant_client_id && !plain.guest_id && plain.invite_source === 'qr'
            ? 'direct'
            : plain.participant_client_id || plain.invited_at || plain.guest?.invited_at ? 'invited' : 'pending',
        participant_client_id: undefined,
        side,
        rsvp_side: side,
    };
};

// ── Participant limit = the plan's Max RSVP per event (§578) ─────────────────

const countParticipants = (eventId, transaction) =>
    EventParticipant.count({ where: { event_id: eventId }, transaction });

const participantLimitFor = async (eventId, transaction) => {
    const event = await Event.findByPk(eventId, {
        attributes: ['id', 'website_client_id', 'subscription_plan_id'],
        transaction,
        lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
    if (!event) return null;
    return planLimitFor(event, 'max_rsvp_per_event', transaction);
};

/** { limit, used, full } for one event — for the QR screens to warn early. */
const getParticipantStatus = async (eventId) => {
    // Read-only, no transaction — the limit and the count go out together.
    const [limit, used] = await Promise.all([participantLimitFor(eventId), countParticipants(eventId)]);
    return { limit, used, full: limit !== null && used >= limit };
};

/**
 * Checked at the DOOR — when somebody would become a participant — never when
 * they answer (§578). Counts participant rows; removing one frees the place.
 * Pass a transaction to lock the event row so two joins cannot both take the
 * last place.
 */
const assertParticipantCapacity = async (eventId, adding = 1, { transaction, message } = {}) => {
    if (!eventId || adding <= 0) return;
    const max = await participantLimitFor(eventId, transaction);
    if (max === null) return;

    const used = await countParticipants(eventId, transaction);
    if (used + adding > max) {
        const left = Math.max(0, max - used);
        throw ApiError.badRequest(
            message ?? (left === 0
                ? `This event has reached its limit of ${max} participant${max === 1 ? '' : 's'}. Please upgrade your plan to allow more.`
                : `This event can take only ${left} more participant${left === 1 ? '' : 's'} (limit ${max}). Please add fewer or upgrade your plan.`)
        );
    }
};

// ── Reads ──────────────────────────────────────────────────────────────────

/** The host's own event, or a clear refusal. */
const ownEvent = async (clientId, eventId, transaction) => {
    const id = Number(eventId);
    if (!id) throw ApiError.badRequest('Please select an event.');
    const event = await Event.findOne({
        where: { id, website_client_id: clientId },
        attributes: ['id', 'website_client_id', 'company_id', 'subscription_plan_id'],
        transaction,
    });
    if (!event) throw ApiError.badRequest('That event is not on your account.');
    return event;
};

/** `status` tabs are the stored RSVP statuses; `joined` = came in through the app. */
const listParticipants = async (clientId, query = {}) => {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 20));
    const tab = String(query.status || 'all').toLowerCase();
    const search = String(query.search || '').trim();

    // Only rows ON an event — the same rule as the RSVP list (clientRsvp.buildWhere).
    // A row with no event is a leftover phone-book contact (§572/§581); without
    // this the two screens counted different people for the same host (§593).
    const where = { website_client_id: clientId, event_id: { [Op.ne]: null } };
    if (query.event_id) where.event_id = Number(query.event_id);
    if (tab === 'joined') where.participant_client_id = { [Op.ne]: null };
    else if (tab === 'not_responded') where.rsvp_status = { [Op.in]: ['not_responded', 'invited'] };
    else if (RSVP_STATUSES.includes(tab)) where.rsvp_status = tab;

    // Groom / Bride side and the relation — how a participant is placed.
    if (query.side === 'groom' || query.side === 'bride') where.rsvp_side = query.side;
    // Access tabs (2026-11-04); with none asked, the main list leaves hidden rows out.
    const access = String(query.access || '').toLowerCase();
    if (ACCESS_WHERE[access]) Object.assign(where, ACCESS_WHERE[access]);
    else if (query.access !== undefined) where.is_hidden = false;
    if (query.relationship && query.relationship !== 'all') where.relationship = String(query.relationship).trim();

    if (search) {
        where[Op.or] = [
            { name: { [Op.like]: `%${search}%` } },
            { email: { [Op.like]: `%${search}%` } },
            { mobile: { [Op.like]: `%${search}%` } },
            { unverified_mobile: { [Op.like]: `%${search}%` } },
            { relationship: { [Op.like]: `%${search}%` } },
        ];
    }

    const { rows, count } = await EventParticipant.findAndCountAll({
        where,
        include: INCLUDE,
        order: PARTICIPANT_SORTS[String(query.sort || '')] || PARTICIPANT_SORTS.joined_desc,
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

/**
 * The RSVP tiles for the host's participants — one event (`event_id`) or all.
 * Rows by status, plus heads (party size): a family of four is one row and
 * four people at the venue.
 */
const getParticipantStats = async (clientId, query = {}) => {
    // Same rule as the list above and the RSVP tiles: event rows only (§593).
    const where = { website_client_id: clientId, event_id: { [Op.ne]: null } };
    const eventId = Number(query.event_id) || null;
    if (eventId) where.event_id = eventId;

    const rows = await EventParticipant.findAll({
        where, attributes: ['rsvp_status', 'party_size', 'invite_source', 'participant_client_id', 'is_blocked', 'is_hidden'],
    });

    const counts = { accepted: 0, pending: 0, declined: 0, not_responded: 0, invited: 0 };
    // Access tiles / tabs (2026-11-04): hidden rows count only as Hidden.
    const access = { all: 0, active: 0, pending: 0, blocked: 0, hidden: 0 };
    let heads = 0;
    let imported = 0;
    for (const r of rows) {
        if (r.is_hidden) access.hidden += 1;
        else { access.all += 1; access[accessOf(r)] += 1; }
        counts[r.rsvp_status] = (counts[r.rsvp_status] || 0) + 1;
        heads += Number(r.party_size) || 1;
        if (r.invite_source === 'import') imported += 1;
    }
    const total = rows.length;
    const pct = (n) => (total > 0 ? Math.round((n / total) * 1000) / 10 : 0);
    // The tabs group invited with not-responded, so the tile agrees with them.
    const awaiting = counts.not_responded + counts.invited;

    return {
        total_guests: heads,
        total_rows: total,
        accepted: counts.accepted, accepted_pct: pct(counts.accepted),
        pending: counts.pending, pending_pct: pct(counts.pending),
        declined: counts.declined, declined_pct: pct(counts.declined),
        not_responded: awaiting, not_responded_pct: pct(awaiting),
        imported,
        access,
    };
};

/** getParticipantStatus for one of the CALLER's own events. */
const getParticipantCapacity = async (clientId, eventId) => {
    const event = await ownEvent(clientId, eventId);
    // `event` already carries the plan fields participantLimitFor would re-read,
    // so its limit is asked of planLimitFor directly, beside the count.
    const [limit, used] = await Promise.all([
        planLimitFor(event, 'max_rsvp_per_event'),
        countParticipants(event.id),
    ]);
    return { limit, used, full: limit !== null && used >= limit };
};

const getParticipantById = async (clientId, id) => {
    const guest = await EventParticipant.findOne({
        where: { id: Number(id) || 0, website_client_id: clientId },
        include: INCLUDE,
    });
    return guest ? present(guest) : null;
};

// ── Writes ─────────────────────────────────────────────────────────────────

/** Same person on this event already? (last 10 digits of the mobile) */
const clashOnEvent = (eventId, mobile, { excludeId = null, transaction } = {}) => {
    const key = String(mobile || '').replace(/\D/g, '').slice(-10);
    if (!key) return null;
    return EventParticipant.findOne({
        where: {
            event_id: eventId,
            ...(excludeId ? { id: { [Op.ne]: excludeId } } : {}),
            [Op.and]: Sequelize.where(
                Sequelize.fn('RIGHT', Sequelize.fn('REGEXP_REPLACE', Sequelize.col('mobile'), '[^0-9]', ''), 10),
                key,
            ),
        },
        attributes: ['id', 'name'],
        transaction,
    });
};

/**
 * The host adds a participant by hand (the app's Add Participant). Limited by
 * Max RSVP per event, linked to the phone-book guest with the same mobile.
 */
const createParticipant = async (clientId, companyId, body = {}) => {
    const person = await normalisePerson(clientId, body, { partial: false, withGroup: false, checkMobileCountry: true });
    // A participant the organizer adds signs straight in and is never shown
    // the RSVP form, so they are saved as ATTENDING unless the request says
    // otherwise (Jamal, 2026-10-22). The app no longer asks the status.
    const given = (f) => body[f] !== undefined && body[f] !== null && body[f] !== '';
    const attendance = normaliseAttendance(
        given('response_type') || given('rsvp_status')
            ? body
            : { ...body, response_type: 'yes', rsvp_status: 'accepted' },
    );

    const guest = await sequelize.transaction(async (transaction) => {
        const event = await ownEvent(clientId, body.event_id, transaction);
        await assertParticipantCapacity(event.id, 1, { transaction });

        const clash = await clashOnEvent(event.id, person.mobile, { transaction });
        if (clash) throw ApiError.conflict(`${clash.name} is already a participant of this event.`);

        // Also a guest of this event (Jamal, 2026-11-03): the guest with this
        // mobile, or a new one under this name. Max Guests full → refused.
        const guest = await guests.ensureEventGuest(clientId, event.id, person, {
            transaction,
            companyId: companyId ?? event.company_id ?? null,
            message: 'Your plan\'s guest limit is reached, so this participant cannot be added. Please upgrade your plan.',
        });
        if (!person.title && guest?.title) person.title = guest.title;

        const digits = String(person.mobile || '').replace(/\D/g, '');
        const candidates = [...new Set([digits, digits.slice(-10)])].filter((d) => d.length >= 7);
        const existingClient = candidates.length > 0 ? await WebsiteClient.findOne({
            where: { mobile: { [Op.in]: candidates } },
            attributes: ['id', 'name', 'avatar_url'],
            transaction,
        }) : null;

        if (existingClient && !existingClient.avatar_url && person.photo) {
            await existingClient.update({ avatar_url: person.photo }, { transaction });
        }

        return EventParticipant.create({
            invite_source: 'manual',
            ...person,
            ...attendance,
            event_id: event.id,
            website_client_id: clientId,
            company_id: companyId ?? event.company_id ?? null,
            guest_id: guest?.id ?? null,
            participant_client_id: existingClient?.id ?? null,
        }, { transaction });
    });

    // Fire and forget — a failed feed row must never fail a save.
    notifications.notify(clientId, {
        type: 'guest_added',
        title: 'New participant added',
        body: `${guest.name} was added to your event.`,
        eventId: guest.event_id,
        guestId: guest.id,
        companyId: companyId ?? null,
        link: `/dashboard/rsvps/${guest.id}`,
    });
    notificationTrigger.triggerWelcomeInvitation({
        eventId: guest.event_id,
        guest,
        companyId: companyId ?? null,
    }).catch((err) => {
        console.error('[createParticipant] Welcome invitation trigger error:', err.message);
    });

    return getParticipantById(clientId, guest.id);
};

const updateParticipant = async (clientId, id, input = {}) => {
    const guest = await EventParticipant.findOne({ where: { id: Number(id) || 0, website_client_id: clientId } });
    if (!guest) return null;
    const body = withoutUnverifiedMobile(guest, input);

    const person = await normalisePerson(clientId, body, { partial: true, existing: guest.toJSON(), withGroup: false, checkMobileCountry: true });
    const attendance = normaliseAttendance(body, { existing: guest.toJSON() });
    const data = { ...person, ...attendance, ...accessFields(body) };

    const moving = body.event_id !== undefined && Number(body.event_id) !== Number(guest.event_id);
    const before = guest.response_type;

    await sequelize.transaction(async (transaction) => {
        let eventId = guest.event_id;
        if (moving) {
            const event = await ownEvent(clientId, body.event_id, transaction);
            await assertParticipantCapacity(event.id, 1, { transaction });
            eventId = event.id;
            data.event_id = event.id;
        }
        if (data.mobile || moving) {
            const clash = await clashOnEvent(eventId, data.mobile ?? guest.mobile, { excludeId: guest.id, transaction });
            if (clash) throw ApiError.conflict(`${clash.name} is already a participant of this event.`);
        }
        if (data.mobile) {
            const guest = await guests.guestForMobile(clientId, data.mobile, transaction, eventId);
            data.guest_id = guest?.id ?? null;

            const digits = String(data.mobile).replace(/\D/g, '');
            const candidates = [...new Set([digits, digits.slice(-10)])].filter((d) => d.length >= 7);
            const clientMatch = candidates.length > 0 ? await WebsiteClient.findOne({
                where: { mobile: { [Op.in]: candidates } },
                attributes: ['id', 'avatar_url'],
                transaction,
            }) : null;
            if (clientMatch) {
                data.participant_client_id = clientMatch.id;
                if (!clientMatch.avatar_url && (data.photo || guest?.photo)) {
                    await clientMatch.update({ avatar_url: data.photo || guest?.photo }, { transaction });
                }
            }
        }
        await guest.update(data, { transaction });
    });

    // The RSVP notification fires on the TRANSITION, not on every save — editing
    // a table number for somebody who already accepted must not write another.
    const after = guest.response_type;
    if (after !== before && ['yes', 'no', 'maybe'].includes(after)) {
        const verb = after === 'yes' ? 'accepted' : after === 'no' ? 'declined' : 'tentatively replied to';
        notifications.notify(clientId, {
            type: after === 'yes' ? 'rsvp_accepted' : after === 'no' ? 'rsvp_declined' : 'rsvp_maybe',
            title: 'New RSVP received',
            body: `${guest.name} ${verb} your invitation.`,
            eventId: guest.event_id,
            guestId: guest.id,
            companyId: guest.company_id ?? null,
            link: `/dashboard/rsvps/${guest.id}`,
            meta: { response: after, email: guest.email, mobile: guest.mobile },
        });
    }

    return getParticipantById(clientId, id);
};

/** Removing a participant frees their place against Max RSVP (§578). */
const deleteParticipant = async (clientId, id) => {
    const guest = await EventParticipant.findOne({ where: { id: Number(id) || 0, website_client_id: clientId } });
    if (!guest) return false;
    await guest.destroy();
    return true;
};

module.exports = {
    present,
    listParticipants,
    getParticipantStats,
    getParticipantById,
    createParticipant,
    updateParticipant,
    deleteParticipant,
    countParticipants,
    getParticipantStatus,
    getParticipantCapacity,
    assertParticipantCapacity,
};
