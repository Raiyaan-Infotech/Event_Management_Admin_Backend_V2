const axios = require('axios');

const logger = require('../utils/logger');
const { mobileForLog, textForLog } = require('../utils/logPrivacy');
const { isDevelopment } = require('../utils/env');
const settings = require('./msg91Settings.service');

/**
 * WhatsApp OTP delivery via MSG91.
 *
 * ── SCOPE: MOBILE OTP ONLY ──────────────────────────────────────────────────
 * This sends one thing — the six-digit code behind the app's Register and
 * Login screens. It is deliberately not a general "send a WhatsApp message"
 * helper: campaign sending already belongs to `clientMessage.service` and its
 * channel enum, and a shared sender here would invite the two to drift.
 *
 * ── THE CODE NEVER COMES FROM HERE ──────────────────────────────────────────
 * Both callers generate the code, bcrypt-hash it and store the hash BEFORE
 * calling this. That order matters: a code that is sent but not stored cannot
 * be verified, whereas a code stored but not sent merely fails a login the
 * guest can retry. So delivery failure is reported, never thrown — see `send`.
 *
 * ── WHY A TEMPLATE, AND NOT PLAIN TEXT ──────────────────────────────────────
 * A business-initiated WhatsApp message must go out on a Meta-approved
 * template; a free-form body is rejected outright. MSG91 carries the code in
 * `body_1`, and authentication templates additionally take `button_1` for the
 * one-tap "copy code" button. Both are sent when the template is an
 * authentication one, which is what MSG91's own OTP example shows.
 *
 * ⚠ Meta restricts authentication templates to verified businesses meeting a
 * daily conversation threshold. If the template is not approved, MSG91 answers
 * 200 with an error in the body — which is why `send` inspects the body rather
 * than trusting the status code.
 *
 * Docs: https://msg91.com/help/whatsapp/whatsapp-otp
 */

const ENDPOINT = 'https://api.msg91.com/api/v5/whatsapp/whatsapp-outbound-message/bulk/';

/** MSG91 stops waiting long before this; the cap is here so a hung socket
 *  cannot hold an OTP request open and time the caller's HTTP request out. */
const TIMEOUT_MS = 10_000;

/**
 * Configuration, read at call time rather than at module load.
 *
 * Read fresh on every send so the flags can be flipped in `.env` and picked up
 * on the next restart without this module caching a stale "not configured".
 */
/*
  2026-12-03 (Jamal): the Super Admin's MSG91 page (msg91_configs) comes first, field by field;
  `.env` fills whatever the page leaves empty. When the page has the WhatsApp number + template +
  auth key, the page's switches decide on/off (provider Active, OTP channel, WhatsApp OTP toggle);
  otherwise MSG91_OTP_ENABLED does, as before.
*/
const config = () => {
    const env = envConfig();
    const db = settings.current();
    if (!db) return env;
    const o = db.otp;
    const merged = {
        authKey: db.authKey || env.authKey,
        template: o.wa_template || env.template,
        number: o.wa_number || env.number,
        namespace: o.wa_namespace || env.namespace,
        language: o.wa_language || env.language,
        withButton: o.wa_template ? o.wa_copy_button : env.withButton,
        enabled: env.enabled,
    };
    if (db.authKey && o.wa_number && o.wa_template) {
        merged.enabled = db.active && db.otpChannel && o.whatsapp_enabled;
    }
    return merged;
};

const envConfig = () => ({
    authKey: (process.env.MSG91_WA_AUTHKEY || '').trim(),
    template: (process.env.MSG91_OTP_TEMPLATE || '').trim(),
    number: (process.env.MSG91_WA_NUMBER || '').trim().replace(/\D/g, ''),

    /* Optional, and only because MSG91 accounts differ. An older WhatsApp
       Business account needs the template namespace; a newer one rejects
       nothing when it is absent, so it is omitted rather than sent empty. */
    namespace: (process.env.MSG91_WA_NAMESPACE || '').trim(),
    language: (process.env.MSG91_WA_LANG || 'en').trim(),

    /* Authentication templates carry a copy-code button and MUST be given its
       value; a plain utility template has no button and rejects the component.
       Defaults on, matching MSG91's OTP example. */
    withButton: (process.env.MSG91_OTP_BUTTON || 'true').toLowerCase() !== 'false',

    /* The local off switch. Set MSG91_OTP_ENABLED=false to stop sending real
       WhatsApp messages while still exercising the whole flow — the code is
       still generated, hashed, stored and CHECKED, so nothing about
       verification is bypassed. Only delivery is skipped. */
    enabled: (process.env.MSG91_OTP_ENABLED || 'true').toLowerCase() !== 'false',
});

/**
 * Whether WhatsApp delivery is switched off on purpose.
 *
 * Distinct from "not configured": the credentials may be perfectly good and
 * simply not being used. The callers echo the code in that case (never in
 * production), so turning delivery off does not lock anybody out of the app —
 * which is what happened when the keys were merely removed.
 */
const isDisabled = () => !config().enabled;

/** Whether OTPs can actually be delivered. Callers use this to decide whether
 *  to log the code instead — never to decide whether to store it. */
const isConfigured = () => {
    const c = config();
    return Boolean(c.authKey && c.template && c.number);
};

/**
 * The number in the form WhatsApp wants: country code + subscriber, digits
 * only, no `+`.
 *
 * The stored `mobile` is the bare 10-digit number and the country lives apart
 * in `dial_code`, so the two are joined here. Sending the subscriber number
 * alone reaches nobody — WhatsApp has no concept of a default country.
 */
const toWhatsAppNumber = (dialCode, mobile) => {
    const local = String(mobile || '').replace(/\D/g, '');
    if (!local) return '';
    const cc = String(dialCode || '').replace(/\D/g, '') || '91';
    // Already carries its country code (an imported or OAuth-created row).
    return local.length > 10 ? local : `${cc}${local}`;
};

/**
 * Send one OTP.
 *
 * Resolves `{ delivered, reason }` and NEVER throws. A WhatsApp outage must
 * not turn into a 500 on the Verify button: the code is already stored, so the
 * honest outcome is "we could not deliver it", which the caller surfaces while
 * leaving the flow intact.
 */
const sendOtp = async ({ dialCode, mobile, code, purpose = 'login' }) => {
    await settings.load();
    const c = config();
    const to = toWhatsAppNumber(dialCode, mobile);

    // Checked BEFORE configuration: an explicit "off" is the honest reason,
    // even on a machine that also happens to have no credentials.
    if (!c.enabled) return { delivered: false, reason: 'disabled' };
    if (!isConfigured()) return { delivered: false, reason: 'not_configured' };
    if (!to) return { delivered: false, reason: 'no_number' };

    const components = {
        body_1: { type: 'text', value: String(code) },
        ...(c.withButton
            ? { button_1: { subtype: 'url', type: 'text', value: String(code) } }
            : {}),
    };

    const body = {
        integrated_number: c.number,
        content_type: 'template',
        payload: {
            messaging_product: 'whatsapp',
            type: 'template',
            template: {
                name: c.template,
                language: { code: c.language, policy: 'deterministic' },
                ...(c.namespace ? { namespace: c.namespace } : {}),
                to_and_components: [{ to: [to], components }],
            },
        },
    };

    try {
        const res = await axios.post(ENDPOINT, body, {
            headers: { 'Content-Type': 'application/json', authkey: c.authKey },
            timeout: TIMEOUT_MS,
            // Read the body on a 4xx too: MSG91 explains the refusal there, and
            // "Request failed with status code 400" alone is undebuggable.
            validateStatus: () => true,
        });

        // MSG91 answers 200 with `type: 'error'` for a template that is not
        // approved, so the status code alone does not mean delivered.
        const ok = res.status >= 200 && res.status < 300 && res.data?.type !== 'error';

        if (!ok) {
            logger.error?.(
                `[MSG91] ${purpose} OTP to ${mobileForLog(to)} REFUSED (http ${res.status}): ` +
                `${textForLog(res.data)}`,
            );
            return {
                delivered: false,
                reason: res.data?.message || `http_${res.status}`,
            };
        }

        // The code itself is never logged on the success path — it is a live
        // credential for the next few minutes and logs outlive it.
        logger.info?.(`[MSG91] ${purpose} OTP delivered to ${mobileForLog(to)}`);
        return { delivered: true, reason: null };
    } catch (err) {
        logger.error?.(`[MSG91] ${purpose} OTP to ${mobileForLog(to)} FAILED: ${err.message}`);
        return { delivered: false, reason: err.code === 'ECONNABORTED' ? 'timeout' : 'network' };
    }
};

/**
 * Sends any Meta-approved template by name (used by the admin's "Send Test
 * Message"). Values are positional, as Meta numbers them: bodyValues[0] fills
 * {{1}} in the body, and so on. Only the account credentials come from the
 * env; the template name comes from the caller. Same result shape as sendOtp.
 *
 *   buttons: [{ kind: 'url', value }]  dynamic URL suffix / full value
 *            [{ kind: 'copy_code', value }]  authentication copy-code button
 */
const sendTemplate = async ({
    dialCode, mobile, name, bodyValues = [], headerText = [], headerImageUrl = null,
    buttons = [], language, purpose = 'template',
}) => {
    await settings.load();
    const c = config();
    const to = toWhatsAppNumber(dialCode, mobile);

    if (!c.enabled) return { delivered: false, reason: 'disabled' };
    if (!(c.authKey && c.number)) return { delivered: false, reason: 'not_configured' };
    if (!to) return { delivered: false, reason: 'no_number' };
    if (!name) return { delivered: false, reason: 'no_template_name' };

    const components = {};
    if (headerImageUrl) components.header_1 = { type: 'image', value: String(headerImageUrl) };
    headerText.forEach((v, i) => { components[`header_${i + 1}`] = { type: 'text', value: String(v) }; });
    bodyValues.forEach((v, i) => { components[`body_${i + 1}`] = { type: 'text', value: String(v) }; });
    buttons.forEach((b, i) => {
        if (b && b.value) components[`button_${i + 1}`] = { subtype: 'url', type: 'text', value: String(b.value) };
    });

    return postTemplate(c, { to, name, language: language || c.language, components, purpose });
};

/** One line out of whatever MSG91 put in a refusal (text, a list, or an object of lists). */
const refusalText = (data, status) => {
    const flat = (v) => (v === null || v === undefined || typeof v === 'boolean' ? []
        : typeof v === 'object' ? Object.values(v).flatMap(flat) : [String(v)]);
    const text = [data?.message, data?.errors, data?.data].map((v) => flat(v).join('; ').trim()).find(Boolean);
    return (text || `http_${status}`).slice(0, 180);
};

/**
 * The one place a template by name goes to MSG91. `requestId` is MSG91's id of the message.
 * MSG91 can say "no" with http 200 in three ways: type error, status fail, hasError.
 */
const postTemplate = async (c, { to, name, language, components, purpose }) => {
    const body = {
        integrated_number: c.number,
        content_type: 'template',
        payload: {
            messaging_product: 'whatsapp',
            type: 'template',
            template: {
                name,
                language: { code: language, policy: 'deterministic' },
                ...(c.namespace ? { namespace: c.namespace } : {}),
                to_and_components: [{ to: [to], components }],
            },
        },
    };

    try {
        const res = await axios.post(ENDPOINT, body, {
            headers: { 'Content-Type': 'application/json', authkey: c.authKey },
            timeout: TIMEOUT_MS,
            validateStatus: () => true,
        });
        const d = res.data;
        const ok = res.status >= 200 && res.status < 300 && d?.type !== 'error'
            && d?.hasError !== true && !['fail', 'error'].includes(String(d?.status).toLowerCase());
        if (!ok) {
            logger.error?.(`[MSG91] ${purpose} "${name}" to ${mobileForLog(to)} REFUSED (http ${res.status}): ${textForLog(d)}`);
            return { delivered: false, reason: refusalText(d, res.status) };
        }
        logger.info?.(`[MSG91] ${purpose} "${name}" accepted for ${mobileForLog(to)}`);
        return { delivered: true, reason: null, requestId: String(d?.request_id || d?.data?.request_id || '').slice(0, 64) || null };
    } catch (err) {
        logger.error?.(`[MSG91] ${purpose} "${name}" to ${mobileForLog(to)} FAILED: ${err.message}`);
        return { delivered: false, reason: ['ECONNABORTED', 'ETIMEDOUT'].includes(err.code) ? 'timeout' : 'network' };
    }
};

/**
 * Are WhatsApp INVITATIONS switched on? Their own switch (msg91_configs.whatsapp, off by default),
 * separate from the WhatsApp OTP one. MSG91_INVITATIONS_ENABLED=false turns them off whatever the
 * admin page says; a development computer needs =true as well, so a copy of the live settings
 * cannot send from there.
 */
const invitationsReady = async () => {
    const db = await settings.load();
    const env = (process.env.MSG91_INVITATIONS_ENABLED || '').trim().toLowerCase();
    if (env === 'false' || (isDevelopment() && env !== 'true')) return false;
    if (!db || !db.active || !db.invitationsEnabled) return false;
    const c = config();
    return Boolean(c.authKey && c.number);
};

/** One invitation to one full number (country code + number, digits only). Same result shape as sendTemplate. */
const sendInvitation = async ({ to, name, language, components }) => {
    if (!(await invitationsReady())) return { delivered: false, reason: 'disabled' };
    return postTemplate(config(), { to, name, language, components, purpose: 'invitation' });
};

module.exports = { sendOtp, sendTemplate, sendInvitation, invitationsReady, isConfigured, isDisabled, toWhatsAppNumber, ENDPOINT };
