/**
 * A NEW participant joins a PUBLIC event with a code sent to their EMAIL (Jamal, 2026-12-24).
 * It replaces the phone code of the app's registration form:
 *
 *   request -> a 6-digit code to the typed address
 *   verify  -> the code is right: a short-lived join ticket. No account and no session yet
 *   confirm -> the form + the ticket: account and participant in ONE transaction, then a session
 *
 * The phone-code endpoints (guestRegistration.requestOtp / verifyOtp) stay for app versions
 * already installed, and for private events, whose guest lists are matched by mobile.
 *
 * ── WHAT PROVES WHAT ───────────────────────────────────────────────────────
 *   - The code proves the EMAIL. An account already holding it is the guest's own: they join as
 *     that account and nothing on it is overwritten.
 *   - The typed MOBILE proves nothing. It is never looked up, never put on the account (where it
 *     would block or capture its real owner's sign-in) and never matched to a guest list. It is
 *     kept on the participant row for the organizer to read (utils/participantMobile.js).
 *   - Nothing about an account is said before the code is right: `request` answers the same for
 *     every address.
 *   - OTP_ACCEPT_ANY is NOT honoured, as for the email login.
 */
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { Sequelize, WebsiteClient, EventJoinEmailCode } = require('../models');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');
const { OTP_TTL_SECONDS, OTP_MAX_ATTEMPTS } = require('./websiteClientOAuth.service');
const registration = require('./guestRegistration.service');
const { assertEmailFree } = require('./websiteClient.service');

const { Op } = Sequelize;
const RESEND_SECONDS = 60;
/** Time to finish the form after the code. */
const TICKET_SECONDS = 60 * 60;
/** After a successful Confirm: only for the same phone asking again because the answer got lost. */
const TICKET_REUSE_SECONDS = 2 * 60;
const VENDOR_ID = 1; // every QR join is on our own tenant, as in guestRegistration.service
const COMPANY_ID = 1;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const normalizeEmail = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');
const sha256 = (value) => crypto.createHash('sha256').update(String(value ?? '')).digest('hex');
/** 412, used for nothing else here, tells the app to ask for the email code again. */
const verifyAgain = () => new ApiError('Please verify your email again.', 412);

const emailOf = (data) => {
    const email = normalizeEmail(data.email);
    if (email.length > 255 || !EMAIL_RE.test(email)) throw ApiError.badRequest('Please enter a valid email address.');
    return email;
};

/** The scanned event, if it can be joined this way. */
const eventFor = async (token) => {
    let event;
    try {
        event = await registration.eventFromToken(token);
    } catch (err) {
        // 404 must keep meaning "this server has no such endpoint": the app reads it as an older server.
        if (err.statusCode === 404) throw new ApiError(err.message, 410);
        throw err;
    }
    if (event.privacy === 'private') {
        throw ApiError.badRequest('This is a private event. Please verify your mobile number to join.');
    }
    if (event.status === 'cancelled') throw ApiError.badRequest('This event was cancelled.');
    return event;
};

/** The live account of this address, refused when it may not be opened by a mailbox. Only after the code. */
const accountFor = async (email) => {
    const rows = await WebsiteClient.findAll({ where: { email, vendor_id: VENDOR_ID }, limit: 5 });
    // MySQL's collation says "josé@x.com" = "jose@x.com"; those are two different mailboxes.
    const client = rows.find((r) => normalizeEmail(r.email) === email);
    if (!client) {
        if (rows.length) throw ApiError.badRequest('This email address cannot be used. Please use another one.');
        return null;
    }
    if (Number(client.is_active) !== 1) throw ApiError.forbidden('Your account is not active. Please contact us.');
    const twoFactor = require('./clientTwoFactor.service');
    if (await twoFactor.isEnabledFor(client.id)) throw ApiError.forbidden(twoFactor.APP_MESSAGE);
    return client;
};

/** Sends the "Join code" template, or a plain email when the template is missing or off. */
const sendCode = async (event, email, code) => {
    const minutes = String(Math.round(OTP_TTL_SECONDS / 60));
    // No name in the email: anybody can type one, and it would go to a stranger's inbox.
    try {
        const r = await require('./notificationEmail.service').sendTriggerEmail('event_join_code', {
            to: email,
            values: { event_name: event.name, email, otp: code, otp_minutes: minutes },
        });
        if ((r.sent || []).length) return true;
    } catch (err) {
        logger.warn?.(`[join-email] template send failed for event ${event.id}: ${err.message}`);
    }
    try {
        await require('./emailSender.service').sendDirect({
            to: email,
            subject: 'Your EventInvit join code',
            body: require('../utils/baseEmailTemplate').wrapWithBaseTemplate(
                '<p>Use this code to join the event in the EventInvit app:</p>'
                + `<p style="font-size:28px;font-weight:700;letter-spacing:6px">${code}</p>`
                + `<p>It expires in ${minutes} minutes. If you did not ask for it, ignore this email.</p>`,
                { appName: 'EventInvit', appUrl: process.env.CLIENT_URL || '' },
            ),
        });
        return true;
    } catch (err) {
        logger.warn?.(`[join-email] direct send failed for event ${event.id}: ${err.message}`);
        return false;
    }
};

/** Addresses of people who never finished are not kept. */
const forgetOld = () => EventJoinEmailCode.destroy({
    where: { updated_at: { [Op.lt]: new Date(Date.now() - 24 * 60 * 60 * 1000) } },
    limit: 200,
}).catch((err) => logger.warn?.(`[join-email] clean-up skipped: ${err.message}`));

/** Step 1. Returns { expires_in, resend_in, delivered: true }; throws when nothing was sent. */
const requestCode = async (data = {}) => {
    const email = emailOf(data);
    const event = await eventFor(data.token);
    const where = { event_id: event.id, email };
    const now = Date.now();

    await EventJoinEmailCode.bulkCreate([where], { ignoreDuplicates: true });
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    // One conditional UPDATE claims the send, so two taps at once cannot both send.
    const [claimed] = await EventJoinEmailCode.update({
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
        const row = await EventJoinEmailCode.findOne({ where, attributes: ['last_sent_at'] });
        const left = Math.ceil((new Date(row?.last_sent_at || now).getTime() + RESEND_SECONDS * 1000 - now) / 1000);
        throw ApiError.badRequest(`Please wait ${Math.min(RESEND_SECONDS, Math.max(1, left))} seconds before asking for a new code.`);
    }

    if (!(await sendCode(event, email, code))) {
        await EventJoinEmailCode.update({ code_hash: null, expires_at: null, last_sent_at: null }, { where });
        throw new ApiError('We could not send the code to your email right now. Please try again in a few minutes.', 503);
    }
    forgetOld();
    return { expires_in: OTP_TTL_SECONDS, resend_in: RESEND_SECONDS, delivered: true };
};

/** Step 2. The code is used up; returns the ticket Confirm needs. Nothing is created. */
const verifyCode = async (data = {}) => {
    const email = emailOf(data);
    const event = await eventFor(data.token);
    const code = String(data.otp ?? '').trim();
    if (!/^\d{6}$/.test(code)) throw ApiError.badRequest('Please enter the 6-digit code.');

    const row = await EventJoinEmailCode.findOne({ where: { event_id: event.id, email } });
    if (!row?.code_hash || !row.expires_at) throw ApiError.badRequest('Please request a code first.');
    if (new Date(row.expires_at).getTime() < Date.now()) {
        throw ApiError.badRequest('That code has expired. Please request a new one.');
    }
    const live = { id: row.id, code_hash: row.code_hash };
    // The try is counted BEFORE the check, in one UPDATE, so parallel guesses cannot pass the limit.
    const [counted] = await EventJoinEmailCode.update(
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
    const ticket = crypto.randomBytes(32).toString('hex');
    // Only one request can use a code up.
    const [used] = await EventJoinEmailCode.update({
        code_hash: null,
        expires_at: null,
        ticket_hash: sha256(ticket),
        ticket_expires_at: new Date(Date.now() + TICKET_SECONDS * 1000),
    }, { where: live });
    if (!used) throw ApiError.badRequest('Please request a code first.');

    // The mailbox is proven, so problems may be named now, before the rest of the form is filled in.
    const client = await accountFor(email);
    await registration.assertRoomFor(event, client);
    return { email, join_ticket: ticket, expires_in: TICKET_SECONDS, existing_account: Boolean(client) };
};

/**
 * Step 3, Confirm. Returns { client, joined }; the controller opens the session. Asking again with
 * the same ticket gives the same account and entry, so a double tap or a lost answer is harmless.
 */
const confirm = async (data = {}) => {
    const email = emailOf(data);
    const event = await eventFor(data.token);
    const row = await EventJoinEmailCode.findOne({ where: { event_id: event.id, email } });
    if (!row?.ticket_hash || !row.ticket_expires_at || new Date(row.ticket_expires_at).getTime() < Date.now()
        || !crypto.timingSafeEqual(Buffer.from(row.ticket_hash), Buffer.from(sha256(data.join_ticket)))) {
        throw verifyAgain();
    }

    const name = String(data.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 200);
    const mobile = String(data.mobile ?? '').replace(/\D/g, '');
    if (!name) throw ApiError.badRequest('Please enter your name.');
    if (mobile.length < 7 || mobile.length > 15) throw ApiError.badRequest('Please enter a valid mobile number.');
    // The proven address, whatever else the body says.
    const form = { ...data, name, email };

    /** The account, made inside join()'s transaction: no participant, no account. */
    const createClient = (transaction) => WebsiteClient.create({
        vendor_id: VENDOR_ID,
        company_id: COMPANY_ID,
        name,
        email,
        email_verified: 1,
        mobile: null, // typed, not proven: see the header
        gender: ['male', 'female', 'other'].includes(data.gender) ? data.gender : null,
        source: 'website',
        is_active: 1,
        last_login_at: new Date(),
    }, { transaction });

    let client = await accountFor(email);
    let joined;
    if (!client) {
        await assertEmailFree(email, VENDOR_ID); // a removed account gives its address back, as at signup
        try {
            joined = await registration.join(null, form, { event, createClient, provenEmail: email });
        } catch (err) {
            // Two Confirms at once: the other one made the account. Join as it.
            if (err.name !== 'SequelizeUniqueConstraintError') throw err;
            client = await accountFor(email);
            if (!client) throw err;
        }
    }
    if (client) {
        joined = await registration.join(client, form, { event, provenEmail: email });
        await WebsiteClient.update(
            { email_verified: 1, last_login_at: new Date() },
            { where: { id: client.id }, hooks: false },
        );
    }
    await EventJoinEmailCode.update(
        { ticket_expires_at: new Date(Date.now() + TICKET_REUSE_SECONDS * 1000) },
        { where: { id: row.id, ticket_hash: row.ticket_hash, ticket_expires_at: { [Op.gt]: new Date(Date.now() + TICKET_REUSE_SECONDS * 1000) } } },
    );
    return { client: await WebsiteClient.findByPk(joined.guest.participant_client_id), joined };
};

module.exports = { requestCode, verifyCode, confirm, RESEND_SECONDS };
