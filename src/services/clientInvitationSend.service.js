const crypto = require('crypto');
const { Sequelize, sequelize, Event, Guest, GuestGroup, InvitationSend } = require('../models');
const { Op } = Sequelize;
const ApiError = require('../utils/apiError');

/**
 * Invitations flow — step 3 "Share with Guests" and step 4 "Track Responses"
 * (Jamal's design, 2026-11-18).
 *
 * WHO: the host's phone-book guests of ONE event (`guests.event_id`), picked by
 * group or one by one. Not event participants — a participant is somebody who
 * already scanned the QR, and an invitation goes to people who have not.
 *
 * WHAT IS SAVED: one `invitation_sends` row per guest per send, and the guest is
 * stamped invited (`invited_at`, `invite_channels`, `invite_message`) exactly as
 * the Share Event popup's Send does.
 *
 * EMAIL IS DELIVERED (Jamal, 2026-12-09): each guest gets the message with the
 * placeholders filled, through SES; the row becomes `sent` or `failed` and the
 * organizer gets the invitation_delivery_report. A scheduled email is sent by
 * eventNotificationScheduler (deliverDue) when its time comes.
 * WHATSAPP IS NOT YET (no WhatsApp Business account): written as `recorded`,
 * never `sent`.
 *
 * No RSVP anywhere here (Jamal: "don't use RSVP in the list page"). "Joined" =
 * the guest has scanned the QR and become a participant of the event.
 */

const CHANNELS = ['whatsapp', 'email'];
const STATUSES = ['recorded', 'scheduled', 'sent', 'delivered', 'failed'];
const MAX_MESSAGE = 1000;

/** The host's event, or a 404 that does not confirm somebody else's. */
const ownEvent = async (clientId, rawId) => {
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0) throw ApiError.badRequest('Choose an event.');
    const event = await Event.findOne({
        where: { id, website_client_id: clientId },
        attributes: EVENT_ATTRS,
    });
    if (!event) throw ApiError.notFound('Event not found.');
    return event;
};

const EVENT_ATTRS = ['id', 'name', 'host_one', 'host_two', 'start_date', 'start_time', 'end_date', 'end_time',
    'venue_name', 'venue_address', 'venue_landmark', 'venue_map_link', 'organizer', 'contact_phone',
    'contact_email', 'invitation_image', 'event_category_id', 'qr_token'];

/* ── Email delivery (Jamal, 2026-12-09: "send by email … we have to do that") ── */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const prettyDate = (d) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ''));
    return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '';
};
const prettyTime = (t) => {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
    if (!m) return '';
    const h = Number(m[1]);
    return `${String(h % 12 || 12).padStart(2, '0')}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
};
const portalUrl = () => require('./notificationEmail.service').portalUrl();
const inviteLink = (event) => (event.qr_token ? `${portalUrl()}/e/${event.qr_token}` : '');
const eventCode = (event) => {
    const d = String(event.start_date || '').replace(/-/g, '').slice(0, 8);
    return d ? `EVT${d}-${String(event.id).padStart(3, '0')}` : '';
};

/** The same placeholders the Share with Guests screen offers (share-guests.tsx). */
const placeholderValues = (event, guest) => {
    const venueName = event.venue_name || '';
    const venueAddress = event.venue_address || '';
    return {
        guest_name: guest.name || '',
        event_name: event.name || '',
        couple_names: [event.host_one, event.host_two].filter(Boolean).join(' & '),
        groom_name: event.host_one || '',
        bride_name: event.host_two || '',
        event_date: prettyDate(event.start_date),
        event_time: prettyTime(event.start_time),
        end_date: prettyDate(event.end_date),
        end_time: prettyTime(event.end_time),
        venue: [venueName, venueAddress].filter(Boolean).join(', '),
        venue_name: venueName,
        venue_address: venueAddress,
        venue_landmark: event.venue_landmark || '',
        map_link: event.venue_map_link || '',
        organizer: event.organizer || '',
        contact_phone: event.contact_phone || '',
        contact_email: event.contact_email || '',
        event_code: eventCode(event),
        invitation_link: inviteLink(event),
    };
};

/** Fills {placeholders}; a line whose placeholders are all empty is dropped (as on screen). */
const renderInvite = (text, values) => String(text || '').split('\n').map((line) => {
    const keys = [...line.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((k) => k in values);
    if (keys.length && keys.every((k) => !values[k])) return null;
    return line.replace(/\{(\w+)\}/g, (all, k) => (k in values ? values[k] : all));
}).filter((l) => l !== null).join('\n');

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const linkify = (html) => html.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:#e6007e">$1</a>');
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

const buildInviteEmail = (event, guest, subject, message) => {
    const { wrapWithBaseTemplate } = require('../utils/baseEmailTemplate');
    const values = placeholderValues(event, guest);
    const body = renderInvite(message, values);
    const img = /^https?:\/\//i.test(event.invitation_image || '')
        ? `<p style="margin:0 0 20px"><img src="${esc(event.invitation_image)}" alt="${esc(event.name)}" style="max-width:100%;border-radius:8px"></p>`
        : '';
    const link = values.invitation_link;
    const button = link
        ? `<p style="margin:24px 0"><a href="${esc(link)}" style="background:#e6007e;color:#fff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block">Open your invitation</a></p>`
        : '';
    const replyTo = EMAIL_RE.test(event.contact_email || '') ? event.contact_email : '';
    return {
        subject: renderInvite(subject, values).replace(/\s+/g, ' ').trim() || event.name,
        html: wrapWithBaseTemplate(`${img}<div style="font-size:15px">${linkify(esc(body).replace(/\n/g, '<br>'))}</div>${button}`, {
            appName: 'EventInvit', appUrl: portalUrl(), primaryColor: '#e6007e', replyTo,
        }),
        replyTo: replyTo || undefined,
        fromName: (values.couple_names || event.name || 'EventInvit').slice(0, 60),
    };
};

const FROM_ADDRESS = () => process.env.INVITATION_FROM_EMAIL || 'invitations@eventinvit.in';

/**
 * The admin Message Template linked to "Invitation sent" (trigger invitation_send) for
 * this event's category, when it is active and switched on for the event (Jamal,
 * 2026-12-14: "Wedding Invitation goes by template"). null = use the built-in email.
 */
const invitationTemplate = async (event) => {
    const trigger = require('./notificationTrigger.service');
    const t = await trigger.findApplicableTemplate('invitation_send', event).catch(() => null);
    if (!t) return null;
    return (await trigger.isTemplateEnabledForEvent(event.id, t.id)) ? t : null;
};
const templateHasEmail = (t) => !!t && Array.isArray(t.channels) && t.channels.includes('email') && !!t.email_subject && !!t.email_body;

/** The invitation email built from the admin template: {{placeholders}} + the organizer's own note. */
const buildTemplateEmail = (template, event, guest, message) => {
    const templates = require('./notificationTemplate.service');
    const values = placeholderValues(event, guest);
    const all = {
        ...values,
        qr_link: values.invitation_link,
        personal_message: renderInvite(message, values),
    };
    // Replies to an invitation go to the host (event contact email) first, else the template's reply-to.
    const replyTo = EMAIL_RE.test(event.contact_email || '') ? event.contact_email
        : (EMAIL_RE.test(template.email_reply_to || '') ? template.email_reply_to : '');
    return {
        subject: templates.fillValues(template.email_subject, all, { blank: true }).replace(/\s+/g, ' ').trim() || event.name,
        html: templates.buildEmailHtml(template, all, { blank: true }),
        fromName: (template.email_sender_name || values.couple_names || event.name || 'EventInvit').slice(0, 60),
        fromAddress: EMAIL_RE.test(template.email_sender_email || '') ? template.email_sender_email : FROM_ADDRESS(),
        replyTo: replyTo || undefined,
    };
};

/**
 * Emails the given invitation_sends rows (channel email) and marks each sent or
 * failed. Then the organizer gets the invitation_delivery_report. Returns counts.
 */
const deliverEmails = async (client, event, rows) => {
    if (!rows.length) return { sent: 0, failed: 0 };
    const emailSender = require('./emailSender.service');
    const guests = await Guest.findAll({
        where: { id: { [Op.in]: rows.map((r) => r.guest_id) } },
        attributes: ['id', 'name', 'email'],
        paranoid: false,
    });
    const byId = new Map(guests.map((g) => [g.id, g]));
    const template = await invitationTemplate(event);
    const useTemplate = templateHasEmail(template);
    const sentIds = [];
    const failed = [];
    const queue = [...rows];
    const worker = async () => {
        for (let r = queue.shift(); r; r = queue.shift()) {
            const g = byId.get(r.guest_id);
            try {
                if (!g || !g.email) throw new Error('Guest has no email address.');
                if (useTemplate) {
                    const t = buildTemplateEmail(template, event, g, r.message);
                    await emailSender.sendDirect({
                        to: g.email, subject: t.subject, body: t.html,
                        fromName: t.fromName, fromAddress: t.fromAddress, replyTo: t.replyTo,
                    });
                } else {
                    const mail = buildInviteEmail(event, g, r.subject || event.name, r.message);
                    await emailSender.sendDirect({
                        to: g.email, subject: mail.subject, body: mail.html,
                        fromName: mail.fromName, fromAddress: FROM_ADDRESS(), replyTo: mail.replyTo,
                    });
                }
                sentIds.push(r.id);
            } catch (err) {
                failed.push({ id: r.id, reason: String(err.message || 'Could not send').slice(0, 250) });
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(5, rows.length) }, worker));

    const now = new Date();
    if (sentIds.length) {
        await InvitationSend.update({ status: 'sent', sent_at: now, failed_reason: null }, { where: { id: { [Op.in]: sentIds } } });
    }
    for (const f of failed) {
        await InvitationSend.update({ status: 'failed', failed_reason: f.reason }, { where: { id: f.id } });
    }

    // Guests already in the app also get the template's In-app / Push (no second email).
    if (template) {
        const invitedIds = rows.map((r) => r.guest_id);
        const { EventParticipant } = require('../models');
        const joined = await EventParticipant.findAll({
            where: { event_id: event.id, guest_id: { [Op.in]: invitedIds }, participant_client_id: { [Op.ne]: null } },
            attributes: ['id', 'name', 'participant_client_id'],
        }).catch(() => []);
        if (joined.length) {
            const values = placeholderValues(event, {});
            require('./notificationTrigger.service').notifyGuests('invitation_send', {
                eventId: event.id,
                guests: joined,
                values: { ...values, qr_link: values.invitation_link },
                link: values.invitation_link || null,
                skipEmail: true,
            });
        }
    }

    const mail = require('./notificationEmail.service');
    mail.notifyClient('invitation_delivery_report', client, {
        eventId: event.id,
        eventCategoryId: event.event_category_id,
        link: `/dashboard/events/${event.id}`,
        values: {
            event_name: event.name,
            sent: String(rows.length),
            delivered: String(sentIds.length),
            failed: String(failed.length),
            event_link: `${mail.portalUrl()}/dashboard/events/${event.id}`,
        },
    });
    return { sent: sentIds.length, failed: failed.length };
};

/** Scheduler (every minute): email the scheduled invitations whose time has come. */
const deliverDue = async () => {
    const due = await InvitationSend.findAll({
        where: { channel: 'email', status: 'scheduled', scheduled_at: { [Op.lte]: new Date() } },
        limit: 200,
        order: [['scheduled_at', 'ASC']],
    });
    if (!due.length) return 0;
    // Claim first so a second run never sends the same row twice.
    const [claimed] = await InvitationSend.update(
        { status: 'recorded' },
        { where: { id: { [Op.in]: due.map((r) => r.id) }, status: 'scheduled' } },
    );
    if (!claimed) return 0;
    const { WebsiteClient } = require('../models');
    const groups = new Map();
    for (const r of due) {
        const k = `${r.website_client_id}:${r.event_id}`;
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(r);
    }
    for (const list of groups.values()) {
        const { website_client_id: clientId, event_id: eventId } = list[0];
        const [client, event] = await Promise.all([
            WebsiteClient.findByPk(clientId, { attributes: ['id', 'name', 'email'] }),
            Event.findOne({ where: { id: eventId, website_client_id: clientId }, attributes: EVENT_ATTRS }),
        ]);
        if (!client || !event) {
            await InvitationSend.update({ status: 'failed', failed_reason: 'Event or account no longer exists.' },
                { where: { id: { [Op.in]: list.map((r) => r.id) } } });
            continue;
        }
        const now = new Date();
        await Guest.update(
            { invited_at: now, invite_channels: ['email'], invite_message: String(list[0].message || '').slice(0, 1000) },
            { where: { website_client_id: clientId, id: { [Op.in]: list.map((r) => r.guest_id) } } },
        );
        await deliverEmails(client, event, list);
    }
    return due.length;
};

/** Can this guest be reached on this channel? */
const reachable = (g, channel) => (channel === 'email' ? Boolean(g.email) : Boolean(g.whatsapp || g.mobile));

/**
 * "Joined" per guest: a participant row of this event linked to the guest, or
 * with the same mobile (last 10 digits) — the same match the Guests list uses.
 */
const joinedSql = (eventId) => `EXISTS (SELECT 1 FROM event_participants p
    WHERE p.event_id = ${Number(eventId)} AND p.deleted_at IS NULL
      AND (p.guest_id = g.id
           OR (CHAR_LENGTH(REGEXP_REPLACE(IFNULL(g.mobile, ''), '[^0-9]', '')) >= 7
               AND RIGHT(REGEXP_REPLACE(IFNULL(p.mobile, ''), '[^0-9]', ''), 10)
                 = RIGHT(REGEXP_REPLACE(g.mobile, '[^0-9]', ''), 10))))`;

/* ── Step 3: who can be picked ─────────────────────────────────────────── */

/**
 * The event's guests (every one, light fields) and the host's groups with how
 * many of this event's guests are in each. One call for the whole step.
 */
const getAudience = async (client, { eventId } = {}) => {
    const event = await ownEvent(client.id, eventId);
    const [guests, groups] = await Promise.all([
        Guest.findAll({
            where: { website_client_id: client.id, event_id: event.id },
            attributes: ['id', 'name', 'email', 'dial_code', 'mobile', 'whatsapp', 'group_id', 'invited_at'],
            order: [['name', 'ASC']],
        }),
        GuestGroup.findAll({
            where: { website_client_id: client.id },
            attributes: ['id', 'name', 'color'],
            order: [['name', 'ASC']],
        }),
    ]);
    const countByGroup = new Map();
    for (const g of guests) if (g.group_id) countByGroup.set(g.group_id, (countByGroup.get(g.group_id) || 0) + 1);
    const groupById = new Map(groups.map((g) => [g.id, g]));
    return {
        event: { id: event.id, name: event.name },
        groups: groups
            .map((g) => ({ id: g.id, name: g.name, color: g.color, guest_count: countByGroup.get(g.id) || 0 }))
            // Only groups that hold somebody of THIS event; an empty one cannot be invited.
            .filter((g) => g.guest_count > 0),
        guests: guests.map((g) => ({
            id: g.id,
            name: g.name,
            email: g.email,
            dial_code: g.dial_code,
            mobile: g.mobile,
            whatsapp: g.whatsapp,
            invited_at: g.invited_at,
            group: g.group_id && groupById.get(g.group_id)
                ? { id: g.group_id, name: groupById.get(g.group_id).name, color: groupById.get(g.group_id).color }
                : null,
        })),
        // Email goes out for real (SES); WhatsApp is still only recorded.
        delivery_connected: false,
        email_connected: true,
    };
};

/* ── Step 3: send (= record) ───────────────────────────────────────────── */

const send = async (client, body = {}) => {
    const event = await ownEvent(client.id, body.event_id);

    const channel = String(body.channel || '').toLowerCase();
    if (!CHANNELS.includes(channel)) throw ApiError.badRequest('Choose WhatsApp or Email.');

    const message = String(body.message || '').trim();
    if (!message) throw ApiError.badRequest('Please write the invitation message.');
    if (message.length > MAX_MESSAGE) throw ApiError.badRequest(`The message can be at most ${MAX_MESSAGE} characters.`);

    const subject = String(body.subject || '').trim().slice(0, 255) || null;
    if (channel === 'email' && !subject) throw ApiError.badRequest('Please enter the email subject.');

    let scheduledAt = null;
    if (body.scheduled_at) {
        scheduledAt = new Date(body.scheduled_at);
        if (Number.isNaN(scheduledAt.getTime())) throw ApiError.badRequest('That is not a valid date and time.');
        // A time already past is a mistake, not "send now".
        if (scheduledAt.getTime() < Date.now() - 60_000) throw ApiError.badRequest('That time has already passed. Choose a later time.');
    }

    // Groups and individuals may be combined ("by Group or Individuals, or both").
    const groupIds = (Array.isArray(body.group_ids) ? body.group_ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
    const guestIds = (Array.isArray(body.guest_ids) ? body.guest_ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
    if (!groupIds.length && !guestIds.length) throw ApiError.badRequest('Choose at least one group or guest.');

    const or = [];
    if (groupIds.length) or.push({ group_id: { [Op.in]: groupIds } });
    if (guestIds.length) or.push({ id: { [Op.in]: guestIds } });
    const picked = await Guest.findAll({
        where: { website_client_id: client.id, event_id: event.id, [Op.or]: or },
        attributes: ['id', 'name', 'email', 'mobile', 'whatsapp'],
    });

    const eligible = picked.filter((g) => reachable(g, channel));
    const skipped = picked.length - eligible.length;
    if (!eligible.length) {
        throw ApiError.badRequest(picked.length
            ? `None of the ${picked.length} selected guests has ${channel === 'email' ? 'an email address' : 'a mobile number'}.`
            : 'No guests match that selection.');
    }

    const now = new Date();
    const batchKey = crypto.randomBytes(12).toString('hex');
    const status = scheduledAt ? 'scheduled' : 'recorded';

    const rows = await sequelize.transaction(async (t) => {
        const created = await InvitationSend.bulkCreate(eligible.map((g) => ({
            website_client_id: client.id,
            event_id: event.id,
            guest_id: g.id,
            batch_key: batchKey,
            channel,
            subject,
            message,
            status,
            scheduled_at: scheduledAt,
            sent_at: scheduledAt ? null : now,
        })), { transaction: t });

        // Stamped now only when it goes now — a scheduled invite has not reached anybody yet.
        if (!scheduledAt) {
            await Guest.update(
                { invited_at: now, invite_channels: [channel], invite_message: message.slice(0, 1000) },
                { where: { website_client_id: client.id, id: { [Op.in]: eligible.map((g) => g.id) } }, transaction: t },
            );
        }
        return created;
    });

    // Email now = really sent; WhatsApp stays `recorded` until a provider is connected.
    let outcome = null;
    if (channel === 'email' && !scheduledAt) outcome = await deliverEmails(client, event, rows);

    return {
        batch_key: batchKey,
        channel,
        status: outcome ? (outcome.sent ? 'sent' : 'failed') : status,
        recipients: eligible.length,
        delivered: outcome ? outcome.sent : 0,
        failed: outcome ? outcome.failed : 0,
        skipped,
        scheduled_at: scheduledAt,
        sent_at: scheduledAt ? null : now,
        delivery_connected: channel === 'email',
    };
};

/* ── Step 4: the list ──────────────────────────────────────────────────── */

const list = async (client, query = {}) => {
    const event = await ownEvent(client.id, query.event_id);
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));

    const where = { website_client_id: client.id, event_id: event.id };
    if (CHANNELS.includes(query.channel)) where.channel = query.channel;
    if (STATUSES.includes(query.status)) where.status = query.status;

    const search = String(query.search || '').trim();
    if (search) {
        const like = `%${search}%`;
        where.guest_id = {
            [Op.in]: Sequelize.literal(`(SELECT gs.id FROM guests gs
                WHERE gs.website_client_id = ${Number(client.id)} AND gs.deleted_at IS NULL
                  AND (gs.name LIKE ${sequelize.escape(like)} OR gs.email LIKE ${sequelize.escape(like)}
                       OR gs.mobile LIKE ${sequelize.escape(like)}))`),
        };
    }

    const { rows, count } = await InvitationSend.findAndCountAll({
        where,
        order: [['created_at', 'DESC'], ['id', 'DESC']],
        offset: (page - 1) * limit,
        limit,
    });

    // The page's guests in one query, with "joined".
    const ids = [...new Set(rows.map((r) => r.guest_id))];
    const guestById = new Map();
    if (ids.length) {
        const [guests] = await sequelize.query(
            `SELECT g.id, g.name, g.email, g.dial_code, g.mobile, g.whatsapp, g.group_id,
                    gg.name AS group_name, gg.color AS group_color,
                    ${joinedSql(event.id)} AS joined
               FROM guests g
               LEFT JOIN guest_groups gg ON gg.id = g.group_id
              WHERE g.id IN (${ids.map(Number).join(',')})`,
        );
        for (const g of guests) guestById.set(Number(g.id), g);
    }

    return {
        rows: rows.map((r) => {
            const g = guestById.get(Number(r.guest_id));
            return {
                id: r.id,
                batch_key: r.batch_key,
                channel: r.channel,
                subject: r.subject,
                message: r.message,
                status: r.status,
                scheduled_at: r.scheduled_at,
                sent_at: r.sent_at,
                delivered_at: r.delivered_at,
                opened_at: r.opened_at,
                failed_reason: r.failed_reason,
                created_at: r.created_at,
                guest: g
                    ? {
                        id: Number(g.id), name: g.name, email: g.email, dial_code: g.dial_code,
                        mobile: g.mobile, whatsapp: g.whatsapp,
                        group: g.group_id ? { id: Number(g.group_id), name: g.group_name, color: g.group_color } : null,
                        joined: Boolean(Number(g.joined)),
                    }
                    // The guest was deleted after the send; the row still tells what was sent.
                    : null,
            };
        }),
        pagination: { page, limit, totalItems: count, totalPages: Math.max(1, Math.ceil(count / limit)) },
        stats: await stats(client.id, event.id),
        delivery_connected: false,
    };
};

/** The four cards and the Delivery Snapshot, for the whole event (never the filtered page). */
const stats = async (clientId, eventId) => {
    const [[totals]] = await sequelize.query(
        `SELECT COUNT(*) AS total,
                SUM(s.status <> 'scheduled') AS shared,
                SUM(s.status IN ('sent','delivered')) AS sent,
                SUM(s.status = 'delivered') AS delivered,
                SUM(s.status = 'scheduled') AS scheduled,
                SUM(s.status = 'failed') AS failed,
                SUM(s.channel = 'whatsapp') AS whatsapp,
                SUM(s.channel = 'email') AS email,
                COUNT(DISTINCT s.guest_id) AS guests
           FROM invitation_sends s
          WHERE s.website_client_id = :clientId AND s.event_id = :eventId AND s.deleted_at IS NULL`,
        { replacements: { clientId, eventId } },
    );
    const [[joined]] = await sequelize.query(
        `SELECT COUNT(*) AS n FROM guests g
          WHERE g.deleted_at IS NULL AND g.website_client_id = :clientId
            AND g.id IN (SELECT s.guest_id FROM invitation_sends s
                          WHERE s.event_id = :eventId AND s.deleted_at IS NULL)
            AND ${joinedSql(eventId)}`,
        { replacements: { clientId, eventId } },
    );
    const n = (v) => Number(v) || 0;
    return {
        total: n(totals.total),
        shared: n(totals.shared),
        sent: n(totals.sent),
        delivered: n(totals.delivered),
        scheduled: n(totals.scheduled),
        failed: n(totals.failed),
        guests: n(totals.guests),
        joined: n(joined.n),
        by_channel: { whatsapp: n(totals.whatsapp), email: n(totals.email) },
    };
};

/* ── Step 4: row actions ───────────────────────────────────────────────── */

const ownRow = async (clientId, id) => {
    const row = await InvitationSend.findOne({ where: { id: Number(id) || 0, website_client_id: clientId } });
    if (!row) throw ApiError.notFound('Invitation not found.');
    return row;
};

/** Resend Invitation: a new row for the same guest, channel and message, now. */
const resend = async (client, id) => {
    const row = await ownRow(client.id, id);
    const guest = await Guest.findOne({
        where: { id: row.guest_id, website_client_id: client.id },
        attributes: ['id', 'email', 'mobile', 'whatsapp'],
    });
    if (!guest) throw ApiError.badRequest('That guest has been removed.');
    if (!reachable(guest, row.channel)) {
        throw ApiError.badRequest(`This guest has no ${row.channel === 'email' ? 'email address' : 'mobile number'} any more.`);
    }
    const now = new Date();
    const created = await sequelize.transaction(async (t) => {
        const r = await InvitationSend.create({
            website_client_id: client.id,
            event_id: row.event_id,
            guest_id: row.guest_id,
            batch_key: crypto.randomBytes(12).toString('hex'),
            channel: row.channel,
            subject: row.subject,
            message: row.message,
            status: 'recorded',
            sent_at: now,
        }, { transaction: t });
        await Guest.update({ invited_at: now }, { where: { id: guest.id }, transaction: t });
        return r;
    });
    if (created.channel === 'email') {
        const event = await ownEvent(client.id, row.event_id);
        await deliverEmails(client, event, [created]);
        await created.reload();
    }
    return { id: created.id, status: created.status, sent_at: created.sent_at, failed_reason: created.failed_reason || null, delivery_connected: created.channel === 'email' };
};

/** Remove Recipient: the row leaves the list (soft delete). The guest is untouched. */
const remove = async (client, id) => {
    const row = await ownRow(client.id, id);
    await row.destroy();
    return { id: row.id };
};

module.exports = { getAudience, send, list, resend, remove, deliverDue, renderInvite, placeholderValues, CHANNELS, STATUSES };
