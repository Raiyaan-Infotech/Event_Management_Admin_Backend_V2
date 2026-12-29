/**
 * Sign in to the mobile app with a 6-digit code sent to the account's email (2026-12-23).
 *
 * The email twin of requestLoginOtp / verifyLoginOtp (websiteClient.service.js), which keep
 * sending to the mobile only. What is different here:
 *   - An account is never created: the email must already be on one.
 *   - OTP_ACCEPT_ANY is NOT honoured, as for password reset. The code is really delivered.
 *   - Codes live in client_email_login_codes, so they cannot be used for the mobile login or
 *     a password reset, nor the other way round.
 *   - An unknown email is told so, like the mobile login and Forgot password do. Most guests
 *     join with a mobile only; "if you have an account we sent a code" would leave them
 *     waiting for an email that never comes.
 *   - `login_as: 'organizer'` (2026-12-29, the organizer app) opens only what the account itself
 *     owns. Events that are somebody's by their mobile number stay closed: an email proves no number.
 */
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { Sequelize, WebsiteClient, ClientEmailLoginCode, Event, EventBooking, SubscriptionPlan } = require('../models');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');
const { OTP_TTL_SECONDS, OTP_MAX_ATTEMPTS } = require('./websiteClientOAuth.service');

const { Op } = Sequelize;
const RESEND_SECONDS = 60;
const DEFAULT_VENDOR_ID = Number(process.env.WEBSITE_CLIENT_DEFAULT_VENDOR_ID || 1);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const normalizeEmail = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');

const asOrganizer = (data) => data.login_as === 'organizer';

/** Whether the account ITSELF is a host: an event of its own, a booked date waiting for one, or an active plan. */
const isHost = async (client) => {
    const where = { website_client_id: client.id };
    const [events, bookings, plans] = await Promise.all([
        Event.count({ where }),
        EventBooking.count({ where: { ...where, status: 'reserved' } }),
        client.subscription_plan_id ? SubscriptionPlan.count({ where: { id: client.subscription_plan_id, is_active: 1 } }) : 0,
    ]);
    return events + bookings + plans > 0;
};

/** The one active account holding this email in the tenant (same scope as the email + password login). */
const findAccount = async (data, vendorId) => {
    const email = normalizeEmail(data.email);
    if (email.length > 255 || !EMAIL_RE.test(email)) {
        throw ApiError.badRequest('Please enter a valid email address.');
    }
    const rows = await WebsiteClient.findAll({
        where: { email, vendor_id: Number(vendorId) || DEFAULT_VENDOR_ID },
        attributes: ['id', 'name', 'email', 'is_active', 'subscription_plan_id'],
        limit: 5,
    });
    // MySQL's collation says "josé@x.com" = "jose@x.com"; those are two different mailboxes.
    const matches = rows.filter((r) => normalizeEmail(r.email) === email);
    if (!matches.length) {
        throw ApiError.unauthorized('No account uses this email address. Please sign in with your mobile number.');
    }
    if (matches.length > 1) {
        throw ApiError.forbidden('More than one account uses this email address. Please sign in with your mobile number.');
    }
    const [client] = matches;
    if (Number(client.is_active) !== 1) {
        throw ApiError.forbidden('Your account is not active. Please contact us.');
    }
    // Two-factor accounts: today a mailbox alone (even with a password reset) does not open them.
    const twoFactor = require('./clientTwoFactor.service');
    if (await twoFactor.isEnabledFor(client.id)) throw ApiError.forbidden(twoFactor.APP_MESSAGE);
    if (asOrganizer(data) && !(await isHost(client))) {
        throw ApiError.forbidden('This email address is not registered as an event organizer.');
    }
    return client;
};

/** Sends the "Login code" template, or a plain email when the template is missing or off. */
const sendCode = async (client, code) => {
    const minutes = String(Math.round(OTP_TTL_SECONDS / 60));
    try {
        const r = await require('./notificationEmail.service').sendTriggerEmail('email_login_code', {
            to: client.email,
            values: { client_name: client.name, email: client.email, otp: code, otp_minutes: minutes },
        });
        if ((r.sent || []).length) return true;
    } catch (err) {
        logger.warn?.(`[email-login] template send failed for client ${client.id}: ${err.message}`);
    }
    try {
        await require('./emailSender.service').sendDirect({
            to: client.email,
            subject: 'Your EventInvit login code',
            body: require('../utils/baseEmailTemplate').wrapWithBaseTemplate(
                '<p>Use this code to sign in to the EventInvit app:</p>'
                + `<p style="font-size:28px;font-weight:700;letter-spacing:6px">${code}</p>`
                + `<p>It expires in ${minutes} minutes. If you did not try to sign in, ignore this email.</p>`,
                { appName: 'EventInvit', appUrl: process.env.CLIENT_URL || '' },
            ),
        });
        return true;
    } catch (err) {
        logger.warn?.(`[email-login] direct send failed for client ${client.id}: ${err.message}`);
        return false;
    }
};

/** Step 1. Returns { expires_in, resend_in, delivered: true }; throws when nothing was sent. */
const requestCode = async (data = {}, vendorId) => {
    const client = await findAccount(data, vendorId);
    const where = { website_client_id: client.id };
    const now = Date.now();

    await ClientEmailLoginCode.bulkCreate([{ ...where, email: client.email }], { ignoreDuplicates: true });
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    // One conditional UPDATE claims the send, so two taps at once cannot both send.
    const [claimed] = await ClientEmailLoginCode.update({
        email: client.email,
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
        const row = await ClientEmailLoginCode.findByPk(client.id, { attributes: ['last_sent_at'] });
        const left = Math.ceil((new Date(row?.last_sent_at || now).getTime() + RESEND_SECONDS * 1000 - now) / 1000);
        throw ApiError.badRequest(`Please wait ${Math.min(RESEND_SECONDS, Math.max(1, left))} seconds before asking for a new code.`);
    }

    if (!(await sendCode(client, code))) {
        await ClientEmailLoginCode.update({ code_hash: null, expires_at: null, last_sent_at: null }, { where });
        throw new ApiError('We could not send the code right now. Please try again in a few minutes.', 503);
    }
    return { expires_in: OTP_TTL_SECONDS, resend_in: RESEND_SECONDS, delivered: true };
};

/** Step 2. Returns the account to sign in; the code is used up. */
const verifyCode = async (data = {}, vendorId) => {
    const client = await findAccount(data, vendorId);
    const code = String(data.otp ?? '').trim();
    if (!/^\d{6}$/.test(code)) throw ApiError.badRequest('Please enter the 6-digit code.');

    const row = await ClientEmailLoginCode.findByPk(client.id);
    if (!row?.code_hash || !row.expires_at || row.email !== client.email) {
        throw ApiError.badRequest('Please request a code first.');
    }
    if (new Date(row.expires_at).getTime() < Date.now()) {
        throw ApiError.badRequest('That code has expired. Please request a new one.');
    }
    const live = { website_client_id: client.id, code_hash: row.code_hash };
    // The try is counted BEFORE the check, in one UPDATE, so parallel guesses cannot pass the limit.
    const [counted] = await ClientEmailLoginCode.update(
        { attempts: Sequelize.literal('attempts + 1') },
        { where: { ...live, attempts: { [Op.lt]: OTP_MAX_ATTEMPTS } } },
    );
    if (!counted) throw ApiError.badRequest('Too many incorrect attempts. Please request a new code.');

    if (!(await bcrypt.compare(code, row.code_hash))) {
        const left = OTP_MAX_ATTEMPTS - (row.attempts + 1);
        throw ApiError.badRequest(left > 0
            ? `That code is not correct. ${left} ${left === 1 ? 'attempt' : 'attempts'} left.`
            : 'Too many incorrect attempts. Please request a new code.');
    }
    // Only one request can use a code up.
    const [used] = await ClientEmailLoginCode.update({ code_hash: null, expires_at: null }, { where: live });
    if (!used) throw ApiError.badRequest('Please request a code first.');

    // The code reached this mailbox, so the address is proven. The mobile is not: nothing is
    // linked by number here (My Events finds the account's events by its number anyway).
    await WebsiteClient.update(
        { email_verified: 1, last_login_at: new Date() },
        { where: { id: client.id }, hooks: false },
    );
    const signedIn = await WebsiteClient.findByPk(client.id);
    // Kept on the session row (mobileProof.service): never acts as a contact person, even when the
    // number was proved by an earlier mobile login.
    if (asOrganizer(data)) signedIn.unprovedSession = true;
    return signedIn;
};

module.exports = { requestCode, verifyCode, RESEND_SECONDS };
