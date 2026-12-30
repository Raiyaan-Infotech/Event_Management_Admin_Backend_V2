/**
 * MSG91 settings for SENDING (Jamal, 2026-12-03): the Super Admin's saved MSG91 configuration
 * (Communication → Provider Management → MSG91, table msg91_configs) comes first, `.env` second.
 *
 * Each field falls back on its own: a value left empty on the admin page is taken from `.env`,
 * so a half-filled page never stops a channel that `.env` already runs.
 *
 * Read through a small cache (60 s) because the senders' `isConfigured()` checks are synchronous.
 * A save on the admin page calls `refresh()`, so this server copy sees it at once; the other PM2
 * copy sees it within the cache window.
 */

const logger = require('../utils/logger');

const TTL_MS = 60_000;

let cached = null;   // normalised settings, or null when no row / no table
let loadedAt = 0;
let loading = null;

const normalise = (row) => {
    const { decrypt } = require('../utils/secretBox');
    const general = row.general || {};
    const otp = row.otp || {};
    return {
        active: Number(row.is_active) === 1 || row.is_active === true,
        // The "OTP" channel switch on the General tab; missing = on.
        otpChannel: !(general.channels && general.channels.otp === false),
        // WhatsApp invitations (2026-12-30): off until the Super Admin switches them on.
        invitationsEnabled: (row.whatsapp || {}).invitations_enabled === true,
        authKey: (decrypt(row.auth_key_enc) || '').trim(),
        otp: {
            sms_enabled: otp.sms_enabled === true,
            whatsapp_enabled: otp.whatsapp_fallback === true,
            msg91_template_id: String(otp.msg91_template_id || '').trim(),
            otp_variable: String(otp.otp_variable || '').trim(),
            app_hash: String(otp.app_hash || '').trim(),
            wa_number: String(otp.wa_number || '').replace(/\D/g, ''),
            wa_template: String(otp.wa_template || '').trim(),
            wa_language: String(otp.wa_language || '').trim(),
            wa_namespace: String(otp.wa_namespace || '').trim(),
            wa_copy_button: otp.wa_copy_button !== false,
        },
    };
};

/** Re-read the row now. Never throws: a missing table / DB hiccup means ".env only". */
const refresh = async () => {
    if (loading) return loading;
    loading = (async () => {
        try {
            const { Msg91Config } = require('../models');
            const row = await Msg91Config.findOne({ order: [['id', 'ASC']] });
            cached = row ? normalise(row) : null;
        } catch (err) {
            logger.error?.(`[MSG91 settings] could not read msg91_configs, using .env: ${err.message}`);
            cached = null;
        } finally {
            loadedAt = Date.now();
            loading = null;
        }
        return cached;
    })();
    return loading;
};

/** The settings, re-read when older than the cache window. */
const load = async () => {
    if (!loadedAt || Date.now() - loadedAt > TTL_MS) await refresh();
    return cached;
};

/** Last loaded settings (sync), or null. */
const current = () => cached;

module.exports = { load, refresh, current };
