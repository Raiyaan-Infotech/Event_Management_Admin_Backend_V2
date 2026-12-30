const crypto = require('crypto');
const { Sequelize, sequelize, Event, Guest, GuestGroup, InvitationSend } = require('../models');
const { Op } = Sequelize;
const ApiError = require('../utils/apiError');
const { escapeHtml: esc } = require('../utils/escapeHtml');
const guard = require('./invitationSendGuard.service');
const whatsapp = require('./whatsappInvitation.service');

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
 * WHATSAPP goes out through MSG91 (2026-12-30, whatsappInvitation.service) when the
 * Super Admin has switched it on. Those rows have `provider`; WhatsApp rows without it
 * were only saved, before that day, and are never sent.
 *
 * No RSVP anywhere here (Jamal: "don't use RSVP in the list page"). "Joined" =
 * the guest has scanned the QR and become a participant of the event.
 */

const CHANNELS = ['whatsapp', 'email', 'in_app', 'push'];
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
// Push (2026-12-15): a phone notification only — registered app users, like In App.
const AUDIENCE_CHANNELS = { guest: ['whatsapp', 'email'], participant: ['email', 'in_app', 'push', 'whatsapp'], both: ['email', 'in_app', 'push', 'whatsapp'] };
const CHANNEL_LABEL = { whatsapp: 'WhatsApp', email: 'Email', in_app: 'In App', push: 'Push Notification' };
/** Where a tap on an In App / Push invitation opens in the app (notification_destination.dart). */
const DESTINATIONS = ['event_details', 'invitation', 'rsvp', 'event_home'];
const CHANNEL_SHORT = { whatsapp: 'WhatsApp', email: 'Email', in_app: 'In-App', push: 'Push' };
const MAX_PUSH = 240;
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
    'contact_email', 'invitation_image', 'cover_image', 'event_category_id', 'qr_token', 'company_id'];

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
/** A send with no name (old sends, or the field left empty): "Email Invitation – 15 Dec 2026". */
const autoCampaignName = (channel, when, timezone = null) => {
    let ymd;
    try { ymd = new Date(when).toLocaleDateString('en-CA', { timeZone: timezone || 'Asia/Kolkata' }); } catch { ymd = new Date(when).toISOString(); }
    return `${CHANNEL_SHORT[channel] || 'Invitation'} Invitation – ${prettyDate(ymd)}`;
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

const linkify = (html) => html.replace(/(https?:\/\/[^\s<"]+)/g, '<a href="$1" style="color:#e6007e">$1</a>');
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

/*
  Email message = HTML from the portal's rich text editor (Jamal, 2026-12-15:
  "each channel its own editor, email can see the content in HTML"). Old rows and
  In App / WhatsApp stay plain text. A message counts as HTML when it has a tag
  the editor makes.
*/
const isHtmlMessage = (s) => /<\/?(p|br|div|strong|em|b|i|u|s|ol|ul|li|a|span|blockquote|h[1-6]|img)\b[^>]*>/i.test(String(s || ''));

const decodeEntities = (s) => s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/** HTML to plain text (for the guest's invite_message stamp and limits). */
const htmlToText = (html) => decodeEntities(String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, ''))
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
const SAFE_TAGS = new Set(['img', 'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'ol', 'ul', 'li', 'a', 'span', 'blockquote', 'h1', 'h2', 'h3', 'div']);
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
        const map = {}; // decoded: every value is escaped again when it is written
        for (const m of raw.matchAll(/([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) map[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? '');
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
            if (tag === 'br' || tag === 'img') continue;
            if (tag === 'a') { if (!inA) continue; inA -= 1; }
            out.push(`</${tag}>`);
            continue;
        }
        if (tag === 'br') { out.push('<br>'); continue; }
        const a = attrsOf(m[3]);
        // Add Elements → Image (2026-12-15): an uploaded https picture only (no data: / tracking URLs of other schemes).
        if (tag === 'img') {
            const src = String(a.src || '').trim();
            if (/^https:\/\/[^\s"'<>]+$/i.test(src)) out.push(`<img src="${esc(src)}" alt="${esc(a.alt || '')}" style="max-width:100%;height:auto;border-radius:8px;display:block;margin:8px 0">`);
            continue;
        }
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

/** The saved invitation card as an absolute https link (an /uploads path gets the API host). */
const invitationCardUrl = (event) => whatsapp.publicUrl(event.invitation_image);

/** The invitation card picture at the top of every invitation email (as the Review preview shows it). */
const invitationCardHtml = (event) => {
    const url = invitationCardUrl(event);
    return url
        ? `<p style="text-align:center;margin:0 0 20px"><a href="${esc(inviteLink(event) || url)}" target="_blank" rel="noopener"><img src="${esc(url)}" alt="${esc(event.name)}" style="max-width:360px;width:100%;height:auto;border-radius:8px"></a></p>`
        : '';
};

const openInvitationButton = (link) => (link
    ? `<p style="margin:24px 0"><a href="${esc(link)}" style="background:#e6007e;color:#fff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block">Open your invitation</a></p>`
    : '');

const buildInviteEmail = (event, guest, subject, message) => {
    const { wrapWithBaseTemplate } = require('../utils/baseEmailTemplate');
    const values = placeholderValues(event, guest);
    const img = invitationCardHtml(event);
    const button = openInvitationButton(values.invitation_link);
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

/** Opened / Clicked for Invitation History (lazy: the service loads models). */
const tracking = () => require('./invitationTracking.service');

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

/**
 * The admin template's email, always carrying the actual invitation (Jamal, 2026-12-16:
 * the email arrived with the template text only): the card picture on top, the
 * organizer's composed message when the template has no {{personal_message}}, and
 * an Open your invitation button when the template has none.
 */
const templateInvitationHtml = (template, event, values, all, message, isHtml, MARK) => {
    const body = String(template.email_body || '');
    const usesCard = /\{\{\s*invitation_image\s*\}\}/.test(body);
    const usesNote = /\{\{\s*personal_message\s*\}\}/.test(body);
    const note = String(message || '').trim() ? emailBodyHtml(message, values) : '';
    const t = {
        ...template,
        email_body: `${usesCard ? '' : 'INVITECARDHTML'}${body}${usesNote || !note ? '' : 'INVITENOTEHTML'}${template.email_button_label && template.email_button_url ? '' : 'INVITEBUTTONHTML'}`,
    };
    const card = invitationCardHtml(event);
    return templates_().buildEmailHtml(t, { ...all, invitation_image: 'INVITECARDHTML' }, { blank: true })
        .split('INVITECARDHTML').join(card)
        .split('INVITENOTEHTML').join(note ? `<div style="font-size:15px;margin-top:16px">${note}</div>` : '')
        .split('INVITEBUTTONHTML').join(openInvitationButton(values.invitation_link))
        .split(MARK).join(isHtml ? emailBodyHtml(message, values) : '');
};
const templates_ = () => require('./notificationTemplate.service');

/** The invitation email built from the admin template: {{placeholders}} + the organizer's own note. */
const buildTemplateEmail = (template, event, guest, message, subject = null) => {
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
        // The host's own subject (Customize step) wins over the admin template's.
        subject: (subject ? renderInvite(subject, values) : templates.fillValues(template.email_subject, all, { blank: true })).replace(/\s+/g, ' ').trim() || event.name,
        html: templateInvitationHtml(template, event, values, all, message, html, MARK),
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
                    const t = buildTemplateEmail(template, event, g, r.message, r.subject);
                    await emailSender.sendDirect({
                        to: g.email, subject: t.subject, body: tracking().instrumentEmail(t.html, r.id),
                        fromName: t.fromName, fromAddress: t.fromAddress, replyTo: t.replyTo,
                    });
                } else {
                    const mail = buildInviteEmail(event, g, r.subject || event.name, r.message);
                    await emailSender.sendDirect({
                        to: g.email, subject: mail.subject, body: tracking().instrumentEmail(mail.html, r.id),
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
    return { sent: sentIds.length, failed: failed.length, reasons: [...new Set(failed.map((f) => f.reason))].slice(0, 3) };
};

/** The app path a tap opens (app: notification_destination.dart reads `destination`). */
const destinationPath = (event, destination) => `/dashboard/events/${event.id}${destination && destination !== 'event_home' ? `?open=${destination}` : ''}`;
/** The picture to show: 'card' = the event's saved invitation card. */
const imageFor = (event, image) => {
    const url = image === 'card' ? event.invitation_image : image;
    return /^https:\/\//i.test(url || '') ? url : null;
};
/** A placeholder-filled one-liner (title, short message) for one guest. */
const fillLine = (text, values) => renderInvite(String(text || ''), values).replace(/\s+/g, ' ').trim();

/** Guests of `rows` by id, and their app accounts (website_clients.id). */
const appRecipients = async (rows, registered) => {
    const guests = await Guest.findAll({
        where: { id: { [Op.in]: rows.map((r) => r.guest_id) } },
        attributes: ['id', 'name', 'email', 'mobile', 'whatsapp'],
        paranoid: false,
    });
    return { byId: new Map(guests.map((g) => [g.id, g])), accounts: registered || await registeredClients(guests) };
};

const markOutcome = async (sentIds, failed) => {
    const now = new Date();
    if (sentIds.length) await InvitationSend.update({ status: 'sent', sent_at: now, failed_reason: null }, { where: { id: { [Op.in]: sentIds } } });
    for (const f of failed) await InvitationSend.update({ status: 'failed', failed_reason: f.reason }, { where: { id: f.id } });
    return { sent: sentIds.length, failed: failed.length, reasons: [...new Set(failed.map((f) => f.reason))].slice(0, 3) };
};

/**
 * In App: the invitation into each registered guest's app Notifications list
 * (Message Center, design 03_4): title, short message, the message, a cover
 * image, a button label and where the button opens — all in `meta` for the app.
 * No phone push (2026-12-15): Push is its own channel now.
 * Their guest row is already stamped invited, so the event also appears in
 * their My Events (joinInvitedEvents).
 */
const deliverInApp = async (event, rows, registered = null) => {
    if (!rows.length) return { sent: 0, failed: 0 };
    const { byId, accounts } = await appRecipients(rows, registered);
    const notifications = require('./clientNotification.service');
    const sentIds = [];
    const failed = [];
    for (const r of rows) {
        const g = byId.get(r.guest_id);
        const cid = g && accounts.get(g.id);
        if (!cid) { failed.push({ id: r.id, reason: 'Guest has no EventInvit app account.' }); continue; }
        const p = r.payload || {};
        const values = placeholderValues(event, g);
        const row = await notifications.notify(cid, {
            type: 'invitation_send',
            title: fillLine(p.title, values) || `You're invited — ${event.name}`,
            body: renderInvite(r.message, values),
            eventId: event.id,
            companyId: event.company_id ?? 1,
            link: destinationPath(event, p.destination),
            meta: {
                trigger_key: 'invitation_send',
                source: 'invitation_in_app',
                short_message: fillLine(p.short_message, values) || null,
                image: imageFor(event, p.image),
                button_label: p.button_label || null,
                destination: p.destination || 'invitation',
                // Read = opened, button = clicked (Invitation History).
                track: tracking().tokenFor(r.id),
            },
        }).catch(() => null);
        if (!row) { failed.push({ id: r.id, reason: 'Could not save the in-app notification.' }); continue; }
        sentIds.push(r.id);
    }
    return markOutcome(sentIds, failed);
};

/**
 * Push Notification (design 03_2): a phone notification to every device of the
 * guest's app account — title, message, image, where the tap opens, sound and
 * badge. Sent when at least one device took it; failed when the guest has no
 * device with notifications on, or every device refused.
 */
const deliverPush = async (event, rows, registered = null) => {
    if (!rows.length) return { sent: 0, failed: 0 };
    const { byId, accounts } = await appRecipients(rows, registered);
    const pushSender = require('./pushSender.service');
    const { ClientDeviceToken } = require('../models');
    const clientIds = [...new Set(rows.map((r) => accounts.get(r.guest_id)).filter(Boolean))];
    const tokens = clientIds.length
        ? await ClientDeviceToken.findAll({ where: { website_client_id: { [Op.in]: clientIds }, is_active: 1 }, attributes: ['id', 'token', 'website_client_id'] })
        : [];
    const sentIds = [];
    const failed = [];
    for (const r of rows) {
        const g = byId.get(r.guest_id);
        const cid = g && accounts.get(g.id);
        if (!cid) { failed.push({ id: r.id, reason: 'Guest has no EventInvit app account.' }); continue; }
        const mine = tokens.filter((t) => Number(t.website_client_id) === Number(cid));
        if (!mine.length) { failed.push({ id: r.id, reason: 'Guest has no phone with app notifications turned on.' }); continue; }
        const p = r.payload || {};
        const values = placeholderValues(event, g);
        const destination = p.destination || 'event_details';
        const results = await pushSender.sendToTokens(mine, {
            title: fillLine(p.title, values) || event.name,
            body: fillLine(r.message, values).slice(0, MAX_PUSH),
            imageUrl: imageFor(event, p.image) || undefined,
            deepLink: destinationPath(event, destination),
            data: { type: 'invitation_send', event_id: String(event.id), destination, track: tracking().tokenFor(r.id) },
            options: { silent: p.sound === false, ...(p.badge === false ? {} : { badge_mode: 'set', badge_value: 1 }) },
        }).catch((e) => [{ ok: false, reason: e.message }]);
        if (results.some((x) => x.ok)) sentIds.push(r.id);
        else failed.push({ id: r.id, reason: String(results[0]?.reason || 'The phone did not accept the notification.').slice(0, 250) });
    }
    return markOutcome(sentIds, failed);
};

/** Scheduler (every minute): send the scheduled invitations whose time has come. */
const deliverDue = async () => {
    const due = await InvitationSend.findAll({
        where: {
            [Op.or]: [{ channel: { [Op.in]: ['email', 'in_app', 'push'] } }, { channel: 'whatsapp', provider: whatsapp.PROVIDER }],
            status: 'scheduled',
            scheduled_at: { [Op.lte]: new Date() },
        },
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
        for (const ch of ['email', 'in_app', 'push', 'whatsapp']) {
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
            else if (ch === 'in_app') await deliverInApp(event, part);
            else if (ch === 'whatsapp') await whatsapp.deliver(client, event, part);
            else await deliverPush(event, part);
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
    : channel === 'in_app' || channel === 'push' ? Boolean(clientId) : Boolean(whatsapp.numberOf(g)));
const missingText = (channel) => (channel === 'email' ? 'an email address' : channel === 'in_app' || channel === 'push' ? 'an EventInvit app account' : 'a valid WhatsApp number');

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
    const [registered, whatsappInfo] = await Promise.all([registeredClients(guests), whatsapp.forPortal(event, client)]);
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
            // A WhatsApp invitation can go to this guest (valid number with its country code).
            whatsapp_ok: Boolean(whatsapp.numberOf(g)),
            invited_at: g.invited_at,
            // Has an EventInvit app account = "Participant (Registered)".
            registered: registered.has(g.id),
            group: g.group_id && groupById.get(g.group_id)
                ? { id: g.group_id, name: groupById.get(g.group_id).name, color: groupById.get(g.group_id).color }
                : null,
        })),
        delivery_connected: whatsappInfo.available,
        email_connected: true,
        // On or off, and the message Meta approved with this event's values.
        whatsapp: whatsappInfo,
        audience_channels: AUDIENCE_CHANNELS,
    };
};

/* ── Step 3: send (= record) ───────────────────────────────────────────── */

/**
 * One channel's extra fields, checked and trimmed. In App: title (80), short
 * message (120), cover image, button label (30), destination. Push: title (60),
 * image, destination, sound, badge. Every channel keeps the time zone the
 * schedule was picked in (shown back in History).
 */
const cleanPayload = (channel, raw, timezone) => {
    const str = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
    const image = (v) => {
        const u = String(v || '').trim();
        if (!u) return null;
        // 'card' = the event's invitation card (picked up at delivery, so a later card save is used).
        if (u === 'card') return 'card';
        if (!/^https:\/\/[^\s"'<>]+$/i.test(u) || u.length > 500) throw ApiError.badRequest('The image must be an uploaded picture (https link).');
        return u;
    };
    const destination = (v, fallback) => {
        const d = String(v || '').trim();
        if (!d) return fallback;
        if (!DESTINATIONS.includes(d)) throw ApiError.badRequest('Choose where the notification opens.');
        return d;
    };
    const out = timezone ? { timezone } : {};
    if (channel === 'in_app') {
        const title = str(raw.title, 80);
        if (!title) throw ApiError.badRequest('Please enter the In App notification title.');
        const short = str(raw.short_message, 120);
        if (!short) throw ApiError.badRequest('Please enter the In App short message.');
        const button = str(raw.button_label, 30);
        if (!button) throw ApiError.badRequest('Please enter the In App button label.');
        return { ...out, title, short_message: short, image: image(raw.image), button_label: button, destination: destination(raw.destination, 'invitation') };
    }
    if (channel === 'push') {
        const title = str(raw.title, 60);
        if (!title) throw ApiError.badRequest('Please enter the push notification title.');
        return { ...out, title, image: image(raw.image), destination: destination(raw.destination, 'event_details'), sound: raw.sound !== false, badge: raw.badge !== false };
    }
    return Object.keys(out).length ? out : null;
};

/**
 * Several channels in one send (Jamal, 2026-12-14: "channel has to be multiple
 * click"). `channels: ['email', 'in_app', 'whatsapp']` (or the old single
 * `channel`). One row per guest per channel, all under one batch_key; each
 * channel reaches only the guests it can (email address / app account /
 * mobile). All of them go out now, or at the scheduled time.
 */
/** The asked-for send time, for the auto name only (checked properly below). */
const scheduledAtRaw = (body) => { const d = body.scheduled_at ? new Date(body.scheduled_at) : null; return d && !Number.isNaN(d.getTime()) ? d : null; };

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
/** How long a repeat waits for the first request's result before it answers `sending`. */
const REPEAT_WAIT_MS = 10_000;

/** The answer to a repeated request: what the FIRST one did, read from its rows. Sends nothing. */
const repeatAnswer = async (client, { batch_key: batchKey, picked }, { channels, audience, scheduledAt }) => {
    // `recorded` = still going out.
    const going = (r) => r.status === 'recorded';
    let rows;
    for (const until = Date.now() + REPEAT_WAIT_MS; ; await pause(500)) {
        rows = await InvitationSend.findAll({
            where: { website_client_id: client.id, batch_key: batchKey },
            attributes: ['guest_id', 'channel', 'status', 'failed_reason', 'campaign_name', 'sent_at'],
            paranoid: false,
            raw: true,
        });
        if (Date.now() >= until || !rows.some(going)) break;
    }
    const byChannel = {};
    for (const ch of channels) {
        const mine = rows.filter((r) => r.channel === ch);
        const failed = mine.filter((r) => r.status === 'failed');
        byChannel[ch] = {
            recipients: mine.length,
            delivered: mine.filter((r) => r.status === 'sent' || r.status === 'delivered').length,
            failed: failed.length,
            reasons: [...new Set(failed.map((r) => r.failed_reason))].slice(0, 3),
            skipped: picked - mine.length,
        };
    }
    const sum = (k) => Object.values(byChannel).reduce((n, c) => n + c[k], 0);
    const recipients = new Set(rows.map((r) => r.guest_id)).size;
    let status = !sum('delivered') && sum('failed') ? 'failed' : 'sent';
    if (rows.some((r) => r.status === 'scheduled')) status = 'scheduled';
    else if (rows.some(going)) status = 'sending';
    return {
        batch_key: batchKey,
        campaign_key: `${batchKey}.${channels[0]}`,
        campaign_name: rows[0]?.campaign_name || null,
        channel: channels[0],
        channels,
        by_channel: byChannel,
        status,
        recipients,
        delivered: sum('delivered'),
        failed: sum('failed'),
        skipped: picked - recipients,
        scheduled_at: scheduledAt,
        sent_at: rows.find((r) => r.sent_at)?.sent_at || null,
        audience,
        delivery_connected: true,
        duplicate: true,
    };
};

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
        // Meta fixed the wording; whatever the request says is not used.
        if (ch === 'whatsapp') { messageFor[ch] = whatsapp.storedText(event, client); continue; }
        const m = String(given[ch] ?? body.message ?? '').trim();
        const plain = isHtmlMessage(m) ? htmlToText(m) : m;
        if (!plain) throw ApiError.badRequest(`Please write the ${CHANNEL_LABEL[ch]} message.`);
        const max = ch === 'push' ? MAX_PUSH : ch === 'email' ? MAX_MESSAGE * 2 : MAX_MESSAGE;
        if (plain.length > max) throw ApiError.badRequest(`The ${CHANNEL_LABEL[ch]} message can be at most ${max} characters.`);
        if (m.length > MAX_HTML) throw ApiError.badRequest(`The ${CHANNEL_LABEL[ch]} message is too long.`);
        if (ch !== 'email' && isHtmlMessage(m)) throw ApiError.badRequest(`The ${CHANNEL_LABEL[ch]} message must be plain text.`);
        messageFor[ch] = m;
    }
    // The guest's "invite_message" stamp: the app text if sent, else the email as text.
    const stampMessage = (messageFor.in_app ?? messageFor.push ?? messageFor.whatsapp ?? htmlToText(messageFor.email)).slice(0, 1000);

    // The channel's own fields (Customize step, 2026-12-15): `payload: { in_app: {...}, push: {...} }`.
    const payloadFor = {};
    const givenPayload = body.payload && typeof body.payload === 'object' ? body.payload : {};
    const timezone = /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$|^UTC$/.test(String(body.timezone || '')) ? String(body.timezone) : null;
    for (const ch of channels) payloadFor[ch] = cleanPayload(ch, givenPayload[ch] || {}, timezone);
    const templateCode = String(body.template_code || '').trim().slice(0, 60) || null;

    const subject = String(body.subject || '').trim().slice(0, 255) || null;
    const campaignName = String(body.campaign_name || '').replace(/\s+/g, ' ').trim().slice(0, 120)
        || autoCampaignName(channels[0], scheduledAtRaw(body) || new Date(), timezone);
    if (channels.includes('email') && !subject) throw ApiError.badRequest('Please enter the email subject.');

    // Groups and individuals may be combined ("by Group or Individuals, or both").
    const idsOf = (list) => [...new Set((Array.isArray(list) ? list : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
    const groupIds = idsOf(body.group_ids);
    const guestIds = idsOf(body.guest_ids);

    let scheduledAt = null;
    if (body.scheduled_at) {
        scheduledAt = new Date(body.scheduled_at);
        if (Number.isNaN(scheduledAt.getTime())) throw ApiError.badRequest('That is not a valid date and time.');
    }

    // A repeat of a send already taken: answer with that one (invitationSendGuard).
    const requestKey = guard.cleanKey(body.request_key);
    const contentHash = guard.sha256([
        event.id, audience, channels, channels.map((ch) => [messageFor[ch], payloadFor[ch]]), subject,
        String(body.campaign_name || '').trim(), templateCode, scheduledAt, groupIds, guestIds,
    ]);
    const answerFor = (first) => repeatAnswer(client, first, { channels, audience, scheduledAt });
    if (requestKey) {
        const first = await guard.findByKey(client.id, requestKey, contentHash);
        if (first) return answerFor(first);
    }
    // Switched off, no picture, no link: refused before anything is saved or sent.
    const whatsappPicture = channels.includes('whatsapp') ? await whatsapp.prepare(event) : null;

    if (scheduledAt) {
        // A time already past is a mistake, not "send now".
        if (scheduledAt.getTime() < Date.now() - 60_000) throw ApiError.badRequest('That time has already passed. Choose a later time.');
    }

    if (!groupIds.length && !guestIds.length) throw ApiError.badRequest('Choose at least one group or guest.');

    const or = [];
    if (groupIds.length) or.push({ group_id: { [Op.in]: groupIds } });
    if (guestIds.length) or.push({ id: { [Op.in]: guestIds } });
    const picked = await Guest.findAll({
        where: { website_client_id: client.id, event_id: event.id, [Op.or]: or },
        attributes: ['id', 'name', 'email', 'dial_code', 'mobile', 'whatsapp'],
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

    let first = null;
    const rows = await sequelize.transaction(async (t) => {
        first = await guard.claim({
            clientId: client.id,
            key: requestKey,
            contentHash,
            guestIds: perChannel.map((p) => p.guests.map((g) => g.id).sort((a, b) => a - b)),
            batchKey,
            picked: picked.length,
        }, t);
        if (first) return [];

        const created = await InvitationSend.bulkCreate(perChannel.flatMap(({ ch, guests }) => guests.map((g) => ({
            website_client_id: client.id,
            event_id: event.id,
            guest_id: g.id,
            batch_key: batchKey,
            campaign_name: campaignName,
            channel: ch,
            provider: ch === 'whatsapp' ? whatsapp.PROVIDER : null,
            subject: ch === 'email' ? subject : null,
            message: messageFor[ch],
            payload: ch === 'whatsapp' ? { ...payloadFor[ch], ...whatsappPicture } : payloadFor[ch],
            template_code: templateCode,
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
    if (first) return answerFor(first);
    guard.forgetOld(client.id).catch(() => {});

    const byChannel = {};
    for (const { ch, guests } of perChannel) {
        const mine = rows.filter((r) => r.channel === ch);
        let outcome = null;
        if (!scheduledAt && mine.length && ch === 'email') {
            const inApp = new Set(rows.filter((r) => r.channel === 'in_app').map((r) => r.guest_id));
            outcome = await deliverEmails(client, event, mine, inApp);
        }
        if (!scheduledAt && mine.length && ch === 'in_app') outcome = await deliverInApp(event, mine, registered);
        if (!scheduledAt && mine.length && ch === 'push') outcome = await deliverPush(event, mine, registered);
        if (!scheduledAt && mine.length && ch === 'whatsapp') outcome = await whatsapp.deliver(client, event, mine);
        byChannel[ch] = {
            recipients: guests.length,
            delivered: outcome ? outcome.sent : 0,
            failed: outcome ? outcome.failed : 0,
            reasons: outcome?.reasons || [],
            skipped: picked.length - guests.length,
        };
    }
    const delivered = Object.values(byChannel).reduce((n, c) => n + c.delivered, 0);
    const failed = Object.values(byChannel).reduce((n, c) => n + c.failed, 0);

    return {
        batch_key: batchKey,
        campaign_key: `${batchKey}.${channels[0]}`,
        campaign_name: campaignName,
        channel: channels[0],
        channels,
        by_channel: byChannel,
        status: scheduledAt ? 'scheduled' : !delivered && failed ? 'failed' : 'sent',
        recipients: reachedIds.size,
        delivered,
        failed,
        skipped: picked.length - reachedIds.size,
        scheduled_at: scheduledAt,
        sent_at: scheduledAt ? null : now,
        audience,
        delivery_connected: true,
        duplicate: false,
    };
};

/* ── Step 4: the list ──────────────────────────────────────────────────── */

const list = async (client, query = {}) => {
    const event = await ownEvent(client.id, query.event_id);
    const page = Math.max(1, Number(query.page) || 1);
    // Export Report asks for the whole campaign at once.
    const limit = query.all === '1' || query.all === 'true' ? 5000 : Math.min(100, Math.max(1, Number(query.limit) || 10));

    const where = { website_client_id: client.id, event_id: event.id };
    if (CHANNELS.includes(query.channel)) where.channel = query.channel;
    if (STATUSES.includes(query.status)) where.status = query.status;
    // View Details: one campaign (batch + channel).
    const campaign = parseCampaignKey(query.campaign);
    if (campaign) { where.batch_key = campaign.batch; where.channel = campaign.channel; }
    if (query.opened === 'yes') where.opened_at = { [Op.ne]: null };
    if (query.opened === 'no') where.opened_at = null;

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
                payload: r.payload || null,
                template_code: r.template_code || null,
                status: r.status,
                scheduled_at: r.scheduled_at,
                sent_at: r.sent_at,
                delivered_at: r.delivered_at,
                opened_at: r.opened_at,
                clicked_at: r.clicked_at,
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
        stats: campaign ? null : await stats(client.id, event.id),
        delivery_connected: await require('./msg91Whatsapp.service').invitationsReady(),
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
                SUM(s.channel = 'push') AS push,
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
        by_channel: { whatsapp: n(totals.whatsapp), email: n(totals.email), in_app: n(totals.in_app), push: n(totals.push) },
    };
};

/* ── Step 4: row actions ───────────────────────────────────────────────── */

const ownRow = async (clientId, id) => {
    const row = await InvitationSend.findOne({ where: { id: Number(id) || 0, website_client_id: clientId } });
    if (!row) throw ApiError.notFound('Invitation not found.');
    return row;
};

/**
 * Delivers rows again, in place (Invitation History, 2026-12-15): the guest
 * stays ONE row of their campaign, so the campaign's counts stay true.
 * Rows are first put back to `recorded`; each deliverer then marks sent / failed.
 *
 * A double click (2026-12-24): one that went out in the last minute, or is still going out, is
 * left alone. The rows are locked while they are taken, so two requests never take the same one.
 */
const RESEND_AFTER_MS = 60_000;
const STILL_SENDING_MS = 10 * 60_000;
const redeliver = async (client, event, asked) => {
    const now = new Date();
    const before = (ms) => ({ [Op.or]: [null, { [Op.lt]: new Date(now.getTime() - ms) }] });
    const rows = await sequelize.transaction(async (transaction) => {
        const free = await InvitationSend.findAll({
            where: {
                id: { [Op.in]: asked.map((r) => r.id) },
                [Op.or]: [
                    { status: 'failed' },
                    { status: { [Op.in]: ['sent', 'delivered'] }, sent_at: before(RESEND_AFTER_MS) },
                    { status: 'recorded', sent_at: before(STILL_SENDING_MS) },
                ],
            },
            order: [['id', 'ASC']],
            transaction,
            lock: transaction.LOCK.UPDATE,
        });
        if (free.length) {
            await InvitationSend.update(
                { status: 'recorded', failed_reason: null, sent_at: now },
                { where: { id: { [Op.in]: free.map((r) => r.id) } }, transaction },
            );
        }
        return free;
    });
    if (!rows.length) throw ApiError.conflict('This invitation was sent just now. Please wait a minute before sending it again.');
    await Guest.update({ invited_at: now }, { where: { website_client_id: client.id, id: { [Op.in]: rows.map((r) => r.guest_id) } } });
    const ch = rows[0].channel;
    const deliver = { email: () => deliverEmails(client, event, rows), in_app: () => deliverInApp(event, rows), push: () => deliverPush(event, rows), whatsapp: () => whatsapp.deliver(client, event, rows) }[ch];
    return { reasons: [], ...(await deliver()), recipients: rows.length };
};

/** A WhatsApp row saved before WhatsApp was connected must never go out by accident. */
const assertSendable = (row) => {
    if (row.channel === 'whatsapp' && row.provider !== whatsapp.PROVIDER) {
        throw ApiError.badRequest('This invitation was only saved, before WhatsApp was connected. Use Edit & Send Again to send it.');
    }
};

/** Resend Invitation (one guest, View Details): the same row, delivered again now. */
const resend = async (client, id) => {
    const row = await ownRow(client.id, id);
    if (row.status === 'scheduled') throw ApiError.badRequest('This invitation has not gone out yet — it is scheduled.');
    assertSendable(row);
    const guest = await Guest.findOne({
        where: { id: row.guest_id, website_client_id: client.id },
        attributes: ['id', 'email', 'dial_code', 'mobile', 'whatsapp'],
    });
    if (!guest) throw ApiError.badRequest('That guest has been removed.');
    const account = row.channel === 'in_app' || row.channel === 'push' ? (await registeredClients([guest])).get(guest.id) : null;
    if (!reachable(guest, row.channel, account)) {
        throw ApiError.badRequest(`This guest has no ${missingText(row.channel).replace(/^an? /, '')} any more.`);
    }
    const event = await ownEvent(client.id, row.event_id);
    if (row.channel === 'whatsapp') await whatsapp.prepare(event, row.payload);
    await redeliver(client, event, [row]);
    await row.reload();
    return { id: row.id, status: row.status, sent_at: row.sent_at, failed_reason: row.failed_reason || null, delivery_connected: true };
};

/** Remove Recipient: the row leaves the list (soft delete). The guest is untouched. */
const remove = async (client, id) => {
    const row = await ownRow(client.id, id);
    await row.destroy();
    return { id: row.id };
};

/* ── Invitation History (design 00, 2026-12-15): one row per send ───────── */

/** A campaign = one batch on one channel: "<batch_key>.<channel>". */
const parseCampaignKey = (key) => {
    const m = /^([a-f0-9]{8,40})\.(whatsapp|email|in_app|push)$/.exec(String(key || ''));
    return m ? { batch: m[1], channel: m[2] } : null;
};

const CAMPAIGN_STATUSES = ['completed', 'scheduled', 'sending', 'failed', 'recorded'];
const RANGES = { today: 0, '7d': 7, '30d': 30, '90d': 90 };

/** Completed / Scheduled / Sending / Failed / Recorded (WhatsApp, saved before it was connected) — from the row counts. */
const campaignStatusSql = `CASE
    WHEN SUM(s.status = 'scheduled') = COUNT(*) THEN 'scheduled'
    WHEN SUM(s.status = 'failed') = COUNT(*) THEN 'failed'
    WHEN MAX(s.channel) = 'whatsapp' AND MAX(s.provider) IS NULL THEN 'recorded'
    WHEN SUM(s.status IN ('scheduled','recorded')) > 0 THEN 'sending'
    ELSE 'completed' END`;

/** The guest answered the RSVP after this row went out (portal board, or in the app). */
const rsvpAfterSql = `(
    (g.rsvp_responded_at IS NOT NULL AND g.rsvp_responded_at >= COALESCE(s.sent_at, s.created_at))
    OR EXISTS (SELECT 1 FROM event_participants ep
                WHERE ep.guest_id = s.guest_id AND ep.event_id = s.event_id AND ep.deleted_at IS NULL
                  AND ep.rsvp_status IS NOT NULL AND ep.rsvp_status <> 'no_response'
                  AND COALESCE(ep.responded_at, ep.created_at) >= COALESCE(s.sent_at, s.created_at)))`;

const campaignShape = (r) => {
    const n = (v) => Number(v) || 0;
    const sentOn = r.status === 'scheduled' ? r.scheduled_at : r.sent_on;
    return {
        key: `${r.batch_key}.${r.channel}`,
        batch_key: r.batch_key,
        name: r.name || autoCampaignName(r.channel, r.sent_on || r.created_at),
        channel: r.channel,
        template_code: r.template_code || null,
        subject: r.subject || null,
        status: r.status,
        sent_on: sentOn,
        scheduled_at: r.scheduled_at,
        recipients: n(r.recipients),
        sent: n(r.sent),
        // WhatsApp: only what the phone confirmed (nothing, until MSG91's webhook is connected).
        delivered: n(r.delivered),
        opened: n(r.opened),
        clicked: n(r.clicked),
        rsvp: n(r.rsvp),
        failed: n(r.failed),
        created_at: r.created_at,
    };
};

const campaignSelect = `SELECT s.batch_key, s.channel,
        MAX(s.campaign_name) AS name, MAX(s.template_code) AS template_code, MAX(s.subject) AS subject,
        MIN(s.created_at) AS created_at, MIN(COALESCE(s.sent_at, s.scheduled_at, s.created_at)) AS sent_on,
        MIN(s.scheduled_at) AS scheduled_at,
        COUNT(*) AS recipients,
        SUM(s.status IN ('sent','delivered')) AS sent,
        SUM(s.status = 'delivered' OR (s.status = 'sent' AND s.channel <> 'whatsapp')) AS delivered,
        SUM(s.opened_at IS NOT NULL) AS opened,
        SUM(s.clicked_at IS NOT NULL) AS clicked,
        SUM(s.status = 'failed') AS failed,
        SUM(${rsvpAfterSql}) AS rsvp,
        ${campaignStatusSql} AS status
   FROM invitation_sends s
   LEFT JOIN guests g ON g.id = s.guest_id`;

/**
 * GET /client/invitation-sends/campaigns — the Invitation History table, its
 * five cards, the channel tabs and the Template filter.
 * Filters: channel, status, template, range (today | 7d | 30d | 90d), search (name or template).
 */
const campaigns = async (client, query = {}) => {
    const event = await ownEvent(client.id, query.event_id);
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(query.limit) || 10));
    const rep = { clientId: client.id, eventId: event.id };

    const where = ['s.website_client_id = :clientId', 's.event_id = :eventId', 's.deleted_at IS NULL'];
    if (CHANNELS.includes(query.channel)) { where.push('s.channel = :channel'); rep.channel = query.channel; }
    if (query.template) { where.push('s.template_code = :template'); rep.template = String(query.template).slice(0, 60); }
    if (query.range in RANGES) {
        const from = new Date();
        from.setHours(0, 0, 0, 0);
        from.setDate(from.getDate() - RANGES[query.range]);
        where.push('COALESCE(s.sent_at, s.scheduled_at, s.created_at) >= :from');
        rep.from = from;
    }
    const having = [];
    if (CAMPAIGN_STATUSES.includes(query.status)) { having.push('status = :status'); rep.status = query.status; }
    const search = String(query.search || '').trim();
    if (search) { having.push('(name LIKE :like OR template_code LIKE :like)'); rep.like = `%${search}%`; }

    const grouped = `${campaignSelect}
        WHERE ${where.join(' AND ')}
        GROUP BY s.batch_key, s.channel
        ${having.length ? `HAVING ${having.join(' AND ')}` : ''}`;

    const allWhere = 's.website_client_id = :clientId AND s.event_id = :eventId AND s.deleted_at IS NULL';
    const [[rows], [[count]], [tabs], [[totals]], [templates]] = await Promise.all([
        sequelize.query(`${grouped} ORDER BY sent_on DESC, created_at DESC LIMIT :limit OFFSET :offset`,
            { replacements: { ...rep, limit, offset: (page - 1) * limit } }),
        sequelize.query(`SELECT COUNT(*) AS n FROM (${grouped}) t`, { replacements: rep }),
        sequelize.query(`SELECT channel, COUNT(DISTINCT batch_key) AS n FROM invitation_sends s WHERE ${allWhere} GROUP BY channel`, { replacements: rep }),
        sequelize.query(`SELECT COUNT(*) AS campaigns, SUM(recipients) AS recipients, SUM(sent) AS sent, SUM(delivered) AS delivered,
                SUM(IF(channel = 'whatsapp', delivered, recipients)) AS trackable,
                SUM(opened) AS opened, SUM(clicked) AS clicked, SUM(rsvp) AS rsvp
              FROM (${campaignSelect} WHERE ${allWhere} GROUP BY s.batch_key, s.channel) t`, { replacements: rep }),
        sequelize.query(`SELECT DISTINCT template_code FROM invitation_sends s WHERE ${allWhere} AND template_code IS NOT NULL`, { replacements: rep }),
    ]);
    const n = (v) => Number(v) || 0;
    const byChannel = { email: 0, whatsapp: 0, in_app: 0, push: 0 };
    for (const t of tabs) byChannel[t.channel] = n(t.n);
    const total = n(count.n);
    return {
        rows: rows.map(campaignShape),
        pagination: { page, limit, totalItems: total, totalPages: Math.max(1, Math.ceil(total / limit)) },
        stats: {
            campaigns: n(totals.campaigns),
            recipients: n(totals.recipients),
            sent: n(totals.sent),
            delivered: n(totals.delivered),
            // Recipients whose delivery is known: the base of the Delivered percentage.
            trackable: n(totals.trackable),
            opened: n(totals.opened),
            clicked: n(totals.clicked),
            rsvp: n(totals.rsvp),
            by_channel: byChannel,
        },
        templates: templates.map((t) => t.template_code),
    };
};

const ownCampaign = async (clientId, key) => {
    const c = parseCampaignKey(key);
    if (!c) throw ApiError.notFound('Invitation not found.');
    const rows = await InvitationSend.findAll({
        where: { website_client_id: clientId, batch_key: c.batch, channel: c.channel },
        order: [['id', 'ASC']],
    });
    if (!rows.length) throw ApiError.notFound('Invitation not found.');
    return { ...c, rows };
};

/** GET /campaigns/:key — one campaign: its counts and everything Edit & Send Again needs. */
const campaign = async (client, key) => {
    const { batch, channel, rows } = await ownCampaign(client.id, key);
    const [[summary]] = await sequelize.query(
        `${campaignSelect} WHERE s.website_client_id = :clientId AND s.batch_key = :batch AND s.channel = :channel AND s.deleted_at IS NULL
          GROUP BY s.batch_key, s.channel`,
        { replacements: { clientId: client.id, batch, channel } },
    );
    const first = rows[0];
    return {
        ...campaignShape(summary),
        event_id: first.event_id,
        message: first.message,
        payload: first.payload || null,
        timezone: first.payload?.timezone || null,
        guest_ids: [...new Set(rows.map((r) => r.guest_id))],
    };
};

/** Resend Invitation (whole campaign): to every guest who has not opened it yet, failed ones included. */
const resendCampaign = async (client, key) => {
    const { channel, rows } = await ownCampaign(client.id, key);
    assertSendable(rows[0]);
    if (rows.every((r) => r.status === 'scheduled')) throw ApiError.badRequest('This invitation has not gone out yet — it is scheduled.');
    const todo = rows.filter((r) => r.status !== 'scheduled' && !r.opened_at);
    if (!todo.length) throw ApiError.badRequest('Every guest has already opened this invitation.');
    const event = await ownEvent(client.id, rows[0].event_id);
    if (channel === 'whatsapp') await whatsapp.prepare(event, todo[0].payload);
    const out = await redeliver(client, event, todo);
    return { recipients: out.recipients, delivered: out.sent, failed: out.failed, reasons: out.reasons };
};

/** Delete (whole campaign): its rows leave the history; a scheduled one is cancelled. Guests untouched. */
const removeCampaign = async (client, key) => {
    const { batch, channel, rows } = await ownCampaign(client.id, key);
    await InvitationSend.destroy({ where: { website_client_id: client.id, batch_key: batch, channel } });
    return { key, removed: rows.length };
};

module.exports = {
    getAudience, send, list, resend, remove, deliverDue, renderInvite, placeholderValues,
    buildInviteEmail, buildTemplateEmail,
    campaigns, campaign, resendCampaign, removeCampaign, CHANNELS, STATUSES,
};
