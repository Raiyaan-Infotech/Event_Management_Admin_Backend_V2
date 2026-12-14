const { Op } = require('sequelize');
const {
    Event,
    EventParticipant,
    NotificationTemplate,
    EventNotificationTemplatePref,
    ClientDeviceToken,
} = require('../models');
const notifications = require('./clientNotification.service');
const pushSender = require('./pushSender.service');
const logger = require('../utils/logger');

/**
 * System-triggered notifications driven by the NotificationTemplate catalogue.
 *
 * ── ARCHITECTURE ────────────────────────────────────────────────────────────
 * 1. Admin defines the catalogue (NotificationTemplate) with dynamic placeholders.
 * 2. Client configures per-event overrides in EventNotificationTemplatePref
 *    ("no row = enabled", explicit `enabled = false` silences that template).
 * 3. When an event trigger fires (e.g. "Welcome Invitation" when a new user/guest
 *    comes in), this service checks:
 *    - Does an active template exist and apply to this event's category/type?
 *    - Did the client turn it OFF in the client portal for this event?
 *      If OFF -> abort immediately, do NOT send or show.
 *      If ON  -> render placeholders and dispatch via the template's channels
 *                (in_app -> ClientNotification, push -> FCM via pushSender).
 */

/**
 * Machine keys, matched exactly against `notification_templates.trigger_key`
 * (set by the admin from a fixed dropdown — see notificationTemplate.service.js's
 * SYSTEM_TRIGGERS). Never matched against `name`: a template's display name
 * can be freely renamed without this lookup breaking.
 *
 * Only WELCOME_INVITATION has an implementing trigger function below; the
 * other three are reserved keys for triggers not yet built.
 */
const TEMPLATE_TRIGGER_KEYS = {
    WELCOME_INVITATION: 'welcome_invitation',
    RSVP_CONFIRMATION: 'rsvp_confirmation',
    RSVP_DECLINED: 'rsvp_declined',
    EVENT_DAY_REMINDER: 'event_day_reminder',
    AGENDA_UPDATED: 'agenda_updated',
    INVITATION_SEND: 'invitation_send',
    REMINDER_24H: 'reminder_24h',
    // Plan allowances crossing 50% / 75% / 100% (storage per account, photos /
    // videos per event). See USAGE_LEVELS.
    STORAGE_HALF_FULL: 'storage_half_full',
    STORAGE_75_FULL: 'storage_75_full',
    STORAGE_FULL: 'storage_full',
    PHOTOS_HALF_FULL: 'photos_half_full',
    PHOTOS_75_FULL: 'photos_75_full',
    PHOTOS_FULL: 'photos_full',
    VIDEOS_HALF_FULL: 'videos_half_full',
    VIDEOS_75_FULL: 'videos_75_full',
    VIDEOS_FULL: 'videos_full',
};

/** Usage alert levels, highest first: threshold and trigger_key suffix. */
const USAGE_LEVELS = [
    { level: 'full', at: 1, suffix: 'full' },
    { level: 'three_quarter', at: 0.75, suffix: '75_full' },
    { level: 'half', at: 0.5, suffix: 'half_full' },
];

/** Formats a date string nicely for human notification reading. */
// "15 Dec 2026" — the same date style as the invitation (Jamal, 2026-12-09).
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const formatDate = (dateVal) => {
    if (!dateVal) return '';
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateVal instanceof Date ? dateVal.toISOString() : String(dateVal));
    return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : String(dateVal);
};
// "18:00:00" -> "06:00 PM"
const formatTime = (t) => {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
    if (!m) return '';
    const h = Number(m[1]);
    return `${String(h % 12 || 12).padStart(2, '0')}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
};

/** Substitutes {{key}} placeholders in template text. */
const renderPlaceholders = (text, vars = {}) =>
    String(text || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key) => vars[key] ?? match);

/**
 * Finds the active template tagged with this trigger_key, applicable to this
 * event's category. trigger_key is unique, so at most one row can match.
 */
const findApplicableTemplate = async (triggerKey, event) => {
    return NotificationTemplate.findOne({
        where: {
            trigger_key: triggerKey,
            is_active: 1,
            [Op.or]: [{ event_category_id: null }, { event_category_id: event.event_category_id }],
        },
        include: [
            { association: 'notificationCategory', attributes: ['id', 'name', 'icon', 'color'] },
        ],
        order: [
            ['sort_order', 'ASC'],
            ['id', 'ASC'],
        ],
    });
};

/**
 * Checks whether this template is enabled for this event by consulting the
 * client's per-event overrides in `event_notification_template_prefs`.
 *
 * Convention: "No row = ON". Only an explicit `enabled = false` silences it.
 */
const isTemplateEnabledForEvent = async (eventId, templateId) => {
    const pref = await EventNotificationTemplatePref.findOne({
        where: {
            event_id: eventId,
            notification_template_id: templateId,
        },
        attributes: ['enabled'],
    });

    if (pref && !pref.enabled) {
        return false;
    }
    return true;
};

/**
 * Trigger: Welcome Invitation.
 *
 * Fires when a new user/guest comes in (e.g. self-registration via QR code,
 * host adding a new guest in the portal, or joining the event).
 *
 * ⚠ "when client portal i off that welcom invitation not showing okay mind it"
 * If the client turned OFF this template for this event in the client portal,
 * this function exits early without recording any notification or sending push.
 *
 * @param {Object} params
 * @param {number} [params.eventId]
 * @param {Object} [params.event] - Optional loaded Event model instance
 * @param {Object} [params.guest] - Optional EventParticipant instance
 * @param {Object} [params.client] - Optional WebsiteClient instance (participant or scanner)
 * @param {number} [params.companyId]
 * @returns {Promise<Object>} Outcome summary
 */
const triggerWelcomeInvitation = async ({
    eventId,
    event: providedEvent = null,
    guest = null,
    client = null,
    companyId = null,
} = {}) => {
    try {
        const targetEventId = providedEvent?.id || eventId || guest?.event_id;
        if (!targetEventId) {
            return { triggered: false, reason: 'missing_event_id' };
        }

        // 1. Resolve event details
        let event = providedEvent;
        if (!event) {
            event = await Event.findByPk(targetEventId, { attributes: GUEST_EVENT_ATTRS });
        }
        if (!event) {
            return { triggered: false, reason: 'event_not_found' };
        }

        // 2. Find applicable "Welcome Invitation" template
        const template = await findApplicableTemplate(TEMPLATE_TRIGGER_KEYS.WELCOME_INVITATION, event);
        if (!template) {
            logger.info?.(`[NotificationTrigger] No active Welcome Invitation template found for event ${event.id}`);
            return { triggered: false, reason: 'template_not_found' };
        }

        // 3. Check client portal preference for this event
        const isEnabled = await isTemplateEnabledForEvent(event.id, template.id);
        if (!isEnabled) {
            logger.info?.(
                `[NotificationTrigger] "${template.name}" (ID ${template.id}) is disabled in client portal for event ${event.id}. Skipping Welcome Invitation.`
            );
            return { triggered: false, reason: 'disabled_by_client_portal' };
        }

        // 4. Interpolate template variables
        const guestName = guest?.name || client?.name || 'Guest';
        const venue = event.venue_name || event.venue_address || 'Event Venue';
        const variables = {
            ...guestEventValues(event),
            guest_name: guestName,
            event_name: event.name || 'Our Event',
            venue_name: venue,
        };

        const renderedTitle = renderPlaceholders(template.title, variables);
        const renderedBody = renderPlaceholders(template.content, variables);
        const channels = Array.isArray(template.channels) && template.channels.length
            ? template.channels
            : ['in_app', 'push'];

        // 5. Determine in-app notification recipients
        // Both the client/host and the participant/guest should have the record available
        const recipientClientIds = new Set();
        if (event.website_client_id) recipientClientIds.add(Number(event.website_client_id));
        if (guest?.participant_client_id) recipientClientIds.add(Number(guest.participant_client_id));
        if (client?.id) recipientClientIds.add(Number(client.id));

        /*
          ── WHO IS PUSHED IS NOT WHO GETS THE RECORD ───────────────────────
          The set above is for the IN-APP feed, and putting the host in it is
          deliberate: they keep a copy of every invitation their event sent.

          A push is not a record, it is a message addressed to someone. This
          one is written TO the guest — "Welcome", their name, their event — so
          pushing it to the host makes their phone buzz with a greeting meant
          for somebody else. That is what reusing this set for push did.

          So the host is dropped, UNLESS they are also the person being
          welcomed: a host who joined their own event as a guest is a real
          case, and they should still be told.
        */
        const welcomedIds = new Set();
        if (guest?.participant_client_id) welcomedIds.add(Number(guest.participant_client_id));
        if (client?.id) welcomedIds.add(Number(client.id));
        const pushClientIds = welcomedIds.size ? welcomedIds : new Set();

        const effectiveCompanyId = companyId ?? event.company_id ?? template.company_id ?? 1;

        // Verify guestId exists in event_participants table to respect foreign key constraint
        let validGuestId = null;
        if (guest?.id) {
            const guestExists = await EventParticipant.findByPk(guest.id, { attributes: ['id'] });
            if (guestExists) validGuestId = guest.id;
        }

        // Email ticked -> the welcomed guest only (never the host), like push.
        let emailed = null;
        if (wantsEmail(template)) {
            let to = String(guest?.email || client?.email || '').trim().toLowerCase();
            if (!EMAIL_RE.test(to) && guest?.id) to = (await guestEmails([{ id: guest.id }])).values().next().value || '';
            emailed = EMAIL_RE.test(to) ? await emailGuest(template, to, variables) : false;
        }

        // Dispatch In-App Notifications
        if (channels.includes('in_app')) {
            for (const recipientId of recipientClientIds) {
                await notifications.notify(recipientId, {
                    type: 'welcome_invitation',
                    title: renderedTitle,
                    body: renderedBody,
                    eventId: event.id,
                    guestId: validGuestId,
                    companyId: effectiveCompanyId,
                    link: validGuestId ? `/dashboard/guests/${validGuestId}` : `/dashboard/events/${event.id}`,
                    meta: {
                        template_id: template.id,
                        template_name: template.name,
                        guest_name: variables.guest_name,
                        event_name: variables.event_name,
                        channels,
                    },
                });
            }
        }

        // Dispatch Push Notification (if push channel is configured)
        if (channels.includes('push')) {
            try {
                // `pushClientIds`, NOT `recipientClientIds` — see above.
                const clientIdsArray = Array.from(pushClientIds);
                if (!clientIdsArray.length) {
                    logger.info?.(
                        '[NotificationTrigger] No push recipient for this welcome invitation '
                        + '(the guest has not joined yet, so there is no account to send to).'
                    );
                }
                const activeTokens = clientIdsArray.length
                    ? await ClientDeviceToken.findAll({
                        where: {
                            website_client_id: { [Op.in]: clientIdsArray },
                            is_active: 1,
                        },
                        attributes: ['id', 'token'],
                    })
                    : [];

                if (activeTokens.length > 0) {
                    logger.info?.(
                        `[NotificationTrigger] Dispatching push notification to ${activeTokens.length} active device(s) for client(s) [${clientIdsArray.join(', ')}]...`
                    );
                    // Mobile notification trays truncate after the first newline and show "...".
                    // Cleanly format pushBody for the tray preview while in-app keeps full formatting.
                    const pushBody = renderedBody
                        .replace(/\r\n/g, '\n')
                        .replace(/\n\s*\n/g, ' · ')
                        .replace(/\n/g, ' ')
                        .replace(/\s{2,}/g, ' ')
                        .trim();

                    const pushResults = await pushSender.sendToTokens(activeTokens, {
                        title: renderedTitle,
                        body: pushBody,
                        imageUrl: template.image_url || undefined,
                        deepLink: `/dashboard/events/${event.id}`,
                        data: {
                            event_id: String(event.id),
                            template_id: String(template.id),
                            type: 'welcome_invitation',
                        },
                    });
                    const succeeded = pushResults.filter((r) => r.ok).length;
                    logger.info?.(
                        `[NotificationTrigger] Push notification delivery result: ${succeeded}/${activeTokens.length} delivered`
                    );
                } else {
                    logger.info?.(
                        `[NotificationTrigger] Push skipped: No active device tokens found for client(s) [${clientIdsArray.join(', ')}]`
                    );
                }
            } catch (pushErr) {
                logger.warn?.('[NotificationTrigger] Push notification delivery error (non-fatal):', pushErr.message);
            }
        }

        logger.info?.(
            `[NotificationTrigger] Triggered "${template.name}" for event ${event.id} to clients [${Array.from(recipientClientIds).join(', ')}]`
        );

        return {
            triggered: true,
            template: { id: template.id, name: template.name },
            title: renderedTitle,
            recipients: Array.from(recipientClientIds),
            emailed,
        };
    } catch (err) {
        logger.error?.('[NotificationTrigger] Unexpected error in triggerWelcomeInvitation:', err.message);
        return { triggered: false, reason: 'error', error: err.message };
    }
};

/** Built-in wording, used until an admin writes a template for the trigger. */
const USAGE_NOUN = { storage: 'storage', photos: 'photos', videos: 'videos' };
const usageDefaults = (kind, level) => {
    const noun = USAGE_NOUN[kind];
    if (kind === 'storage') {
        return level === 'full'
            ? {
                title: 'Your storage is full',
                content: 'You have used all {{storage_limit}} of your storage, so new photos and videos cannot be added. Delete some media or upgrade your plan.',
            }
            : {
                title: 'Your storage is {{storage_percent}}% full',
                content: 'You have used {{storage_used}} of your {{storage_limit}} storage. Delete some media or upgrade your plan before it runs out.',
            };
    }
    return level === 'full'
        ? {
            title: `Your ${noun} limit is full`,
            content: `"{{event_name}}" has used all {{usage_limit}} ${noun} on your plan, so no more can be added. Delete some or upgrade your plan.`,
        }
        : {
            title: `Your ${noun} limit is {{usage_percent}}% full`,
            content: `"{{event_name}}" has used {{usage_used}} of {{usage_limit}} ${noun} on your plan. Delete some or upgrade your plan before it runs out.`,
        };
};

const sizeText = (bytes) => {
    const mbVal = Number(bytes || 0) / (1024 * 1024);
    if (mbVal >= 1024) return `${(mbVal / 1024).toFixed(mbVal / 1024 >= 10 ? 0 : 1)} GB`;
    return `${mbVal.toFixed(mbVal >= 10 || mbVal === 0 ? 0 : 1)} MB`;
};

/**
 * Trigger: a plan allowance reached 50%, 75% or 100% - `kind` is storage
 * (account level, bytes) or photos / videos (per event, counts; shared by the
 * Gallery and Wed Wishes). Sent to the event's owner.
 *
 * Template = the one tagged `<kind>_half_full` / `<kind>_75_full` /
 * `<kind>_full` in the admin's Notification Templates (e.g.
 * `photos_75_full`). No template at all -> the
 * built-in wording above is used; a template that exists but is inactive ->
 * nothing is sent. There is no per-event on/off.
 *
 * Never throws: it runs after an upload that already succeeded.
 */
const triggerUsageAlert = async ({
    clientId, kind = 'storage', level, used, limit, eventName = '', companyId = null,
} = {}) => {
    try {
        const step = USAGE_LEVELS.find((l) => l.level === level);
        if (!clientId || !(Number(limit) > 0) || !USAGE_NOUN[kind] || !step) {
            return { triggered: false, reason: 'bad_input' };
        }
        const key = `${kind}_${step.suffix}`;
        const template = await NotificationTemplate.findOne({
            where: { trigger_key: key },
            attributes: ['id', 'name', 'title', 'content', 'channels', 'image_url', 'is_active', 'company_id'],
        });
        if (template && !template.is_active) return { triggered: false, reason: 'template_inactive' };

        const percent = level === 'full'
            ? 100
            : Math.max(step.at * 100, Math.min(99, Math.floor((Number(used) / Number(limit)) * 100)));
        const isBytes = kind === 'storage';
        const fmt = (n) => (isBytes ? sizeText(n) : String(Math.round(Number(n))));
        const left = Math.max(0, Number(limit) - Number(used));
        const variables = {
            guest_name: 'there',
            event_name: eventName || 'your event',
            usage_percent: String(percent),
            usage_used: fmt(used),
            usage_limit: fmt(limit),
            usage_left: fmt(left),
            storage_percent: String(percent),
            storage_used: fmt(used),
            storage_limit: fmt(limit),
            storage_left: fmt(left),
        };
        const source = template || usageDefaults(kind, level);
        const title = renderPlaceholders(source.title, variables);
        const body = renderPlaceholders(source.content, variables);
        const channels = template && Array.isArray(template.channels) && template.channels.length
            ? template.channels
            : ['in_app', 'push'];

        if (channels.includes('in_app')) {
            await notifications.notify(clientId, {
                type: 'storage_alert',
                title,
                body,
                companyId: companyId ?? template?.company_id ?? null,
                meta: { kind, level, percent, template_id: template?.id || null },
            });
        }
        // Push ticked = pushed, like Email (Jamal, 2026-12-09).
        if (channels.includes('push')) {
            const tokens = await ClientDeviceToken.findAll({
                where: { website_client_id: clientId, is_active: 1 },
                attributes: ['id', 'token'],
            });
            if (tokens.length) {
                await pushSender.sendToTokens(tokens, {
                    title,
                    body: body.replace(/\s+/g, ' ').trim(),
                    imageUrl: template?.image_url || undefined,
                    data: { type: 'storage_alert', kind, level },
                });
            }
        }
        return { triggered: true, kind, level, title };
    } catch (err) {
        logger.warn?.('[NotificationTrigger] usage alert failed (non-fatal):', err.message);
        return { triggered: false, reason: 'error', error: err.message };
    }
};

/** Storage-only wrapper, kept for callers / tests. */
const triggerStorageAlert = ({ usedBytes, limitBytes, ...rest } = {}) =>
    triggerUsageAlert({ ...rest, kind: 'storage', used: usedBytes, limit: limitBytes });

/**
 * The highest of 50% / 75% / 100% this change crossed, or null. Crossing two at
 * once (e.g. 40% → 80%) gives only the higher one.
 */
const crossingLevel = (before, after, limit) => {
    if (!(Number(limit) > 0)) return null;
    const b = Number(before) / Number(limit);
    const a = Number(after) / Number(limit);
    const hit = USAGE_LEVELS.find((l) => b < l.at && a >= l.at);
    return hit ? hit.level : null;
};

/**
 * Called after something was stored. Fires once each time usage crosses 50%,
 * 75% and 100% (again if it fell back under a line and crossed it anew);
 * jumping over several sends only the highest. Fire and forget.
 */
const checkUsageCrossing = (clientId, kind, usedBefore, added, limit, extra = {}) => {
    if (!clientId) return;
    const level = crossingLevel(usedBefore, Number(usedBefore) + Number(added), limit);
    if (!level) return;
    triggerUsageAlert({
        clientId, kind, level, used: Number(usedBefore) + Number(added), limit: Number(limit), ...extra,
    });
};

const checkStorageCrossing = (clientId, usedBefore, added, limitBytes) =>
    checkUsageCrossing(clientId, 'storage', usedBefore, added, limitBytes);


/**
 * Values every guest template can use. The links open the guest's invitation
 * page on the portal (the old `eventinvit.app/e/<id>` never existed).
 */
const GUEST_EVENT_ATTRS = ['id', 'name', 'start_date', 'start_time', 'venue_name', 'venue_address', 'venue_map_link',
    'host_one', 'host_two', 'organizer', 'qr_token', 'website_client_id', 'company_id', 'event_category_id'];
const guestEventValues = (event) => {
    const portal = require('./notificationEmail.service').portalUrl();
    const link = event.qr_token ? `${portal}/e/${event.qr_token}` : portal;
    const hosts = [event.host_one, event.host_two].filter(Boolean).join(' & ');
    return {
        event_name: event.name || '',
        event_date: formatDate(event.start_date),
        event_time: formatTime(event.start_time),
        venue_name: event.venue_name || event.venue_address || '',
        map_link: event.venue_map_link || '',
        // The hosts ("Arun & Divya") are who invited the guest; the organizer
        // field is often the planner / contact person.
        organizer: hosts || event.organizer || 'the organizer',
        event_link: link,
        rsvp_link: link,
        app_link: link,
    };
};

/* ── Guest email (Jamal, 2026-12-09: "guest template … send guest if present") ──
 * A guest template with Email ticked and a subject + body is also emailed to
 * the guest, at the address on their participant row (or the organizer's
 * Guests-list row for the same person). */
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const wantsEmail = (t) => Array.isArray(t.channels) && t.channels.includes('email') && t.email_subject && t.email_body;

/** participant rows / objects -> Map(participantId -> email), filling gaps from `guests`. */
const guestEmails = async (list) => {
    const out = new Map();
    const need = [];
    for (const g of list) {
        const e = String(g.email || '').trim().toLowerCase();
        if (EMAIL_RE.test(e)) out.set(g, e);
        else need.push(g);
    }
    const ids = need.filter((g) => g.id).map((g) => g.id);
    if (ids.length) {
        const rows = await EventParticipant.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id', 'email', 'guest_id'], paranoid: false });
        const { Guest } = require('../models');
        const guestIds = rows.filter((r) => r.guest_id && !EMAIL_RE.test(r.email || '')).map((r) => r.guest_id);
        const guests = guestIds.length ? await Guest.findAll({ where: { id: { [Op.in]: guestIds } }, attributes: ['id', 'email'], paranoid: false }) : [];
        const gEmail = new Map(guests.map((x) => [x.id, x.email]));
        const byId = new Map(rows.map((r) => [r.id, r]));
        for (const g of need) {
            const r = byId.get(g.id);
            const e = String((r && (EMAIL_RE.test(r.email || '') ? r.email : gEmail.get(r.guest_id))) || '').trim().toLowerCase();
            if (EMAIL_RE.test(e)) out.set(g, e);
        }
    }
    return out;
};

/** Sends the template's email to one guest. Never throws; true when sent. */
const emailGuest = async (template, to, vars) => {
    try {
        const templates = require('./notificationTemplate.service');
        const emailSender = require('./emailSender.service');
        const mail = require('./notificationEmail.service');
        const all = { ...mail.defaultValues(), ...(template.email_reply_to ? { support_email: template.email_reply_to } : {}), ...vars };
        await emailSender.sendDirect({
            to,
            subject: templates.fillValues(template.email_subject, all, { blank: true }),
            body: templates.buildEmailHtml(template, all, { blank: true }),
            fromName: template.email_sender_name, fromAddress: template.email_sender_email, replyTo: template.email_reply_to,
        });
        return true;
    } catch (err) {
        logger.warn?.(`[NotificationTrigger] guest email to ${to} failed: ${err.message}`);
        return false;
    }
};

/**
 * Guest-side transactional template (RSVP confirmed, event updated / cancelled,
 * reminder, contact chat reply): sent to each guest's app account on the channels
 * ticked on the template (in_app, push, email) — "push ticked = pushed, like Email"
 * (Jamal, 2026-12-09). Obeys the organizer's per-event on/off switch.
 * In-app / push reach guests who joined the app (participant_client_id);
 * email reaches any guest with an address.
 *
 *   guests: EventParticipant rows / plain objects, or omit for every joined guest.
 *   values: extra {{variables}} on top of the event + guest ones.
 */
const sendGuestTemplate = async (triggerKey, { event: ev = null, eventId = null, guests = null, values = {}, link = null, skipEmail = false, data: extraData = {} } = {}) => {
    // extraData: small string facts for the app's tap (e.g. agenda_date), sent
    // in the push data and kept in the in-app row's meta.
    const extra = Object.fromEntries(Object.entries(extraData || {}).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)]));
    const event = await Event.findByPk(ev?.id || eventId, { attributes: GUEST_EVENT_ATTRS, paranoid: false });
    if (!event) return { status: 'skipped', reason: 'event not found' };

    const template = await findApplicableTemplate(triggerKey, event);
    if (!template) return { status: 'skipped', reason: 'no active template' };
    if (!(await isTemplateEnabledForEvent(event.id, template.id))) return { status: 'skipped', reason: 'turned off for this event' };

    const channels = Array.isArray(template.channels) ? template.channels : [];
    // skipEmail: the caller already emailed these guests (the invitation email).
    const email = !skipEmail && wantsEmail(template);
    if (!channels.includes('in_app') && !channels.includes('push') && !email) return { status: 'skipped', reason: 'no channel ticked' };

    let list = guests;
    if (!list) {
        list = await EventParticipant.findAll({
            where: { event_id: event.id, participant_client_id: { [Op.ne]: null } },
            attributes: ['id', 'name', 'email', 'guest_id', 'participant_client_id'],
        });
    }
    // App channels need the app account; email only needs an address.
    list = list.filter((g) => g && (g.participant_client_id || email));
    if (!list.length) return { status: 'skipped', reason: 'no guest to reach' };
    const emails = email ? await guestEmails(list) : new Map();

    const base = { ...guestEventValues(event), ...values };
    const deepLink = link || template.action_url || `/dashboard/events/${event.id}`;
    const companyId = event.company_id ?? template.company_id ?? 1;
    const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();

    const ids = [...new Set(list.map((g) => Number(g.participant_client_id)))];
    const tokens = channels.includes('push')
        ? await ClientDeviceToken.findAll({
            where: { website_client_id: { [Op.in]: ids }, is_active: 1 },
            attributes: ['id', 'token', 'website_client_id'],
        })
        : [];

    let inApp = 0; let pushed = 0; let pushTried = 0; let mailed = 0; let mailTried = 0;
    const done = new Set();
    const mailedTo = new Set();
    for (const g of list) {
        const vars = { ...base, guest_name: g.name || 'Guest' };
        const to = emails.get(g);
        if (to && !mailedTo.has(to)) {
            mailedTo.add(to);
            mailTried += 1;
            if (await emailGuest(template, to, vars)) mailed += 1;
        }
        const cid = Number(g.participant_client_id);
        if (!cid || done.has(cid)) continue;
        done.add(cid);
        const title = renderPlaceholders(template.title, vars);
        const body = renderPlaceholders(template.content, vars);
        let row = null;
        if (channels.includes('in_app')) {
            row = await notifications.notify(cid, {
                type: triggerKey, title, body, eventId: event.id, companyId, link: deepLink,
                meta: { template_id: template.id, trigger_key: triggerKey, ...extra },
            }).catch(() => null);
            if (row) inApp += 1;
        }
        const mine = tokens.filter((t) => Number(t.website_client_id) === cid);
        if (mine.length) {
            pushTried += mine.length;
            try {
                const r = await pushSender.sendToTokens(mine, {
                    title, body: oneLine(body), imageUrl: template.image_url || undefined, deepLink,
                    // notification_id: the app marks the in-app copy read when the push is tapped.
                    data: { type: triggerKey, template_id: String(template.id), event_id: String(event.id), ...(row ? { notification_id: String(row.id) } : {}), ...extra },
                });
                pushed += (r || []).filter((x) => x.ok).length;
            } catch (err) {
                logger.warn?.(`[NotificationTrigger] ${triggerKey} push failed: ${err.message}`);
            }
        }
    }
    const result = { status: 'sent', template_id: template.id, guests: done.size, in_app: inApp, push: `${pushed}/${pushTried} devices`, email: email ? `${mailed}/${mailTried}` : 'not ticked' };
    logger.info?.(`[NotificationTrigger] ${triggerKey} template #${template.id} event ${event.id}: guests ${done.size}; in-app ${inApp}; push ${result.push}; email ${result.email}`);
    return result;
};

/** Fire-and-forget form of sendGuestTemplate — never slows or breaks the request. */
const notifyGuests = (triggerKey, opts = {}) => {
    setImmediate(() => {
        sendGuestTemplate(triggerKey, opts).catch((err) => {
            logger.warn?.(`[NotificationTrigger] ${triggerKey} failed: ${err.message}`);
        });
    });
};

module.exports = {
    sendGuestTemplate,
    notifyGuests,
    triggerUsageAlert,
    checkUsageCrossing,
    triggerStorageAlert,
    checkStorageCrossing,
    triggerWelcomeInvitation,
    isTemplateEnabledForEvent,
    findApplicableTemplate,
    renderPlaceholders,
    TEMPLATE_TRIGGER_KEYS,
};
