/**
 * An inbox of the admin portal: people who wrote to us, and everything staff do with them (list,
 * search, details, status, notes, export, bell). Two use it, each with its own tables:
 *   Contact Messages   contactMessage.service.js (the website's contact form, 2026-12-23)
 *   Lead Management    lead.service.js (the enquiry form of the mobile app, 2026-12-28)
 * `kind` says what differs. Follow-ups: ./followUps.js. Email replies: ./replies.js.
 *
 * Every read and write is scoped by company_id. Lists show the phone number masked; the full
 * number is only in the details of one row and in the export.
 */
const { sequelize, Sequelize, Setting, User } = require('../../models');
const ApiError = require('../../utils/apiError');
const { parsePagination } = require('../../utils/helpers');
const { isTimeZone, zonedToUtc, addDays } = require('../../utils/zonedTime');
const { toCsv } = require('../clientGuestExport.service');

const { Op } = Sequelize;

const STATUSES = ['new', 'in_progress', 'awaiting_reply', 'resolved', 'archived', 'spam'];
/** Archived and spam leave the inbox; they are reached with the status filter. */
const HIDDEN = ['archived', 'spam'];
const SPAM_REASONS = ['Unsolicited message', 'Promotional content', 'Suspicious or phishing', 'Other'];
const STATUS_LABELS = {
    new: 'New', in_progress: 'In Progress', awaiting_reply: 'Awaiting Reply', resolved: 'Resolved', archived: 'Archived', spam: 'Spam',
};
const EXPORT_LIMIT = 10000;
const NOTE_MAX = 2000;

const iso = (v) => (v ? new Date(v).toISOString() : null);
const maskPhone = (phone) => {
    if (!phone) return null;
    let left = 5;
    return [...phone].reverse().map((c) => (/\d/.test(c) && left-- > 0 ? '*' : c)).reverse().join('');
};
const likeText = (s) => `%${String(s).replace(/[\\%_]/g, '\\$&')}%`;

/** Trims, caps and refuses: one place for every text field staff type. */
const text = (value, label, { max = NOTE_MAX, required = false } = {}) => {
    const s = value === undefined || value === null ? '' : String(value).trim();
    if (!s && required) throw ApiError.badRequest(`${label} is required.`);
    if (s.length > max) throw ApiError.badRequest(`${label} can have at most ${max} characters.`);
    return s || null;
};

const toId = (value) => {
    const n = Number(value);
    if (!Number.isInteger(n) || n <= 0) throw ApiError.badRequest('This id is not valid.');
    return n;
};

/** The company's own time zone (Settings -> default_timezone): the one the module shows times in. */
const portalTimeZone = async (companyId) => {
    const row = await Setting.findOne({ where: { key: 'default_timezone', company_id: companyId }, attributes: ['value'] });
    return isTimeZone(row?.value) ? row.value : 'Asia/Kolkata';
};

/**
 * @param kind {
 *   Message, FollowUp, Note, Reply, Event   the models
 *   fk            the column of the other four that points at Message
 *   code, followUpCode   number prefixes ("CI", "FU")
 *   noun, notFound       words for the answers
 *   searchIn      columns the search looks in
 *   fields(row, full)    what this inbox shows besides name, email, phone and status
 *   bellColumns, bellText(row)
 *   replySubject(row)    what the enquiry was about
 *   csv { file, followUpFile, id, head, cells(row) }
 * }
 */
const build = (kind) => {
    const { Message, FollowUp, Note, Reply, Event, fk } = kind;
    const BY_CODE = new RegExp(`^#?${kind.code}-?0*(\\d{1,9})$`, 'i');
    const code = (id) => `${kind.code}-${String(id).padStart(4, '0')}`;
    const followUpCode = (id) => `${kind.followUpCode}-${String(id).padStart(4, '0')}`;

    /** Text search, or a number of this inbox ("CI-0124", "#CI-0124"). */
    const searchWhere = (search, column = (c) => c) => {
        const s = String(search || '').trim().slice(0, 100);
        if (!s) return null;
        const byCode = BY_CODE.exec(s);
        if (byCode) return { [column('id')]: Number(byCode[1]) };
        return { [Op.or]: kind.searchIn.map((c) => ({ [column(c)]: { [Op.like]: likeText(s) } })) };
    };

    const buildWhere = async (companyId, query) => {
        const and = [{ company_id: companyId }];
        if (query.status && query.status !== 'all') {
            if (!STATUSES.includes(query.status)) throw ApiError.badRequest('This status does not exist.');
            and.push({ status: query.status });
        } else and.push({ status: { [Op.notIn]: HIDDEN } });

        if (query.date_from || query.date_to) {
            const tz = await portalTimeZone(companyId);
            const from = query.date_from ? zonedToUtc(query.date_from, '00:00', tz) : null;
            const to = query.date_to && zonedToUtc(query.date_to, '00:00', tz) ? zonedToUtc(addDays(query.date_to, 1), '00:00', tz) : null;
            if ((query.date_from && !from) || (query.date_to && !to)) throw ApiError.badRequest('This date is not valid.');
            if (from) and.push({ created_at: { [Op.gte]: from } });
            if (to) and.push({ created_at: { [Op.lt]: to } });
        }
        const search = searchWhere(query.search);
        if (search) and.push(search);
        return { [Op.and]: and };
    };

    const NEXT_FOLLOW_UP = [sequelize.literal(
        `(SELECT MIN(f.scheduled_at) FROM ${FollowUp.getTableName()} f WHERE f.${fk} = \`${Message.name}\`.\`id\` AND f.status = 'scheduled')`,
    ), 'next_follow_up_at'];

    const serialize = (row, { full = false } = {}) => ({
        id: row.id,
        code: code(row.id),
        name: row.name,
        email: row.email,
        phone: full ? row.phone : maskPhone(row.phone),
        ...kind.fields(row, full),
        status: row.status,
        created_at: iso(row.created_at),
        next_follow_up_at: iso(row.get ? row.get('next_follow_up_at') : null),
    });

    const list = async (companyId, query) => {
        const { page, limit } = parsePagination(query);
        const size = Math.min(limit, 100);
        const dir = String(query.sort_order).toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
        const { rows, count } = await Message.findAndCountAll({
            where: await buildWhere(companyId, query),
            attributes: { include: [NEXT_FOLLOW_UP] },
            // id second: two messages in one second keep their order from page to page.
            order: [['created_at', dir], ['id', dir]],
            limit: size,
            offset: (page - 1) * size,
        });
        return { rows: rows.map((r) => serialize(r)), pagination: { page, limit: size, totalItems: count, totalPages: Math.ceil(count / size) } };
    };

    const stats = async (companyId) => {
        const rows = await Message.findAll({
            where: { company_id: companyId },
            attributes: ['status', [sequelize.fn('COUNT', sequelize.col('id')), 'n']],
            group: ['status'],
            raw: true,
        });
        const by = Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
        return {
            total: Object.values(by).reduce((a, b) => a + b, 0),
            new: by.new || 0,
            in_progress: by.in_progress || 0,
            awaiting_reply: by.awaiting_reply || 0,
            resolved: by.resolved || 0,
            archived_spam: (by.archived || 0) + (by.spam || 0),
        };
    };

    /**
     * New messages nobody has opened yet, for the admin bell. Worked out from the messages, so
     * opening one, or giving it another status, clears it for everyone.
     */
    const newest = async (companyId) => {
        const { rows, count } = await Message.findAndCountAll({
            where: { company_id: companyId, status: 'new', opened_at: null },
            attributes: ['id', 'name', ...kind.bellColumns, 'created_at'],
            order: [['created_at', 'DESC'], ['id', 'DESC']],
            limit: 5,
        });
        return {
            count,
            items: rows.map((r) => ({ id: r.id, code: code(r.id), name: r.name, text: kind.bellText(r), created_at: iso(r.created_at) })),
        };
    };

    /** Reading a message is not a change to it, so updated_at (ON UPDATE in MySQL) is kept. */
    const markOpened = (id) => Message.update({ opened_at: new Date(), updated_at: sequelize.col('updated_at') }, { where: { id, opened_at: null }, silent: true });

    /** What the page's forms offer. */
    const options = async (companyId) => ({ timezone: await portalTimeZone(companyId), spam_reasons: SPAM_REASONS });

    /** The row, or 404 — also for another company's message. */
    const find = async (companyId, id, opts = {}) => {
        const row = await Message.findOne({ where: { id: toId(id), company_id: companyId }, ...opts });
        if (!row) throw ApiError.notFound(kind.notFound);
        return row;
    };

    const addEvent = (messageId, type, details, userId, { followUpId = null, transaction } = {}) => Event.create({
        [fk]: messageId, follow_up_id: followUpId, type, details: details || null, created_by: userId,
    }, { transaction });

    const AUTHOR = { model: User, as: 'author', attributes: ['full_name'], required: false };
    const serializeEvent = (e) => ({
        id: e.id,
        type: e.type,
        details: e.details,
        follow_up: e.follow_up_id ? { id: e.follow_up_id, code: followUpCode(e.follow_up_id) } : null,
        by: e.author?.full_name || null,
        created_at: iso(e.created_at),
    });

    /** Newest first; "Message received" is the message itself, so it is never missing. */
    const timeline = async (message) => {
        const events = await Event.findAll({
            where: { [fk]: message.id }, include: [AUTHOR], order: [['created_at', 'DESC'], ['id', 'DESC']], limit: 200,
        });
        return [...events.map(serializeEvent), {
            id: 0, type: 'received', details: { name: message.name }, follow_up: null, by: null, created_at: iso(message.created_at),
        }];
    };

    const details = async (companyId, id) => {
        const row = await find(companyId, id, { attributes: { include: [NEXT_FOLLOW_UP] } });
        const [events, replies] = await Promise.all([
            timeline(row),
            Reply.findAll({ where: { [fk]: row.id, status: 'sent' }, order: [['id', 'DESC']], limit: 50 }),
            row.opened_at ? null : markOpened(row.id),
        ]);
        return {
            ...serialize(row, { full: true }),
            timeline: events,
            replies: replies.map((r) => ({
                id: r.id, to_email: r.to_email, from_email: r.from_email, subject: r.subject, body: r.body, attachments: r.attachments || [], created_at: iso(r.created_at),
            })),
        };
    };

    /**
     * One path for every status change: the Update Status popup, Archive, Mark as Spam and a
     * reply's "Set status to Awaiting Reply". `record: false` leaves it out of the timeline
     * (the admin activity log still has it).
     */
    const setStatus = async (companyId, id, { status, note, reason, record = true }, userId) => {
        if (!STATUSES.includes(status)) throw ApiError.badRequest('Please choose a status.');
        const cleanNote = text(note, 'The note');
        const cleanReason = text(reason, 'The reason', { max: 100 });
        return sequelize.transaction(async (transaction) => {
            const row = await find(companyId, id, { transaction, lock: transaction.LOCK.UPDATE });
            if (row.status === status) throw ApiError.badRequest(`This ${kind.noun} is already ${STATUS_LABELS[status]}.`);
            const from = row.status;
            await row.update({ status }, { transaction });
            if (cleanNote) await Note.create({ [fk]: row.id, note: cleanNote, created_by: userId }, { transaction });
            if (record) await addEvent(row.id, 'status_changed', { from, to: status, reason: cleanReason, note: cleanNote }, userId, { transaction });
            return { id: row.id, code: code(row.id), from, status };
        });
    };

    const archive = (companyId, id, { reason }, userId) => setStatus(companyId, id, { status: 'archived', note: reason }, userId);

    const markSpam = (companyId, id, { reason, notes }, userId) => {
        if (!SPAM_REASONS.includes(reason)) throw ApiError.badRequest('Please choose a reason.');
        return setStatus(companyId, id, { status: 'spam', reason, note: notes }, userId);
    };

    /** Hidden from every screen; the row stays (deleted_at) for retention. */
    const remove = async (companyId, id) => {
        const row = await find(companyId, id);
        await row.destroy();
        return { id: row.id, code: code(row.id) };
    };

    /** Pinned first, then newest. With `followUpId`: only the notes written on that follow-up. */
    const listNotes = async (messageId, followUpId = null) => {
        const rows = await Note.findAll({
            where: { [fk]: messageId, ...(followUpId ? { follow_up_id: followUpId } : {}) },
            include: [AUTHOR], order: [['is_pinned', 'DESC'], ['created_at', 'DESC'], ['id', 'DESC']], limit: 200,
        });
        return rows.map((n) => ({
            id: n.id, note: n.note, is_pinned: Boolean(n.is_pinned), follow_up_id: n.follow_up_id, by: n.author?.full_name || null, created_at: iso(n.created_at),
        }));
    };

    const saveNote = async (messageId, body, userId, followUpId = null) => {
        const note = text(body.note, 'Note', { required: true });
        await sequelize.transaction(async (transaction) => {
            await Note.create({
                [fk]: messageId, follow_up_id: followUpId, note, is_pinned: body.is_pinned === true, created_by: userId,
            }, { transaction });
            await addEvent(messageId, 'note_added', { note }, userId, { followUpId, transaction });
        });
        return listNotes(messageId, followUpId);
    };

    const notes = async (companyId, id) => listNotes((await find(companyId, id)).id);
    const addNote = async (companyId, id, body, userId) => saveNote((await find(companyId, id)).id, body, userId);

    const csvDate = (date, timeZone) => (date ? new Intl.DateTimeFormat('en-GB', {
        timeZone, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true,
    }).format(new Date(date)) : '');

    /** The filtered rows, or only the ticked ones. toCsv guards against spreadsheet formulas. */
    const exportCsv = async (companyId, query) => {
        const ids = String(query.ids || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 1000);
        const where = ids.length ? { company_id: companyId, id: ids } : await buildWhere(companyId, query);
        const [timeZone, rows] = await Promise.all([
            portalTimeZone(companyId),
            Message.findAll({
                where, attributes: { include: [NEXT_FOLLOW_UP] }, order: [['created_at', 'DESC'], ['id', 'DESC']], limit: EXPORT_LIMIT,
            }),
        ]);
        const data = rows.map((r) => serialize(r, { full: true }));
        return {
            filename: kind.csv.file,
            content: `\uFEFF${toCsv([
                [kind.csv.id, 'Full Name', 'Email', 'Phone', ...kind.csv.head, 'Received On', 'Status', 'Follow-up'],
                ...data.map((r) => [r.code, r.name, r.email, r.phone, ...kind.csv.cells(r), csvDate(r.created_at, timeZone),
                    STATUS_LABELS[r.status] || r.status, csvDate(r.next_follow_up_at, timeZone)]),
            ])}`,
        };
    };

    return {
        STATUSES, SPAM_REASONS, kind, code, followUpCode, iso, maskPhone, text, toId, searchWhere, portalTimeZone, addEvent, timeline, find, serializeEvent, AUTHOR, csvDate, listNotes, saveNote,
        list, stats, newest, markOpened, options, details, setStatus, archive, markSpam, remove, notes, addNote, exportCsv,
    };
};

module.exports = { build };
