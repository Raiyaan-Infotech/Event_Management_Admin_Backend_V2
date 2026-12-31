const {
    Sequelize, sequelize, OrganizerSupportChat, OrganizerSupportMessage, OrganizerSupportRequest, OrganizerSupportPresence, WebsiteClient, User,
} = require('../models');
const { Op, QueryTypes, UniqueConstraintError } = Sequelize;
const ApiError = require('../utils/apiError');

/**
 * Organizer Support (2026-12-30): one conversation per organizer account with the EventInvit team.
 *
 *   organizer   GET  /client/support-chat, /client/support-chat/unread
 *               POST /client/support-chat/messages, /client/support-chat/end, /client/support-chat/requests/:id/feedback
 *   staff       GET  /organizer-support, /organizer-support/unread, /organizer-support/:clientId/messages
 *               POST /organizer-support/:clientId/messages, /organizer-support/:clientId/end
 *
 * End chat (2026-12-31), by either side: the request is marked resolved and every message stays. The
 * next message, from either side, opens the conversation again and is the start of a new request.
 *
 * An organizer is an account with is_client = 1. A person who only helps on somebody's event has no
 * chat of their own. The organizer always sees "EventInvit Support Team", never who of the staff wrote.
 */
const MAX_BODY = 2000;
const MAX_COMMENT = 500;
const PHOTO_MIMES = ['image/jpeg', 'image/png', 'image/webp'];
const PHOTO_BYTES = 5 * 1024 * 1024;
const PAGE_MAX = 50;
const TEAM_NAME = 'EventInvit Support Team';
const REPLY_TYPE = 'organizer_support_reply';
const OTHER = { organizer: 'team', team: 'organizer' };

const whole = (v) => (/^[1-9]\d{0,9}$/.test(String(v ?? '')) ? Number(v) : null);
const pageSize = (v, fallback) => Math.min(whole(v) || fallback, PAGE_MAX);

/* ── Both sides ──────────────────────────────────────────────────────────── */

const cleanBody = (value, max = MAX_BODY) => {
    if (value !== undefined && value !== null && typeof value !== 'string') throw ApiError.validationError('Please write a message.');
    // Control characters show as boxes; line breaks and tabs stay.
    // eslint-disable-next-line no-control-regex
    const body = (value || '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim();
    if (body.length > max) throw ApiError.validationError(`Please keep the message under ${max} characters.`);
    return body;
};

const cleanKey = (value) => {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(value)) {
        throw ApiError.validationError('This message could not be sent. Please refresh and try again.');
    }
    return value;
};

const preview = (body, photo) => {
    const text = [...body.replace(/\s+/g, ' ')].slice(0, 200).join('');
    return photo ? `📷 ${text || 'Photo'}` : text;
};

const storePhoto = async (clientId, companyId, file) => {
    if (!PHOTO_MIMES.includes(file.mimetype)) throw ApiError.badRequest('Please choose a JPG, PNG or WEBP image.');
    const stored = await require('./media.service').upload(file, { folder: `organizer-support/${clientId}` }, companyId || 1);
    if (!stored?.url) throw ApiError.badRequest('That photo could not be stored.');
    return { photo: stored.url, size_bytes: Number(stored.size || file.size || 0) };
};

const chatOf = (clientId) => OrganizerSupportChat.findOne({ where: { website_client_id: clientId } });

/** The conversation, made with its first message. Two first messages at once make one. */
const openChat = async (clientId) => {
    const existing = await chatOf(clientId);
    if (existing) return existing;
    await sequelize.query('INSERT IGNORE INTO organizer_support_chats (website_client_id) VALUES (?)', { replacements: [clientId] });
    return chatOf(clientId);
};

/**
 * Saves one message. `client_key` comes from the sender's screen: the same key again (a double tap,
 * a retry after a lost answer) returns the first message and makes nothing.
 */
const send = async (client, side, { body: rawBody, client_key: rawKey } = {}, file, staffUserId = null) => {
    const body = cleanBody(rawBody);
    const key = cleanKey(rawKey);
    if (!body && !file) throw ApiError.validationError('Please write a message or add a photo.');

    const chat = await openChat(client.id);
    const same = { chat_id: chat.id, sender_side: side, client_key: key };
    const earlier = await OrganizerSupportMessage.findOne({ where: same });
    if (earlier) return { message: earlier, chat, repeated: true };

    // Outside the transaction: an upload may take seconds and must not hold the conversation locked.
    const media = file ? await storePhoto(client.id, client.company_id, file) : { photo: null, size_bytes: 0 };
    const dropPhoto = () => media.photo && require('./media.service').deleteByUrl(media.photo, client.company_id || 1).catch(() => {});
    try {
        return await sequelize.transaction(async (transaction) => {
            // The lock puts messages, counters and "seen" of one conversation in one order.
            const locked = await OrganizerSupportChat.findByPk(chat.id, { transaction, lock: transaction.LOCK.UPDATE });
            const message = await OrganizerSupportMessage.create({ ...same, staff_user_id: staffUserId, body, ...media }, { transaction });
            await locked.update({
                status: 'open',
                last_message: preview(body, media.photo),
                last_message_at: message.created_at,
                last_message_side: side,
                [`${OTHER[side]}_unread`]: sequelize.literal(`${OTHER[side]}_unread + 1`),
            }, { transaction });
            return { message, chat: locked, repeated: false };
        });
    } catch (e) {
        await dropPhoto();
        if (!(e instanceof UniqueConstraintError)) throw e;
        return { message: await OrganizerSupportMessage.findOne({ where: same }), chat, repeated: true };
    }
};

/** Marks the request as resolved. Ending twice makes nothing: the first one stands. */
const end = async (clientId, side, staffUserId = null) => {
    const existing = await chatOf(clientId);
    if (!existing) throw ApiError.badRequest('There are no messages in this chat yet.');
    return sequelize.transaction(async (transaction) => {
        const chat = await OrganizerSupportChat.findByPk(existing.id, { transaction, lock: transaction.LOCK.UPDATE });
        if (chat.status === 'resolved') return chat;
        const newest = await OrganizerSupportMessage.max('id', { where: { chat_id: chat.id }, transaction });
        if (!newest) throw ApiError.badRequest('There are no messages in this chat yet.');
        await OrganizerSupportRequest.create({ chat_id: chat.id, last_message_id: newest, ended_side: side, staff_user_id: staffUserId }, { transaction });
        await chat.update({ status: 'resolved' }, { transaction });
        return chat;
    });
};

/** `ended` = the request that was just closed; null while the conversation is open. */
const statusOf = async (chat) => {
    if (chat?.status !== 'resolved') return { status: 'open', ended: null };
    const last = await OrganizerSupportRequest.findOne({ where: { chat_id: chat.id }, order: [['id', 'DESC']] });
    return { status: 'resolved', ended: last && { id: last.id, ended_at: last.created_at, by: last.ended_side, feedback: last.feedback_status } };
};

/** `side` has seen everything up to `seenId`. A message that arrived meanwhile stays unread. */
const markRead = (chat, side, seenId) => sequelize.query(
    `UPDATE organizer_support_chats c
        SET c.${side}_unread = (SELECT COUNT(*) FROM organizer_support_messages m WHERE m.chat_id = c.id AND m.sender_side = :other AND m.id > :seen),
            c.${side}_read_id = GREATEST(c.${side}_read_id, :seen),
            c.updated_at = c.updated_at
      WHERE c.id = :id`,
    { replacements: { id: chat.id, other: OTHER[side], seen: Math.max(seenId, chat[`${side}_read_id`]) } },
);

/** A page of messages, oldest first. `before` = the oldest id already on the screen. */
const pageOf = async (chat, side, query = {}) => {
    if (!chat) return { rows: [], has_more: false };
    const limit = pageSize(query.limit, 30);
    const before = whole(query.before);
    const found = await OrganizerSupportMessage.findAll({
        where: { chat_id: chat.id, ...(before && { id: { [Op.lt]: before } }) },
        order: [['id', 'DESC']],
        limit: limit + 1,
    });
    const rows = found.slice(0, limit);
    // Only the newest page is "opening the chat"; older pages were seen before.
    if (!before && rows.length && (chat[`${side}_unread`] || rows[0].id > chat[`${side}_read_id`])) await markRead(chat, side, rows[0].id);
    return { rows: rows.reverse(), has_more: found.length > limit };
};

const shape = (row, side, chat) => ({
    id: row.id,
    mine: row.sender_side === side,
    side: row.sender_side,
    body: row.body,
    photo: row.photo,
    created_at: row.created_at,
    client_key: row.sender_side === side ? row.client_key : null,
    /** The other side has opened it. */
    seen: row.sender_side === side && row.id <= Number(chat[`${OTHER[side]}_read_id`]),
});

/* ── Online / Offline ────────────────────────────────────────────────────────
 * Both portals ask for the unread number every 30 seconds while their tab is on the screen, so
 * "used in the last 3 minutes" (the rule of the other chats) is true presence. In a table, because
 * the server runs as two processes.
 */
const TOUCH_EVERY_MS = 60 * 1000;
const touched = new Map();
/** `where` = { company_id } for the team, { website_client_id } for an organizer. Never throws. */
const touch = async (where) => {
    const key = JSON.stringify(where);
    if (Date.now() - (touched.get(key) || 0) < TOUCH_EVERY_MS) return;
    if (touched.size > 5000) touched.clear();
    touched.set(key, Date.now());
    try {
        const last_seen_at = new Date();
        const [changed] = await OrganizerSupportPresence.update({ last_seen_at }, { where });
        if (!changed) await OrganizerSupportPresence.bulkCreate([{ ...where, last_seen_at }], { updateOnDuplicate: ['last_seen_at'] });
    } catch (e) {
        touched.delete(key);
        console.error('[organizer support] presence not saved:', e.message);
    }
};
const touchTeam = (companyId) => touch({ company_id: Number(companyId) });

const presence = (seen) => ({ online: require('./clientWish.service').isOnlineAt(seen), last_seen_at: seen ? seen.toISOString() : null });

const teamPresence = async (companyId) => {
    const row = await OrganizerSupportPresence.findOne({ where: { company_id: companyId || 1 }, attributes: ['last_seen_at'] });
    return presence(row?.last_seen_at);
};

/** Client id -> { online, last_seen_at }. The apps' presence goes by mobile number; an account without one has only its row here. */
const organizerPresence = async (ids) => {
    if (!ids.length) return () => presence(null);
    const [byMobile, rows] = await Promise.all([
        require('./clientWish.service').lastSeenOf(ids),
        OrganizerSupportPresence.findAll({ where: { website_client_id: ids }, attributes: ['website_client_id', 'last_seen_at'] }),
    ]);
    const here = new Map(rows.map((r) => [r.website_client_id, r.last_seen_at]));
    return (id) => presence([byMobile.get(id), here.get(id)].filter(Boolean).sort((a, b) => b - a)[0]);
};

/* ── The organizer ───────────────────────────────────────────────────────── */

const isOrganizer = (caller) => !caller.is_contact_person && Number(caller.id) > 0 && !!caller.is_client;

const assertOrganizer = (caller) => {
    if (!isOrganizer(caller)) throw ApiError.forbidden('Support chat is for event organizers. Please ask the organizer of your event to contact us.');
};

/** For the badge on Contact Us. `available: false` = this person has no support chat: hide the button. */
const organizerUnread = async (caller) => {
    if (!isOrganizer(caller)) return { available: false, unread: 0 };
    touch({ website_client_id: caller.id });
    return { available: true, unread: (await chatOf(caller.id))?.organizer_unread || 0 };
};

const organizerMessages = async (caller, query) => {
    assertOrganizer(caller);
    touch({ website_client_id: caller.id });
    const chat = await chatOf(caller.id);
    const [{ rows, has_more }, team, request] = await Promise.all([pageOf(chat, 'organizer', query), teamPresence(caller.company_id), statusOf(chat)]);
    if (chat?.organizer_unread) {
        // Read here, so the bell should not keep them as new.
        await require('../models').ClientNotification.update(
            { is_read: true, read_at: new Date() },
            { where: { website_client_id: caller.id, type: REPLY_TYPE, is_read: false } },
        ).catch((e) => console.error('[organizer support] notifications not marked read:', e.message));
    }
    return { title: TEAM_NAME, team, request, messages: rows.map((r) => shape(r, 'organizer', chat)), has_more };
};

const organizerSend = async (caller, body, file) => {
    assertOrganizer(caller);
    const { message, chat } = await send(caller, 'organizer', body, file);
    return { message: shape(message, 'organizer', chat) };
};

const organizerEnd = async (caller) => {
    assertOrganizer(caller);
    return { request: await statusOf(await end(caller.id, 'organizer')) };
};

/** 1 to 5 stars with an optional comment, or `skip: true`. The first answer stands. */
const organizerFeedback = async (caller, rawId, { rating, comment: rawComment, skip } = {}) => {
    assertOrganizer(caller);
    const id = whole(rawId);
    const chat = id && await chatOf(caller.id);
    const request = chat && await OrganizerSupportRequest.findOne({ where: { id, chat_id: chat.id } });
    if (!request) throw ApiError.notFound('This request was not found.');

    const answer = { feedback_status: 'skipped' };
    if (skip !== true) {
        if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw ApiError.validationError('Please choose 1 to 5 stars.');
        Object.assign(answer, { feedback_status: 'given', rating, comment: cleanBody(rawComment, MAX_COMMENT) || null });
    }
    await OrganizerSupportRequest.update({ ...answer, feedback_at: new Date() }, { where: { id, chat_id: chat.id, feedback_status: 'pending' } });
    return { request: await statusOf(await chatOf(caller.id)) };
};

/* ── Staff ───────────────────────────────────────────────────────────────── */

const CLIENT_ATTRS = ['id', 'name', 'company_name', 'email', 'dial_code', 'mobile', 'avatar_url', 'is_active', 'company_id'];

const organizerFor = async (companyId, rawId) => {
    const id = whole(rawId);
    const client = id && await WebsiteClient.findOne({ where: { id, company_id: companyId, is_client: true }, attributes: CLIENT_ATTRS });
    if (!client) throw ApiError.notFound('This organizer was not found.');
    return client;
};

const organizerShape = (c) => ({
    client_id: c.id,
    name: c.name,
    company_name: c.company_name || null,
    email: c.email || null,
    mobile: c.mobile ? [c.dial_code, c.mobile].filter(Boolean).join(' ') : null,
    photo: c.avatar_url || null,
    is_active: Number(c.is_active) === 1,
});

/** How many organizers wait for an answer: the number on the sidebar and on the Unread tab. */
const teamUnread = async (companyId) => {
    const [row] = await sequelize.query(
        `SELECT COUNT(*) AS n FROM organizer_support_chats s
           JOIN website_clients c ON c.id = s.website_client_id AND c.deleted_at IS NULL AND c.is_client = 1 AND c.company_id = :companyId
          WHERE s.team_unread > 0`,
        { replacements: { companyId }, type: QueryTypes.SELECT },
    );
    return { unread: Number(row.n) };
};

/** Every organizer: newest message first, then those without messages by name. */
const list = async (companyId, query = {}) => {
    const page = whole(query.page) || 1;
    const limit = pageSize(query.limit, 20);
    const search = typeof query.search === 'string' ? query.search.trim().slice(0, 100) : '';
    const like = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
    // "+91 98848 12345" is stored as 9884812345: compare the last ten digits.
    const digits = /^[\d\s()+-]+$/.test(search) ? search.replace(/\D/g, '').slice(-10) : '';
    const where = `c.deleted_at IS NULL AND c.is_client = 1 AND c.company_id = :companyId
        ${search ? `AND (c.name LIKE :like OR c.company_name LIKE :like OR c.email LIKE :like OR c.mobile LIKE :like${digits ? ' OR c.mobile LIKE :digits' : ''})` : ''}
        ${query.unread === 'true' || query.unread === true ? 'AND s.team_unread > 0' : ''}`;
    const replacements = { companyId, like, digits: `%${digits}%`, limit, offset: (page - 1) * limit };
    const from = `FROM website_clients c LEFT JOIN organizer_support_chats s ON s.website_client_id = c.id WHERE ${where}`;
    const [rows, [{ total }], counts] = await Promise.all([
        sequelize.query(
            `SELECT c.id, c.name, c.company_name, c.email, c.dial_code, c.mobile, c.avatar_url, c.is_active,
                    s.last_message, s.last_message_at, s.last_message_side, s.team_unread, s.status
               ${from} ORDER BY s.last_message_at IS NULL, s.last_message_at DESC, c.name, c.id LIMIT :limit OFFSET :offset`,
            { replacements, type: QueryTypes.SELECT },
        ),
        sequelize.query(`SELECT COUNT(*) AS total ${from}`, { replacements, type: QueryTypes.SELECT }),
        teamUnread(companyId),
    ]);
    const seen = await organizerPresence(rows.map((r) => r.id));
    return {
        organizers: rows.map((r) => ({
            ...organizerShape(r),
            online: seen(r.id).online,
            status: r.status || 'open',
            last_message: r.last_message,
            last_message_at: r.last_message_at,
            last_message_mine: r.last_message_side === 'team',
            unread: Number(r.team_unread) || 0,
        })),
        unread_total: counts.unread,
        pagination: { page, limit, totalItems: Number(total), totalPages: Math.ceil(Number(total) / limit) || 1 },
    };
};

/** Staff also see who of them wrote. */
const forStaff = async (rows, chat) => {
    const ids = [...new Set(rows.map((r) => r.staff_user_id).filter(Boolean))];
    const users = ids.length ? await User.findAll({ where: { id: ids }, attributes: ['id', 'full_name'], paranoid: false }) : [];
    const names = new Map(users.map((u) => [u.id, u.full_name]));
    return rows.map((r) => ({ ...shape(r, 'team', chat), staff_name: names.get(r.staff_user_id) || null }));
};

const teamMessages = async (companyId, rawId, query) => {
    const client = await organizerFor(companyId, rawId);
    const chat = await chatOf(client.id);
    const [{ rows, has_more }, seen, request] = await Promise.all([pageOf(chat, 'team', query), organizerPresence([client.id]), statusOf(chat)]);
    // The feedback is only saved for now: no screen shows it.
    if (request.ended) delete request.ended.feedback;
    return { organizer: { ...organizerShape(client), ...seen(client.id) }, request, messages: await forStaff(rows, chat), has_more };
};

const teamSend = async (companyId, rawId, body, file, user) => {
    const client = await organizerFor(companyId, rawId);
    const { message, chat, repeated } = await send(client, 'team', body, file, user.id);
    if (!repeated) {
        await require('./clientNotification.service').notify(client.id, {
            type: REPLY_TYPE, title: `New message from ${TEAM_NAME}`, body: preview(message.body, message.photo), companyId: client.company_id,
        });
    }
    return { message: (await forStaff([message], chat))[0] };
};

const teamEnd = async (companyId, rawId, user) => {
    const client = await organizerFor(companyId, rawId);
    const request = await statusOf(await end(client.id, 'team', user.id));
    if (request.ended) delete request.ended.feedback;
    return { request };
};

module.exports = {
    organizerUnread, organizerMessages, organizerSend, organizerEnd, organizerFeedback,
    list, teamUnread, teamMessages, teamSend, teamEnd, touchTeam,
    MAX_BODY, PHOTO_MIMES, PHOTO_BYTES, REPLY_TYPE,
};
