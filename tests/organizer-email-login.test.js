/**
 * The organizer app's login by an email code (2026-12-29): who may open organizer mode with it, and
 * that such a session never gets the events that are somebody's by their mobile number.
 * Local database, no server needed; Amazon SES is off and mail goes to a catcher on this computer.
 * Deletes every row it makes.
 *
 *   node tests/organizer-email-login.test.js
 */
require('dotenv').config();
for (const k of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'SES_ACCESS_KEY_ID', 'SES_SECRET_ACCESS_KEY', 'AWS_REGION', 'SES_REGION']) process.env[k] = '';
process.env.OTP_ACCEPT_ANY = 'true'; // the live testing switch must open nothing here
process.env.MSG91_OTP_ENABLED = 'false';
process.env.MSG91_SMS_OTP_ENABLED = 'false';
const http = require('http');
const app = require('../src/app');
const m = require('../src/models');
const ses = require('../src/services/sesMailer.service');
const whatsapp = require('../src/services/msg91Whatsapp.service');
const sms = require('../src/services/msg91Sms.service');
const access = require('../src/middleware/eventOrganizerAccess');
const { checkMobile } = require('../src/utils/phone');
const catcher = require('./helpers/smtpCatcher');

const { Op } = m.Sequelize;
const VENDOR = Number(process.env.WEBSITE_CLIENT_DEFAULT_VENDOR_ID || 1);
const TAG = `qa-org-email-${Date.now()}`;
const ORG = { login_as: 'organizer' };
let passed = 0, failed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else { failed += 1; process.exitCode = 1; }
    console.info(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 400)}`);
};
const texts = [];
whatsapp.sendOtp = async (msg) => { texts.push(msg); return { delivered: true }; };
sms.sendOtp = async () => ({ delivered: false, reason: 'test' });

(async () => {
    if (!/localhost|127\.0\.0\.1/.test(process.env.DB_HOST)) throw new Error('Local database only.');
    if (ses.isConfigured()) throw new Error('Amazon SES must be off in this test.');
    const mail = await catcher();
    const server = http.createServer(app);
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    let ip = 0;
    const call = async (method, path, body, token) => {
        ip += 1; // a new address each time, so the request limits stay out of the way
        const r = await fetch(`${base}${path}`, {
            method, body: body && JSON.stringify(body),
            headers: {
                'content-type': 'application/json', 'x-client': 'flutter', 'x-forwarded-for': `10.79.${ip >> 8}.${ip & 255}`,
                ...(token ? { authorization: `Bearer ${token}` } : {}),
            },
        });
        const json = await r.json().catch(() => null);
        return { status: r.status, data: json?.data, message: json?.message };
    };
    const P = '/public/website-clients';
    const ask = (c, extra = ORG) => call('POST', `${P}/login/email/request`, { email: c.email, ...extra });
    const verify = (c, otp, extra = ORG) => call('POST', `${P}/login/email/verify`, { email: c.email, otp, ...extra });
    const sentTo = (c) => mail.mails.filter((x) => x.to.includes(c.email));
    const codeIn = (c) => /<strong>Code:<\/strong>\s*(\d{6})/.exec((sentTo(c).at(-1)?.raw || '').replace(/=\n/g, '').replace(/=3D/g, '='))?.[1];
    const other = (code) => String((Number(code) + 1) % 1000000).padStart(6, '0');
    const cooled = (c) => m.sequelize.query('UPDATE client_email_login_codes SET last_sent_at = last_sent_at - INTERVAL 2 MINUTE WHERE website_client_id = ?', { replacements: [c.id] });
    const enter = async (c, extra = ORG) => {
        await cooled(c);
        const asked = await ask(c, extra);
        const r = await verify(c, codeIn(c), extra);
        return { asked, ...r, token: r.data?.access_token };
    };
    const session = (c) => m.ClientSession.findOne({ where: { website_client_id: c.id }, order: [['id', 'DESC']] });

    const clients = [], events = [], bookings = [];
    const number = async () => {
        for (;;) {
            const n = `70004${String(Math.floor(Math.random() * 100000)).padStart(5, '0')}`;
            if (checkMobile('+91', n).ok && !await m.WebsiteClient.unscoped().count({ where: { mobile: n }, paranoid: false })
                && !await m.Event.count({ where: { contact_phone: { [Op.like]: `%${n.slice(-7)}` } } })) return n;
        }
    };
    const account = async (name, extra = {}) => {
        const c = await m.WebsiteClient.create({
            name: `QA ${name}`, email: `${TAG}-${name}@example.test`, dial_code: '+91', mobile: await number(),
            vendor_id: VENDOR, company_id: 1, source: 'website', is_active: 1, ...extra,
        });
        clients.push(c.id);
        return c;
    };
    const plan = await m.SubscriptionPlan.findOne({ where: { is_active: 1 } });
    const event = async (owner, name, extra = {}) => {
        const e = await m.Event.create({
            website_client_id: owner.id, company_id: 1, name: `${TAG} ${name}`, start_date: '2027-05-01', end_date: '2027-05-01',
            status: 'upcoming', privacy: 'private', subscription_plan_id: plan.id, ...extra,
        });
        events.push(e.id);
        return e;
    };
    const booking = async (c, extra = {}) => {
        const b = await m.EventBooking.create({
            website_client_id: c.id, company_id: 1, start_date: '2027-06-01', subscription_plan_id: plan.id, plan_name: plan.name, status: 'reserved', ...extra,
        });
        bookings.push(b.id);
        return b;
    };
    const listed = async (token, id) => JSON.stringify((await call('GET', '/client/events', null, token)).data || '').includes(`"id":${id},`);
    let configId = null;

    try {
        [configId] = await m.sequelize.query(
            `INSERT INTO email_configs (name, driver, host, port, encryption, from_name, from_email, is_default, is_active, created_at, updated_at)
             VALUES (?, 'smtp', '127.0.0.1', ?, 'none', 'EventInvit', 'qa@example.test', 1, 1, NOW(), NOW())`,
            { replacements: [TAG, mail.port], type: m.Sequelize.QueryTypes.INSERT },
        );

        /* ── Who gets in ── */
        const host = await account('host');
        const mine = await event(host, 'mine');
        const h = await enter(host);
        ok('a host signs in with an email code', h.asked.status === 200 && h.asked.data.resend_in === 60 && h.status === 200 && Boolean(h.token), h);
        ok('and has their event', await listed(h.token, mine.id) && (await call('GET', `/client/events/${mine.id}`, null, h.token)).status === 200);
        ok('the session is marked: no mobile proved', (await session(host)).mobile_unproved === true);

        const booked = await account('booked');
        const b = await booking(booked);
        const k = await enter(booked);
        ok('a booked date and no event yet: signs in', k.status === 200, k);
        ok('the booking is offered', (await call('GET', '/client/bookings?status=reserved', null, k.token)).data?.[0]?.id === b.id);
        ok('and its plan is the one for the form', (await call('GET', `/client/event-options?booking_id=${b.id}`, null, k.token)).data?.plan?.id === plan.id);
        ok('without a booking the form says to book first', /Book your event date first/.test((await call('GET', '/client/event-options', null, k.token)).data?.reason || ''));
        ok('somebody else\'s booking is refused', (await call('GET', `/client/event-options?booking_id=${b.id}`, null, h.token)).status === 400);
        const planned = await account('planned', { subscription_plan_id: plan.id });
        ok('an account with an active plan: signs in', (await enter(planned)).status === 200);

        /* ── Who does not ── */
        const refused = async (label, c, re = /not registered as an event organizer/) => {
            const r = await ask(c);
            ok(`${label}: refused before a code is made`, r.status === 403 && re.test(r.message) && !sentTo(c).length, r);
        };
        const guest = await account('guest');
        const joined = await m.EventParticipant.create({ event_id: mine.id, participant_client_id: guest.id, name: 'QA guest', mobile: guest.mobile, website_client_id: host.id });
        await refused('a participant only', guest);
        ok('...and still signs in to the participant app', (await enter(guest, {})).status === 200);
        await cooled(guest); await ask(guest, {});
        const swap = await verify(guest, codeIn(guest));
        ok('...a code asked for there does not open organizer mode', swap.status === 403, swap);
        await joined.destroy({ force: true });

        const contact = await account('contact');
        const contactMobile = `+91${contact.mobile}`;
        await contact.update({ mobile_proved: contactMobile, mobile_verified: 1 }, { hooks: false });
        const theirs = await event(host, 'contact', { contact_phone: contactMobile, organizer: 'QA contact', organizer_client_id: contact.id });
        access.forget();
        await refused('a contact person by number only', contact);
        const spent = await account('spent');
        await booking(spent, { status: 'cancelled' }); await booking(spent, { status: 'used' });
        await refused('only cancelled or used bookings', spent);
        const deleted = await account('deleted');
        await (await event(deleted, 'deleted')).destroy();
        await refused('only a deleted event', deleted);
        const off = await account('off', { is_active: 0 });
        await event(off, 'off');
        await refused('an inactive host', off, /not active/);
        const tfa = await account('tfa');
        await event(tfa, 'tfa');
        await m.ClientTwoFactor.create({ website_client_id: tfa.id, is_enabled: true, secret_enc: 'x', secret: 'x', confirmed_at: new Date() });
        await refused('a host with two-step verification', tfa, /two-step verification/);

        /* ── The code ── */
        await cooled(host); await ask(host);
        const code = codeIn(host);
        const soon = await ask(host);
        ok('another code within a minute is refused', soon.status === 400 && /Please wait/.test(soon.message), soon);
        const wrong = await verify(host, other(code));
        ok('a wrong code is refused, with the test switch on', wrong.status === 400 && /4 attempts left/.test(wrong.message), wrong);
        for (let i = 0; i < 4; i += 1) await verify(host, other(code));
        const locked = await verify(host, code);
        ok('five wrong tries: the right one is refused too', locked.status === 400 && /Too many/.test(locked.message), locked);
        await cooled(host); await ask(host);
        await m.sequelize.query('UPDATE client_email_login_codes SET expires_at = NOW() - INTERVAL 1 DAY WHERE website_client_id = ?', { replacements: [host.id] });
        const late = await verify(host, codeIn(host));
        ok('an expired code is refused', late.status === 400 && /expired/.test(late.message), late);
        await cooled(booked); await ask(booked);
        await m.EventBooking.update({ status: 'cancelled' }, { where: { id: b.id } });
        ok('no longer a host when the code is typed: refused', (await verify(booked, codeIn(booked))).status === 403);
        await m.EventBooking.update({ status: 'reserved' }, { where: { id: b.id } });

        /* ── A host who is ALSO the contact person of somebody else's event, number proved before ── */
        const own = await event(contact, 'own');
        const e = await enter(contact);
        ok('they sign in for their own event', e.status === 200 && await listed(e.token, own.id), e);
        ok('the answer says the number is not confirmed here', e.data.client.mobile_confirmed === false);
        const closed = async (token, label) => {
            const id = theirs.id;
            ok(`${label}: not on the list`, !(await listed(token, id)));
            for (const [method, path, body] of [
                ['GET', `/client/events/${id}/organizer-contact`], ['PUT', `/client/events/${id}`, { name: 'stolen' }],
                ['GET', `/client/events/${id}/rsvp-settings`], ['GET', `/client/events/${id}/attendance`],
                ['GET', `/client/participants?event_id=${id}`], ['GET', `/client/event-options?event_id=${id}`],
            ]) {
                const r = await call(method, path, body, token);
                ok(`${label}: ${method} ${path.replace(/\d+/, ':id')} gives nothing`, r.status !== 200 || (!JSON.stringify(r.data).includes(TAG) && !r.data?.plan && !r.data?.data?.length), r);
            }
        };
        await closed(e.token, 'email session');
        ok('the event is untouched', (await m.Event.findByPk(theirs.id)).name === `${TAG} contact`);
        // The host's own QR: both are "in" the event only through the number.
        const qr = (await call('GET', '/client/me/qr', null, h.token)).data;
        const token = qr?.token ?? qr?.qr_token;
        if (token) {
            const scan = await call('POST', '/client/qr/scan', { token }, e.token);
            ok('scanning the host shows nothing', scan.status === 403, scan);
        } else console.info('SKIP  scan (no QR token in the answer)', JSON.stringify(qr)?.slice(0, 200));
        const again = await call('POST', `${P}/token/refresh`, { refresh_token: e.data.refresh_token });
        ok('a refreshed session stays limited', again.status === 200 && (await session(contact)).mobile_unproved === true);
        await closed(again.data.access_token, 'refreshed');

        // The mobile login is as before.
        process.env.OTP_ACCEPT_ANY = 'false';
        await call('POST', `${P}/login/otp/request`, { mobile: contact.mobile, ...ORG });
        const byMobile = await call('POST', `${P}/login/otp/verify`, { mobile: contact.mobile, otp: texts.at(-1)?.code, ...ORG });
        access.forget();
        ok('by mobile code the same person has both events', byMobile.status === 200
            && await listed(byMobile.data.access_token, theirs.id) && await listed(byMobile.data.access_token, own.id), byMobile);
        ok('while the email session still has one', !(await listed(again.data.access_token, theirs.id)));
        const bookedMobile = await call('POST', `${P}/login/otp/request`, { mobile: booked.mobile, ...ORG });
        ok('a booked date is enough for the mobile login too', bookedMobile.status === 200, bookedMobile);
    } finally {
        if (configId) await m.sequelize.query('DELETE FROM email_configs WHERE id = ?', { replacements: [configId] });
        await m.EventParticipant.destroy({ where: { event_id: { [Op.in]: events } }, force: true });
        await m.EventBooking.destroy({ where: { id: { [Op.in]: bookings } }, force: true });
        await m.Event.unscoped().destroy({ where: { id: { [Op.in]: events } }, force: true });
        await m.sequelize.query('DELETE FROM client_two_factor WHERE website_client_id IN (?)', { replacements: [clients] });
        await m.ClientSession.destroy({ where: { website_client_id: { [Op.in]: clients } }, force: true });
        const mobiles = (await m.WebsiteClient.unscoped().findAll({ where: { id: { [Op.in]: clients } }, attributes: ['mobile'], raw: true })).map((c) => c.mobile);
        await m.ContactPersonLogin.destroy({ where: { mobile: { [Op.in]: mobiles } } });
        await m.WebsiteClient.unscoped().destroy({ where: { id: { [Op.in]: clients } }, force: true });
        await m.sequelize.query("DELETE FROM rate_limit_hits WHERE rl_key LIKE '%:10.79.%' OR rl_key LIKE 'email-code:%'");
        ok('cleanup', await m.WebsiteClient.unscoped().count({ where: { email: { [Op.like]: `${TAG}%` } }, paranoid: false }) === 0
            && await m.Event.count({ where: { name: { [Op.like]: `${TAG}%` } }, paranoid: false }) === 0);
        await new Promise((r) => { server.close(r); });
        await mail.close();
    }
})().catch((e) => { console.error('ERROR', e); process.exitCode = 1; }).finally(async () => {
    console.info(`\n${passed} passed, ${failed} failed`);
    await m.sequelize.close();
    process.exit();
});
