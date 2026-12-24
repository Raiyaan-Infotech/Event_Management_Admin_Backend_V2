/**
 * Google / Facebook sign-in to an old account (2026-12-24): an account whose email nobody proved
 * keeps no way in for whoever made it, and every web sign-in asks for the two-step code when the
 * account has it on. In-process, local database, nothing is sent; the provider's answer is made up
 * here. Deletes every row it makes.
 *
 *   node tests/signin-takeover-2fa.test.js
 */
const { proveOff, blocked } = require('./helpers/offline');
process.env.NODE_ENV = 'development';
process.env.OTP_ACCEPT_ANY = 'false';
const http = require('http');
const otp = require('otplib');
const app = require('../src/app');
const m = require('../src/models');
const wa = require('../src/services/msg91Whatsapp.service');
const oauth = require('../src/services/websiteClientOAuth.service');
const twoFactor = require('../src/services/clientTwoFactor.service');
const eventQr = require('../src/utils/eventQr');

const { Op } = m.Sequelize;
const TAG = `qa-2fa-${Date.now()}`;
const PASSWORD = 'Old-owner-1!';
let passed = 0, failed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else { failed += 1; process.exitCode = 1; }
    console.info(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 500)}`);
};
const sql = async (q, r) => (await m.sequelize.query(q, { replacements: r }))[0];

(async () => {
    proveOff();
    await require('../src/database/ensureMobileProof').ensureMobileProof();
    const sent = [];
    wa.sendOtp = async (x) => { sent.push(x); return { delivered: true }; };

    const server = http.createServer(app);
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    let ip = 0;
    const call = async (path, body, cookies = []) => {
        ip += 1;
        const r = await fetch(`${base}${path}`, {
            method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), redirect: 'manual',
            headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.80.${ip >> 8}.${ip & 255}`, cookie: cookies.map((c) => c.split(';')[0]).join('; ') },
        });
        const json = await r.json().catch(() => null);
        const set = r.headers.getSetCookie().filter((c) => !/=;/.test(c));
        return { status: r.status, data: json?.data, message: json?.message, cookies: set, session: set.some((c) => c.startsWith('website_client_access_token=')), location: r.headers.get('location') };
    };
    const W = '/public/website-clients';
    let n = Math.floor(Math.random() * 9e6) * 10;
    const phone = () => { n += 1; return `61${String(n).padStart(8, '0')}`; };
    let i = 0;
    const account = async (extra = {}) => {
        i += 1;
        return m.WebsiteClient.create({
            name: 'QA Two', email: `${TAG}-${i}@example.test`, dial_code: '+91', mobile: phone(), mobile_verified: 1, password: PASSWORD,
            vendor_id: 1, company_id: 1, source: 'website', email_verified: 0, is_active: 1, ...extra,
        });
    };
    const row = (c) => m.WebsiteClient.unscoped().findByPk(c.id);
    const login = (c, cookies) => call(`${W}/login`, { email: c.email, password: PASSWORD }, cookies);
    let provider;
    oauth.exchangeCodeForProfile = async () => provider;
    const site = 'http://localhost:3010/login';
    /** The provider sends the browser back; `email` is what it says it checked. */
    const google = async (email, { cookies, name = 'google', verified = true } = {}) => {
        provider = { provider_id: `${TAG}-${email}`, email, email_verified: verified, name: 'Real Owner', avatar_url: null };
        const r = await call(`${W}/oauth/${name}/callback?code=x&state=${encodeURIComponent(oauth.signState({ p: name, r: site, v: 1, c: null }))}`, null, cookies);
        const url = new URL(r.location || site);
        return { ...r, q: Object.fromEntries(url.searchParams), hash: Object.fromEntries(new URLSearchParams(url.hash.slice(1))) };
    };
    const enable = async (c) => {
        const setup = await twoFactor.beginSetup(c);
        const { codes } = await twoFactor.confirmSetup(c, otp.generateSync({ secret: setup.secret }));
        return { codes, next: () => otp.generateSync({ secret: setup.secret, epoch: Math.floor(Date.now() / 1000) + 30 }) };
    };
    const second = (challenge_token, code, extra = {}) => call(`${W}/login/2fa/verify`, { challenge_token, code, ...extra });
    let event;

    try {
        /* ── S4 ── */
        const bad = await account();
        event = await m.Event.create({ website_client_id: bad.id, company_id: 1, name: TAG, status: 'upcoming', privacy: 'public', start_date: '2027-02-01', end_date: '2027-02-02' });
        const guest = await m.Guest.create({ website_client_id: bad.id, event_id: event.id, name: 'Kept Guest' });
        const attacker = await login(bad);
        await twoFactor.beginSetup(bad);
        await m.ClientDeviceToken.create({ website_client_id: bad.id, token: `${TAG}-phone`, platform: 'android', is_active: true });
        await m.ClientMobileCode.create({ website_client_id: bad.id, dial_code: '+91', mobile: '6100000000', code_hash: 'x' });
        ok('before: whoever made the account is signed in', attacker.session && (await call('/client/me', null, attacker.cookies)).status === 200, attacker);

        const update = m.ClientDeviceToken.update;
        m.ClientDeviceToken.update = async () => { throw new Error('stop in the middle'); };
        const broken = await google(bad.email);
        m.ClientDeviceToken.update = update;
        const half = await row(bad);
        ok('a failure in the middle changes nothing at all', !broken.session && half.password && half.mobile === bad.mobile && half.email_verified === 0
            && (await call('/client/me', null, attacker.cookies)).status === 200, broken);

        const owner = await google(bad.email);
        const now = await row(bad);
        ok('the owner of the address signs in with Google, to the same account', owner.session && owner.q.auth === 'success' && owner.q.needs_mobile === '1' && now.provider_id, owner);
        ok('...old password, mobile, codes and proof are gone, the email is proved', !now.password && !now.mobile && !now.mobile_proved && !now.otp_hash && now.mobile_verified === 0 && now.email_verified === 1);
        ok('...every earlier session is ended', (await call('/client/me', null, attacker.cookies)).status === 401);
        ok('...also by its refresh token', !(await call(`${W}/refresh-token`, {}, attacker.cookies)).session);
        ok('...the old password and the old mobile open nothing', (await login(bad)).status === 401 && (await call(`${W}/login/otp/request`, { mobile: bad.mobile })).status !== 200);
        ok('...half-done two-step setup, mobile code and push device are gone', (await m.ClientTwoFactor.count({ where: { website_client_id: bad.id } })) === 0
            && (await m.ClientMobileCode.count({ where: { website_client_id: bad.id } })) === 0
            && (await m.ClientDeviceToken.count({ where: { website_client_id: bad.id, is_active: true } })) === 0);
        ok('...the event and its guests are still there', (await m.Event.count({ where: { id: event.id, website_client_id: bad.id } })) === 1 && (await m.Guest.count({ where: { id: guest.id } })) === 1);
        ok('...the new session works', (await call('/client/me', null, owner.cookies)).status === 200);
        const again = await google(bad.email);
        ok('a second Google sign-in ends no session', again.session && (await call('/client/me', null, owner.cookies)).status === 200, again);

        const good = await account({ email_verified: 1 });
        const first = await login(good);
        const joined = await google(good.email, { name: 'facebook' });
        const kept = await row(good);
        ok('an account with a proved email keeps password, mobile and sessions', joined.session && joined.q.needs_mobile === undefined && kept.password && kept.mobile === good.mobile && kept.mobile_verified === 1
            && (await call('/client/me', null, first.cookies)).status === 200 && (await login(good)).session, joined);
        const victim = await account();
        const lie = await google(victim.email, { verified: false });
        ok('an address the provider did NOT check opens no old account', !lie.session && (await row(victim)).password && !(await row(victim)).provider_id, lie);
        const off = await account({ is_active: 2 });
        const blockedOne = await google(off.email);
        ok('a blocked account stays closed and unchanged', !blockedOne.session && Boolean((await row(off)).password), blockedOne);

        /* ── S5 ── */
        const two = await account({ email_verified: 1 });
        const key = await enable(two);
        for (const name of ['google', 'facebook']) {
            const r = await google(two.email, { name });
            ok(`${name} + two-step: no session, a challenge after the "#"`, !r.session && r.q.auth === 'two_factor' && r.hash.challenge_token && !JSON.stringify(r.q).includes(r.hash.challenge_token), r);
        }
        ok('...and the account is not joined to Google yet', !(await row(two)).provider_id);
        const challenge = (await google(two.email)).hash.challenge_token;
        const miss = await second(challenge, '000000');
        ok('...a wrong code opens nothing', miss.status === 401 && !miss.session, miss);
        const hit = await second(challenge, key.next(), { trust_device: true });
        ok('...the right code signs in and joins the account', hit.session && !hit.data.needs_mobile && Boolean((await row(two)).provider_id), hit);
        const trust = hit.cookies.filter((c) => c.startsWith('website_client_device_trust='));
        ok('...a trusted browser is not asked again', (await google(two.email, { cookies: trust })).session);

        const ask = async () => { await call(`${W}/login/otp/request`, { mobile: two.mobile }); return sent.at(-1).code; };
        const web = await call(`${W}/login/otp/verify`, { mobile: two.mobile, otp: await ask(), two_factor: true });
        ok('mobile code on the website + two-step: a challenge, no session', web.status === 200 && web.data.requires_2fa === true && web.data.challenge_token && !web.session && !web.data.access_token, web);
        const back = await second(web.data.challenge_token, key.codes[0]);
        ok('...finished with a backup code', back.session, back);
        const phoneApp = await call(`${W}/login/otp/verify`, { mobile: two.mobile, otp: await ask() });
        ok('installed app (does not say it can ask): refused with a message, no tokens', phoneApp.status === 403 && /two-step/.test(phoneApp.message) && !phoneApp.session && !phoneApp.data, phoneApp);
        const qr = eventQr.encrypt(eventQr.buildPayload(event));
        await call('/public/events/join/otp/request', { token: qr, mobile: two.mobile, dial_code: '+91', name: 'QA' });
        const join = await call('/public/events/join/otp/verify', { token: qr, mobile: two.mobile, otp: sent.at(-1).code });
        ok('installed app, join by QR: the same refusal, no tokens', join.status === 403 && /two-step/.test(join.message) && !join.session && !join.data, join);
        ok('password sign-in still asks', (await login(two)).data.requires_2fa === true);

        const plain = await account();
        await call(`${W}/login/otp/request`, { mobile: plain.mobile });
        const usual = await call(`${W}/login/otp/verify`, { mobile: plain.mobile, otp: sent.at(-1).code });
        ok('without two-step the mobile login works as before, tokens included', usual.session && Boolean(usual.data.access_token), usual);

        const both = await account(); // email never proved AND two-step on
        const bothKey = await enable(both);
        const held = await google(both.email);
        ok('unproved email + two-step: nothing is changed before the code', !held.session && Boolean((await row(both)).password) && (await row(both)).email_verified === 0);
        const done = await second(held.hash.challenge_token, bothKey.next());
        const whole = await row(both);
        ok('...with the code it is the same person: joined, nothing cleared', done.session && whole.password && whole.mobile === both.mobile && whole.email_verified === 1, done);

        const noPhone = await account({ mobile: null, mobile_verified: 0, email_verified: 1 });
        const noPhoneKey = await enable(noPhone);
        const step = await second((await google(noPhone.email)).hash.challenge_token, noPhoneKey.next());
        ok('two-step account without a mobile: the phone step still follows', step.session && step.data.needs_mobile === true && typeof step.data.link_token === 'string', step);

        process.env.OTP_ACCEPT_ANY = 'true';
        const real1 = await ask();
        const anyCode = await call(`${W}/login/otp/verify`, { mobile: two.mobile, otp: String((Number(real1) + 1) % 1e6).padStart(6, '0'), two_factor: true });
        ok('OTP_ACCEPT_ANY does not skip the two-step code', anyCode.data?.requires_2fa === true && !anyCode.session, anyCode);
        const via = await second(anyCode.data.challenge_token, key.codes[2]);
        const last = await m.ClientSession.findOne({ where: { website_client_id: two.id }, order: [['id', 'DESC']] });
        ok('...and that session is marked as opened without a real mobile code', via.session && last.mobile_unproved === true, via);
        ok('nothing tried to leave this computer', blocked.length === 0, blocked);
    } finally {
        const ids = (await m.WebsiteClient.unscoped().findAll({ where: { email: { [Op.like]: `${TAG}%` } }, attributes: ['id'], paranoid: false })).map((c) => c.id);
        if (event) {
            await sql('DELETE FROM event_participants WHERE event_id = ?', [event.id]);
            await sql('DELETE FROM guests WHERE event_id = ?', [event.id]);
            await sql('DELETE FROM events WHERE id = ?', [event.id]);
        }
        if (ids.length) {
            for (const t of ['client_two_factor', 'client_backup_codes', 'client_device_tokens', 'client_sessions', 'client_notifications']) await sql(`DELETE FROM ${t} WHERE website_client_id IN (?)`, [ids]).catch((e) => console.info('note', t, e.message));
            await sql('DELETE FROM website_clients WHERE id IN (?)', [ids]);
        }
        await sql("DELETE FROM rate_limit_hits WHERE rl_key LIKE '%:10.80.%'");
        ok('cleanup', (await m.WebsiteClient.unscoped().count({ where: { email: { [Op.like]: `${TAG}%` } }, paranoid: false })) === 0);
        await new Promise((r) => { server.close(r); server.closeAllConnections(); });
    }
})().catch((e) => { console.error('ERROR', e); process.exitCode = 1; }).finally(async () => {
    console.info(`\n${passed} passed, ${failed} failed`);
    await m.sequelize.close();
    process.exit();
});
