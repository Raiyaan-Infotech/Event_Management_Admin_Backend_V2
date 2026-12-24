/**
 * Signup OTP on WhatsApp (Jamal, 2026-12-03).
 *
 * The public signup form's "Send OTP" sends a real 6-digit code to the number on WhatsApp
 * (MSG91, settings from the Super Admin's MSG91 page, `.env` as fallback), and Create Account
 * is accepted only with that code. SMS is tried too when it is switched on.
 *
 * The number has no account yet, so the code lives in its own table `signup_otps`, one row per
 * (vendor, dial code, number). The phone step after Google / Facebook sign-in uses the same codes
 * (2026-12-24), so a code always belongs to the number it was sent to. The table is created on first use (CREATE TABLE IF NOT EXISTS),
 * so production needs no manual migration; the same SQL is in
 * src/database/migrations/sql/20261203-signup-otps.sql.
 *
 * OTP_ACCEPT_ANY is NOT honoured: this code is what proves the person owns the number.
 */

const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { sequelize, Sequelize, WebsiteClient } = require('../models');
const ApiError = require('../utils/apiError');
const mobileCode = require('./mobileCode.service');

const { Op, QueryTypes } = Sequelize;

const CODE_TTL_SECONDS = 600;     // 10 minutes
const RESEND_SECONDS = 60;
const MAX_ATTEMPTS = 5;

const digitsOnly = (v) => String(v ?? '').replace(/\D/g, '');
// Same tenant rule as websiteClient.service register().
const resolveVendor = (v) => Number(v) || Number(process.env.WEBSITE_CLIENT_DEFAULT_VENDOR_ID || 1);

let tableReady = null;
const ensureTable = () => {
    if (!tableReady) {
        tableReady = sequelize.query(`
            CREATE TABLE IF NOT EXISTS signup_otps (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT,
                vendor_id INT UNSIGNED NOT NULL,
                dial_code VARCHAR(8) NOT NULL,
                mobile VARCHAR(20) NOT NULL,
                otp_hash VARCHAR(100) NULL,
                otp_expires_at DATETIME NULL,
                otp_attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
                last_sent_at DATETIME NULL,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                PRIMARY KEY (id),
                UNIQUE KEY uniq_signup_otp (vendor_id, dial_code, mobile)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `).catch((err) => { tableReady = null; throw err; });
    }
    return tableReady;
};

/** The number as stored on an account: national digits + "+<cc>". */
const parseNumber = (data = {}) => {
    const mobile = digitsOnly(data.mobile);
    const cc = digitsOnly(data.dial_code) || '91';
    if (mobile.length < 6 || mobile.length > 15) {
        throw ApiError.badRequest('Please enter a valid mobile number.');
    }
    return { mobile, dialCode: `+${cc}` };
};

const findRow = async (vendorId, { dialCode, mobile }) => {
    await ensureTable();
    const rows = await sequelize.query(
        'SELECT * FROM signup_otps WHERE vendor_id = ? AND dial_code = ? AND mobile = ? LIMIT 1',
        { replacements: [vendorId, dialCode, mobile], type: QueryTypes.SELECT },
    );
    return rows[0] || null;
};

/** A live account already holding the number (read only - nothing is changed here). */
const assertNumberUnused = async (vendorId, mobile) => {
    const taken = await WebsiteClient.count({
        where: { vendor_id: vendorId, mobile: { [Op.in]: [...new Set([mobile, mobile.slice(-10)])] } },
    });
    if (taken) throw ApiError.badRequest('An account with this mobile number already exists.');
};

/** What is hashed: the code, and the account it was made for. */
const bound = (code, account) => (account ? `${code}|client:${account}` : code);

/**
 * Makes a code for a number, sends it and keeps its hash. Used by "Send OTP" on the sign-up form
 * and by the phone step after Google / Facebook sign-in. Throws 503 when no code went out.
 * [account]: the code works only for this account (and this full number); sign-up has none yet.
 */
const issueCode = async (vendorId, num, purpose, account = null) => {
    const existing = await findRow(vendorId, num);
    if (existing && existing.last_sent_at) {
        const wait = RESEND_SECONDS - Math.floor((Date.now() - new Date(existing.last_sent_at).getTime()) / 1000);
        if (wait > 0) throw ApiError.badRequest(`Please wait ${wait} seconds before asking for a new code.`);
    }

    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const hash = await bcrypt.hash(bound(code, account), 10);
    const expires = new Date(Date.now() + CODE_TTL_SECONDS * 1000);
    await sequelize.query(
        `INSERT INTO signup_otps (vendor_id, dial_code, mobile, otp_hash, otp_expires_at, otp_attempts, last_sent_at)
         VALUES (?, ?, ?, ?, ?, 0, NOW())
         ON DUPLICATE KEY UPDATE otp_hash = VALUES(otp_hash), otp_expires_at = VALUES(otp_expires_at),
                                 otp_attempts = 0, last_sent_at = NOW()`,
        { replacements: [vendorId, num.dialCode, num.mobile, hash, expires] },
    );

    const { delivered, silent } = await mobileCode.deliver({ dialCode: num.dialCode, mobile: num.mobile, code, purpose });
    // No code went out: say so (and clear it, so a retry need not wait) instead of letting the
    // person wait for nothing. Only a development machine with WhatsApp off shows the code.
    if (!delivered && !silent) {
        await sequelize.query(
            'UPDATE signup_otps SET otp_hash = NULL, otp_expires_at = NULL, last_sent_at = NULL WHERE vendor_id = ? AND dial_code = ? AND mobile = ?',
            { replacements: [vendorId, num.dialCode, num.mobile] },
        );
        throw new ApiError('We could not send the code on WhatsApp right now. Please check the number and try again in a few minutes.', 503);
    }

    return {
        expires_in: CODE_TTL_SECONDS,
        resend_in: RESEND_SECONDS,
        delivered,
        ...(silent ? { dev_code: code } : {}),
    };
};

/**
 * Checks a code for a number; a wrong one is counted. `acceptAny` lets any value in (the testing
 * switch, never passed by sign-up). Returns { proved, use }: `proved` = it was the right code,
 * `use()` uses the code up.
 */
const checkCode = async (vendorId, num, otp, { acceptAny = false, account = null } = {}) => {
    const code = digitsOnly(otp);
    if (code.length !== 6 && !acceptAny) throw ApiError.badRequest('Please enter the 6-digit OTP sent to your WhatsApp.');

    const row = await findRow(vendorId, num);
    if (!row || !row.otp_hash || !row.otp_expires_at) {
        throw ApiError.badRequest('Please tap Send OTP first.');
    }
    if (new Date(row.otp_expires_at).getTime() < Date.now()) {
        throw ApiError.badRequest('That OTP has expired. Please tap Send OTP again.');
    }
    if (row.otp_attempts >= MAX_ATTEMPTS) {
        throw ApiError.badRequest('Too many incorrect attempts. Please tap Send OTP again.');
    }
    const proved = code.length === 6 && await bcrypt.compare(bound(code, account), row.otp_hash);
    if (!proved && !acceptAny) {
        const attempts = row.otp_attempts + 1;
        await sequelize.query('UPDATE signup_otps SET otp_attempts = otp_attempts + 1 WHERE id = ?', { replacements: [row.id] });
        const left = MAX_ATTEMPTS - attempts;
        throw ApiError.badRequest(left > 0
            ? `That OTP is not correct. ${left} ${left === 1 ? 'attempt' : 'attempts'} left.`
            : 'Too many incorrect attempts. Please tap Send OTP again.');
    }
    return {
        proved,
        use: () => sequelize.query('DELETE FROM signup_otps WHERE id = ?', { replacements: [row.id] }).catch(() => {}),
    };
};

/** Step 1 - "Send OTP". Returns { expires_in, resend_in, delivered } (+ dev_code in development with WhatsApp off). */
const requestSignupOtp = async (data = {}, rawVendorId) => {
    const vendorId = resolveVendor(rawVendorId);
    const num = parseNumber(data);
    await assertNumberUnused(vendorId, num.mobile);
    return issueCode(vendorId, num, 'signup');
};

/** Checks the sign-up code. Returns a function that uses it up (call it once the account is created). */
const checkSignupOtp = async (data = {}, rawVendorId) =>
    (await checkCode(resolveVendor(rawVendorId), parseNumber(data), data.otp)).use;

module.exports = { requestSignupOtp, checkSignupOtp, parseNumber, issueCode, checkCode, RESEND_SECONDS, CODE_TTL_SECONDS };
