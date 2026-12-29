/**
 * Which mobile number an account has really PROVED (2026-12-24, security review S1).
 *
 * An event is opened to its contact person by their mobile number alone, so a number somebody only
 * typed must never count. `website_clients.mobile_proved` holds the full number (+91...) a code was
 * delivered to and typed back from. It counts only while it equals the account's CURRENT number, so
 * whatever later writes `mobile` (an admin, an import) loses the proof by itself.
 *
 * `mobile_verified` is NOT used: it was also set while OTP_ACCEPT_ANY accepted any digits.
 *
 * The `otp_*` columns are shared by the mobile login, joining by QR, the Google phone step and the
 * password reset by EMAIL. `otp_sent_to` says which number the code now in `otp_hash` went to and is
 * tied to that hash, so a code that came by email, or went to another number, proves nothing.
 */
const bcrypt = require('bcryptjs');
const { ClientSession, sequelize, Sequelize } = require('../models');
const { fullNumber } = require('../utils/phone');

const { Op } = Sequelize;

/** "+919876543210" of an account; null without a number. */
const fullOf = (client) => fullNumber(client?.dial_code, client?.mobile);

const sentTag = (full, hash) => `${full}|${String(hash).slice(-16)}`;
/** Save beside a new `otp_hash` whose code goes to [full]. */
const sentPatch = (full, hash) => ({ otp_sent_to: full ? sentTag(full, hash) : null });

const isProved = (client) => Boolean(client?.mobile_proved) && client.mobile_proved === fullOf(client);

/** The number a request may act as contact person with: proved, and in a session opened by a real sign-in (an organizer's email login is not one). */
const provedNumberOf = (client) => (isProved(client) && !client.unprovedSession ? client.mobile_proved : null);

/** Whether [code] is the real code sent to this account's own number (row read with otp_hash). */
const codeProves = async (client, code) => {
    const full = fullOf(client);
    return Boolean(full && client.otp_hash && client.otp_sent_to === sentTag(full, client.otp_hash)
        && /^\d{6}$/.test(String(code)) && await bcrypt.compare(String(code), client.otp_hash));
};

const provedPatch = (full) => ({ mobile_proved: full, mobile_proved_at: new Date(), mobile_verified: 1 });

/**
 * The first proof of a number: sessions already open on the account may be somebody's who got in
 * with made-up digits, so they do not gain organizer access from it. [keepJti] = the one that proved it.
 */
const distrustOtherSessions = (clientId, keepJti = null, transaction = null) => ClientSession.update(
    { mobile_unproved: true },
    {
        where: { website_client_id: clientId, revoked_at: null, ...(keepJti ? { jti: { [Op.ne]: keepJti } } : {}) },
        transaction,
    },
);

/** Record the proof after a sign-in with the right code. */
const recordProof = async (client) => {
    if (isProved(client)) return;
    await sequelize.transaction(async (transaction) => {
        await client.update(provedPatch(fullOf(client)), { hooks: false, transaction });
        await distrustOtherSessions(client.id, null, transaction);
    });
};

module.exports = { fullOf, sentPatch, isProved, provedNumberOf, codeProves, provedPatch, distrustOtherSessions, recordProof };
