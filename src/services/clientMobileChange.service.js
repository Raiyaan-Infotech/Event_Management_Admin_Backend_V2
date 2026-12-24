/**
 * Change or confirm the signed-in client's mobile number (2026-12-24, security review S1).
 *
 * The number opens the events it is the contact number of, so it is saved only after the 6-digit
 * code sent TO THAT NUMBER came back. The mobile twin of clientEmailLogin.service.js:
 *   - codes live in client_mobile_codes, so no login, join or reset code can be used here;
 *   - OTP_ACCEPT_ANY is NOT honoured;
 *   - a code that could not be delivered changes nothing and is never shown in the answer.
 * Sending the number the account already has is how an old, never proved number is confirmed.
 */
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { sequelize, Sequelize, WebsiteClient, ClientMobileCode, ClientSession } = require('../models');
const ApiError = require('../utils/apiError');
const { checkMobile, invalidMobileMessage, fullNumber, sendTarget } = require('../utils/phone');
const { OTP_TTL_SECONDS, OTP_MAX_ATTEMPTS } = require('./websiteClientOAuth.service');
const mobileProof = require('./mobileProof.service');
const msg91 = require('./msg91Whatsapp.service');
const msg91Sms = require('./msg91Sms.service');

const { Op } = Sequelize;
const RESEND_SECONDS = 60;

const bad = (message, code, details) => ApiError.badRequest(message).with({ code, ...details });
const taken = () => bad('Another account already uses this mobile number.', 'mobile_taken');
const missing = () => bad('Please request a code first.', 'mobile_code_missing');
const locked = () => bad('Too many incorrect attempts. Please request a new code.', 'mobile_code_locked');

const assertFree = async (mobile, client) => {
    try {
        await require('./websiteClient.service').assertMobileFree(mobile, client.vendor_id, client.id);
    } catch (err) {
        throw err.statusCode === 400 ? taken() : err;
    }
};

/** Step 1. [client] = the signed-in account (req.websiteClient). */
const requestCode = async (client, data = {}) => {
    const checked = checkMobile(data.dial_code || client.dial_code, data.mobile);
    if (!checked.ok) throw bad(invalidMobileMessage(data.dial_code || client.dial_code), 'mobile_invalid');
    const { dialCode, national } = checked;
    const full = fullNumber(dialCode, national);
    if (mobileProof.provedNumberOf(client) === full) {
        throw bad('This is already your confirmed mobile number.', 'mobile_unchanged');
    }
    if (full !== mobileProof.fullOf(client)) await assertFree(national, client);

    const where = { website_client_id: client.id };
    const now = Date.now();
    await ClientMobileCode.bulkCreate([{ ...where, dial_code: dialCode, mobile: national }], { ignoreDuplicates: true });
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    // One conditional UPDATE claims the send, so two taps at once cannot both send.
    const [claimed] = await ClientMobileCode.update({
        dial_code: dialCode,
        mobile: national,
        code_hash: await bcrypt.hash(code, 10),
        expires_at: new Date(now + OTP_TTL_SECONDS * 1000),
        attempts: 0,
        last_sent_at: new Date(now),
    }, {
        where: {
            ...where,
            [Op.or]: [{ last_sent_at: null }, { last_sent_at: { [Op.lte]: new Date(now - RESEND_SECONDS * 1000) } }],
        },
    });
    if (!claimed) {
        const row = await ClientMobileCode.findByPk(client.id, { attributes: ['last_sent_at'] });
        const left = Math.ceil((new Date(row?.last_sent_at || now).getTime() + RESEND_SECONDS * 1000 - now) / 1000);
        const wait = Math.min(RESEND_SECONDS, Math.max(1, left));
        throw bad(`Please wait ${wait} seconds before asking for a new code.`, 'mobile_wait', { retry_after: wait });
    }

    const target = sendTarget(full);
    const sent = await Promise.all([msg91, msg91Sms].map((sender) => sender
        .sendOtp({ ...target, code, purpose: 'login' })
        .catch(() => ({ delivered: false }))));
    if (!sent.some((s) => s?.delivered)) {
        await ClientMobileCode.update({ code_hash: null, expires_at: null, last_sent_at: null }, { where });
        throw new ApiError('We could not send a code to this number right now, so nothing was changed. Please try again later.', 503)
            .with({ code: 'mobile_code_not_sent' });
    }
    return {
        delivered: true,
        expires_in: OTP_TTL_SECONDS,
        resend_in: RESEND_SECONDS,
        sent_to: `${dialCode} ${'•'.repeat(Math.max(0, national.length - 4))}${national.slice(-4)}`,
    };
};

/** Step 2. Saves the number as proved. [jti] = the session doing it. */
const verifyCode = async (client, data = {}, jti = null) => {
    const code = String(data.otp ?? data.code ?? '').trim();
    if (!/^\d{6}$/.test(code)) throw bad('Please enter the 6-digit code.', 'mobile_code_invalid');

    const row = await ClientMobileCode.findByPk(client.id);
    if (!row?.code_hash || !row.expires_at) throw missing();
    if (new Date(row.expires_at).getTime() < Date.now()) {
        throw bad('That code has expired. Please request a new one.', 'mobile_code_expired');
    }
    const live = { website_client_id: client.id, code_hash: row.code_hash };
    // The try is counted BEFORE the check, in one UPDATE, so parallel guesses cannot pass the limit.
    const [counted] = await ClientMobileCode.update(
        { attempts: Sequelize.literal('attempts + 1') },
        { where: { ...live, attempts: { [Op.lt]: OTP_MAX_ATTEMPTS } } },
    );
    if (!counted) throw locked();
    if (!(await bcrypt.compare(code, row.code_hash))) {
        const left = OTP_MAX_ATTEMPTS - (row.attempts + 1);
        if (left <= 0) throw locked();
        throw bad(`That code is not correct. ${left} ${left === 1 ? 'attempt' : 'attempts'} left.`, 'mobile_code_wrong', { attempts_left: left });
    }

    const full = fullNumber(row.dial_code, row.mobile);
    const before = client.mobile;
    const changed = full !== mobileProof.fullOf(client);
    const firstProof = changed || !mobileProof.isProved(client);
    if (changed) await assertFree(row.mobile, client);
    try {
        await sequelize.transaction(async (transaction) => {
            // Only one request can use a code up.
            const [used] = await ClientMobileCode.update({ code_hash: null, expires_at: null }, { where: live, transaction });
            if (!used) throw missing();
            await WebsiteClient.update({
                // A login code sent to the old number must not work for the new one.
                ...(changed ? { dial_code: row.dial_code, mobile: row.mobile, otp_hash: null, otp_sent_to: null } : {}),
                ...mobileProof.provedPatch(full),
            }, { where: { id: client.id }, hooks: false, transaction });
            if (firstProof) await mobileProof.distrustOtherSessions(client.id, jti, transaction);
            if (jti) await ClientSession.update({ mobile_unproved: false }, { where: { jti, website_client_id: client.id }, transaction });
        });
    } catch (err) {
        throw err.name === 'SequelizeUniqueConstraintError' ? taken() : err;
    }
    require('../middleware/eventOrganizerAccess').forget();

    if (changed && client.email) {
        const mail = require('./notificationEmail.service');
        mail.notifyClient('contact_details_changed', { id: client.id, name: client.name, email: client.email }, {
            to: [client.email],
            values: { ...mail.requestValues(null), old_email: before || '—', new_email: row.mobile },
        });
    }
};

module.exports = { requestCode, verifyCode };
