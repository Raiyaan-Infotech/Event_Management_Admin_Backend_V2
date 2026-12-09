const {
    Sequelize, Event, EventParticipant, EventNotification, EventNotificationRecipient,
    ClientDeviceToken, WebsiteClient,
} = require('../models');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');
const mediaService = require('./media.service');
const pushSender = require('./pushSender.service');
const feed = require('./clientNotification.service');
const pushAudience = require('./clientPushAudience.service');

const { Op } = Sequelize;

/*
  Push variables (Jamal, 2026-12-09): ONLY data the portal really holds for a guest and an event —
  a guest has one full name (no first / last name, no table number in the portal), so those are not
  offered. Served to the Create page from here, so it can never offer one this file does not fill.
*/
const PUSH_FIELDS = [
    { token: 'guest_name', label: 'Guest name', example: 'Arjun Sharma' },
    { token: 'rsvp_status', label: 'RSVP status', example: 'Attending' },
    { token: 'event_name', label: 'Event name', example: 'Arjun weds Priya' },
    { token: 'hosts', label: 'Hosts', example: 'Arjun & Priya' },
    { token: 'event_date', label: 'Event date', example: '12 Dec 2026' },
    { token: 'event_time', label: 'Event time', example: '10:00 AM' },
    { token: 'end_date', label: 'End date', example: '13 Dec 2026' },
    { token: 'end_time', label: 'End time', example: '09:00 PM' },
    { token: 'venue_name', label: 'Venue', example: 'The Grand Palace' },
    { token: 'venue_address', label: 'Venue address', example: '12 MG Road' },
    { token: 'city', label: 'City', example: 'Chennai' },
    { token: 'map_link', label: 'Map link', example: 'https://maps.google.com/…' },
    { token: 'contact_number', label: 'Contact number', example: '+91 98765 43210' },
    { token: 'organizer_name', label: 'Organizer name', example: 'Rohan Mehta' },
];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/* From the parts — `new Date('2026-12-12')` is UTC and shows the day before for anyone west of it. */
const fmtDate = (v) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''));
    return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '';
};
const fmtTime = (v) => {
    const m = /^(\d{2}):(\d{2})/.exec(String(v || ''));
    if (!m) return '';
    const h = Number(m[1]);
    return `${String(h % 12 || 12).padStart(2, '0')}:${m[2]} ${h >= 12 ? 'PM' : 'AM'}`;
};
/* Same words as the portal's RSVP pages. */
const RSVP_WORDS = { yes: 'Attending', no: 'Not Attending', maybe: 'Maybe', none: 'Awaiting Reply' };

/**
 * Fill {token} / {{token}} for one guest. An unknown token is left as typed: a visible mistake the
 * organizer notices, rather than a sentence with a silent hole in it.
 */
const render = (text, { guest, event, hostName }) => {
    if (!text) return '';
    const values = {
        guest_name: guest?.name || '',
        rsvp_status: RSVP_WORDS[guest?.response_type] || RSVP_WORDS.none,
        event_name: event?.name || '',
        hosts: [event?.host_one, event?.host_two].map((h) => (h || '').trim()).filter(Boolean).join(' & '),
        event_date: fmtDate(event?.start_date),
        event_time: fmtTime(event?.start_time),
        end_date: fmtDate(event?.end_date || event?.start_date),
        end_time: fmtTime(event?.end_time),
        venue_name: event?.venue_name || '',
        venue_address: event?.venue_address || '',
        city: event?.venue_landmark || '',
        map_link: event?.venue_map_link || '',
        contact_number: event?.contact_phone || '',
        organizer_name: hostName || '',
    };
    return String(text).replace(/\{\{?\s*([a-z_]+)\s*\}?\}/gi, (whole, token) => {
        const key = token.toLowerCase();
        return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : whole;
    });
};

/** {organizer_name}: the organizer's account name, else the event's first host. */
const hostNameOf = async (event) => {
    if (!event?.website_client_id) return event?.host_one || '';
    const owner = await WebsiteClient.findByPk(event.website_client_id, { attributes: ['name'] });
    return owner?.name || event.host_one || '';
};

/**
 * The organizer's notifications from the mobile app (Home → Send
 * Notification): write one, pick who gets it, send it now or schedule it.
 *
 * Own tables — `event_notifications` + `event_notification_recipients` — and
 * NOT the portal's `event_message_campaigns` (decided by Jamal, 2026-10-13).
 * Delivery goes through the same `pushSender` and the same active Firebase
 * config as everything else.
 *
 * Host-only: every call resolves the event or the notification by the
 * signed-in client, so "not found" and "not yours" are one answer.
 *
 * ── CHANNELS: 'in_app' AND / OR 'push' ──────────────────────────────────────
 * The organizer ticks one or both. Whatever is ticked, one recipient row is
 * written per participant — that row IS the in-app notification, and the
 * delivery record of the push.
 *   push    → sent through `pushSender` to the participant's devices.
 *   in_app  → nothing more to do today: the row is saved, and the page that
 *             will show it to the participant is a later step (Jamal,
 *             2026-10-13). That page reads `event_notification_recipients`
 *             joined to a notification whose `channels` holds 'in_app'.
 *
 * ── WHAT "SENT" MEANS HERE ──────────────────────────────────────────────────
 * The notification was SAVED for each participant. `delivered_count` is how
 * many of them it actually reached: with push ticked, those a device of whose
 * accepted it; in-app only, those who have an app account to read it in. A
 * send that reached nobody is still 'sent', and says so in its counts.
 *
 * ── THE BELL ────────────────────────────────────────────────────────────────
 * Every participant with an app account also gets a row in
 * `client_notifications` — the feed behind the app's bell — whichever channel
 * was ticked, so what the organizer sent is in the participant's list
 * (Jamal, 2026-10-13). Written once, in bulk, after the recipient rows.
 */

const TITLE_MAX = 100;
const MESSAGE_MAX = 500;
// 'audience' = a saved Push Notifications → Audience group (client portal, 2026-12-04).
const AUDIENCES = ['all', 'specific', 'groups', 'audience'];
const SIDES = ['bride', 'groom'];
/** What the organizer can tick. Email and WhatsApp are not delivered. */
const CHANNELS = ['in_app', 'push'];
const ACTIONS = ['draft', 'send', 'schedule'];
// 'failed' too: the portal's Failed row has Edit (fix and send again, 2026-12-04).
const EDITABLE = ['draft', 'scheduled', 'failed'];

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'];
const MEDIA_URL = /^(https?:\/\/|\/uploads\/)/i;

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)(:[0-5]\d)?$/;
/** "(GMT +05:30) India Standard Time" / "Hawaii (GMT-10:00)". */
const GMT_OFFSET = /GMT\s*([+-])\s*(\d{1,2}):(\d{2})/i;

// The variable columns ride along: render() fills {guest_name}, {event_date}, {venue_name} … per guest.
const EVENT_ATTRS = ['id', 'name', 'company_id', 'website_client_id', 'start_date', 'start_time', 'end_date', 'end_time',
    'venue_name', 'venue_address', 'venue_landmark', 'venue_map_link', 'host_one', 'host_two', 'contact_phone'];
const PARTICIPANT_ATTRS = ['id', 'name', 'photo', 'relationship', 'rsvp_side', 'response_type', 'participant_client_id'];

const pad = (n) => String(n).padStart(2, '0');

/** Minutes east of GMT that a time zone label states; null when it states none. */
const offsetMinutes = (label) => {
    const m = GMT_OFFSET.exec(String(label || ''));
    if (!m) return null;
    const minutes = Number(m[2]) * 60 + Number(m[3]);
    return m[1] === '-' ? -minutes : minutes;
};

/** The instant a wall-clock date + time is, read in [timezone]. */
const instantOf = (date, time, timezone) => {
    const d = DATE.exec(String(date || ''));
    const t = TIME.exec(String(time || ''));
    const offset = offsetMinutes(timezone);
    if (!d || !t || offset === null) return null;
    const utc = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]));
    return new Date(utc - offset * 60_000);
};

/** The wall-clock date + time an instant is, read in [timezone]. */
const wallClock = (instant, timezone) => {
    const offset = offsetMinutes(timezone);
    if (!instant || offset === null) return { date: null, time: null };
    const shifted = new Date(new Date(instant).getTime() + offset * 60_000);
    return {
        date: `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`,
        time: `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`,
    };
};

const listOf = (raw) => {
    let list = raw;
    if (typeof list === 'string') {
        try { list = JSON.parse(list); } catch { list = []; }
    }
    return Array.isArray(list) ? list : [];
};

/** The event, proven to belong to this client. */
const resolveEvent = async (clientId, rawId) => {
    const eventId = Number(rawId);
    if (!eventId) throw ApiError.badRequest('Please choose an event.');
    const event = await Event.findOne({
        where: { id: eventId, website_client_id: clientId },
        attributes: EVENT_ATTRS,
    });
    if (!event) throw ApiError.notFound('That event is not on your account.');
    return event;
};

/** A notification the caller wrote, or 404. */
const resolveNotification = async (clientId, id) => {
    const row = await EventNotification.findOne({
        where: { id: Number(id) || 0, website_client_id: clientId },
    });
    if (!row) throw ApiError.notFound('That notification was not found.');
    return row;
};

const shape = (row) => {
    const clock = wallClock(row.scheduled_at, row.timezone);
    return {
        id: row.id,
        event_id: row.event_id,
        title: row.title,
        message: row.message || '',
        image_url: row.image_url || null,
        audience: row.audience,
        audience_id: row.audience_id || null,
        participant_ids: listOf(row.participant_ids).map(Number).filter(Boolean),
        sides: listOf(row.sides),
        relationships: listOf(row.relationships),
        channels: listOf(row.channels),
        status: row.status,
        scheduled_at: row.scheduled_at || null,
        scheduled_date: clock.date,
        scheduled_time: clock.time,
        timezone: row.timezone || null,
        sent_at: row.sent_at || null,
        recipients_count: row.recipients_count,
        delivered_count: row.delivered_count,
        failed_count: row.failed_count,
        failed_reason: row.failed_reason || null,
        created_at: row.created_at,
    };
};

/** Who the stored audience is right now. */
const resolveAudience = async (eventId, fields) => {
    if (fields.audience === 'audience') return pushAudience.recipientsFor(eventId, fields.audience_id);
    const where = { event_id: eventId };
    if (fields.audience === 'specific') {
        const ids = listOf(fields.participant_ids).map(Number).filter(Boolean);
        if (!ids.length) return [];
        where.id = { [Op.in]: ids };
    } else if (fields.audience === 'groups') {
        const sides = listOf(fields.sides).filter((s) => SIDES.includes(s));
        const relationships = listOf(fields.relationships);
        // Both sides ticked = every side, including a participant with none.
        if (sides.length === 1) where.rsvp_side = sides[0];
        if (relationships.length) where.relationship = { [Op.in]: relationships };
    }
    return EventParticipant.findAll({ where, attributes: PARTICIPANT_ATTRS, order: [['name', 'ASC']] });
};

/**
 * The body as stored columns. A draft needs a title and nothing else; anything
 * that is going out is checked in full.
 */
const readFields = (body = {}, action) => {
    const draft = action === 'draft';

    const title = String(body.title ?? '').trim();
    if (!title) throw ApiError.badRequest('Please enter a notification title.');
    if (title.length > TITLE_MAX) {
        throw ApiError.badRequest(`The title can be at most ${TITLE_MAX} characters.`);
    }

    const message = String(body.message ?? '').trim();
    if (!message && !draft) throw ApiError.badRequest('Please write a message.');
    if (message.length > MESSAGE_MAX) {
        throw ApiError.badRequest(`The message can be at most ${MESSAGE_MAX} characters.`);
    }

    const image = String(body.image_url ?? '').trim();
    if (image && !MEDIA_URL.test(image)) throw ApiError.badRequest('That image is not valid.');

    const audience = AUDIENCES.includes(body.audience) ? body.audience : 'all';
    const audienceId = Number(body.audience_id) || null;
    const participantIds = [...new Set(listOf(body.participant_ids).map(Number).filter(Boolean))];
    const sides = [...new Set(listOf(body.sides).filter((s) => SIDES.includes(s)))];
    const relationships = [...new Set(
        listOf(body.relationships).map((r) => String(r).trim().slice(0, 60)).filter(Boolean),
    )];

    // An app build from before channels could be chosen sends none: push, as
    // it was then.
    const asked = body.channels === undefined ? ['push'] : listOf(body.channels);
    const channels = CHANNELS.filter((c) => asked.includes(c));

    if (!draft) {
        if (!channels.length) {
            throw ApiError.badRequest('Please choose In-App, Push Notification or both.');
        }
        if (audience === 'specific' && !participantIds.length) {
            throw ApiError.badRequest('Please choose at least one participant.');
        }
        if (audience === 'audience' && !audienceId) {
            throw ApiError.badRequest('Please choose an audience group.');
        }
        if (audience === 'groups' && !sides.length) {
            throw ApiError.badRequest('Please choose the bride side, the groom side or both.');
        }
    }

    return {
        title,
        message: message || null,
        image_url: image || null,
        audience,
        audience_id: audience === 'audience' ? audienceId : null,
        participant_ids: audience === 'specific' ? participantIds : null,
        sides: audience === 'groups' ? sides : null,
        relationships: audience === 'groups' ? relationships : null,
        channels,
    };
};

/** Date + time + zone of a scheduled send, proven to be in the future. */
const readSchedule = (body = {}) => {
    const timezone = String(body.timezone ?? '').trim().slice(0, 80);
    if (!body.scheduled_date || !body.scheduled_time || !timezone) {
        throw ApiError.badRequest('Please choose the date, the time and the time zone.');
    }
    const at = instantOf(body.scheduled_date, body.scheduled_time, timezone);
    if (!at) throw ApiError.badRequest('That date, time or time zone is not valid.');
    if (at.getTime() <= Date.now()) {
        throw ApiError.badRequest('That time has already passed. Choose a later time.');
    }
    return { scheduled_at: at, timezone };
};

/**
 * Send a notification that is already saved as 'sending': push it, write one
 * recipient row per participant, and put the outcome on the notification.
 *
 * The push runs BEFORE the rows are written so each row is inserted once with
 * its final status — one bulk insert, not an insert and then an update per
 * outcome (production is ~374ms a query).
 */
const deliver = async (notification, event) => {
    const participants = await resolveAudience(event.id, notification);
    if (!participants.length) {
        await notification.update({
            status: 'failed',
            failed_reason: 'Nobody matches the chosen audience.',
            recipients_count: 0,
        });
        return { recipients: 0, delivered: 0, failed: 0 };
    }

    // Rows written before channels could be chosen were push-only.
    const stored = listOf(notification.channels);
    const push = !stored.length || stored.includes('push');

    const clientIds = [...new Set(
        participants.map((p) => Number(p.participant_client_id)).filter(Boolean),
    )];
    const tokens = push && clientIds.length
        ? await ClientDeviceToken.findAll({
            where: { website_client_id: { [Op.in]: clientIds }, is_active: true },
            attributes: ['id', 'website_client_id', 'token'],
        })
        : [];

    /*
      Merge fields are filled PER GUEST (Jamal, 2026-12-09: "Hello {{guest_name}}" reached the
      phone as typed). One app account = its first participant row on the list. Guests whose
      text comes out identical share one send, so a message without variables is one batch.
    */
    const hostName = await hostNameOf(event);
    const guestOf = new Map();
    for (const p of participants) {
        const key = Number(p.participant_client_id);
        if (key && !guestOf.has(key)) guestOf.set(key, p);
    }
    const textFor = (clientId) => {
        const ctx = { guest: guestOf.get(clientId) || null, event, hostName };
        return { title: render(notification.title, ctx), body: render(notification.message || '', ctx) };
    };
    const groups = new Map();
    for (const t of tokens) {
        const text = textFor(Number(t.website_client_id));
        const key = `${text.title}\u0000${text.body}`;
        if (!groups.has(key)) groups.set(key, { ...text, tokens: [] });
        groups.get(key).tokens.push(t);
    }

    const results = (await Promise.all([...groups.values()].map((g) => pushSender.sendToTokens(g.tokens, {
        title: g.title,
        body: g.body,
        // FCM fetches the image itself, so only a full URL is of any use.
        imageUrl: /^https?:\/\//i.test(notification.image_url || '') ? notification.image_url : null,
        deepLink: `eventinvit://event/${event.id}`,
        data: {
            type: 'event_notification',
            event_notification_id: notification.id,
            event_id: event.id,
        },
    })))).flat();

    /* client id -> did any of their devices accept it, and if not, why. */
    const byToken = new Map(results.map((r) => [r.deviceTokenId, r]));
    const byClient = new Map();
    for (const t of tokens) {
        const key = Number(t.website_client_id);
        const outcome = byToken.get(t.id);
        const seen = byClient.get(key) || { ok: false, reason: null };
        if (outcome?.ok) seen.ok = true;
        else if (!seen.reason) seen.reason = outcome?.reason || null;
        byClient.set(key, seen);
    }

    const now = new Date();
    let delivered = 0;
    const rows = participants.map((p) => {
        const clientId = Number(p.participant_client_id) || null;
        const outcome = clientId ? byClient.get(clientId) : null;
        // Push ticked: a device accepted it. In-app only: they have the app
        // account the notification is saved against.
        const ok = push ? Boolean(outcome?.ok) : Boolean(clientId);
        if (ok) delivered += 1;
        return {
            notification_id: notification.id,
            event_id: event.id,
            participant_id: p.id,
            participant_client_id: clientId,
            status: ok ? 'sent' : 'failed',
            sent_at: ok ? now : null,
            failed_reason: ok
                ? null
                : String(
                    !clientId
                        ? 'Has not joined the app yet'
                        : outcome?.reason || 'No active device',
                ).slice(0, 255),
        };
    });

    for (let i = 0; i < rows.length; i += 500) {
        // eslint-disable-next-line no-await-in-loop
        await EventNotificationRecipient.bulkCreate(rows.slice(i, i + 500), { ignoreDuplicates: true });
    }

    /*
      The bell. One feed row per ACCOUNT (not per participant row — somebody on
      the list twice must not see it twice), in a single insert.
    */
    const accounts = [...new Set(rows.map((r) => r.participant_client_id).filter(Boolean))];
    await feed.notifyMany(accounts.map((clientId) => ({
        clientId,
        type: 'event_notification',
        title: textFor(clientId).title,
        body: textFor(clientId).body || null,
        eventId: event.id,
        companyId: event.company_id ?? null,
        link: `eventinvit://event/${event.id}`,
        meta: {
            event_notification_id: notification.id,
            image_url: notification.image_url || null,
            channels: stored.length ? stored : ['push'],
        },
    })));

    const failed = rows.length - delivered;
    /* Worth a line of its own when NOTHING went out for one shared reason
       (no Firebase config, say) — otherwise the counts tell the story. */
    const reasons = new Set(results.filter((r) => !r.ok).map((r) => r.reason));
    await notification.update({
        // Push ticked and no device accepted it: Failed (portal list, 2026-12-04), so it can be retried.
        status: push && !delivered ? 'failed' : 'sent',
        sent_at: now,
        recipients_count: rows.length,
        delivered_count: delivered,
        failed_count: failed,
        failed_reason: delivered ? null
            : String(reasons.size === 1 ? [...reasons][0] : (rows.find((r) => r.failed_reason)?.failed_reason || 'No device received it')).slice(0, 255),
    });

    return { recipients: rows.length, delivered, failed, push };
};

/** Save [fields] as a draft, a scheduled send, or send it now. */
const commit = async (clientId, event, existing, body) => {
    const action = ACTIONS.includes(body?.action) ? body.action : 'draft';
    const fields = readFields(body, action);

    if (action === 'draft') {
        const values = {
            ...fields, status: 'draft', scheduled_at: null, timezone: null, recipients_count: 0, failed_reason: null,
        };
        const row = existing
            ? await existing.update(values)
            : await EventNotification.create({
                ...values, event_id: event.id, website_client_id: clientId, company_id: event.company_id ?? null,
            });
        return { notification: shape(row), outcome: null };
    }

    const audience = await resolveAudience(event.id, fields);
    if (!audience.length) throw ApiError.badRequest('Nobody matches the chosen audience.');

    if (action === 'schedule') {
        const values = {
            ...fields, ...readSchedule(body), status: 'scheduled', failed_reason: null, recipients_count: audience.length,
        };
        const row = existing
            ? await existing.update(values)
            : await EventNotification.create({
                ...values, event_id: event.id, website_client_id: clientId, company_id: event.company_id ?? null,
            });
        return { notification: shape(row), outcome: null };
    }

    // A failed one sent again: its old recipient rows go, the new send writes fresh ones.
    if (existing && existing.status === 'failed') {
        await EventNotificationRecipient.destroy({ where: { notification_id: existing.id } });
    }
    const values = {
        ...fields, status: 'sending', scheduled_at: null, timezone: null, failed_reason: null, recipients_count: audience.length,
    };
    const row = existing
        ? await existing.update(values)
        : await EventNotification.create({
            ...values, event_id: event.id, website_client_id: clientId, company_id: event.company_id ?? null,
        });
    try {
        const outcome = await deliver(row, event);
        return { notification: shape(row), outcome };
    } catch (err) {
        logger.logError(err);
        await row.update({ status: 'failed', failed_reason: String(err.message).slice(0, 255) });
        throw err;
    }
};

const list = async (clientId, eventId) => {
    const event = await resolveEvent(clientId, eventId);
    const rows = await EventNotification.findAll({
        where: { event_id: event.id, website_client_id: clientId },
        order: [['created_at', 'DESC'], ['id', 'DESC']],
    });
    const names = await pushAudience.namesFor(rows.map((r) => r.audience_id));
    return {
        notifications: rows.map((r) => ({ ...shape(r), audience_name: r.audience_id ? names.get(r.audience_id) || null : null })),
    };
};

const getOne = async (clientId, id) => {
    const row = await resolveNotification(clientId, id);
    const names = await pushAudience.namesFor([row.audience_id]);
    return { ...shape(row), audience_name: row.audience_id ? names.get(row.audience_id) || null : null };
};

const create = async (clientId, eventId, body) => {
    const event = await resolveEvent(clientId, eventId);
    return commit(clientId, event, null, body);
};

const update = async (clientId, id, body) => {
    const row = await resolveNotification(clientId, id);
    if (!EDITABLE.includes(row.status)) {
        throw ApiError.badRequest('A notification that has been sent cannot be edited.');
    }
    const event = await resolveEvent(clientId, row.event_id);
    return commit(clientId, event, row, body);
};

const reschedule = async (clientId, id, body) => {
    const row = await resolveNotification(clientId, id);
    if (row.status !== 'scheduled') {
        throw ApiError.badRequest('Only a scheduled notification can be rescheduled.');
    }
    // Conditional, so a send the scheduler has just claimed is not moved.
    const [moved] = await EventNotification.update(
        readSchedule(body),
        { where: { id: row.id, status: 'scheduled' } },
    );
    if (!moved) throw ApiError.badRequest('That notification is already being sent.');
    return shape(await row.reload());
};

const remove = async (clientId, id) => {
    const row = await resolveNotification(clientId, id);
    if (row.status === 'sending') {
        throw ApiError.badRequest('That notification is being sent. Try again in a moment.');
    }
    await row.destroy();
    return { id: row.id };
};

/** Cancel Schedule: back to Drafts, not sent at the scheduled time. */
const cancelSchedule = async (clientId, id) => {
    const row = await resolveNotification(clientId, id);
    if (row.status !== 'scheduled') throw ApiError.badRequest('Only a scheduled notification can be cancelled.');
    const [moved] = await EventNotification.update(
        { status: 'draft', scheduled_at: null, timezone: null },
        { where: { id: row.id, status: 'scheduled' } },
    );
    if (!moved) throw ApiError.badRequest('That notification is already being sent.');
    return shape(await row.reload());
};

/** Retry a failed notification: sent again, now, to the same audience. */
const retry = async (clientId, id) => {
    const row = await resolveNotification(clientId, id);
    if (row.status !== 'failed') throw ApiError.badRequest('Only a failed notification can be retried.');
    const event = await resolveEvent(clientId, row.event_id);
    const [claimed] = await EventNotification.update(
        { status: 'sending', failed_reason: null },
        { where: { id: row.id, status: 'failed' } },
    );
    if (!claimed) throw ApiError.badRequest('That notification is already being sent.');
    await EventNotificationRecipient.destroy({ where: { notification_id: row.id } });
    await row.reload();
    try {
        const outcome = await deliver(row, event);
        return { notification: shape(row), outcome };
    } catch (err) {
        logger.logError(err);
        await row.update({ status: 'failed', failed_reason: String(err.message).slice(0, 255) });
        throw err;
    }
};

/**
 * Who Send Test can reach (Jamal, 2026-12-09). The app is for GUESTS — an organizer on the web
 * portal usually has no app on day one — so the recipients are:
 *   guests  — this event's guests who joined the app (e.g. the organizer added as a guest, family);
 *   devices — the organizer's own app devices, if they have any.
 */
const testDevices = async (clientId, eventId) => {
    const event = await resolveEvent(clientId, eventId);
    const [mine, joined] = await Promise.all([
        ClientDeviceToken.findAll({
            where: { website_client_id: clientId, is_active: true },
            attributes: ['id', 'platform', 'device_name', 'last_seen_at'],
            order: [['last_seen_at', 'DESC']],
        }),
        EventParticipant.findAll({
            where: { event_id: event.id, participant_client_id: { [Op.ne]: null } },
            attributes: ['id', 'name', 'relationship', 'participant_client_id'],
            order: [['name', 'ASC']],
        }),
    ]);
    const tokens = joined.length
        ? await ClientDeviceToken.findAll({
            where: { website_client_id: { [Op.in]: [...new Set(joined.map((p) => Number(p.participant_client_id)))] }, is_active: true },
            attributes: ['website_client_id', 'last_seen_at'],
        })
        : [];
    const seen = new Map();
    for (const t of tokens) {
        const k = Number(t.website_client_id);
        const was = seen.get(k) || { count: 0, last: null };
        was.count += 1;
        if (!was.last || new Date(t.last_seen_at) > new Date(was.last)) was.last = t.last_seen_at;
        seen.set(k, was);
    }
    const guests = [];
    const once = new Set();
    for (const p of joined) {
        const k = Number(p.participant_client_id);
        if (!seen.has(k) || once.has(k)) continue;
        once.add(k);
        guests.push({
            participant_id: p.id, name: p.name, relationship: p.relationship || null,
            is_me: k === Number(clientId), devices: seen.get(k).count, last_seen_at: seen.get(k).last || null,
        });
    }
    return {
        devices: mine.map((d) => ({
            id: d.id, platform: d.platform, device_name: d.device_name || null, last_seen_at: d.last_seen_at || null,
        })),
        guests,
    };
};

/**
 * Send Test: ONE recipient, nothing saved, nobody else gets it.
 *   participant_id — a guest of THIS event who has the app; filled with that guest's own details.
 *   otherwise      — the organizer's own devices (`device_id` = one of them).
 */
const sendTest = async (clientId, eventId, body = {}) => {
    const event = await resolveEvent(clientId, eventId);
    const title = String(body.title ?? '').trim();
    if (!title) throw ApiError.badRequest('Please enter a notification title.');
    const message = String(body.message ?? '').trim();
    const hostName = await hostNameOf(event);

    let tokens;
    let guest;
    if (Number(body.participant_id)) {
        guest = await EventParticipant.findOne({
            where: { id: Number(body.participant_id), event_id: event.id },
            attributes: PARTICIPANT_ATTRS,
        });
        if (!guest) throw ApiError.notFound('That guest is not on this event.');
        if (!guest.participant_client_id) {
            throw ApiError.badRequest(`${guest.name} has not joined the EventInvit app yet, so a test cannot reach them.`);
        }
        tokens = await ClientDeviceToken.findAll({
            where: { website_client_id: guest.participant_client_id, is_active: true },
            attributes: ['id', 'website_client_id', 'token'],
        });
        if (!tokens.length) throw ApiError.badRequest(`${guest.name} has no phone signed in to the EventInvit app right now.`);
    } else {
        const where = { website_client_id: clientId, is_active: true };
        if (Number(body.device_id)) where.id = Number(body.device_id);
        tokens = await ClientDeviceToken.findAll({ where, attributes: ['id', 'website_client_id', 'token'] });
        if (!tokens.length) {
            throw ApiError.badRequest('Choose a guest who has the EventInvit app. To test on your own phone, add yourself as a guest and join the event in the app.');
        }
        // Their own guest row on this event if they have one, else just their name.
        guest = await EventParticipant.findOne({
            where: { event_id: event.id, participant_client_id: clientId }, attributes: PARTICIPANT_ATTRS,
        }) || { name: (await WebsiteClient.findByPk(clientId, { attributes: ['name'] }))?.name || 'Guest' };
    }

    const image = String(body.image_url ?? '').trim();
    const ctx = { guest, event, hostName };
    const results = await pushSender.sendToTokens(tokens, {
        title: render(title, ctx).slice(0, TITLE_MAX),
        body: render(message, ctx).slice(0, MESSAGE_MAX),
        imageUrl: /^https?:\/\//i.test(image) ? image : null,
        deepLink: `eventinvit://event/${event.id}`,
        data: { type: 'event_notification_test', event_id: event.id },
    });
    const delivered = results.filter((r) => r.ok).length;
    if (!delivered) {
        throw ApiError.badRequest(`The test could not be delivered: ${results[0]?.reason || 'no device accepted it'}.`);
    }
    return { devices: tokens.length, delivered, recipient: guest?.name || null };
};

/**
 * What Select Audience picks from: the event's participants (for Specific
 * Participants), and the sides and relations they actually have (for
 * Participant Groups) with how many are in each.
 */
const audienceOptions = async (clientId, eventId) => {
    const event = await resolveEvent(clientId, eventId);
    const participants = await resolveAudience(event.id, { audience: 'all' });

    const sides = { bride: 0, groom: 0 };
    const relationships = new Map();
    for (const p of participants) {
        if (SIDES.includes(p.rsvp_side)) sides[p.rsvp_side] += 1;
        const relation = String(p.relationship || '').trim();
        if (relation) relationships.set(relation, (relationships.get(relation) || 0) + 1);
    }

    return {
        total: participants.length,
        sides: SIDES.map((key) => ({ key, count: sides[key] })),
        relationships: [...relationships.entries()]
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([name, count]) => ({ name, count })),
        participants: participants.map((p) => ({
            id: p.id,
            name: p.name,
            photo: p.photo || null,
            side: p.rsvp_side || null,
            relationship: p.relationship || null,
            has_app: Boolean(p.participant_client_id),
        })),
    };
};

const uploadImage = async (clientId, eventId, file) => {
    if (!file || !file.buffer) throw ApiError.badRequest('Please choose an image to upload.');
    const event = await resolveEvent(clientId, eventId);
    if (!IMAGE_MIMES.includes(file.mimetype)) {
        throw ApiError.badRequest('Please choose a JPG, PNG or WEBP image.');
    }
    const client = await WebsiteClient.findByPk(clientId, { attributes: ['company_id'] });
    const stored = await mediaService.upload(
        file, { folder: `event-notifications/${event.id}` }, event.company_id || client?.company_id || 1,
    );
    if (!stored || !stored.url) throw ApiError.badRequest('That image could not be stored.');
    return { url: stored.url };
};

/**
 * The scheduler's way in: send every scheduled notification whose time has
 * come. Each is claimed with a conditional update first, so two ticks (or two
 * server instances) cannot both send it.
 */
const sendDue = async () => {
    const due = await EventNotification.findAll({
        where: { status: 'scheduled', scheduled_at: { [Op.ne]: null, [Op.lte]: new Date() } },
        order: [['scheduled_at', 'ASC']],
        limit: 25,
    });

    let fired = 0;
    for (const row of due) {
        /* eslint-disable no-await-in-loop */
        const [claimed] = await EventNotification.update(
            { status: 'sending' },
            { where: { id: row.id, status: 'scheduled' } },
        );
        if (!claimed) continue;
        fired += 1;
        try {
            const event = await Event.findByPk(row.event_id, { attributes: EVENT_ATTRS });
            if (!event) throw new Error('The event of this notification no longer exists.');
            await row.reload();
            const outcome = await deliver(row, event);
            // Not `logActivity`: that writes `activity_logs`, whose user_id is an
            // admin user — the scheduler has none.
            logger.info('Scheduled event notification sent', { id: row.id, ...outcome });
        } catch (err) {
            logger.logError(err);
            await EventNotification.update(
                { status: 'failed', failed_reason: String(err.message).slice(0, 255) },
                { where: { id: row.id } },
            );
        }
        /* eslint-enable no-await-in-loop */
    }
    return { fired };
};

module.exports = {
    MAX_IMAGE_BYTES,
    IMAGE_MIMES,
    list,
    getOne,
    create,
    update,
    reschedule,
    remove,
    cancelSchedule,
    retry,
    testDevices,
    sendTest,
    audienceOptions,
    uploadImage,
    sendDue,
    PUSH_FIELDS,
    render,
    // Exported for the tests — the time zone arithmetic is the part worth locking.
    instantOf,
    wallClock,
    offsetMinutes,
};
