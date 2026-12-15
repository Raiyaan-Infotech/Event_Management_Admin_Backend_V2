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

const CHANNELS = ['whatsapp', 'email', 'in_app'];
/*
  Who an invitation goes to (Jamal, 2026-12-14):
    guest       = NOT registered — no EventInvit app account on this mobile.
                  Channels: WhatsApp, Email.
    participant = REGISTERED — an app account exists on this mobile (from another
                  event or their own sign-up), new to this event.
                  Channels: Email, In App, WhatsApp.
    both        = everyone picked. Channels: Email, In App, WhatsApp — In App
                  reaches only the registered ones; the rest are skipped.
*/
const AUDIENCES = ['guest', 'participant', 'both'];
const AUDIENCE_CHANNELS = { guest: ['whatsapp', 'email'], participant: ['email', 'in_app', 'whatsapp'], both: ['email', 'in_app', 'whatsapp'] };
const CHANNEL_LABEL = { whatsapp: 'WhatsApp', email: 'Email', in_app: 'In App' };
const STATUSES = ['recorded', 'scheduled', 'sent', 'delivered', 'failed'];
const MAX_MESSAGE = 1000;
/** Email HTML carries markup on top of the text limit. */
const MAX_HTML = 20000;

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
    'contact_email', 'invitation_image', 'event_category_id', 'qr_token', 'company_id'];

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
const renderInvite = (text, values) => String(text || '').split('\n').map((raw) => {
    // No host names: "invited to X of {couple_names}." becomes "invited to X." (not "X of .").
    const line = values.couple_names ? raw : raw.replace(/\s+of\s+\{couple_names\}/g, '');
    const keys = [...line.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((k) => k in values);
    if (keys.length && keys.every((k) => !values[k])) return null;
    return line.replace(/\{(\w+)\}/g, (all, k) => (k in values ? values[k] : all));
}).filter((l) => l !== null).join('\n');

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const linkify = (html) => html.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:#e6007e">$1</a>');
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

/*
  Email message = HTML from the portal's rich text editor (Jamal, 2026-12-15:
  "each channel its own editor, email can see the content in HTML"). Old rows and
  In App / WhatsApp stay plain text. A message counts as HTML when it has a tag
  the editor makes.
*/
const isHtmlMessage = (s) => /<\/?(p|br|div|strong|em|b|i|u|s|ol|ul|li|a|span|blockquote|h[1-6])\b[^>]*>/i.test(String(s || ''));

/** HTML to plain text (for the guest's invite_message stamp and limits). */
const htmlToText = (html) => String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/** renderInvite for HTML: the same "drop a block whose placeholders are all empty" rule, per paragraph; values escaped. */
const renderInviteHtml = (html, values) => String(html || '').split(/(?<=<\/p>|<\/li>|<br\s*\/?>)/i).map((raw) => {
    const chunk = values.couple_names ? raw : raw.replace(/\s+of\s+\{couple_names\}/g, '');
    const keys = [...chunk.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((k) => k in values);
    if (keys.length && keys.every((k) => !values[k])) return '';
    return chunk.replace(/\{(\w+)\}/g, (all, k) => (k in values ? esc(values[k]) : all));
}).join('');

/*
  Allow-list cleaner for the email HTML. Rebuilds every tag from scratch: only
  the tags below, only an http(s)/mailto/tel href on <a>, only colour / align /
  indent styles (Quill's ql-align / ql-indent classes become inline styles, as a
  mail client has no Quill CSS). Text is escaped; bare URLs become links.
*/
const SAFE_TAGS = new Set(['p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'ol', 'ul', 'li', 'a', 'span', 'blockquote', 'h1', 'h2', 'h3', 'div']);
const SAFE_STYLE = new Set(['color', 'background-color', 'text-align', 'padding-left']);
const sanitizeEmailHtml = (html) => {
    const src = String(html || '')
        .replace(/<(script|style|iframe|object|embed|noscript|template|svg|math)\b[\s\S]*?<\/\1\s*>/gi, '')
        .replace(/<!--[\s\S]*?-->/g, '');
    const out = [];
    let inA = 0;
    const text = (s) => {
        const t = s.replace(/&(?!(#\d+|#x[0-9a-f]+|[a-z]+);)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        return inA ? t : linkify(t);
    };
    const attrsOf = (raw) => {
        const map = {};
        for (const m of raw.matchAll(/([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) map[m[1].toLowerCase()] = m[2] ?? m[3] ?? '';
        return map;
    };
    const styleOf = (a) => {
        const parts = [];
        for (const decl of String(a.style || '').split(';')) {
            const [k, ...v] = decl.split(':');
            const key = String(k || '').trim().toLowerCase();
            const val = v.join(':').trim();
            if (SAFE_STYLE.has(key) && /^[#a-zA-Z0-9(),.%\s-]+$/.test(val) && !/url|expression/i.test(val)) parts.push(`${key}:${val}`);
        }
        const cls = String(a.class || '');
        const align = cls.match(/ql-align-(center|right|justify)/);
        if (align) parts.push(`text-align:${align[1]}`);
        const indent = cls.match(/ql-indent-(\d)/);
        if (indent) parts.push(`padding-left:${Number(indent[1]) * 3}em`);
        return parts.length ? ` style="${esc(parts.join(';'))}"` : '';
    };
    let last = 0;
    for (const m of src.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g)) {
        out.push(text(src.slice(last, m.index)));
        last = m.index + m[0].length;
        const tag = m[2].toLowerCase();
        if (!SAFE_TAGS.has(tag)) continue;
        if (m[1]) {
            if (tag === 'br') continue;
            if (tag === 'a') { if (!inA) continue; inA -= 1; }
            out.push(`</${tag}>`);
            continue;
        }
        if (tag === 'br') { out.push('<br>'); continue; }
        const a = attrsOf(m[3]);
        if (tag === 'a') {
            const href = String(a.href || '').trim();
            if (!/^(https?:\/\/|mailto:|tel:)/i.test(href)) continue;
            inA += 1;
            out.push(`<a href="${esc(href)}" style="color:#e6007e" target="_blank" rel="noopener">`);
            continue;
        }
        out.push(`<${tag}${styleOf(a)}>`);
    }
    out.push(text(src.slice(last)));
    while (inA-- > 0) out.push('</a>');
    return out.join('');
};

/** The email body (inner HTML) for one guest: HTML messages cleaned, plain ones escaped with <br>. */
const emailBodyHtml = (message, values) => (isHtmlMessage(message)
    // The editor writes every space as &nbsp;, which stops lines wrapping in a mail client.
    ? sanitizeEmailHtml(renderInviteHtml(String(message).replace(/&nbsp;/g, ' '), values))
    : linkify(esc(renderInvite(message, values)).replace(/\n/g, '<br>')));

const buildInviteEmail = (event, guest, subject, message) => {
    const { wrapWithBaseTemplate } = require('../utils/baseEmailTemplate');
    const values = placeholderValues(event, guest);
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
        html: wrapWithBaseTemplate(`${img}<div style="font-size:15px">${emailBodyHtml(message, values)}</div>${button}`, {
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
    // An HTML note must not be escaped by the template fill: put a marker in, swap the cleaned HTML in after.
    const html = isHtmlMessage(message);
    const MARK = 'INVITEPERSONALMESSAGEHTML';
    const all = {
        ...values,
        qr_link: values.invitation_link,
        personal_message: html ? MARK : renderInvite(message, values),
    };
    // Replies to an invitation go to the host (event contact email) first, else the template's reply-to.
    const replyTo = EMAIL_RE.test(event.contact_email || '') ? event.contact_email
        : (EMAIL_RE.test(template.email_reply_to || '') ? template.email_reply_to : '');
    return {
        subject: templates.fillValues(template.email_subject, all, { blank: true }).replace(/\s+/g, ' ').trim() || event.name,
        html: html
            ? templates.buildEmailHtml(template, all, { blank: true }).split(MARK).join(emailBodyHtml(message, values))
            : templates.buildEmailHtml(template, all, { blank: true }),
        fromName: (template.email_sender_name || values.couple_names || event.name || 'EventInvit').slice(0, 60),
        fromAddress: EMAIL_RE.test(template.email_sender_email || '') ? template.email_sender_email : FROM_ADDRESS(),
        replyTo: replyTo || undefined,
    };
};

/**
 * Emails the given invitation_sends rows (channel email) and marks each sent or
 * failed. Then the organizer gets the invitation_delivery_report. Returns counts.
 * `appGuestIds`: guests who get the In App channel in the same send — they get
 * no second app notification / push from the email template (2026-12-14).
 */
const deliverEmails = async (client, event, rows, appGuestIds = new Set()) => {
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
    if (template && rows.some((r) => !appGuestIds.has(r.guest_id))) {
        const invitedIds = rows.map((r) => r.guest_id).filter((id) => !appGuestIds.has(id));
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

/**
 * In App: the invitation into each registered guest's app — a row in their
 * Notifications list (type invitation_send; a tap opens the event's
 * Invitation page) and a push to their phones. Marks each row sent / failed.
 * Their guest row is already stamped invited, so the event also appears in
 * their My Events (joinInvitedEvents).
 */
const deliverInApp = async (event, rows, registered = null) => {
    if (!rows.length) return { sent: 0, failed: 0 };
    const guests = await Guest.findAll({
        where: { id: { [Op.in]: rows.map((r) => r.guest_id) } },
        attributes: ['id', 'name', 'email', 'mobile', 'whatsapp'],
        paranoid: false,
    });
    const byId = new Map(guests.map((g) => [g.id, g]));
    const accounts = registered || await registeredClients(guests);
    const notifications = require('./clientNotification.service');
    const pushSender = require('./pushSender.service');
    const { ClientDeviceToken } = require('../models');
    const clientIds = [...new Set(rows.map((r) => accounts.get(r.guest_id)).filter(Boolean))];
    const tokens = clientIds.length
        ? await ClientDeviceToken.findAll({ where: { website_client_id: { [Op.in]: clientIds }, is_active: 1 }, attributes: ['id', 'token', 'website_client_id'] })
        : [];
    const sentIds = [];
    const failed = [];
    const title = `You're invited — ${event.name}`;
    for (const r of rows) {
        const g = byId.get(r.guest_id);
        const cid = g && accounts.get(g.id);
        if (!cid) { failed.push({ id: r.id, reason: 'Guest has no EventInvit app account.' }); continue; }
        const body = renderInvite(r.message, placeholderValues(event, g));
        const row = await notifications.notify(cid, {
            type: 'invitation_send', title, body, eventId: event.id, companyId: event.company_id ?? 1,
            link: `/dashboard/events/${event.id}`, meta: { trigger_key: 'invitation_send', source: 'invitation_in_app' },
        }).catch(() => null);
        if (!row) { failed.push({ id: r.id, reason: 'Could not save the in-app notification.' }); continue; }
        sentIds.push(r.id);
        const mine = tokens.filter((t) => Number(t.website_client_id) === Number(cid));
        if (mine.length) {
            await pushSender.sendToTokens(mine, {
                title, body: String(body).replace(/\s+/g, ' ').trim().slice(0, 240), deepLink: `/dashboard/events/${event.id}`,
                data: { type: 'invitation_send', event_id: String(event.id), notification_id: String(row.id) },
            }).catch(() => null);
        }
    }
    const now = new Date();
    if (sentIds.length) await InvitationSend.update({ status: 'sent', sent_at: now, failed_reason: null }, { where: { id: { [Op.in]: sentIds } } });
    for (const f of failed) await InvitationSend.update({ status: 'failed', failed_reason: f.reason }, { where: { id: f.id } });
    return { sent: sentIds.length, failed: failed.length };
};

/** Scheduler (every minute): email the scheduled invitations whose time has come. */
const deliverDue = async () => {
    const due = await InvitationSend.findAll({
        where: { channel: { [Op.in]: ['email', 'in_app'] }, status: 'scheduled', scheduled_at: { [Op.lte]: new Date() } },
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
        for (const ch of ['email', 'in_app']) {
            const part = list.filter((r) => r.channel === ch);
            if (!part.length) continue;
            await Guest.update(
                { invited_at: now, invite_channels: [ch], invite_message: htmlToText(part[0].message).slice(0, 1000) },
                { where: { website_client_id: clientId, id: { [Op.in]: part.map((r) => r.guest_id) } } },
            );
            if (ch === 'email') {
                const inApp = new Set(list.filter((r) => r.channel === 'in_app').map((r) => r.guest_id));
                await deliverEmails(client, event, part, inApp);
            }
            else await deliverInApp(event, part);
        }
    }
    return due.length;
};

const last10 = (m) => String(m || '').replace(/\D/g, '').slice(-10);

/**
 * guest id -> the app account (website_clients.id) on the guest's mobile, for
 * every guest that has one — "registered". Matched on the last 10 digits, like
 * the join flow. One query for the whole list.
 */
const registeredClients = async (guests) => {
    const byDigits = new Map();
    for (const g of guests) {
        const d = last10(g.mobile || g.whatsapp);
        if (d.length >= 7) byDigits.set(d, [...(byDigits.get(d) || []), g.id]);
    }
    const out = new Map();
    if (!byDigits.size) return out;
    const { WebsiteClient } = require('../models');
    const digits = [...byDigits.keys()];
    const clients = await WebsiteClient.findAll({
        where: {
            is_active: 1,
            [Op.and]: [sequelize.literal(`RIGHT(REGEXP_REPLACE(IFNULL(\`WebsiteClient\`.\`mobile\`, ''), '[^0-9]', ''), 10) IN (${digits.map((d) => sequelize.escape(d)).join(',')})`)],
        },
        attributes: ['id', 'mobile'],
    });
    for (const c of clients) for (const gid of byDigits.get(last10(c.mobile)) || []) out.set(gid, c.id);
    return out;
};

/** Can this guest be reached on this channel? (`clientId`: their app account, for In App.) */
const reachable = (g, channel, clientId = null) => (channel === 'email'
    ? Boolean(g.email)
    : channel === 'in_app' ? Boolean(clientId) : Boolean(g.whatsapp || g.mobile));
const missingText = (channel) => (channel === 'email' ? 'an email address' : channel === 'in_app' ? 'an EventInvit app account' : 'a mobile number');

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
    const registered = await registeredClients(guests);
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
            // Has an EventInvit app account = "Participant (Registered)".
            registered: registered.has(g.id),
            group: g.group_id && groupById.get(g.group_id)
                ? { id: g.group_id, name: groupById.get(g.group_id).name, color: groupById.get(g.group_id).color }
                : null,
        })),
        // Email goes out for real (SES); WhatsApp is still only recorded.
        delivery_connected: false,
        email_connected: true,
        audience_channels: AUDIENCE_CHANNELS,
    };
};

/* ── Step 3: send (= record) ───────────────────────────────────────────── */

/**
 * Several channels in one send (Jamal, 2026-12-14: "channel has to be multiple
 * click"). `channels: ['email', 'in_app', 'whatsapp']` (or the old single
 * `channel`). One row per guest per channel, all under one batch_key; each
 * channel reaches only the guests it can (email address / app account /
 * mobile). Email and In App go out now; WhatsApp is recorded.
 */
const send = async (client, body = {}) => {
    const event = await ownEvent(client.id, body.event_id);

    const audience = AUDIENCES.includes(String(body.audience || '').toLowerCase()) ? String(body.audience).toLowerCase() : 'both';
    const asked = Array.isArray(body.channels) ? body.channels : [body.channel];
    const channels = [...new Set(asked.map((c) => String(c || '').toLowerCase()).filter(Boolean))];
    if (!channels.length || channels.some((c) => !CHANNELS.includes(c))) throw ApiError.badRequest('Choose at least one sharing channel.');
    const notAllowed = channels.find((c) => !AUDIENCE_CHANNELS[audience].includes(c));
    if (notAllowed) throw ApiError.badRequest(`${CHANNEL_LABEL[notAllowed]} is not available for guests who are not registered in the app.`);

    // Each channel its own message (Jamal, 2026-12-15): `messages: { email, in_app, whatsapp }`;
    // the old single `message` still fills any channel left out. Email may be HTML.
    const given = body.messages && typeof body.messages === 'object' ? body.messages : {};
    const messageFor = {};
    for (const ch of channels) {
        const m = String(given[ch] ?? body.message ?? '').trim();
        const plain = isHtmlMessage(m) ? htmlToText(m) : m;
        if (!plain) throw ApiError.badRequest(`Please write the ${CHANNEL_LABEL[ch]} message.`);
        if (plain.length > MAX_MESSAGE) throw ApiError.badRequest(`The ${CHANNEL_LABEL[ch]} message can be at most ${MAX_MESSAGE} characters.`);
        if (m.length > MAX_HTML) throw ApiError.badRequest(`The ${CHANNEL_LABEL[ch]} message is too long.`);
        if (ch !== 'email' && isHtmlMessage(m)) throw ApiError.badRequest(`The ${CHANNEL_LABEL[ch]} message must be plain text.`);
        messageFor[ch] = m;
    }
    // The guest's "invite_message" stamp: the app text if sent, else the email as text.
    const stampMessage = (messageFor.in_app ?? messageFor.whatsapp ?? htmlToText(messageFor.email)).slice(0, 1000);

    const subject = String(body.subject || '').trim().slice(0, 255) || null;
    if (channels.includes('email') && !subject) throw ApiError.badRequest('Please enter the email subject.');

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

    const registered = await registeredClients(picked);
    const inAudience = picked.filter((g) => audience === 'both'
        || (audience === 'participant' ? registered.has(g.id) : !registered.has(g.id)));
    const perChannel = channels.map((ch) => ({ ch, guests: inAudience.filter((g) => reachable(g, ch, registered.get(g.id))) }));
    const reachedIds = new Set(perChannel.flatMap((p) => p.guests.map((g) => g.id)));
    if (!reachedIds.size) {
        throw ApiError.badRequest(!picked.length
            ? 'No guests match that selection.'
            : !inAudience.length
                ? `None of the selected guests is ${audience === 'participant' ? 'registered in the app' : 'a new (not registered) guest'}.`
                : `None of the selected guests can be reached on ${channels.map((c) => CHANNEL_LABEL[c]).join(' / ')}.`);
    }

    const now = new Date();
    const batchKey = crypto.randomBytes(12).toString('hex');
    const status = scheduledAt ? 'scheduled' : 'recorded';

    const rows = await sequelize.transaction(async (t) => {
        const created = await InvitationSend.bulkCreate(perChannel.flatMap(({ ch, guests }) => guests.map((g) => ({
            website_client_id: client.id,
            event_id: event.id,
            guest_id: g.id,
            batch_key: batchKey,
            channel: ch,
            subject: ch === 'email' ? subject : null,
            message: messageFor[ch],
            status,
            scheduled_at: scheduledAt,
            sent_at: scheduledAt ? null : now,
        }))), { transaction: t });

        // Stamped now only when it goes now — a scheduled invite has not reached anybody yet.
        if (!scheduledAt) {
            await Guest.update(
                { invited_at: now, invite_channels: channels, invite_message: stampMessage },
                { where: { website_client_id: client.id, id: { [Op.in]: [...reachedIds] } }, transaction: t },
            );
        }
        return created;
    });

    // Email / In App now = really sent; WhatsApp stays `recorded` until a provider is connected.
    const byChannel = {};
    for (const { ch, guests } of perChannel) {
        const mine = rows.filter((r) => r.channel === ch);
        let outcome = null;
        if (!scheduledAt && mine.length && ch === 'email') {
            const inApp = new Set(rows.filter((r) => r.channel === 'in_app').map((r) => r.guest_id));
            outcome = await deliverEmails(client, event, mine, inApp);
        }
        if (!scheduledAt && mine.length && ch === 'in_app') outcome = await deliverInApp(event, mine, registered);
        byChannel[ch] = {
            recipients: guests.length,
            delivered: outcome ? outcome.sent : 0,
            failed: outcome ? outcome.failed : 0,
            skipped: picked.length - guests.length,
        };
    }
    const delivered = Object.values(byChannel).reduce((n, c) => n + c.delivered, 0);
    const failed = Object.values(byChannel).reduce((n, c) => n + c.failed, 0);
    const realChannels = channels.filter((c) => c !== 'whatsapp');

    return {
        batch_key: batchKey,
        channel: channels[0],
        channels,
        by_channel: byChannel,
        status: scheduledAt ? 'scheduled' : realChannels.length && !delivered && failed ? 'failed' : realChannels.length ? 'sent' : 'recorded',
        recipients: reachedIds.size,
        delivered,
        failed,
        skipped: picked.length - reachedIds.size,
        scheduled_at: scheduledAt,
        sent_at: scheduledAt ? null : now,
        audience,
        delivery_connected: realChannels.length > 0,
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
                SUM(s.channel = 'in_app') AS in_app,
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
        by_channel: { whatsapp: n(totals.whatsapp), email: n(totals.email), in_app: n(totals.in_app) },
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
    const account = row.channel === 'in_app' ? (await registeredClients([guest])).get(guest.id) : null;
    if (!reachable(guest, row.channel, account)) {
        throw ApiError.badRequest(`This guest has no ${missingText(row.channel).replace(/^an? /, '')} any more.`);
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
    if (created.channel === 'email' || created.channel === 'in_app') {
        const event = await ownEvent(client.id, row.event_id);
        if (created.channel === 'email') await deliverEmails(client, event, [created]);
        else await deliverInApp(event, [created], new Map([[guest.id, account]]));
        await created.reload();
    }
    return { id: created.id, status: created.status, sent_at: created.sent_at, failed_reason: created.failed_reason || null, delivery_connected: created.channel !== 'whatsapp' };
};

/** Remove Recipient: the row leaves the list (soft delete). The guest is untouched. */
const remove = async (client, id) => {
    const row = await ownRow(client.id, id);
    await row.destroy();
    return { id: row.id };
};

module.exports = { getAudience, send, list, resend, remove, deliverDue, renderInvite, placeholderValues, CHANNELS, STATUSES };
