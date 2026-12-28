/**
 * Follow-ups on the rows of an inbox (2026-12-23): schedule, edit, reschedule, complete, cancel,
 * notes, history, calendar range, overdue list and the reminders in the admin bell.
 *
 * Stored status: scheduled | completed | cancelled. "Overdue" = scheduled and its time has
 * passed; worked out on every read, never stored. A follow-up whose contact is spam or
 * deleted is left out everywhere ("excluded from active follow-up"); it comes back when the
 * contact is restored.
 */
const { sequelize, Sequelize } = require('../../models');
const ApiError = require('../../utils/apiError');
const { parsePagination } = require('../../utils/helpers');
const { isTimeZone, zonedToUtc, addDays, daysBetween } = require('../../utils/zonedTime');
const { toCsv } = require('../clientGuestExport.service');

const { Op } = Sequelize;

const CHANNELS = ['email', 'phone'];
const REMINDERS = [15, 30, 60, 1440];
const OUTCOMES = ['Information shared', 'Customer responded', 'No response', 'Not interested', 'Other'];
const CANCEL_REASONS = ['Customer no longer requires follow-up', 'Already contacted', 'Scheduled by mistake', 'Other'];
const VIEW_STATUSES = ['scheduled', 'overdue', 'completed', 'cancelled'];
const LABELS = { scheduled: 'Scheduled', overdue: 'Overdue', completed: 'Completed', cancelled: 'Cancelled', email: 'Email', phone: 'Phone' };
const MAX_RANGE_DAYS = 62;
const EXPORT_LIMIT = 10000;
const CLOSED = { status: ['completed', 'cancelled'] };

const options = { channels: CHANNELS, reminders: REMINDERS, outcomes: OUTCOMES, cancel_reasons: CANCEL_REASONS };

/** @param contacts what ./messages.js built. */
const build = (contacts) => {
    const { kind, text, toId, iso } = contacts;
    const { Message, FollowUp, Event, fk } = kind;

    const statusOf = (f, now = Date.now()) => (f.status === 'scheduled' && new Date(f.scheduled_at).getTime() < now ? 'overdue' : f.status);

    const serialize = (f, { full = false } = {}) => ({
        id: f.id,
        code: contacts.followUpCode(f.id),
        title: f.title,
        channel: f.channel,
        scheduled_at: iso(f.scheduled_at),
        timezone: f.timezone,
        reminder_minutes: f.reminder_minutes,
        notes: f.notes,
        status: statusOf(f),
        outcome: f.outcome,
        cancel_reason: f.cancel_reason,
        closing_note: f.closing_note,
        closed_at: iso(f.closed_at),
        contact: f.contact ? {
            id: f.contact.id,
            code: contacts.code(f.contact.id),
            name: f.contact.name,
            email: f.contact.email,
            phone: full ? f.contact.phone : contacts.maskPhone(f.contact.phone),
        } : null,
    });

    /** The contact of a listed follow-up: same company, not deleted (paranoid), not spam. */
    const contactInclude = () => ({
        model: Message, as: 'contact', attributes: ['id', 'name', 'email', 'phone', 'status'], required: true, where: { status: { [Op.ne]: 'spam' } },
    });

    /** Search / channel / status, shared by the calendar, the lists and the export. */
    const filters = (query) => {
        const and = [];
        if (query.channel && query.channel !== 'all') {
            if (!CHANNELS.includes(query.channel)) throw ApiError.badRequest('This channel does not exist.');
            and.push({ channel: query.channel });
        }
        if (query.status && query.status !== 'all') {
            if (!VIEW_STATUSES.includes(query.status)) throw ApiError.badRequest('This status does not exist.');
            const now = new Date();
            if (query.status === 'overdue') and.push({ status: 'scheduled', scheduled_at: { [Op.lt]: now } });
            else if (query.status === 'scheduled') and.push({ status: 'scheduled', scheduled_at: { [Op.gte]: now } });
            else and.push({ status: query.status });
        }
        const search = contacts.searchWhere(query.search, (c) => `$contact.${c}$`);
        if (search) and.push(search);
        return and;
    };

    /** Overdue = its time has passed; with a day: planned on or before that day. */
    const overdueBefore = async (companyId, day) => {
        const now = new Date();
        if (!day) return now;
        const tz = await contacts.portalTimeZone(companyId);
        if (!zonedToUtc(day, '00:00', tz)) throw ApiError.badRequest('This date is not valid.');
        return new Date(Math.min(now, zonedToUtc(addDays(day, 1), '00:00', tz)));
    };

    /** `from` and `to` are days ("2026-01-25"), both included, in the portal's time zone. */
    const parseRange = async (companyId, query) => {
        const tz = await contacts.portalTimeZone(companyId);
        const from = zonedToUtc(query.from, '00:00', tz);
        const last = zonedToUtc(query.to, '00:00', tz);
        if (!from || !last || last < from) throw ApiError.badRequest('Please choose a date range.');
        if (last - from > MAX_RANGE_DAYS * 86400000) throw ApiError.badRequest(`The calendar shows at most ${MAX_RANGE_DAYS} days at a time.`);
        return { [Op.gte]: from, [Op.lt]: zonedToUtc(addDays(query.to, 1), '00:00', tz) };
    };

    const findMany = (companyId, where, query, order, limit) => FollowUp.findAll({
        where: { [Op.and]: [{ company_id: companyId }, where, ...filters(query)] }, include: [contactInclude()], order, limit,
    });
    const BY_TIME = [['scheduled_at', 'ASC'], ['id', 'ASC']];

    const calendar = async (companyId, query) => {
        const rows = await findMany(companyId, { scheduled_at: await parseRange(companyId, query) }, query, BY_TIME, 2000);
        return rows.map((f) => serialize(f));
    };

    /** What is on the screen: the days shown on the calendar, or the whole overdue / history list. */
    const exportCsv = async (companyId, query) => {
        const timeZone = await contacts.portalTimeZone(companyId);
        let where;
        if (query.list === 'overdue') where = { status: 'scheduled', scheduled_at: { [Op.lt]: await overdueBefore(companyId, query.date) } };
        else if (query.list === 'history') where = CLOSED;
        else where = { scheduled_at: await parseRange(companyId, query) };
        const rows = await findMany(companyId, where, query, BY_TIME, EXPORT_LIMIT);
        return {
            filename: kind.csv.followUpFile,
            content: `\uFEFF${toCsv([
                ['Follow-up ID', kind.csv.id, 'Contact', 'Email', 'Phone', 'Follow-up Title', 'Channel', 'Scheduled', 'Status', 'Notes', 'Outcome / Reason', 'Closing Note'],
                ...rows.map((row) => serialize(row, { full: true })).map((f) => [f.code, f.contact.code, f.contact.name, f.contact.email, f.contact.phone, f.title,
                    LABELS[f.channel], contacts.csvDate(f.scheduled_at, timeZone), LABELS[f.status], f.notes, f.outcome || f.cancel_reason, f.closing_note]),
            ])}`,
        };
    };

    /** Lists under the calendar: `overdue` (oldest last) and `history` (completed + cancelled). */
    const page = async (companyId, query, where, order) => {
        const { page: n, limit } = parsePagination(query);
        const size = Math.min(limit, 100);
        const { rows, count } = await FollowUp.findAndCountAll({
            where: { [Op.and]: [{ company_id: companyId }, where, ...filters({ ...query, status: undefined })] },
            include: [contactInclude()], order, limit: size, offset: (n - 1) * size,
        });
        return { rows, pagination: { page: n, limit: size, totalItems: count, totalPages: Math.ceil(count / size) } };
    };

    const overdue = async (companyId, query) => {
        const tz = await contacts.portalTimeZone(companyId);
        const now = new Date();
        const before = await overdueBefore(companyId, query.date);
        const [{ rows, pagination }, [summary]] = await Promise.all([
            page(companyId, query, { status: 'scheduled', scheduled_at: { [Op.lt]: before } }, [['scheduled_at', 'DESC'], ['id', 'DESC']]),
            sequelize.query(
                `SELECT COUNT(*) AS n, MIN(f.scheduled_at) AS oldest FROM ${FollowUp.getTableName()} f
                   JOIN ${Message.getTableName()} m ON m.id = f.${fk} AND m.deleted_at IS NULL AND m.status <> 'spam'
                  WHERE f.company_id = :companyId AND f.status = 'scheduled' AND f.scheduled_at < UTC_TIMESTAMP()`,
                { replacements: { companyId }, type: Sequelize.QueryTypes.SELECT },
            ),
        ]);
        const late = (at) => ({ days: daysBetween(new Date(at), now, tz), minutes: Math.floor((now - new Date(at)) / 60000) });
        return {
            rows: rows.map((f) => ({ ...serialize(f), overdue_by: late(f.scheduled_at) })),
            pagination,
            summary: { count: Number(summary.n), oldest: summary.oldest ? late(summary.oldest) : null },
        };
    };

    const history = async (companyId, query) => {
        const { rows, pagination } = await page(companyId, query, CLOSED, [['closed_at', 'DESC'], ['id', 'DESC']]);
        return { rows: rows.map((f) => serialize(f)), pagination };
    };

    /**
     * Reminders for the admin bell: from `reminder_minutes` before the time until the follow-up is
     * completed, cancelled or moved. Worked out from the row, so rescheduling moves the reminder
     * and cancelling stops it with nothing else to update.
     */
    const reminders = async (companyId) => {
        const { rows, count } = await FollowUp.findAndCountAll({
            where: {
                [Op.and]: [
                    // The first bound lets the index do the work (no reminder is earlier than a day).
                    { company_id: companyId, status: 'scheduled', scheduled_at: { [Op.lte]: new Date(Date.now() + Math.max(...REMINDERS) * 60000) } },
                    sequelize.literal(`DATE_SUB(\`${FollowUp.name}\`.\`scheduled_at\`, INTERVAL \`${FollowUp.name}\`.\`reminder_minutes\` MINUTE) <= UTC_TIMESTAMP()`),
                ],
            },
            include: [contactInclude()], order: [['scheduled_at', 'DESC']], limit: 5,
        });
        return { count, items: rows.map((f) => serialize(f)) };
    };

    const find = async (companyId, id, opts = {}) => {
        const row = await FollowUp.findOne({
            where: { id: toId(id), company_id: companyId },
            include: [{ model: Message, as: 'contact', attributes: ['id', 'name', 'email', 'phone', 'status'], required: true }],
            ...opts,
        });
        if (!row) throw ApiError.notFound('This follow-up was not found.');
        return row;
    };

    const details = async (companyId, id) => {
        const row = await find(companyId, id);
        const events = await Event.findAll({
            where: { follow_up_id: row.id }, include: [contacts.AUTHOR], order: [['created_at', 'DESC'], ['id', 'DESC']], limit: 100,
        });
        return { ...serialize(row, { full: true }), timeline: events.map(contacts.serializeEvent) };
    };

    /** The Follow-up History drawer of one contact. */
    const contactHistory = async (companyId, contactId) => {
        const contact = await contacts.find(companyId, contactId);
        const [rows, events] = await Promise.all([
            FollowUp.findAll({ where: { [fk]: contact.id }, order: [['scheduled_at', 'DESC'], ['id', 'DESC']], limit: 200 }),
            contacts.timeline(contact),
        ]);
        const items = rows.map((f) => serialize(f));
        return {
            contact: { id: contact.id, code: contacts.code(contact.id), name: contact.name, email: contact.email, phone: contacts.maskPhone(contact.phone) },
            counts: {
                total: items.length,
                completed: items.filter((f) => f.status === 'completed').length,
                scheduled: rows.filter((f) => f.status === 'scheduled').length,
            },
            follow_ups: items,
            timeline: events.filter((e) => e.type.startsWith('follow_up_') || e.type === 'note_added'),
        };
    };

    /** date + time + timezone from the form -> UTC. */
    const parseWhen = (body) => {
        if (!isTimeZone(body.timezone)) throw ApiError.badRequest('Please choose a timezone.');
        const at = zonedToUtc(body.date, body.time, body.timezone);
        if (!at) throw ApiError.badRequest('Please choose a date and time.');
        return at;
    };
    const assertFuture = (at) => {
        if (at.getTime() <= Date.now()) throw ApiError.badRequest('This time has already passed. Please choose a later time.');
    };
    const parseReminder = (value) => {
        const n = Number(value);
        if (!REMINDERS.includes(n)) throw ApiError.badRequest('Please choose a reminder.');
        return n;
    };
    const parseChannel = (value) => {
        if (!CHANNELS.includes(value)) throw ApiError.badRequest('Please choose a contact channel.');
        return value;
    };
    const snapshot = (f) => ({ title: f.title, channel: f.channel, scheduled_at: iso(f.scheduled_at), timezone: f.timezone });

    const schedule = async (companyId, body, userId) => {
        const contact = await contacts.find(companyId, body.contact_id);
        if (contact.status === 'spam') throw ApiError.badRequest('This contact is marked as spam. Change its status first.');
        const values = {
            title: text(body.title, 'Follow-up title', { max: 200, required: true }),
            channel: parseChannel(body.channel),
            scheduled_at: parseWhen(body),
            timezone: body.timezone,
            reminder_minutes: parseReminder(body.reminder_minutes),
            notes: text(body.notes, 'Notes'),
        };
        assertFuture(values.scheduled_at);
        const id = await sequelize.transaction(async (transaction) => {
            const row = await FollowUp.create({ ...values, company_id: companyId, [fk]: contact.id, created_by: userId }, { transaction });
            await contacts.addEvent(contact.id, 'follow_up_scheduled', snapshot(row), userId, { followUpId: row.id, transaction });
            return row.id;
        });
        return details(companyId, id);
    };

    /** Loads the row locked, refuses a finished one, applies the change and logs it — all or nothing. */
    const change = async (companyId, id, userId, type, apply) => {
        await sequelize.transaction(async (transaction) => {
            const row = await find(companyId, id, { transaction, lock: { level: transaction.LOCK.UPDATE, of: FollowUp } });
            if (row.status !== 'scheduled') throw ApiError.conflict(`This follow-up is already ${row.status}.`);
            const { values, eventDetails } = apply(row);
            await row.update({ ...values, updated_by: userId }, { transaction });
            await contacts.addEvent(row[fk], type, eventDetails(row), userId, { followUpId: row.id, transaction });
        });
        return details(companyId, id);
    };

    const update = (companyId, id, body, userId) => change(companyId, id, userId, 'follow_up_edited', (row) => {
        const at = parseWhen(body);
        // An overdue follow-up can still have its title fixed; only a NEW time must be in the future.
        if (at.getTime() !== new Date(row.scheduled_at).getTime()) assertFuture(at);
        return {
            values: {
                title: text(body.title, 'Follow-up title', { max: 200, required: true }),
                channel: parseChannel(body.channel),
                scheduled_at: at,
                timezone: body.timezone,
                reminder_minutes: parseReminder(body.reminder_minutes),
                notes: text(body.notes, 'Follow-up notes', { required: true }),
            },
            eventDetails: snapshot,
        };
    });

    const reschedule = (companyId, id, body, userId) => change(companyId, id, userId, 'follow_up_rescheduled', (row) => {
        const from = iso(row.scheduled_at);
        const at = parseWhen(body);
        if (iso(at) === from) throw ApiError.badRequest('This is the time it already has. Please choose another date or time.');
        assertFuture(at);
        const reason = text(body.reason, 'Reschedule reason', { max: 500 });
        return {
            values: { scheduled_at: at, timezone: body.timezone, reminder_minutes: parseReminder(body.reminder_minutes) },
            eventDetails: (r) => ({ ...snapshot(r), from, reason }),
        };
    });

    const complete = (companyId, id, body, userId) => change(companyId, id, userId, 'follow_up_completed', () => {
        if (!OUTCOMES.includes(body.outcome)) throw ApiError.badRequest('Please choose a completion outcome.');
        const note = text(body.notes, 'Completion notes');
        return {
            values: { status: 'completed', outcome: body.outcome, closing_note: note, closed_at: new Date(), closed_by: userId },
            eventDetails: (r) => ({ ...snapshot(r), outcome: body.outcome, note }),
        };
    });

    const cancel = (companyId, id, body, userId) => change(companyId, id, userId, 'follow_up_cancelled', () => {
        if (!CANCEL_REASONS.includes(body.reason)) throw ApiError.badRequest('Please choose a cancellation reason.');
        const note = text(body.note, 'The note');
        return {
            values: { status: 'cancelled', cancel_reason: body.reason, closing_note: note, closed_at: new Date(), closed_by: userId },
            eventDetails: (r) => ({ ...snapshot(r), reason: body.reason, note }),
        };
    });

    const notes = async (companyId, id) => {
        const row = await find(companyId, id);
        return contacts.listNotes(row[fk], row.id);
    };
    const addNote = async (companyId, id, body, userId) => {
        const row = await find(companyId, id);
        return contacts.saveNote(row[fk], body, userId, row.id);
    };

    return {
        options, calendar, overdue, history, reminders, details, contactHistory, schedule, update, reschedule, complete, cancel, notes, addNote, exportCsv,
    };
};

module.exports = { build };
