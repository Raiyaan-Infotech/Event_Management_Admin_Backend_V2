/**
 * Message Templates (admin Notification section) -> sent when the scenario happens.
 * Email (Amazon SES), In-App (bell feed) and Push (FCM) — whichever channels are ticked.
 *
 * When something happens in the app (account created, date booked, plan changed ...)
 * the code calls `notifyEmail('<trigger_key>', { to, values })`. This finds the ACTIVE
 * template mapped to that trigger, and if its channels include "email" it fills the
 * {{variables}} and sends it — through Amazon SES when the SES_* env variables are set
 * (see sesMailer.service.js), otherwise through the saved Email Configuration.
 *
 * Rules:
 *   - No template, template inactive / draft, or email not ticked -> nothing is sent.
 *   - Per-event templates obey the organizer's on/off switch for that event
 *     (event_notification_template_prefs, "no row = on").
 *   - Never throws and never slows the request: notifyEmail runs after the response
 *     path, a failure is only logged.
 */
const { Op } = require('sequelize');
const { NotificationTemplate, EventNotificationTemplatePref } = require('../models');
const logger = require('../utils/logger');

const NO_TEMPLATE = 'no active template for this trigger';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The client portal address used for {{login_link}} and other portal links. */
const portalUrl = () =>
    String(process.env.CLIENT_PORTAL_URL || process.env.CLIENT_URL || 'https://client.eventinvit.in')
        .trim()
        .replace(/\/+$/, '');

/** Values every template may use without the caller passing them. */
const defaultValues = () => {
    const portal = portalUrl();
    return {
        app_name: process.env.APP_NAME || 'EventInvit',
        support_email: process.env.SUPPORT_EMAIL || process.env.SES_REPLY_TO || require('./sesMailer.service').fromEmail() || '',
        login_link: `${portal}/dashboard`,
        create_event_link: `${portal}/dashboard/events/create`,
        upgrade_link: `${portal}/dashboard/billing`,
        invoice_link: `${portal}/dashboard/billing`,
        chat_link: `${portal}/dashboard`,
        credits_link: `${portal}/dashboard/billing`,
        payment_link: `${portal}/dashboard/billing`,
        current_year: String(new Date().getFullYear()),
    };
};

const findTemplate = async (triggerKey, eventCategoryId) => {
    const where = { trigger_key: triggerKey, is_active: 1 };
    if (eventCategoryId) {
        where[Op.or] = [{ event_category_id: null }, { event_category_id: eventCategoryId }];
    }
    const row = await NotificationTemplate.findOne({ where, order: [['id', 'ASC']] });
    return row ? row.toJSON() : null;
};

const isOffForEvent = async (eventId, templateId) => {
    if (!eventId) return false;
    const pref = await EventNotificationTemplatePref.findOne({
        where: { event_id: eventId, notification_template_id: templateId },
        attributes: ['enabled'],
    });
    return Boolean(pref && !pref.enabled);
};

const hasChannel = (t, c) => Array.isArray(t.channels) && t.channels.includes(c);

/** Mobile trays cut at the first newline, so push text is one line. */
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/**
 * In-App (bell feed) + Push (FCM) part of the template, sent to the organizer's
 * account (`clientId`). Each channel only when it is ticked on the template.
 */
const sendAppChannels = async (t, triggerKey, all, { clientId, eventId, link }) => {
    const out = { in_app: 'skipped', push: 'skipped' };
    if (!clientId || !t.title) return out;
    const templates = require('./notificationTemplate.service');
    const title = templates.fillValues(t.title, all, { blank: true });
    const body = templates.fillValues(t.content || '', all, { blank: true });
    const deepLink = link || t.action_url || (eventId ? `/dashboard/events/${eventId}` : '/dashboard');

    if (hasChannel(t, 'in_app')) {
        const row = await require('./clientNotification.service').notify(clientId, {
            type: triggerKey,
            title,
            body,
            eventId: eventId || null,
            link: deepLink,
            companyId: t.company_id || null,
            meta: { template_id: t.id, trigger_key: triggerKey },
        });
        out.in_app = row ? 'sent' : 'skipped';
    }
    // Push ticked = pushed, like Email (Jamal, 2026-12-09) — organizer templates too, to the
    // devices of the account the scenario is for (the 2026-12-04 organizer block is removed).
    if (hasChannel(t, 'push')) {
        try {
            const { ClientDeviceToken } = require('../models');
            const tokens = await ClientDeviceToken.findAll({
                where: { website_client_id: clientId, is_active: 1 },
                attributes: ['id', 'token'],
            });
            if (tokens.length) {
                const r = await require('./pushSender.service').sendToTokens(tokens, {
                    title,
                    body: oneLine(body),
                    imageUrl: t.image_url || undefined,
                    deepLink,
                    data: { type: triggerKey, template_id: String(t.id), ...(eventId ? { event_id: String(eventId) } : {}) },
                });
                out.push = `${(r || []).filter((x) => x.ok).length}/${tokens.length} devices`;
            } else {
                out.push = 'no device';
            }
        } catch (err) {
            out.push = `failed: ${err.message}`;
        }
    }
    return out;
};

/**
 * Fires the trigger's template now on every ticked channel and reports what happened:
 *   { status: 'sent' | 'skipped' | 'failed', reason?, email?, in_app?, push? }
 *
 *   to       — email address(es) for the Email channel
 *   clientId — the organizer's account for the In-App + Push channels
 *   replyTo / replyNote — answers go here instead of the template's Reply-To; the note says so in the email
 *   companyId — whose Email Configuration is used when Amazon SES is off
 */
const sendTriggerEmail = async (triggerKey, {
    to, clientId = null, values = {}, eventId = null, eventCategoryId = null, link = null, replyTo, replyNote, companyId,
} = {}) => {
    const recipients = (Array.isArray(to) ? to : [to])
        .map((s) => String(s || '').trim().toLowerCase())
        .filter((s) => EMAIL_RE.test(s));
    if (!recipients.length && !clientId) return { status: 'skipped', reason: 'no recipient' };

    const t = await findTemplate(triggerKey, eventCategoryId);
    if (!t) return { status: 'skipped', reason: NO_TEMPLATE };
    if (await isOffForEvent(eventId, t.id)) return { status: 'skipped', reason: 'turned off for this event' };

    const templates = require('./notificationTemplate.service');
    const emailSender = require('./emailSender.service');
    // {{support_email}} = the template's Reply-To when set (not the no-reply sender).
    const all = { ...defaultValues(), ...(t.email_reply_to ? { support_email: t.email_reply_to } : {}), ...clean(values) };
    const result = { status: 'sent', sent: [], failed: [] };

    if (!hasChannel(t, 'email')) result.email = 'not ticked';
    else if (!t.email_subject || !t.email_body) result.email = 'no subject / body';
    else if (!recipients.length) result.email = 'no address';
    else {
        const subject = templates.fillValues(t.email_subject, all, { blank: true });
        const html = templates.buildEmailHtml(t, all, { blank: true, replyNote });
        // One mail per person, so one guest never sees another guest's address.
        for (const addr of recipients) {
            try {
                const r = await emailSender.sendDirect({
                    to: addr, subject, body: html,
                    fromName: t.email_sender_name, fromAddress: t.email_sender_email, replyTo: replyTo || t.email_reply_to, companyId,
                });
                result.sent.push(addr);
                result.messageId = r.messageId;
            } catch (err) {
                result.failed.push({ to: addr, reason: err.message });
            }
        }
        result.email = `sent ${result.sent.length}, failed ${result.failed.length}`;
    }

    Object.assign(result, await sendAppChannels(t, triggerKey, all, { clientId, eventId, link }));

    const anySent = result.sent.length || result.in_app === 'sent' || /^[1-9]/.test(result.push || '');
    if (!anySent) {
        result.status = result.failed.length ? 'failed' : 'skipped';
        result.reason = result.failed[0]?.reason || 'nothing to send on the ticked channels';
    }
    logger.info?.(`[notification] ${triggerKey} template #${t.id}: email ${result.email}; in-app ${result.in_app}; push ${result.push}`);
    return result;
};

/** Drops null / undefined and turns numbers / dates into text. */
const clean = (values) => {
    const out = {};
    for (const [k, v] of Object.entries(values || {})) {
        if (v === undefined || v === null) continue;
        out[k] = v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
    }
    return out;
};

/**
 * Fire-and-forget: the caller does not wait and a failure never reaches the
 * user's request. Use this at every fire point.
 */
const notifyEmail = (triggerKey, opts = {}) => {
    setImmediate(() => {
        sendTriggerEmail(triggerKey, opts).catch((err) => {
            logger.warn?.(`[notification-email] ${triggerKey} failed: ${err.message}`);
        });
    });
};

/** "INR 1,180.00" style amount for the templates. */
const money = (amount, currency = 'INR') => {
    const n = Number(amount);
    if (!Number.isFinite(n)) return '';
    return `${currency} ${Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

/**
 * Fire-and-forget for an organizer account: loads the client (when only an id is
 * given) and fills {{client_name}} / {{email}} itself. Email goes to the account's
 * address, In-App + Push to the account.
 */
const notifyClient = (triggerKey, client, { values = {}, to = null, fallback = null, ...opts } = {}) => {
    setImmediate(async () => {
        try {
            let c = client && typeof client === 'object' ? client : null;
            if (!c && client) {
                const { WebsiteClient } = require('../models');
                c = await WebsiteClient.findByPk(client, { attributes: ['id', 'name', 'email'], paranoid: false });
            }
            if (!c) return;
            const r = await sendTriggerEmail(triggerKey, {
                ...opts,
                to: to || c.email,
                clientId: c.id,
                values: { client_name: c.name, email: c.email, ...values },
            });
            // `fallback` = the old built-in message, used only while no template exists for it.
            if (fallback && r.reason === NO_TEMPLATE) await fallback();
        } catch (err) {
            logger.warn?.(`[notification] ${triggerKey} failed: ${err.message}`);
        }
    });
};

/** {{login_time}} {{device}} {{browser}} {{ip_location}} from a request (security emails). */
const requestValues = (req) => {
    const meta = req ? require('./clientSession.service').describeRequest(req) : {};
    return {
        login_time: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }),
        // device_name is "iOS · Mobile Safari" (already has the browser) and templates print
        // "{{device}} · {{browser}}" -> the browser came out twice. The OS alone here.
        device: meta.os || meta.device_name || 'Unknown device',
        browser: meta.browser || 'Unknown browser',
        ip_location: meta.ip_address || 'Unknown',
    };
};

/** Same as notifyEmail; the name says it covers every channel. */
const notifyTrigger = notifyEmail;

module.exports = { defaultValues, notifyEmail, notifyTrigger, notifyClient, requestValues, sendTriggerEmail, portalUrl, money };
