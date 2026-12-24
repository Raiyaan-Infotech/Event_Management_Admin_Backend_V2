/**
 * Deleting an account, asked by the person: the app's Settings, the client portal and the public
 * page (2026-12-24). What is removed is in accountErasure.service.js; this file decides WHO may.
 *
 *   - Proof: the account's password, or a 6-digit code delivered to the account's OWN mobile or
 *     confirmed email. OTP_ACCEPT_ANY is NOT honoured, and a code never appears in an answer.
 *     Google Play's review account may use its fixed code, signed in only (reviewLogin.service).
 *   - Codes live in client_deletion_codes, so no login, join or reset code works here.
 *   - Owner of an event that is not deleted: refused. Guests rely on it; the owner deletes it in the
 *     client portal first. A booked date not used yet: needs `accept_booking_loss: true`.
 *   - The public page has no session: the answer is the same whether or not an account exists, until
 *     the right code came back.
 */
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { sequelize, Sequelize, WebsiteClient, ClientDeletionCode, Event, EventBooking } = require('../models');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');
const { checkMobile, fullNumber, invalidMobileMessage, sendTarget } = require('../utils/phone');
const { OTP_TTL_SECONDS, OTP_MAX_ATTEMPTS } = require('./websiteClientOAuth.service');
const { fullOf } = require('./mobileProof.service');
const { erase } = require('./accountErasure.service');
const reviewLogin = require('./reviewLogin.service');

const { Op } = Sequelize;
const RESEND_SECONDS = 60;
const DEFAULT_VENDOR_ID = Number(process.env.WEBSITE_CLIENT_DEFAULT_VENDOR_ID || 1);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Compared against when there is no code, so "no account" takes as long as "wrong code".
const NOBODY = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);

const bad = (message, code, details) => ApiError.badRequest(message).with({ code, ...details });
const missing = () => bad('Please request a code first.', 'deletion_code_missing');
const locked = () => bad('Too many incorrect attempts. Please request a new code.', 'deletion_code_locked');
const notSent = () => new ApiError('We could not send a code right now, so nothing was deleted. Please try again later.', 503)
    .with({ code: 'deletion_code_not_sent' });

const dots = (n) => '•'.repeat(Math.max(1, n));
const maskMobile = (full) => `${full.slice(0, -10) || '+'} ${dots(6)}${full.slice(-4)}`.trim();
const maskEmail = (email) => email.replace(/^(.)(.*)(@.*)$/, (_, a, rest, domain) => `${a}${dots(Math.min(rest.length, 6))}${domain}`);

/** The addresses a code may go to: { mobile: '+91…', email: 'a@b.c' }, only what the account has. */
const targetsOf = (client) => ({
    mobile: fullOf(client) || null,
    email: Number(client.email_verified) === 1 && client.email ? client.email : null,
});

const load = (id, options = {}) => WebsiteClient.scope('withPassword').findByPk(id, options);

/** What stands in the way of deleting: live events of the account, and dates booked but not used. */
const obstacles = async (clientId, transaction) => {
    const where = { website_client_id: clientId };
    const events = await Event.findAll({ where, attributes: ['id', 'name'], order: [['id', 'DESC']], transaction });
    const bookings = await EventBooking.count({ where: { ...where, status: 'reserved' }, transaction });
    return { events: events.map((e) => ({ id: e.id, name: e.name })), bookings };
};

/** For the screen: how this account can prove itself, and what must be done first. */
const summary = async (clientId) => {
    const client = await load(clientId);
    if (!client) throw ApiError.notFound('Account not found.');
    const to = targetsOf(client);
    return {
        methods: [
            ...(client.password ? [{ type: 'password' }] : []),
            ...(to.mobile ? [{ type: 'mobile', to: maskMobile(to.mobile) }] : []),
            ...(to.email ? [{ type: 'email', to: maskEmail(to.email) }] : []),
        ],
        ...(await obstacles(client.id)),
    };
};

const deliver = async (client, type, address, code) => {
    if (type === 'mobile') {
        const r = await require('./mobileCode.service').deliver({ ...sendTarget(address), code, purpose: 'login' });
        return r.delivered === true;
    }
    await require('./emailSender.service').sendDirect({
        to: address,
        subject: 'Your code to delete your EventInvit account',
        body: require('../utils/baseEmailTemplate').wrapWithBaseTemplate(
            '<p>Use this code to permanently delete your EventInvit account:</p>'
            + `<p style="font-size:28px;font-weight:700;letter-spacing:6px">${code}</p>`
            + `<p>It expires in ${Math.round(OTP_TTL_SECONDS / 60)} minutes. If you did not ask for this, do not share the code; nothing is deleted without it.</p>`,
            { appName: 'EventInvit', appUrl: process.env.CLIENT_URL || '' },
        ),
    });
    return true;
};

/** Sends a code to the account's own [type] address. Throws when nothing was sent. */
const requestCode = async (clientId, type, { signedIn = true } = {}) => {
    const client = await load(clientId);
    if (!client) throw ApiError.notFound('Account not found.');
    const address = ['mobile', 'email'].includes(type) ? targetsOf(client)[type] : null;
    if (!address) throw bad('A code cannot be sent this way for this account.', 'deletion_method_invalid');

    const where = { website_client_id: client.id };
    const now = Date.now();
    const sentTo = `${type}:${address}`;
    await ClientDeletionCode.bulkCreate([{ ...where, sent_to: sentTo }], { ignoreDuplicates: true });
    const fixed = signedIn && type === 'mobile' && await reviewLogin.isFor(client);
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const codeHash = fixed ? await reviewLogin.waitingHash() : await bcrypt.hash(code, 10);
    // One conditional UPDATE claims the send, so two taps at once cannot both send.
    const [claimed] = await ClientDeletionCode.update({
        sent_to: sentTo,
        code_hash: codeHash,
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
        const row = await ClientDeletionCode.findByPk(client.id, { attributes: ['last_sent_at'] });
        const left = Math.ceil((new Date(row?.last_sent_at || now).getTime() + RESEND_SECONDS * 1000 - now) / 1000);
        const wait = Math.min(RESEND_SECONDS, Math.max(1, left));
        throw bad(`Please wait ${wait} seconds before asking for a new code.`, 'deletion_wait', { retry_after: wait });
    }
    const delivered = fixed || await deliver(client, type, address, code).catch((err) => {
        logger.warn?.(`[account-deletion] ${type} code not sent for client ${client.id}: ${err.message}`);
        return false;
    });
    if (!delivered) {
        await ClientDeletionCode.update({ code_hash: null, expires_at: null, last_sent_at: null }, { where: { ...where, code_hash: codeHash } });
        throw notSent();
    }
    return {
        delivered: true,
        expires_in: OTP_TTL_SECONDS,
        resend_in: RESEND_SECONDS,
        sent_to: type === 'mobile' ? maskMobile(address) : maskEmail(address),
    };
};

/** Checks the code without using it up. Returns its hash, which the deletion consumes. */
const checkCode = async (client, value, { signedIn = false } = {}) => {
    const code = String(value ?? '').trim();
    if (!/^\d{6}$/.test(code)) throw bad('Please enter the 6-digit code.', 'deletion_code_invalid');
    const row = await ClientDeletionCode.findByPk(client.id);
    const to = targetsOf(client);
    // A code sent to an address the account no longer has proves nothing.
    if (!row?.code_hash || !row.expires_at || ![`mobile:${to.mobile}`, `email:${to.email}`].includes(row.sent_to)) throw missing();
    if (new Date(row.expires_at).getTime() < Date.now()) {
        throw bad('That code has expired. Please request a new one.', 'deletion_code_expired');
    }
    // The try is counted BEFORE the check, in one UPDATE, so parallel guesses cannot pass the limit.
    const [counted] = await ClientDeletionCode.update(
        { attempts: Sequelize.literal('attempts + 1') },
        { where: { website_client_id: client.id, code_hash: row.code_hash, attempts: { [Op.lt]: OTP_MAX_ATTEMPTS } } },
    );
    if (!counted) throw locked();
    const fixed = signedIn && row.sent_to.startsWith('mobile:') && await reviewLogin.isFor(client) && await reviewLogin.matches(code);
    if (fixed) reviewLogin.logUse(client, 'account deletion');
    if (!fixed && !(await bcrypt.compare(code, row.code_hash))) {
        const left = OTP_MAX_ATTEMPTS - (row.attempts + 1);
        if (left <= 0) throw locked();
        throw bad(`That code is not correct. ${left} ${left === 1 ? 'attempt' : 'attempts'} left.`, 'deletion_code_wrong', { attempts_left: left });
    }
    return row.code_hash;
};

const assertNothingInTheWay = ({ events, bookings }, data) => {
    if (events.length) {
        throw ApiError.conflict(
            `You still have ${events.length === 1 ? 'an event' : `${events.length} events`} that your guests use. `
            + 'Please delete them in the client portal (Events) first, then delete your account.',
        ).with({ code: 'account_owns_events', events });
    }
    if (bookings && data.accept_booking_loss !== true) {
        throw ApiError.conflict(
            `You have ${bookings} booked ${bookings === 1 ? 'date' : 'dates'} without an event. `
            + 'Deleting your account cancels them. Please confirm that you agree.',
        ).with({ code: 'account_has_bookings', bookings });
    }
};

/** Everything in one transaction; files and the goodbye mail only after it is saved. */
const eraseProved = async (clientId, codeHash, data) => {
    const done = await sequelize.transaction(async (transaction) => {
        // The lock also holds back a new event: its foreign key needs this row.
        const client = await load(clientId, { transaction, lock: transaction.LOCK.UPDATE });
        if (!client) return null; // a second tap: already deleted
        assertNothingInTheWay(await obstacles(clientId, transaction), data);
        if (codeHash) {
            const used = await ClientDeletionCode.destroy({ where: { website_client_id: clientId, code_hash: codeHash }, transaction });
            if (!used) throw missing();
        }
        const goodbye = { name: client.name, email: client.email, companyId: client.company_id };
        return { goodbye, files: await erase(client, transaction) };
    });
    if (!done) return;
    require('../middleware/eventOrganizerAccess').forget();
    const files = await require('./eventFile.service').dropAccountFiles(done.files, done.goodbye.companyId);
    logger.info?.(`[account-deletion] client ${clientId} deleted; files removed ${files.removed}, left ${files.kept}`);
    if (done.goodbye.email) {
        require('./notificationEmail.service').notifyEmail('account_deleted', {
            to: done.goodbye.email,
            values: { client_name: done.goodbye.name, email: done.goodbye.email },
        });
    }
};

/** Signed-in deletion. [data] = { password } or { code }, and accept_booking_loss. */
const confirm = async (clientId, data = {}) => {
    const client = await load(clientId);
    if (!client) return; // already deleted
    let codeHash = null;
    if (data.code !== undefined && data.code !== '') {
        codeHash = await checkCode(client, data.code, { signedIn: true });
    } else if (client.password) {
        if (!data.password) throw bad('Please enter your password to confirm.', 'deletion_proof_needed');
        if (!(await bcrypt.compare(String(data.password), client.password))) {
            // Not 401: the app and the portal read that as "signed out".
            throw bad('That password is not correct.', 'deletion_password_wrong');
        }
    } else {
        throw bad('Please confirm with a code sent to your mobile number or email.', 'deletion_proof_needed');
    }
    await eraseProved(client.id, codeHash, data);
};

// ── Public page ─────────────────────────────────────────────────────────────

const refused = () => bad('That code is not correct or has expired. Please check it or request a new one.', 'deletion_code_wrong');

/** { type, value } of what was typed; throws only for something that is no number / address at all. */
const typed = (data) => {
    if (data.email !== undefined && data.email !== '') {
        const email = String(data.email).trim().toLowerCase();
        if (email.length > 255 || !EMAIL_RE.test(email)) throw bad('Please enter a valid email address.', 'email_invalid');
        return { type: 'email', value: email };
    }
    const checked = checkMobile(data.dial_code, data.mobile);
    if (!checked.ok) throw bad(invalidMobileMessage(data.dial_code), 'mobile_invalid');
    return { type: 'mobile', value: fullNumber(checked.dialCode, checked.national), national: checked.national };
};

/** The one account with exactly this full number or confirmed address; null otherwise. */
const findTyped = async ({ type, value, national }, vendorId) => {
    const full = value.replace(/\D/g, '');
    const rows = await WebsiteClient.scope('withPassword').findAll({
        where: {
            vendor_id: Number(vendorId) || DEFAULT_VENDOR_ID,
            ...(type === 'email' ? { email: value } : { mobile: [...new Set([national, full, `+${full}`, `0${national}`])] }),
        },
        limit: 5,
    });
    const matches = rows.filter((c) => targetsOf(c)[type] === value);
    return matches.length === 1 ? matches[0] : null;
};

/** Whether this server can send this kind of code at all: the same answer for everybody. */
const canSend = async (type) => {
    if (type === 'mobile') {
        return [require('./msg91Whatsapp.service'), require('./msg91Sms.service')].some((s) => !s.isDisabled() && s.isConfigured());
    }
    return require('./sesMailer.service').isConfigured()
        || Boolean(await require('../models').EmailConfig.count({ where: { is_default: true, is_active: true } }));
};

const publicRequest = async (data = {}, vendorId) => {
    const target = typed(data);
    if (!(await canSend(target.type))) throw notSent();
    // Answered before it is looked up, so neither the text nor the time tells whether an account exists.
    setImmediate(async () => {
        try {
            const client = await findTyped(target, vendorId);
            if (client) await requestCode(client.id, target.type, { signedIn: false });
        } catch (err) {
            logger.warn?.(`[account-deletion] public request: ${err.message}`);
        }
    });
    return { expires_in: OTP_TTL_SECONDS, resend_in: RESEND_SECONDS };
};

const publicConfirm = async (data = {}, vendorId) => {
    const target = typed(data);
    const code = String(data.code ?? '').trim();
    if (!/^\d{6}$/.test(code)) throw bad('Please enter the 6-digit code.', 'deletion_code_invalid');
    const client = await findTyped(target, vendorId);
    const row = client && await ClientDeletionCode.findByPk(client.id, { attributes: ['code_hash', 'sent_to'] });
    if (!row?.code_hash || row.sent_to !== `${target.type}:${target.value}`) {
        await bcrypt.compare(code, NOBODY);
        throw refused();
    }
    const codeHash = await checkCode(client, code).catch((err) => { throw err.statusCode === 400 ? refused() : err; });

    // From here on the caller holds the account's own phone or mailbox.
    const twoFactor = require('./clientTwoFactor.service');
    if (await twoFactor.isEnabledFor(client.id)) {
        if (!data.two_factor_code) {
            throw bad('This account uses two-step verification. Please also enter the code from your authenticator app, or a backup code.', 'two_factor_needed');
        }
        if (!(await twoFactor.verifyForLogin(client.id, String(data.two_factor_code).trim()))) {
            throw bad('That two-step code is not correct.', 'two_factor_wrong');
        }
    }
    await eraseProved(client.id, codeHash, data);
};

module.exports = { summary, requestCode, confirm, publicRequest, publicConfirm };
