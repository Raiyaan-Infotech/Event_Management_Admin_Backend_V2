/**
 * Reports about participants (2026-12-29). In the mobile app a participant reports another one of
 * the same event. The reported person is never told, and nothing happens to them by itself.
 *
 * Who handles them (Jamal, 2026-12-30): the organizer in the portal for their own event, and staff
 * in admin -> Participant Reports for every event. Both see one status and one block, and the block
 * is the organizer's own "Block Participant": this event only, never the account.
 * - The organizer is not told who reported; reporting has to be safe.
 * - A report about the organizer or the event's contact person is for staff only.
 */
const { sequelize, Sequelize, ParticipantReport, Event, EventParticipant, WebsiteClient, User } = require('../models');
const ApiError = require('../utils/apiError');
const { participantWhereForClient } = require('./guestRegistration.service');
const { APP_COMPANY_ID } = require('./appBanner.service');
const { portalTimeZone } = require('./contactMessage.service');
const participants = require('./clientParticipant.service');
const { fullNumber } = require('../utils/phone');

const { Op } = Sequelize;
const REASONS = {
    fake_profile: 'Fake profile',
    inappropriate: 'Inappropriate photo or name',
    harassment: 'Harassment',
    spam: 'Spam',
    other: 'Other',
};
const STATUSES = ['open', 'closed'];
const NOTE_MAX = 500;
const PAGE_MAX = 100;
/** Goes in front of the reason when staff block somebody (block_reason holds 60 characters). */
const TEAM_BLOCK = 'EventInvit team: ';

const whole = (raw) => (/^[1-9]\d{0,9}$/.test(String(raw)) ? Number(raw) : null);

/**
 * @param reporter the signed-in person (never from the request body)
 * @param host     true when the caller already acts as the event's host (its contact person)
 */
const report = async ({ reporter, host = false }, rawEventId, rawParticipantId, body = {}) => {
    if (!reporter?.id) throw ApiError.forbidden('Please sign in with your own account to send a report.');
    if (typeof body.reason !== 'string' || !Object.hasOwn(REASONS, body.reason)) throw ApiError.validationError('Please choose a reason.');
    if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') throw ApiError.validationError('The note must be text.');
    // Control characters out, line breaks stay.
    const note = (body.note || '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').trim();
    if (note.length > NOTE_MAX) throw ApiError.validationError(`The note can have at most ${NOTE_MAX} characters.`);

    const eventId = whole(rawEventId);
    const participantId = whole(rawParticipantId);
    // One answer for "no such event", "not your event" and "nobody there": it must not tell them apart.
    const missing = () => ApiError.notFound('This person was not found in this event.');
    if (!eventId || !participantId) throw missing();
    const [event, membership, person] = await Promise.all([
        Event.findByPk(eventId, { attributes: ['id', 'website_client_id'] }),
        EventParticipant.findOne({ where: await participantWhereForClient(reporter.id, eventId, reporter), attributes: ['id'] }),
        EventParticipant.findOne({
            where: { id: participantId, event_id: eventId, participant_client_id: { [Op.ne]: null } },
            attributes: ['id', 'name', 'participant_client_id'],
        }),
    ]);
    const member = host || membership || Number(event?.website_client_id) === Number(reporter.id);
    if (!event || !member || !person) throw missing();
    if (Number(person.participant_client_id) === Number(reporter.id)) throw ApiError.badRequest('You cannot report yourself.');

    /*
      One statement on the unique key, so two taps or two servers cannot make two rows. Reporting
      again counts up, opens a closed report again and keeps the earlier note when none is given.
    */
    await sequelize.query(
        `INSERT INTO participant_reports
            (company_id, event_id, reporter_client_id, reporter_name, reported_client_id, reported_name, reason, note, last_reported_at, created_at, updated_at)
         VALUES (:company, :eventId, :reporterId, :reporterName, :reportedId, :reportedName, :reason, :note, :now, :now, :now)
         ON DUPLICATE KEY UPDATE reason = VALUES(reason), note = COALESCE(VALUES(note), note),
            reporter_name = VALUES(reporter_name), reported_name = VALUES(reported_name),
            times_reported = times_reported + 1, last_reported_at = VALUES(last_reported_at),
            status = 'open', closed_at = NULL, closed_by = NULL, updated_at = VALUES(updated_at)`,
        {
            replacements: {
                company: APP_COMPANY_ID,
                eventId,
                reporterId: reporter.id,
                reporterName: (reporter.name || '').trim().slice(0, 150) || 'App participant',
                reportedId: person.participant_client_id,
                reportedName: (person.name || '').trim().slice(0, 150) || 'Participant',
                reason: body.reason,
                note: note || null,
                // UTC as text: a raw query writes a Date in the computer's own time zone.
                now: new Date().toISOString().slice(0, 19).replace('T', ' '),
            },
        },
    );
};

const options = async (companyId) => ({
    timezone: await portalTimeZone(companyId),
    reasons: Object.entries(REASONS).map(([value, label]) => ({ value, label })),
});

/** The accounts that run an event: its owner, and whoever holds the contact person's number or email. */
const isTeam = (event, account) => {
    if (!event || !account) return false;
    if (Number(event.website_client_id) === Number(account.id)) return true;
    // Typed without a country code it could be either: hiding one report too many is the safe side.
    const phones = [fullNumber(null, event.contact_phone), fullNumber(account.dial_code, event.contact_phone)].filter(Boolean);
    const email = (event.contact_email || '').trim().toLowerCase();
    return Boolean([account.mobile_proved, fullNumber(account.dial_code, account.mobile)].some((n) => n && phones.includes(n))
        || (email && email === (account.email || '').trim().toLowerCase()));
};
const EVENT_ATTRS = ['id', 'name', 'website_client_id', 'contact_phone', 'contact_email', 'deleted_at'];
const ACCOUNT_ATTRS = ['id', 'name', 'avatar_url', 'email', 'dial_code', 'mobile', 'mobile_proved'];

/**
 * Where the reported person stands in the event now:
 * in_event (can be blocked) | left (removed, or the event was deleted) | team (runs the event).
 */
const placeOf = (row, { events, clients, people }) => {
    const event = events.get(row.event_id);
    const p = event && !event.deleted_at ? people.get(`${row.event_id}:${row.reported_client_id}`) : null;
    const team = isTeam(event, clients.get(row.reported_client_id));
    return {
        state: team ? 'team' : p ? 'in_event' : 'left',
        id: p?.id ?? null,
        is_blocked: Boolean(p?.is_blocked),
        block_reason: p?.block_reason ?? null,
        block_note: p?.block_note ?? null,
        blocked_at: p?.blocked_at ?? null,
    };
};

/** Closed with nobody of the staff on it = the organizer did it. */
const ORGANIZER = 'the event organizer';

const present = (row, { events, clients, staff, people }) => ({
    id: row.id,
    code: `PR-${String(row.id).padStart(4, '0')}`,
    status: row.status,
    reason: row.reason,
    reason_label: REASONS[row.reason] || row.reason,
    note: row.note,
    times_reported: row.times_reported,
    created_at: row.created_at,
    last_reported_at: row.last_reported_at,
    closed_at: row.closed_at,
    closed_by: row.closed_by ? staff.get(row.closed_by) || null : row.closed_at ? ORGANIZER : null,
    event: { id: row.event_id, name: events.get(row.event_id)?.name || null },
    participant: placeOf(row, { events, clients, people }),
    reporter: { id: row.reporter_client_id, name: row.reporter_name },
    // The name when reported, and what the account shows today: a reported name may be changed since.
    reported: {
        id: row.reported_client_id,
        name: row.reported_name,
        name_now: clients.get(row.reported_client_id)?.name || null,
        photo_now: clients.get(row.reported_client_id)?.avatar_url || null,
    },
});

/** The names behind a page of rows, one read per table. */
const withNames = async (rows) => {
    const ids = (key) => [...new Set(rows.map((r) => r[key]).filter(Boolean))];
    const [events, clients, staff, people] = await Promise.all([
        Event.findAll({ where: { id: ids('event_id') }, attributes: EVENT_ATTRS, paranoid: false }),
        WebsiteClient.findAll({ where: { id: ids('reported_client_id') }, attributes: ACCOUNT_ATTRS }),
        User.findAll({ where: { id: ids('closed_by') }, attributes: ['id', 'full_name'], paranoid: false }),
        EventParticipant.findAll({
            where: { event_id: ids('event_id'), participant_client_id: ids('reported_client_id') },
            attributes: ['id', 'event_id', 'participant_client_id', 'is_blocked', 'block_reason', 'block_note', 'blocked_at'],
            order: [['id', 'ASC']],
        }),
    ]);
    const names = {
        events: new Map(events.map((e) => [e.id, e])),
        clients: new Map(clients.map((c) => [c.id, c])),
        staff: new Map(staff.map((u) => [u.id, u.full_name])),
        people: new Map(people.map((p) => [`${p.event_id}:${p.participant_client_id}`, p])),
    };
    return rows.map((r) => present(r, names));
};

const list = async (companyId, query = {}) => {
    const page = whole(query.page) || 1;
    const limit = Math.min(whole(query.limit) || 20, PAGE_MAX);
    const where = { company_id: companyId };
    if (Object.hasOwn(REASONS, String(query.reason))) where.reason = String(query.reason);
    const search = typeof query.search === 'string' ? query.search.trim().slice(0, 100) : '';
    if (search) {
        const like = { [Op.like]: `%${search.replace(/[\\%_]/g, '\\$&')}%` };
        const code = /^(?:pr-)?0*(\d{1,9})$/i.exec(search);
        const events = await Event.findAll({
            where: { name: like, id: { [Op.in]: sequelize.literal('(SELECT event_id FROM participant_reports)') } },
            attributes: ['id'], paranoid: false, raw: true,
        });
        where[Op.or] = [
            { reported_name: like }, { reporter_name: like }, { event_id: events.map((e) => e.id) },
            ...(code ? [{ id: Number(code[1]) }] : []),
        ];
    }
    return pageOf(where, STATUSES.includes(query.status) ? query.status : null, page, limit);
};

/** One page of reports with the open / closed counts of the same filter. */
async function pageOf(where, status, page, limit, view = (r) => r) {
    const [counts, rows] = await Promise.all([
        ParticipantReport.count({ where, group: ['status'] }),
        ParticipantReport.findAll({
            where: status ? { ...where, status } : where,
            order: [['last_reported_at', 'DESC'], ['id', 'DESC']],
            limit, offset: (page - 1) * limit,
        }),
    ]);
    const totals = Object.fromEntries(STATUSES.map((s) => [s, Number(counts.find((c) => c.status === s)?.count || 0)]));
    const total = status ? totals[status] : totals.open + totals.closed;
    return {
        rows: (await withNames(rows)).map(view),
        counts: totals,
        pagination: { page, limit, totalItems: total, totalPages: Math.ceil(total / limit) },
    };
}

/** `closed_by` is the staff member; null = the organizer. */
async function changeStatus(row, status, userId) {
    if (row.status === status) return;
    const closed = status === 'closed';
    await row.update({ status, closed_at: closed ? new Date() : null, closed_by: closed ? userId : null });
}

const setStatus = async (companyId, rawId, status, userId) => {
    if (!STATUSES.includes(status)) throw ApiError.validationError('The status must be open or closed.');
    const id = whole(rawId);
    const row = id && await ParticipantReport.findOne({ where: { id, company_id: companyId } });
    if (!row) throw ApiError.notFound('This report was not found.');
    await changeStatus(row, status, userId);
    return (await withNames([row]))[0];
};

/**
 * Staff block or unblock the reported person in the report's event, through the organizer's own
 * update, so there is one block with one set of effects. The reason names the team: the organizer
 * sees somebody blocked whom they did not block.
 */
const setBlocked = async (companyId, rawId, body = {}) => {
    if (typeof body.is_blocked !== 'boolean') throw ApiError.validationError('Please say whether to block or unblock.');
    const id = whole(rawId);
    const row = id && await ParticipantReport.findOne({ where: { id, company_id: companyId } });
    if (!row) throw ApiError.notFound('This report was not found.');
    const [{ participant }] = await withNames([row]);
    if (participant.state === 'team') throw ApiError.badRequest('This person runs the event, so they cannot be blocked in it.');
    if (participant.state === 'left') throw ApiError.badRequest('This person is no longer in the event.');
    if (participant.is_blocked !== body.is_blocked) {
        const reason = typeof body.block_reason === 'string' ? body.block_reason.trim() : '';
        if (body.is_blocked && !reason) throw ApiError.validationError('Please choose a block reason.');
        const event = await Event.findByPk(row.event_id, { attributes: ['website_client_id'] });
        const done = event && await participants.updateParticipant(event.website_client_id, participant.id, {
            is_blocked: body.is_blocked,
            block_reason: `${TEAM_BLOCK}${reason}`,
            block_note: body.block_note,
        });
        if (!done) throw ApiError.badRequest('This person is no longer in the event.');
    }
    return (await withNames([row]))[0];
};

/* ── The organizer ───────────────────────────────────────────────────────── */

/** The organizer's own event; anybody else's reads the same as one that does not exist. */
const ownEvent = async (ownerId, rawEventId) => {
    const id = whole(rawEventId);
    const event = id && await Event.findOne({ where: { id, website_client_id: ownerId }, attributes: EVENT_ATTRS });
    if (!event) throw ApiError.notFound('Event not found.');
    return event;
};

/** The reports of one event the organizer may see. */
const visibleWhere = async (event) => {
    const reported = await ParticipantReport.findAll({
        where: { event_id: event.id }, attributes: ['reported_client_id'], group: ['reported_client_id'], raw: true,
    });
    const accounts = await WebsiteClient.findAll({ where: { id: reported.map((r) => r.reported_client_id) }, attributes: ACCOUNT_ATTRS });
    const team = accounts.filter((a) => isTeam(event, a)).map((a) => a.id);
    return { event_id: event.id, ...(team.length && { reported_client_id: { [Op.notIn]: team } }) };
};

/** Without the reporter, and without who of the staff closed it. */
const forOrganizer = ({ reporter, event, reported, closed_by: closedBy, ...rest }) => ({
    ...rest,
    reported: { name: reported.name, name_now: reported.name_now, photo_now: reported.photo_now },
    closed_by: closedBy === ORGANIZER ? 'You' : rest.closed_at ? 'EventInvit team' : null,
});

const listForOrganizer = async (ownerId, rawEventId, query = {}) => {
    const page = whole(query.page) || 1;
    const limit = Math.min(whole(query.limit) || 10, PAGE_MAX);
    const where = await visibleWhere(await ownEvent(ownerId, rawEventId));
    return pageOf(where, STATUSES.includes(query.status) ? query.status : null, page, limit, forOrganizer);
};

const setStatusForOrganizer = async (ownerId, rawEventId, rawId, status) => {
    if (!STATUSES.includes(status)) throw ApiError.validationError('The status must be open or closed.');
    const where = await visibleWhere(await ownEvent(ownerId, rawEventId));
    const id = whole(rawId);
    const row = id && await ParticipantReport.findOne({ where: { ...where, id } });
    if (!row) throw ApiError.notFound('This report was not found.');
    await changeStatus(row, status, null);
    return forOrganizer((await withNames([row]))[0]);
};

module.exports = {
    report, options, list, setStatus, setBlocked, listForOrganizer, setStatusForOrganizer, REASONS, NOTE_MAX,
};
