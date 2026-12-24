/**
 * Who may reach what (2026-12-24, security review S1, S2, S3, S7, S8, S9). Every attack of the
 * review is really performed over HTTP by throwaway accounts and must be refused, next to the
 * normal use that must keep working (owner, contact person, limited contact person, participant).
 *
 *   node tests/access-control.test.js
 *
 * Runs its own copy of the app on a free port, on the LOCAL database. Nothing leaves this PC:
 * Amazon SES is off, the code senders are replaced, and any connection to another computer is
 * blocked and counted. Every row and file it makes is deleted.
 */
require('dotenv').config();
for (const k of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'SES_ACCESS_KEY_ID', 'SES_SECRET_ACCESS_KEY', 'AWS_REGION', 'SES_REGION']) process.env[k] = '';
// The live testing switch: it must open neither organizer access nor a number change.
process.env.OTP_ACCEPT_ANY = 'true';
process.env.MSG91_OTP_ENABLED = 'false';
process.env.MSG91_SMS_OTP_ENABLED = 'false';

const net = require('net');
const LOCAL = new Set(['localhost', '127.0.0.1', '::1', undefined, '']);
const blocked = [];
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guarded(...args) {
    const o = Array.isArray(args[0]) ? args[0][0] : args[0];
    const host = typeof o === 'object' && o ? o.host : (typeof args[1] === 'string' ? args[1] : undefined);
    if (!LOCAL.has(host)) {
        blocked.push(host);
        process.nextTick(() => this.destroy(new Error('blocked by the test')));
        return this;
    }
    return connect.apply(this, args);
};

const http = require('http');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const app = require('../src/app');
const m = require('../src/models');
const ses = require('../src/services/sesMailer.service');
const whatsapp = require('../src/services/msg91Whatsapp.service');
const sms = require('../src/services/msg91Sms.service');
const media = require('../src/services/media.service');
const access = require('../src/middleware/eventOrganizerAccess');
const { MENU_OF, OPEN } = require('../src/config/contactMenuRoutes');
const { ensureMobileProof } = require('../src/database/ensureMobileProof');
const { UPLOADS_ROOT } = require('../src/utils/uploadPath');
const { checkMobile } = require('../src/utils/phone');

const VENDOR = Number(process.env.WEBSITE_CLIENT_DEFAULT_VENDOR_ID || 1);
const STAMP = `qa-access-${Date.now()}`;
let passed = 0; let failed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else { failed += 1; process.exitCode = 1; }
    console.info(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : (JSON.stringify(extra) || '').slice(0, 500)}`);
};
const section = (t) => console.info(`\n== ${t}`);

// The senders: keep what would have gone out.
const sent = [];
let delivers = true;
const keep = async (msg) => {
    if (!delivers) return { delivered: false, reason: 'test' };
    sent.push(msg);
    return { delivered: true };
};
whatsapp.sendOtp = keep;
sms.sendOtp = async () => ({ delivered: false, reason: 'test' });

(async () => {
    if (!/localhost|127\.0\.0\.1/.test(process.env.DB_HOST)) throw new Error('Local database only.');
    if (ses.isConfigured()) throw new Error('Amazon SES must be off in this test.');
    await ensureMobileProof();
    ok('the database step can run again and changes nothing', (await ensureMobileProof()) === false);

    const server = http.createServer(app);
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    let ip = 0;
    const call = async (method, url, body, token) => {
        ip += 1; // a new address each time, so the request limits stay out of the way
        const r = await fetch(`${base}${url}`, {
            method, body: body === undefined ? undefined : JSON.stringify(body),
            headers: {
                'content-type': 'application/json', 'x-client': 'flutter', 'x-forwarded-for': `10.88.${ip >> 8}.${ip & 255}`,
                ...(token ? { authorization: `Bearer ${token}` } : {}),
            },
        });
        const json = await r.json().catch(() => null);
        return { status: r.status, code: json?.code, message: json?.message, data: json?.data, json };
    };
    const as = (token) => ({
        get: (u) => call('GET', u, undefined, token),
        post: (u, b = {}) => call('POST', u, b, token),
        put: (u, b = {}) => call('PUT', u, b, token),
        del: (u) => call('DELETE', u, undefined, token),
    });

    const numbers = new Set();
    const number = async () => {
        for (;;) {
            const n = `70003${String(Math.floor(Math.random() * 100000)).padStart(5, '0')}`;
            // eslint-disable-next-line no-await-in-loop
            if (!numbers.has(n) && checkMobile('+91', n).ok && !await m.WebsiteClient.unscoped().count({ where: { mobile: n }, paranoid: false })
                // eslint-disable-next-line no-await-in-loop
                && !await m.Event.count({ where: { contact_phone: { [m.Sequelize.Op.like]: `%${n.slice(-7)}` } } })) { numbers.add(n); return n; }
        }
    };
    const clients = []; const events = []; const files = []; const folders = new Set();
    const account = async (name, extra = {}) => {
        const c = await m.WebsiteClient.create({
            name: `QA ${name}`, email: `${STAMP}-${name}@example.test`, dial_code: '+91', mobile: await number(),
            vendor_id: VENDOR, company_id: 1, source: 'website', is_active: 1, ...extra,
        });
        clients.push(c.id);
        return c;
    };
    const plan = await m.SubscriptionPlan.findOne({ order: [['id', 'DESC']] });
    const event = async (owner, name, extra = {}) => {
        const e = await m.Event.create({
            website_client_id: owner.id, company_id: 1, name: `${STAMP} ${name}`, start_date: '2027-05-01', end_date: '2027-05-02',
            status: 'upcoming', privacy: 'public', subscription_plan_id: plan?.id ?? null, contact_email: 'secret@example.test', ...extra,
        });
        events.push(e.id);
        return e;
    };
    const L = '/public/website-clients';
    const signIn = async (mobile, { otp, organizer = false } = {}) => {
        const as_ = organizer ? { login_as: 'organizer' } : {};
        const asked = await call('POST', `${L}/login/otp/request`, { mobile, ...as_ });
        const r = await call('POST', `${L}/login/otp/verify`, { mobile, otp: otp ?? sent.at(-1)?.code, ...as_ });
        return { asked, ...r, token: r.data?.access_token ?? r.data?.tokens?.access_token ?? r.data?.accessToken };
    };
    const wrong = (code) => String((Number(code) + 1) % 1000000).padStart(6, '0');
    const file = (relative, text = 'x') => {
        const full = path.join(UPLOADS_ROOT, relative);
        const top = relative.split('/').slice(0, 2).join('/');
        if (!fs.existsSync(path.join(UPLOADS_ROOT, top))) folders.add(top);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, text);
        files.push(full);
        return { url: `${(process.env.APP_URL || '').replace(/\/+$/, '')}/uploads/${relative}`, there: () => fs.existsSync(full) };
    };
    const cooled = (id) => m.sequelize.query('UPDATE client_mobile_codes SET last_sent_at = last_sent_at - INTERVAL 2 MINUTE WHERE website_client_id = ?', { replacements: [id] });
    const mobileOf = async (id) => { const c = await m.WebsiteClient.findByPk(id); return `${c.dial_code}${c.mobile}`; };
    const sees = async (token, id) => {
        const [one, list] = [await as(token).get(`/client/events/${id}/organizer-contact`), await as(token).get('/client/events')];
        return { one: one.status, list: (list.json?.data || []).some?.((e) => e.id === id) || JSON.stringify(list.json?.data || '').includes(`"id":${id},`) };
    };

    try {
        const owner = await account('owner');
        const attacker = await account('attacker');
        const helper = await account('helper');
        const contactNumber = `+91 ${helper.mobile.slice(0, 5)} ${helper.mobile.slice(5)}`;
        const A = await event(owner, 'A', { contact_phone: contactNumber, organizer: 'QA Helper' });
        const B = await event(owner, 'B', { contact_phone: null });
        const own = await event(attacker, 'attacker');

        section('S1: signing in with the real code (normal use)');
        const o = await signIn(owner.mobile);
        ok('the owner signs in', Boolean(o.token), o);
        ok('the code went to the account\'s number', sent.at(-1).dialCode === '+91' && sent.at(-1).mobile === owner.mobile);
        const O = as(o.token);
        ok('the owner opens the event', (await O.get(`/client/events/${A.id}`)).status === 200);
        const h = await signIn(helper.mobile);
        const H = as(h.token);
        ok('the contact person gets in after the real code', (await H.get(`/client/events/${A.id}/organizer-contact`)).status === 200);
        ok('and has the event on the list', (await sees(h.token, A.id)).list);
        const hMe = (await H.get('/client/me')).data?.client;
        ok('their number is confirmed', hMe?.mobile_confirmed === true && hMe?.mobile_confirm_needed === false, hMe);
        ok('they do not reach the owner\'s other event', (await sees(h.token, B.id)).one !== 200 && !(await sees(h.token, B.id)).list);
        const x = await signIn(attacker.mobile);
        const X = as(x.token);
        ok('the attacker signs in to their own account', (await X.get(`/client/events/${own.id}`)).status === 200);
        ok('and has no way into the event', (await sees(x.token, A.id)).one !== 200 && !(await sees(x.token, A.id)).list);

        section('S1: typing somebody else\'s number');
        await m.Event.update({ contact_phone: null }, { where: { id: A.id } });
        const target = await number();
        await m.Event.update({ contact_phone: `+91 ${target}` }, { where: { id: A.id } });
        access.forget();
        let r = await X.put('/client/me', { name: 'Changed', dial_code: '+91', mobile: target });
        ok('the profile refuses another number', r.status === 400 && r.code === 'mobile_needs_code' && Boolean(r.message), r);
        ok('nothing was saved', (await mobileOf(attacker.id)) === `+91${attacker.mobile}` && (await m.WebsiteClient.findByPk(attacker.id)).name === 'QA attacker');
        ok('an empty number is refused too', (await X.put('/client/me', { mobile: '' })).code === 'mobile_needs_code');
        ok('another country code alone is refused too', (await X.put('/client/me', { dial_code: '+971' })).code === 'mobile_needs_code');
        r = await X.put('/client/me', { name: 'QA attacker', dial_code: '+91', mobile: `+91 ${attacker.mobile.slice(0, 5)} ${attacker.mobile.slice(5)}` });
        ok('an old app sending the same number still saves', r.status === 200 && r.data?.client?.name === 'QA attacker', r);
        ok('a save without a number works', (await X.put('/client/me', { city: 'Chennai' })).status === 200);

        section('S1: an account that typed the number BEFORE this change');
        await m.WebsiteClient.update({ mobile: target, mobile_verified: 1 }, { where: { id: attacker.id }, hooks: false });
        access.forget();
        ok('its session does not open the event', (await sees(x.token, A.id)).one !== 200 && !(await sees(x.token, A.id)).list);
        for (const [method, url, body] of [['get', `/client/events/${A.id}/agenda`], ['put', `/client/events/${A.id}`, { name: 'stolen' }],
            ['get', `/client/participants?event_id=${A.id}`], ['get', `/client/events/${A.id}/rsvp-settings`]]) {
            r = await X[method](url, body);
            ok(`${method.toUpperCase()} ${url.replace(/\d+/g, ':id')} gives nothing`, r.status !== 200 || !JSON.stringify(r.json).includes(STAMP), r);
        }
        ok('the event is untouched', (await m.Event.findByPk(A.id)).name === `${STAMP} A`);
        let me = (await X.get('/client/me')).data.client;
        ok('the account is told to confirm its number', me.mobile_confirmed === false && me.mobile_confirm_needed === true, me);
        const any = await signIn(target, { otp: '000000' });
        ok('made-up digits sign in while the test switch is on', Boolean(any.token), any);
        ok('but do not open the event', (await sees(any.token, A.id)).one !== 200 && !(await sees(any.token, A.id)).list);
        ok('and prove nothing', (await m.WebsiteClient.findByPk(attacker.id)).mobile_proved === `+91${attacker.mobile}`);
        // The password reset code comes by EMAIL and lies in the same column.
        await m.WebsiteClient.update({ otp_hash: await bcrypt.hash('123456', 4), otp_expires_at: new Date(Date.now() + 60000), otp_attempts: 0 }, { where: { id: attacker.id }, hooks: false });
        const mailed = await call('POST', `${L}/login/otp/verify`, { mobile: target, otp: '123456' });
        const mailedToken = mailed.data?.access_token ?? mailed.data?.tokens?.access_token ?? mailed.data?.accessToken;
        ok('a code that came by email proves no mobile', Boolean(mailedToken) && (await sees(mailedToken, A.id)).one !== 200, mailed);

        section('S1: confirming a number by code');
        delivers = false;
        r = await X.post('/client/me/mobile/request', { dial_code: '+91', mobile: target });
        ok('not delivered: said so, nothing changed', r.status === 503 && r.code === 'mobile_code_not_sent' && !/\d{6}/.test(r.message), r);
        ok('and no code is left to guess', (await m.ClientMobileCode.findByPk(attacker.id)).code_hash === null);
        ok('verify then answers "request a code first"', (await X.post('/client/me/mobile/verify', { otp: '000000' })).code === 'mobile_code_missing');
        delivers = true;
        r = await X.post('/client/me/mobile/request', { dial_code: '+91', mobile: target });
        ok('the code goes to that number', r.status === 200 && sent.at(-1).mobile === target && r.data.delivered === true, r);
        ok('the answer shows neither code nor full number', !JSON.stringify(r.json).includes(sent.at(-1).code) && !JSON.stringify(r.json).includes(target) && r.data.sent_to.endsWith(target.slice(-4)), r.data);
        ok('a second code at once is refused', await X.post('/client/me/mobile/request', { mobile: target }).then((q) => q.code === 'mobile_wait' && q.json.retry_after > 0));
        ok('not six digits', (await X.post('/client/me/mobile/verify', { otp: '12' })).code === 'mobile_code_invalid');
        const real = sent.at(-1).code;
        for (let i = 1; i <= 5; i += 1) {
            // eslint-disable-next-line no-await-in-loop
            r = await X.post('/client/me/mobile/verify', { otp: wrong(real) });
            ok(`made-up digits are refused although the test switch is on (${i})`, i < 5 ? r.code === 'mobile_code_wrong' && r.json.attempts_left === 5 - i : r.code === 'mobile_code_locked', r);
        }
        ok('after five wrong tries the right code is dead too', (await X.post('/client/me/mobile/verify', { otp: real })).code === 'mobile_code_locked');
        ok('still outside', (await sees(x.token, A.id)).one !== 200);

        section('S1: a real contact person confirms once');
        // From here the "attacker" account stands for a real contact person holding that phone.
        await cooled(attacker.id);
        await X.post('/client/me/mobile/request', { mobile: target });
        await m.sequelize.query('UPDATE client_mobile_codes SET expires_at = NOW() - INTERVAL 1 MINUTE WHERE website_client_id = ?', { replacements: [attacker.id] });
        ok('an old code is refused', (await X.post('/client/me/mobile/verify', { otp: sent.at(-1).code })).code === 'mobile_code_expired');
        await cooled(attacker.id);
        await X.post('/client/me/mobile/request', { mobile: target });
        const good = sent.at(-1).code;
        r = await X.post('/client/me/mobile/verify', { otp: good });
        ok('the right code confirms it', r.status === 200 && r.data.client.mobile_confirmed === true && r.data.client.mobile_confirm_needed === false, r);
        ok('the events open at once', (await sees(x.token, A.id)).one === 200 && (await sees(x.token, A.id)).list);
        ok('a code works once', (await X.post('/client/me/mobile/verify', { otp: good })).code === 'mobile_code_missing');
        ok('confirming again is not needed', (await X.post('/client/me/mobile/request', { mobile: target })).code === 'mobile_unchanged');
        ok('sessions opened earlier with made-up digits stay outside', (await sees(any.token, A.id)).one !== 200 && (await sees(mailedToken, A.id)).one !== 200);

        section('S1: moving to a new number');
        ok('a number of another account is refused', (await X.post('/client/me/mobile/request', { mobile: helper.mobile })).code === 'mobile_taken');
        ok('a wrong number is refused', (await X.post('/client/me/mobile/request', { mobile: '123' })).code === 'mobile_invalid');
        const moved = await number();
        await cooled(attacker.id);
        await X.post('/client/me/mobile/request', { dial_code: '+91', mobile: moved });
        ok('asking changes nothing yet', (await mobileOf(attacker.id)) === `+91${target}`);
        r = await X.post('/client/me/mobile/verify', { code: sent.at(-1).code });
        ok('the code saves the new number', r.status === 200 && (await mobileOf(attacker.id)) === `+91${moved}`, r);
        ok('the old number\'s event closes', (await sees(x.token, A.id)).one !== 200);
        // Whatever else writes the number (admin, import) loses the proof.
        await m.WebsiteClient.update({ mobile: target }, { where: { id: attacker.id }, hooks: false });
        access.forget();
        ok('a number written by an admin does not count as proved', (await sees(x.token, A.id)).one !== 200);
        await m.WebsiteClient.update({ mobile: attacker.mobile }, { where: { id: attacker.id }, hooks: false });

        section('S1: the whole number counts, not its last digits');
        await m.Event.update({ contact_phone: `+1 ${helper.mobile}` }, { where: { id: A.id } });
        access.forget();
        ok('+1 … does not open for +91 … with the same digits', (await sees(h.token, A.id)).one !== 200);
        await m.Event.update({ contact_phone: `0${helper.mobile}` }, { where: { id: A.id } });
        access.forget();
        ok('a contact number typed without a country is the owner\'s country', (await sees(h.token, A.id)).one === 200);
        const before = sent.length;
        await call('POST', `${L}/login/otp/request`, { mobile: `+1${helper.mobile}` });
        ok('a login typed as +1 … sends to nobody else\'s phone', sent.slice(before).every((s) => s.dialCode === '+91' && s.mobile === helper.mobile), sent.slice(before).length);

        section('S1: contact person without an account');
        const guestContact = await number();
        await m.Event.update({ contact_phone: `+91 ${guestContact}` }, { where: { id: B.id } });
        access.forget();
        const fake = await signIn(guestContact, { otp: '000000', organizer: true });
        ok('made-up digits do not sign in', !fake.token && fake.status >= 400, fake);
        await m.ContactPersonLogin.update({ otp_expires_at: null, otp_hash: null }, { where: { mobile: guestContact } });
        const cp = await signIn(guestContact, { organizer: true });
        ok('the real code does', Boolean(cp.token), cp);
        const C = as(cp.token);
        ok('they manage their event', (await C.get(`/client/events/${B.id}/agenda`)).status === 200);
        ok('and no other', (await C.get(`/client/events/${A.id}/agenda`)).status !== 200);
        ok('their number is not theirs to change', (await C.post('/client/me/mobile/request', { mobile: target })).code === 'mobile_not_yours');
        const claims = jwt.decode(cp.token);
        delete claims.full; delete claims.exp; delete claims.iat;
        const oldToken = jwt.sign(claims, process.env.ACCESS_TOKEN_SECRET, { expiresIn: '10m' });
        const oldAnswer = await as(oldToken).get(`/client/events/${B.id}/agenda`);
        ok('a sign-in from before this change asks for a new one', oldAnswer.status === 401 && /sign in again/i.test(oldAnswer.message || ''), oldAnswer);

        section('S1: joining an event by QR code');
        const joinQr = require('../src/utils/eventQr').issueToken({ id: own.id });
        const joiner = await number();
        await m.Event.update({ contact_phone: `+91 ${joiner}` }, { where: { id: B.id } });
        access.forget();
        const join = async (otp) => {
            await call('POST', '/public/events/join/otp/request', { token: joinQr, mobile: joiner, dial_code: '+91', name: `${STAMP} joiner` });
            const q = await call('POST', '/public/events/join/otp/verify', { mobile: joiner, otp: otp ?? sent.at(-1).code });
            return q.data?.access_token ?? q.data?.tokens?.access_token ?? q.data?.accessToken;
        };
        const looseJoin = await join('000000');
        const joined = await m.WebsiteClient.findOne({ where: { mobile: joiner } });
        clients.push(joined.id);
        ok('joining with made-up digits opens no contact event', Boolean(looseJoin) && (await sees(looseJoin, B.id)).one !== 200 && !joined.mobile_proved, joined?.mobile_proved);
        const realJoin = await join();
        ok('joining with the real code does', (await sees(realJoin, B.id)).one === 200);
        ok('and the first session stays outside', (await sees(looseJoin, B.id)).one !== 200);

        section('S9: reading a QR code');
        await m.Event.update({ contact_phone: contactNumber }, { where: { id: A.id } });
        access.forget();
        const qr = require('../src/utils/eventQr').issueToken({ id: A.id });
        r = await X.post('/client/events/qr/decode', { token: qr });
        const text = JSON.stringify(r.json);
        ok('a stranger reads the invitation', r.status === 200 && r.data.event?.name === `${STAMP} A` && r.data.payload?.event_id === A.id, r);
        ok('without the contact number and email', !text.includes(helper.mobile.slice(5)) && !text.includes('secret@example.test') && !text.includes('contact_phone'), r.data);
        ok('without owner, plan, tenant or code', !/website_client_id|subscription_plan|vendor_id|company_id|qr_token/.test(text), r.data);

        section('S7: the menus the owner allows');
        const menu = (slug) => m.EventMenu.findOne({ where: { slug, is_active: 1 } });
        const [galleryMenu, downloadsMenu] = [await menu('gallery'), await menu('downloads')];
        const up = (event_, name, folder = 'event-downloads') => file(`${folder}/${event_.id}/${STAMP}-${name}`);
        const doc = up(A, 'a.pdf');
        const download = async (who, eventId, url, extra = {}) => who.post(`/client/events/${eventId}/downloads`, {
            title: 'File', category_key: 'other', file_url: url, file_name: 'a.pdf', file_size: 1, ...extra,
        });
        r = await download(O, A.id, doc.url);
        ok('the owner adds a download', r.status < 300, r);
        const row = await m.EventDownload.findOne({ where: { event_id: A.id } });
        ok('no limit set: the contact person sees downloads', (await H.get(`/client/events/${A.id}/downloads`)).status === 200);
        await m.Event.update({ contact_menu_ids: [galleryMenu.id] }, { where: { id: A.id } });
        ok('allowed menu opens', (await H.get(`/client/events/${A.id}/gallery`)).status === 200);
        ok('Default menus stay open', (await H.get(`/client/events/${A.id}/agenda`)).status === 200 && (await H.get(`/client/participants?event_id=${A.id}`)).status === 200);
        ok('the event itself stays open', (await H.get(`/client/events/${A.id}`)).status === 200);
        for (const [method, url, body] of [
            ['get', `/client/events/${A.id}/downloads`], ['get', `/client/events/${A.id}/DownLoads`], ['get', `/client/downloads/${row.id}`],
            ['put', `/client/downloads/${row.id}`, { title: 'x' }], ['del', `/client/downloads/${row.id}`], ['get', `/client/events/${A.id}/download-logs`],
            ['get', `/client/events/${A.id}/live-streams`], ['get', `/client/events/${A.id}/live-stream-types`], ['get', `/client/events/${A.id}/social-links`],
            ['get', `/client/events/${A.id}/nearby-settings`], ['get', `/client/events/${A.id}/nearby-places`], ['get', `/client/events/${A.id}/wishes`],
            ['put', `/client/events/${A.id}/wish-settings`, {}], ['get', `/client/events/${A.id}/contact-chats`],
        ]) {
            r = await H[method](url, body);
            ok(`${method.toUpperCase()} ${url.replace(/\d+/g, ':id')} is refused`, r.status === 403 && r.code === 'menu_not_allowed', r);
        }
        ok('the download is still there', (await m.EventDownload.findByPk(row.id))?.title === 'File');
        ok('they cannot widen their own list', (await H.put(`/client/events/${A.id}/contact-menus`, { menu_ids: [downloadsMenu.id] })).status === 403
            && (await H.put(`/client/events/${A.id}`, { contact_menu_ids: null })) && (await m.Event.findByPk(A.id)).contact_menu_ids.length === 1);
        ok('they cannot delete the event', (await H.del(`/client/events/${A.id}`)).status === 403 && (await H.del(`/client/EVENTS/${A.id}`)).status >= 400 && Boolean(await m.Event.findByPk(A.id)));
        ok('the owner is not limited', (await O.get(`/client/events/${A.id}/downloads`)).status === 200);
        await m.EventParticipant.create({ event_id: A.id, website_client_id: owner.id, participant_client_id: helper.id, name: 'QA helper', mobile: helper.mobile, company_id: 1 });
        r = await H.get(`/client/events/${A.id}/downloads`);
        ok('a limited contact person who is also a guest sees what guests see', r.status === 200 && r.data.can_edit === false, r);
        r = await H.del(`/client/downloads/${row.id}`);
        ok('but changes nothing there', r.status >= 400 && Boolean(await m.EventDownload.findByPk(row.id)), r);

        section('S7: every route of an event has its menu');
        const router = require('../src/routes/clientPortal.routes');
        const unknown = new Set();
        for (const layer of router.stack) {
            const p = layer.route?.path;
            const piece = typeof p === 'string' && /^\/events\/:id(?:\/([^/]+))?/.exec(p);
            if (piece && !((piece[1] || '') in MENU_OF) && !OPEN.has(piece[1] || '')) unknown.add(p);
        }
        ok('none is missing in config/contactMenuRoutes.js', unknown.size === 0, [...unknown]);

        section('S8: one request, one event');
        await m.Event.update({ contact_menu_ids: null }, { where: { id: A.id } });
        const guestOf = async (e, name) => m.EventParticipant.create({ event_id: e.id, website_client_id: owner.id, name: `${STAMP} ${name}`, mobile: await number(), company_id: 1 });
        const inA = await guestOf(A, 'inA'); const inB = await guestOf(B, 'inB');
        const newGuest = { first_name: 'smuggled', last_name: STAMP, dial_code: '+91', mobile: await number() };
        r = await H.post(`/client/participants?event_id=${A.id}`, { ...newGuest, event_id: B.id });
        ok('allowed event in the address, another in the form: refused', r.status === 403 && r.code === 'event_not_allowed', r);
        ok('nobody was added there', await m.EventParticipant.count({ where: { event_id: B.id } }) === 1);
        r = await H.put(`/client/participants/${inA.id}`, { event_id: B.id });
        ok('a guest cannot be moved into another event', r.status === 403 && (await m.EventParticipant.findByPk(inA.id)).event_id === A.id, r);
        ok('nor with the other spelling', (await H.put(`/client/participants/${inA.id}`, { eventId: B.id })).status === 403);
        ok('a guest of the other event is out of reach', (await H.get(`/client/participants/${inB.id}`)).status !== 200 && (await H.put(`/client/rsvps/${inB.id}`, { response_type: 'yes' })).status !== 200);
        r = await H.get(`/client/participants?event_id=${B.id}`);
        ok('the other event\'s guests are not listed', !JSON.stringify(r.json).includes('inB'), r);
        r = await H.get(`/client/participants?event_id=${A.id}&event_id=${B.id}`);
        ok('nor with two ids in the address', !JSON.stringify(r.json).includes('inB'), r);
        r = await H.get(`/client/participants?event_id=${A.id}`);
        ok('their own event\'s guests are listed', r.status === 200 && JSON.stringify(r.json).includes('inA'), r);
        r = await H.post('/client/participants', { ...newGuest, event_id: A.id });
        ok('and they can add one', r.status < 300 && await m.EventParticipant.count({ where: { event_id: A.id, mobile: newGuest.mobile } }) === 1, r);
        r = await O.put(`/client/participants/${inA.id}`, { event_id: B.id });
        ok('the owner still may move a guest', r.status === 200 && (await m.EventParticipant.findByPk(inA.id)).event_id === B.id, r);

        section('S2: files of another event');
        const V = up(A, 'victim.jpg', 'event-gallery');
        const make = {
            'folder cover': [(url) => X.post(`/client/events/${own.id}/gallery/categories`, { name: `c${ip}`, cover_image: url }), 'event-gallery'],
            download: [(url) => download(X, own.id, url), 'event-downloads'],
            'link icon': [(url) => X.post(`/client/events/${own.id}/social-links`, { platform_name: 'Mine', title: 'Mine', url: 'https://example.com', icon_url: url }), 'event-social-links'],
            'agenda image': [(url) => X.post(`/client/events/${own.id}/agenda`, { title: 'T', agenda_date: '2027-05-01', start_time: '10:00', end_time: '11:00', images: [url] }), 'event-agenda'],
            'family photo': [(url) => X.post(`/client/events/${own.id}/family-members`, { name: 'F', side: 'groom', relationship: 'Father', photo: url }), null],
        };
        const type = await X.post(`/client/events/${own.id}/live-stream-types`, { name: 'Main' });
        const typeId = type.data?.type?.id ?? type.data?.types?.[0]?.id;
        make['stream cover'] = [(url) => X.post(`/client/events/${own.id}/live-streams`, {
            title: 'S', type_id: typeId, platform: 'youtube', stream_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', stream_date: '2027-05-01', stream_time: '10:00', end_time: '11:00', cover_image: url,
        }), 'event-live-streams'];
        for (const [what, [send, folder]] of Object.entries(make)) {
            for (const [label, url] of [
                ['another event\'s file', V.url], ['a climbing path', V.url.replace(`event-gallery/${A.id}`, `event-gallery/${own.id}/../${A.id}`)],
                ['an encoded climbing path', V.url.replace(`event-gallery/${A.id}`, `event-gallery/${own.id}/%2e%2e/${A.id}`)], ['another website', 'https://example.com/a.jpg'],
            ]) {
                // eslint-disable-next-line no-await-in-loop
                r = await send(url);
                ok(`${what}: ${label} is refused`, r.status === 400, r);
            }
            const mine = folder ? up(own, `${what.replace(/ /g, '-')}.png`, folder) : file(`guests/${attacker.id}/${STAMP}.png`);
            // eslint-disable-next-line no-await-in-loop
            r = await send(mine.url);
            ok(`${what}: their own upload is accepted`, r.status < 300, r);
        }
        ok('the other event\'s file was never touched', V.there());

        section('S2: deleting');
        // A row that got the address before this change.
        const bad = await m.EventGalleryCategory.create({ event_id: own.id, website_client_id: attacker.id, name: 'old bad row', cover_image: V.url, sort_order: 9, company_id: 1 });
        const badDownload = await m.EventDownload.create({ event_id: own.id, website_client_id: attacker.id, title: 'bad', category_key: 'other', file_url: doc.url, file_name: 'a.pdf', file_type: 'PDF', file_size: 1, company_id: 1 });
        ok('an old row still shows and saves', (await X.put(`/client/gallery/categories/${bad.id}`, { description: 'd', cover_image: V.url })).status === 200);
        ok('replacing its cover leaves the other event\'s file', (await X.put(`/client/gallery/categories/${bad.id}`, { cover_image: null })).status === 200 && V.there());
        ok('deleting it too', (await X.del(`/client/downloads/${badDownload.id}`)).status === 200 && doc.there());
        const [f1, f2] = [up(own, 'one.pdf'), up(own, 'two.pdf')];
        const d1 = (await download(X, own.id, f1.url)).data; const d2 = (await download(X, own.id, f1.url)).data;
        const idOf = (d) => d?.download?.id ?? d?.id;
        await X.del(`/client/downloads/${idOf(d1)}`);
        ok('a file another row uses stays', f1.there());
        await X.put(`/client/downloads/${idOf(d2)}`, { file_url: f2.url, file_name: 'b.pdf', file_size: 1 });
        ok('a replaced file nobody uses is deleted', !f1.there() && f2.there());
        await X.del(`/client/downloads/${idOf(d2)}`);
        ok('and so is a removed one', !f2.there());
        const last = up(own, 'purge.pdf'); await download(X, own.id, last.url);
        await m.EventDownload.create({ event_id: own.id, website_client_id: attacker.id, title: 'bad', category_key: 'other', file_url: doc.url, file_name: 'a.pdf', file_type: 'PDF', file_size: 1, company_id: 1 });
        r = await X.del(`/client/events/${own.id}`);
        ok('deleting a whole event removes its files only', r.status === 200 && !last.there() && doc.there() && V.there(), r);

        section('S3: paths outside the uploads folder');
        const canary = path.join(__dirname, `${STAMP}.txt`);
        fs.writeFileSync(canary, 'x'); files.push(canary);
        for (const p of [`../tests/${STAMP}.txt`, `event-agenda/../../tests/${STAMP}.txt`, `http://a/uploads/../../../../tests/${STAMP}.txt`, `..\\tests\\${STAMP}.txt`, '', '.', '..']) {
            // eslint-disable-next-line no-await-in-loop
            const error = await media.deleteFile(p).then(() => null, (e) => e);
            const harmless = process.platform !== 'win32' && p.includes('\\');
            ok(`delete "${p.replace(STAMP, '…')}" is refused`, harmless || error?.statusCode === 400, error?.message);
        }
        ok('copy, move and rename too', (await Promise.all([media.copyFile(`../tests/${STAMP}.txt`, '', 'a.txt'), media.moveFile(`../tests/${STAMP}.txt`, ''),
            media.renameFile(`../tests/${STAMP}.txt`, 'a.txt'), media.copyFile('a.txt', '../tests', 'b.txt')].map((q) => q.then(() => null, (e) => e.statusCode)))).every((s) => s === 400));
        ok('by address too', (await media.deleteByUrl(`/uploads/%2e%2e/tests/${STAMP}.txt`)) === false);
        ok('the file outside is still there', fs.existsSync(canary));
        folders.add(STAMP);
        const inside = file(`${STAMP}/a.txt`);
        ok('a file inside is deleted as before', await media.deleteFile(`${STAMP}/a.txt`) === true && !inside.there());

        ok('nothing left this computer', blocked.length === 0, blocked);
    } finally {
        const { Op } = m.Sequelize;
        const byEvent = { where: { event_id: { [Op.in]: events } }, force: true };
        for (const model of ['EventDownload', 'EventSocialLink', 'EventLiveStream', 'EventLiveStreamType', 'EventAgendaItem', 'EventFamilyMember',
            'EventGalleryItem', 'EventGalleryCategory', 'EventNotification', 'EventParticipant']) {
            // eslint-disable-next-line no-await-in-loop
            await m[model].destroy(byEvent);
        }
        await m.Guest.destroy({ where: { website_client_id: { [Op.in]: clients } }, force: true });
        await m.Event.unscoped().destroy({ where: { id: { [Op.in]: events } }, force: true });
        await m.ClientMobileCode.destroy({ where: { website_client_id: { [Op.in]: clients } } });
        await m.ClientSession.destroy({ where: { website_client_id: { [Op.in]: clients } } });
        await m.ContactPersonLogin.destroy({ where: { mobile: { [Op.in]: [...numbers] } } });
        await m.WebsiteClient.unscoped().destroy({ where: { id: { [Op.in]: clients } }, force: true });
        for (const f of files) fs.rmSync(f, { force: true });
        for (const f of folders) fs.rmSync(path.join(UPLOADS_ROOT, f), { recursive: true, force: true });
        const left = await m.WebsiteClient.unscoped().count({ where: { email: { [Op.like]: `${STAMP}%` } }, paranoid: false })
            + await m.Event.count({ where: { name: { [Op.like]: `${STAMP}%` } }, paranoid: false });
        ok('every test row is gone', left === 0, left);
        server.close();
    }
    console.info(`\n${passed} passed, ${failed} failed`);
    process.exit(process.exitCode || 0);
})().catch((e) => { console.error('ERROR', e); process.exit(1); });
