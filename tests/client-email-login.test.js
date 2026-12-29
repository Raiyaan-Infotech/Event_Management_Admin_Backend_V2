/**
 * Mobile app login by an email code (2026-12-23): account cases, code rules, limits, and that
 * the code never crosses over with the mobile login or a password reset. Local database, no
 * server needed. No email leaves the machine: Amazon SES is switched off here and the mail
 * goes to a catcher on this computer. Deletes every row it makes.
 *
 *   node tests/client-email-login.test.js
 */
require('dotenv').config();
for (const k of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'SES_ACCESS_KEY_ID', 'SES_SECRET_ACCESS_KEY', 'AWS_REGION', 'SES_REGION']) process.env[k] = '';
// The live testing switch: the email code must be checked although it is on.
process.env.OTP_ACCEPT_ANY = 'true';
process.env.MSG91_OTP_ENABLED = 'false';
process.env.MSG91_SMS_OTP_ENABLED = 'false';
const http = require('http');
const app = require('../src/app');
const m = require('../src/models');
const ses = require('../src/services/sesMailer.service');
const logger = require('../src/utils/logger');
const { ensureEmailLogin } = require('../src/database/ensureEmailLogin');
const catcher = require('./helpers/smtpCatcher');

const VENDOR = Number(process.env.WEBSITE_CLIENT_DEFAULT_VENDOR_ID || 1);
const TAG = `qa-email-login-${Date.now()}`;
const addr = (n) => `${TAG}-${n}@example.test`;
let passed = 0, failed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else { failed += 1; process.exitCode = 1; }
    console.info(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 400)}`);
};
const sql = async (q, r) => (await m.sequelize.query(q, { replacements: r }))[0];
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

(async () => {
    if (!/localhost|127\.0\.0\.1/.test(process.env.DB_HOST)) throw new Error('Local database only.');
    if (ses.isConfigured()) throw new Error('Amazon SES must be off in this test.');
    await ensureEmailLogin();
    ok('second start changes nothing', (await ensureEmailLogin()) === false);

    const logs = [];
    for (const level of ['info', 'warn', 'error']) {
        const original = logger[level].bind(logger);
        logger[level] = (...a) => { logs.push(JSON.stringify(a)); return original(...a); };
    }
    const mail = await catcher();
    const server = http.createServer(app);
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    let ip = 1;
    const call = async (path, body, { sameIp, token } = {}) => {
        if (!sameIp) ip += 1; // a new address each time, so only the test that wants the limit meets it
        const r = await fetch(`${base}${path}`, {
            method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
            headers: {
                'content-type': 'application/json', 'x-client': 'flutter',
                'x-forwarded-for': sameIp || `10.77.${ip >> 8}.${ip & 255}`,
                ...(token ? { authorization: `Bearer ${token}` } : {}),
            },
        });
        const json = await r.json().catch(() => null);
        return { status: r.status, data: json?.data, message: json?.message };
    };
    const P = '/public/website-clients';
    const ask = (email, extra = {}, o) => call(`${P}/login/email/request`, { email, ...extra }, o);
    const verify = (email, otp, extra = {}, o) => call(`${P}/login/email/verify`, { email, otp, ...extra }, o);
    const sentTo = (email) => mail.mails.filter((x) => x.to.includes(email));
    const decoded = (x) => x.raw.replace(/=\n/g, '').replace(/=3D/g, '=');
    const codeIn = (email) => /<strong>Code:<\/strong>\s*(\d{6})/.exec(decoded(sentTo(email).at(-1) || { raw: '' }))?.[1];
    const other = (code) => String((Number(code) + 1) % 1000000).padStart(6, '0');
    const row = (c) => m.ClientEmailLoginCode.findByPk(c.id);
    const cooled = (c) => sql('UPDATE client_email_login_codes SET last_sent_at = last_sent_at - INTERVAL 2 MINUTE WHERE website_client_id = ?', [c.id]);

    const made = [];
    let mobile = 0;
    const account = async (name, extra = {}) => {
        mobile += 1;
        const c = await m.WebsiteClient.create({
            name: `QA ${name}`, email: addr(name), dial_code: '+91', mobile: `600${String(Date.now()).slice(-5)}${String(mobile).padStart(2, '0')}`,
            vendor_id: VENDOR, company_id: 1, source: 'website', is_active: 1, ...extra,
        });
        made.push(c.id);
        return c;
    };
    let configId = null;
    const counts = () => m.WebsiteClient.unscoped().count({ paranoid: false });

    try {
        [configId] = await m.sequelize.query(
            `INSERT INTO email_configs (name, driver, host, port, encryption, from_name, from_email, is_default, is_active, created_at, updated_at)
             VALUES (?, 'smtp', '127.0.0.1', ?, 'none', 'EventInvit', 'qa@example.test', 1, 1, NOW(), NOW())`,
            { replacements: [TAG, mail.port], type: m.Sequelize.QueryTypes.INSERT },
        );

        /* ── The normal sign-in ── */
        const guest = await account('guest');
        const asked = await ask(`  ${addr('guest').toUpperCase()} `);
        ok('request: 200, says delivered, no code in the answer',
            asked.status === 200 && asked.data.delivered === true && asked.data.expires_in === 600 && asked.data.resend_in === 60
            && !/dev_code|\d{6}/.test(JSON.stringify(asked.data)), asked);
        const code = codeIn(guest.email);
        ok('one email, to the account only, with a 6-digit code', sentTo(guest.email).length === 1 && mail.mails.length === 1 && Boolean(code));
        ok('the email is the "Login code" template', /Your EventInvit login code/.test(sentTo(guest.email)[0].raw) && /Your login code/.test(decoded(sentTo(guest.email)[0])));
        ok('the subject does not show the code', !new RegExp(`Subject:.*${code}`).test(sentTo(guest.email)[0].raw));
        ok('the code is stored hashed', /^\$2/.test((await row(guest)).code_hash));
        ok('the mobile / reset code of the account is untouched', (await m.WebsiteClient.unscoped().findByPk(guest.id)).otp_hash === null);

        const wrong = await verify(guest.email, other(code));
        ok('OTP_ACCEPT_ANY does not apply: a wrong code is refused', wrong.status === 400 && /not correct. 4 attempts left/.test(wrong.message), wrong);
        const inOk = await verify(` ${guest.email.toUpperCase()}`, ` ${code} `);
        ok('the right code signs in', inOk.status === 200 && inOk.data.client.id === guest.id, inOk);
        const me = await call('/client/me', null, { token: inOk.data.access_token });
        ok('the session opens /client/me', me.status === 200 && me.data.client.email === guest.email, me);
        ok('email is marked verified', Number(me.data.client.email_verified) === 1);
        ok('mobile is not marked verified', Number(me.data.client.mobile_verified) === 0);
        ok('a session row is opened', (await m.ClientSession.count({ where: { website_client_id: guest.id } })) === 1);
        const again = await verify(guest.email, code);
        ok('a used code does not work again', again.status === 400 && /request a code first/.test(again.message), again);

        // Same answer shape as the mobile login (any 6 digits pass there today).
        const mobAsk = await call(`${P}/login/otp/request`, { mobile: guest.mobile });
        ok('mobile login request: still never emails', mobAsk.status === 200 && mail.mails.length === 1, mobAsk);
        const mob = await call(`${P}/login/otp/verify`, { mobile: guest.mobile, otp: '000000' });
        ok('same payload keys as the mobile login', mob.status === 200
            && Object.keys(mob.data).sort().join() === Object.keys(inOk.data).sort().join()
            && Object.keys(mob.data.client).sort().join() === Object.keys(inOk.data.client).sort().join(), mob);

        /* ── Never across flows or accounts ── */
        process.env.OTP_ACCEPT_ANY = 'false';
        const a = await account('a'), b = await account('b');
        await ask(a.email); await ask(b.email);
        const codeA = codeIn(a.email), codeB = codeIn(b.email);
        const cross = await verify(b.email, codeA === codeB ? other(codeA) : codeA);
        ok("another account's code is refused", cross.status === 400, cross);
        ok('email code does not work for the mobile login', (await call(`${P}/login/otp/verify`, { mobile: a.mobile, otp: codeA })).status === 400);
        ok('email code does not work for a password reset', (await call(`${P}/password/verify`, { email: a.email, otp: codeA })).status === 400);
        const mobCode = (await call(`${P}/login/otp/request`, { mobile: a.mobile })).data.dev_code;
        ok('mobile code does not work for the email login', mobCode === codeA || (await verify(a.email, mobCode)).status === 400);
        const c = await account('c');
        await call(`${P}/password/forgot`, { email: c.email });
        const resetCode = /(?:Your|Reset) code:<\/strong>\s*(\d{6})/.exec(decoded(sentTo(c.email).at(-1)))?.[1];
        const resetTry = await verify(c.email, resetCode);
        ok('reset code does not work for the email login', Boolean(resetCode) && resetTry.status === 400 && /request a code first/.test(resetTry.message), resetTry);
        ok('...and asking for a login code right after a reset code is not blocked', (await ask(c.email)).status === 200);
        ok('...and the reset code still works', (await call(`${P}/password/verify`, { email: c.email, otp: resetCode })).status === 200);
        ok("a's own code still works after all that", (await verify(a.email, codeA)).status === 200);
        process.env.OTP_ACCEPT_ANY = 'true';

        /* ── Resend, expiry, tries ── */
        const d = await account('d');
        const both = await Promise.all([ask(d.email), ask(d.email)]);
        ok('two requests at once send one email', both.filter((x) => x.status === 200).length === 1 && sentTo(d.email).length === 1, both);
        const soon = await ask(d.email);
        ok('a new code within 60 s is refused with the wait', soon.status === 400 && /Please wait \d+ seconds/.test(soon.message), soon);
        const first = codeIn(d.email);
        await cooled(d);
        ok('after the wait a new code is sent', (await ask(d.email)).status === 200 && sentTo(d.email).length === 2);
        const second = codeIn(d.email);
        ok('the new code cancels the old one', first === second || (await verify(d.email, first)).status === 400);
        await sql('UPDATE client_email_login_codes SET expires_at = NOW() - INTERVAL 1 DAY WHERE website_client_id = ?', [d.id]);
        const late = await verify(d.email, second);
        ok('an expired code is refused', late.status === 400 && /expired/.test(late.message), late);
        await cooled(d); await ask(d.email);
        const third = codeIn(d.email);
        const short = await verify(d.email, '123');
        ok('fewer than 6 digits: asked for 6, no try used', short.status === 400 && /6-digit/.test(short.message) && (await row(d)).attempts === 0, short);
        const burst = await Promise.all(Array.from({ length: 8 }, () => verify(d.email, other(third))));
        ok('8 wrong guesses at once count as 5 at most', burst.every((x) => x.status === 400) && (await row(d)).attempts === 5);
        const locked = await verify(d.email, third);
        ok('after 5 wrong tries even the right code is refused', locked.status === 400 && /Too many incorrect/.test(locked.message), locked);
        await cooled(d); await ask(d.email);
        const twice = await Promise.all([verify(d.email, codeIn(d.email)), verify(d.email, codeIn(d.email))]);
        ok('the right code used twice at once signs in once', twice.filter((x) => x.status === 200).length === 1, twice.map((x) => x.status));

        const e = await account('e');
        await ask(e.email);
        const oldCode = codeIn(e.email);
        await m.WebsiteClient.update({ email: addr('e2') }, { where: { id: e.id } });
        ok('a code is void once the account email changed', (await verify(addr('e2'), oldCode)).status === 400);

        /* ── Limits ── */
        const f = await account('f');
        const five = [];
        for (let i = 0; i < 5; i += 1) { five.push((await ask(f.email)).status); await cooled(f); }
        const sixth = await ask(` ${f.email.toUpperCase()}`);
        ok('5 codes an hour to one address, from any IP', five.every((s) => s === 200) && sixth.status === 429 && sentTo(f.email).length === 5, { five, sixth });
        const tries = [];
        for (let i = 0; i < 11; i += 1) tries.push((await verify(addr('nobody'), '123456', {}, { sameIp: '10.77.250.1' })).status);
        ok('10 wrong tries from one IP, then 429', tries.slice(0, 10).every((s) => s === 401) && tries[10] === 429, tries);

        /* ── Which account ── */
        const before = await counts(), madeBefore = made.length, mails = mail.mails.length;
        const none = await ask(addr('nobody'));
        ok('unknown email: told so, pointed to the mobile number', none.status === 401 && /No account uses this email/.test(none.message) && /mobile number/.test(none.message), none);
        for (const bad of ['', 'abc', 'a@b', { $ne: '' }, ['x@y.zz'], `${'x'.repeat(250)}@example.test`]) {
            const r = await ask(bad);
            ok(`not an email (${JSON.stringify(bad).slice(0, 20)}): 400`, r.status === 400, r);
        }
        const off = await account('off', { is_active: 0 }), blocked = await account('blocked', { is_active: 2 });
        ok('inactive and blocked: refused', (await ask(off.email)).status === 403 && (await ask(blocked.email)).status === 403);
        const gone = await account('gone');
        await gone.destroy();
        ok('deleted: same as unknown', (await ask(gone.email)).status === 401);
        const stops = await account('stops');
        await ask(stops.email);
        await m.WebsiteClient.update({ is_active: 0 }, { where: { id: stops.id } });
        ok('switched off after the code was sent: refused', (await verify(stops.email, codeIn(stops.email))).status === 403);
        const accent = await account('accent', { email: `${TAG}-jose@example.test` });
        ok('a look-alike address (é for e) does not reach the account', (await ask(accent.email.replace('jose', 'josé'))).status === 401 && !sentTo(accent.email).length);
        const tfa = await account('tfa');
        await m.ClientTwoFactor.create({ website_client_id: tfa.id, is_enabled: true, secret_enc: 'x', secret: 'x', confirmed_at: new Date() });
        ok('two-factor account: sent to the mobile login', (await ask(tfa.email)).status === 403 && !sentTo(tfa.email).length);
        ok('login_as organizer: refused for an account that hosts nothing (more in organizer-email-login)', (await ask(guest.email, { login_as: 'organizer' })).status === 403);

        const [v] = await sql('SELECT id FROM vendors WHERE id <> ? LIMIT 1', [VENDOR]);
        if (v) {
            const twin = await account('twin', { vendor_id: v.id });
            ok('an account of another vendor is not found', (await ask(twin.email)).status === 401);
            const own = await account('twin', {});
            await ask(own.email);
            ok('same email in two vendors: signs in to the asked one', (await verify(own.email, codeIn(own.email))).data?.client?.id === own.id);
        } else console.info('SKIP  another vendor (only one locally)');
        const event = await m.Event.findOne({ order: [['id', 'DESC']] });
        if (event) {
            const g = await m.Guest.create({ website_client_id: event.website_client_id, event_id: event.id, name: 'QA Guest', email: addr('listed'), mobile: '6000000001', dial_code: '+91' });
            const r = await ask(addr('listed'));
            ok('only on a guest list, no account: refused, nothing created', r.status === 401 && !(await m.WebsiteClient.count({ where: { email: addr('listed') } })), r);
            await g.destroy({ force: true });
        }
        ok('none of these refusals made an account', await counts() - before === made.length - madeBefore);
        ok('no email went to a refused address', mail.mails.slice(mails).every((x) => ['stops', 'twin'].some((n) => x.to[0] === addr(n))), mail.mails.slice(mails).map((x) => x.to));

        /* ── Template off, mail server down ── */
        const h = await account('h');
        await m.NotificationTemplate.update({ is_active: 0 }, { where: { trigger_key: 'email_login_code' } });
        const plain = await ask(h.email);
        await m.NotificationTemplate.update({ is_active: 1 }, { where: { trigger_key: 'email_login_code' } });
        ok('template switched off: the code still goes out', plain.status === 200 && />\d{6}</.test(decoded(sentTo(h.email)[0])), plain);
        await cooled(h);
        await sql('UPDATE email_configs SET port = 1 WHERE id = ?', [configId]);
        const down = await ask(h.email);
        ok('sending failed: said so (503), not "code sent"', down.status === 503 && /could not send/.test(down.message), down);
        ok('...no live code is left', (await row(h)).code_hash === null);
        await sql('UPDATE email_configs SET port = ? WHERE id = ?', [mail.port, configId]);
        ok('...and the guest may try again at once', (await ask(h.email)).status === 200);

        await sleep(300);
        const codes = mail.mails.map((x) => /(?:Code:<\/strong>\s*|letter-spacing:6px">)(\d{6})/.exec(decoded(x))?.[1]).filter(Boolean);
        ok('no code is written to the log', codes.length > 10 && !codes.some((x) => logs.join('\n').includes(x)), codes.length);
    } finally {
        if (configId) await sql('DELETE FROM email_configs WHERE id = ?', [configId]);
        for (const id of made) {
            await sql('DELETE FROM client_two_factor WHERE website_client_id = ?', [id]).catch(() => {});
            await m.ClientSession.destroy({ where: { website_client_id: id }, force: true });
        }
        if (made.length) await sql('DELETE FROM website_clients WHERE id IN (?)', [made]);
        await sql("DELETE FROM rate_limit_hits WHERE rl_key LIKE '%:10.77.%' OR rl_key LIKE 'email-code:%'");
        ok('cleanup', (await m.WebsiteClient.unscoped().count({ where: { email: { [m.Sequelize.Op.like]: `${TAG}%` } }, paranoid: false })) === 0
            && (await m.ClientEmailLoginCode.count({ where: { website_client_id: made } })) === 0);
        await new Promise((r) => { server.close(r); });
        await mail.close();
    }
})().catch((e) => { console.error('ERROR', e); process.exitCode = 1; }).finally(async () => {
    console.info(`\n${passed} passed, ${failed} failed`);
    await m.sequelize.close();
    process.exit();
});
