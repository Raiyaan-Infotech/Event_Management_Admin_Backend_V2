/**
 * Reports about participants (2026-12-29). In the mobile app a participant reports another one of
 * the same event; staff read and close the reports in admin -> Participant Reports. The reported
 * person is never told, and nothing happens to them by itself.
 */
const { sequelize, Sequelize, ParticipantReport, Event, EventParticipant, WebsiteClient, User } = require('../models');
const ApiError = require('../utils/apiError');
const { participantWhereForClient } = require('./guestRegistration.service');
const { APP_COMPANY_ID } = require('./appBanner.service');
const { portalTimeZone } = require('./contactMessage.service');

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
                now: new Date(),
            },
        },
    );
};

const options = async (companyId) => ({
    timezone: await portalTimeZone(companyId),
    reasons: Object.entries(REASONS).map(([value, label]) => ({ value, label })),
});

const present = (row, { events, clients, staff }) => ({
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
    closed_by: staff.get(row.closed_by) || null,
    event: { id: row.event_id, name: events.get(row.event_id) || null },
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
    const [events, clients, staff] = await Promise.all([
        Event.findAll({ where: { id: ids('event_id') }, attributes: ['id', 'name'], paranoid: false }),
        WebsiteClient.findAll({ where: { id: ids('reported_client_id') }, attributes: ['id', 'name', 'avatar_url'] }),
        User.findAll({ where: { id: ids('closed_by') }, attributes: ['id', 'full_name'], paranoid: false }),
    ]);
    const names = {
        events: new Map(events.map((e) => [e.id, e.name])),
        clients: new Map(clients.map((c) => [c.id, c])),
        staff: new Map(staff.map((u) => [u.id, u.full_name])),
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
    const status = STATUSES.includes(query.status) ? query.status : null;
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
        rows: await withNames(rows),
        counts: totals,
        pagination: { page, limit, totalItems: total, totalPages: Math.ceil(total / limit) },
    };
};

const setStatus = async (companyId, rawId, status, userId) => {
    if (!STATUSES.includes(status)) throw ApiError.validationError('The status must be open or closed.');
    const id = whole(rawId);
    const row = id && await ParticipantReport.findOne({ where: { id, company_id: companyId } });
    if (!row) throw ApiError.notFound('This report was not found.');
    if (row.status !== status) {
        const closed = status === 'closed';
        await row.update({ status, closed_at: closed ? new Date() : null, closed_by: closed ? userId : null });
    }
    return (await withNames([row]))[0];
};

module.exports = { report, options, list, setStatus, REASONS, NOTE_MAX };
