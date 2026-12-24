/**
 * The app login for Google Play's reviewers (2026-12-24): one account signs in from the normal
 * mobile login with a fixed code, because a reviewer cannot receive a WhatsApp or SMS.
 *
 * Server settings only, off unless BOTH are valid (anything malformed = off):
 *   PLAY_REVIEW_MOBILE      the full number with country code, "+91…": a number the team owns
 *   PLAY_REVIEW_CODE_HASH   bcrypt hash of the 6-digit code; the code itself is kept nowhere
 * Make both the code and the account with database/tools/play-review-account.js.
 *
 * What the fixed code opens:
 *   - the mobile login of that exact number, as a participant. The session is marked "opened without
 *     a real code" (mobileProof.service): no organizer access, and the number is never proved;
 *   - the signed-in Delete Account of that account, so a reviewer can try it to the end. The
 *     event's own entry for the number stays, so the next login makes the account again.
 * Nothing else: joining by QR, sign-up, password reset, change of mobile, Google / Facebook, the
 * contact person login and the public deletion page never ask this file. The random hash saved while
 * a login waits matches no code, so the fixed one cannot slip in through the shared otp_* columns.
 *
 * An account that hosts something (event, booked date, plan) is never opened this way. Two-step
 * verification is not skipped. No code is ever sent to the number while this is on.
 */
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { Event, EventBooking } = require('../models');
const { checkMobile, fullNumber } = require('../utils/phone');
const { mobileForLog } = require('../utils/logPrivacy');
const logger = require('../utils/logger');

const DEFAULT_VENDOR_ID = Number(process.env.WEBSITE_CLIENT_DEFAULT_VENDOR_ID || 1);
// Cost 10 to 14: weaker is refused, stronger would hold up the server at every login.
const HASH_RE = /^\$2[aby]\$1[0-4]\$[./A-Za-z0-9]{53}$/;

const validMobile = (value) => {
    if (!/^\+[1-9]\d{7,14}$/.test(value)) return false;
    const c = checkMobile(null, value);
    return c.ok && `${c.dialCode}${c.national}` === value;
};

/** { mobile, hash }, or null when it is off. Read at call time. */
const config = () => {
    const mobile = String(process.env.PLAY_REVIEW_MOBILE || '').trim();
    const hash = String(process.env.PLAY_REVIEW_CODE_HASH || '').trim();
    return validMobile(mobile) && HASH_RE.test(hash) ? { mobile, hash } : null;
};

/** Whether [full] ("+91…") is the review number. False while it is off. */
const isReviewNumber = (full) => Boolean(full) && config()?.mobile === full;

/** Why this account may not be opened with the fixed code; null when it may. */
const refusal = async (client) => {
    if (client.subscription_plan_id) return 'it has a plan';
    const where = { website_client_id: client.id };
    const [events, bookings] = await Promise.all([Event.count({ where }), EventBooking.count({ where })]);
    if (events) return 'it hosts events';
    return bookings ? 'it has booked dates' : null;
};

/** Whether [client] is the review account and may use the fixed code. */
const isFor = async (client) => {
    if (!client || Number(client.vendor_id) !== DEFAULT_VENDOR_ID) return false;
    if (!isReviewNumber(fullNumber(client.dial_code, client.mobile))) return false;
    const why = await refusal(client);
    if (why) logger.warn?.(`[play-review] fixed code refused for website_client ${client.id}: ${why}`);
    return !why;
};

/** The same for a login: also the number as TYPED must be this one, and never as organizer. */
const isForLogin = async (client, data = {}) => data.login_as !== 'organizer'
    && isReviewNumber(fullNumber(data.dial_code || client?.dial_code, data.mobile))
    && isFor(client);

const matches = async (code) => {
    const now = config();
    return Boolean(now) && /^\d{6}$/.test(String(code ?? '')) && bcrypt.compare(String(code), now.hash);
};

/** A hash no code matches: "a code was asked for", in the columns other flows read too. */
const waitingHash = () => bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);

const logUse = (client, what) => logger.warn?.(`[play-review] ${what} with the fixed code: website_client ${client.id}`);

/** Said once at start: on, off because of a mistake, or nothing when it is not set at all. Never a value. */
const warnAtStart = () => {
    const now = config();
    if (now) console.warn(`Play review login is ON for ${mobileForLog(now.mobile)}. Remove PLAY_REVIEW_* when no review is running.`);
    else if (process.env.PLAY_REVIEW_MOBILE || process.env.PLAY_REVIEW_CODE_HASH) {
        console.error('Play review login is OFF: PLAY_REVIEW_MOBILE or PLAY_REVIEW_CODE_HASH is missing or not valid.');
    }
};

module.exports = {
    DEFAULT_VENDOR_ID, config, validMobile, isReviewNumber, refusal, isFor, isForLogin, matches, waitingHash, logUse, warnAtStart,
};
