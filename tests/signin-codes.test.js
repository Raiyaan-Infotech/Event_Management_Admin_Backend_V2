/**
 * Mobile codes (2026-12-24): the phone step after Google / Facebook really sends its code, a code let
 * in by OTP_ACCEPT_ANY proves nothing, no code or full number in a log or an answer, and what a
 * missing NODE_ENV does. In-process, local database, nothing is sent (helpers/offline.js); the two
 * senders are replaced by a recorder. Deletes every row it makes.
 *
 *   node tests/signin-codes.test.js
 */
const { proveOff, blocked } = require('./helpers/offline');
process.env.OTP_DEV_ECHO = 'false';
const http = require('http');
const { spawnSync } = require('child_process');
const app = require('../src/app');
const m = require('../src/models');
const wa = require('../src/services/msg91Whatsapp.service');
const sms = require('../src/services/msg91Sms.service');
const oauth = require('../src/services/websiteClientOAuth.service');
const eventQr = require('../src/utils/eventQr');

const { Op } = m.Sequelize;
const TAG = `qa-codes-${Date.now()}`;
let passed = 0, failed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else { failed += 1; process.exitCode = 1; }
    console.info(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 400)}`);
};
const sql = async (q, r) => (await m.sequelize.query(q, { replacements: r }))[0];
// Numbers of this run only: 60 + 8 digits.
let n = Math.floor(Math.random() * 9e6) * 10;
const phone = () => { n += 1; return `60${String(n).padStart(8, '0')}`; };
const phones = [];
const mode = (env, any) => {
    if (env) process.env.NODE_ENV = env; else delete process.env.NODE_ENV;
    process.env.OTP_ACCEPT_ANY = any ? 'true' : 'false';
};

(async () => {
    proveOff();
    await require('../src/database/ensureMobileProof').ensureMobileProof();
    const sent = [];
    let works = true;
    wa.sendOtp = async (x) => { if (works) sent.push(x); return works ? { delivered: true } : { delivered: false, reason: `refused ${x.mobile} ${x.code}` }; };
    sms.sendOtp = async () => ({ delivered: false, reason: 'disabled' });

    // Everything written anywhere: console and the log files both go through these.
    const written = [];
    for (const stream of [process.stdout, process.stderr]) {
        const w = stream.write.bind(stream);
        stream.write = (c, ...a) => { written.push(String(c)); return /^(PASS|FAIL|ERROR|\n\d+ passed)/.test(String(c)) ? w(c, ...a) : (a.find((f) => typeof f === 'function')?.(), true); };
    }

    const server = http.createServer(app);
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    let ip = 0;
    const call = async (path, body) => {
        ip += 1;
        const r = await fetch(`${base}${path}`, {
            method: 'POST', body: JSON.stringify(body),
            headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.79.${ip >> 8}.${ip & 255}` },
        });
        const json = await r.json().catch(() => null);
        return { status: r.status, data: json?.data, message: json?.message, json, cookies: r.headers.getSetCookie() };
    };
    const W = '/public/website-clients';
    const made = [];
    const account = async (extra = {}) => {
        const mobile = phone(); phones.push(mobile);
        const c = await m.WebsiteClient.create({
            name: 'QA Codes', email: `${TAG}-${made.length}@example.test`, dial_code: '+91', mobile,
            vendor_id: 1, company_id: 1, source: 'website', is_active: 1, ...extra,
        });
        made.push(c.id);
        return c;
    };
    const fresh = (id) => m.WebsiteClient.unscoped().findByPk(id);
    const other = (code) => String((Number(code) + 1) % 1000000).padStart(6, '0');
    let event;

    try {
        /* ── M2: the phone step ── */
        mode('production', false);
        const social = await account({ mobile: null, source: 'google', email_verified: 1 });
        const token = oauth.signMobileToken(social.id);
        const mine = phone(); phones.push(mine);
        works = false;
        const down = await call(`${W}/mobile/send-otp`, { token, dial_code: '+91', mobile: mine });
        ok('phone step: nothing could be sent -> 503 that says so', down.status === 503 && /could not send/i.test(down.message), down);
        works = true;
        const send = await call(`${W}/mobile/send-otp`, { token, dial_code: '+91', mobile: mine });
        ok('...and a retry at once really sends the code', send.status === 200 && send.data.delivered === true && sent.at(-1)?.mobile === mine, send);
        ok('...the code is not in the answer', !JSON.stringify(send.json).includes(sent.at(-1).code));
        const code = sent.at(-1).code;
        const strange = phone(); phones.push(strange);
        const swap = await call(`${W}/mobile/verify`, { token, dial_code: '+91', mobile: strange, otp: code });
        ok('a code sent to one number does not verify another', swap.status === 400 && !(await fresh(social.id)).mobile, swap);
        const wrong = await call(`${W}/mobile/verify`, { token, dial_code: '+91', mobile: mine, otp: other(code) });
        ok('a wrong code is refused with the switch off', wrong.status === 400 && /not correct/.test(wrong.message), wrong);
        const cc = await call(`${W}/mobile/verify`, { token, dial_code: '+1', mobile: mine, otp: code });
        ok('...nor the same digits with another country code', cc.status === 400 && !(await fresh(social.id)).mobile, cc);
        const second = await account({ mobile: null, source: 'google', email_verified: 1 });
        const stolen = await call(`${W}/mobile/verify`, { token: oauth.signMobileToken(second.id), dial_code: '+91', mobile: mine, otp: code });
        ok('...nor the same number on another account', stolen.status === 400 && !(await fresh(second.id)).mobile, stolen);
        const signup = await call(`${W}/register`, { name: 'QA', email: `${TAG}-reg@example.test`, password: 'Signup-12!', dial_code: '+91', mobile: mine, otp: code });
        ok('...nor a sign-up', signup.status === 400, signup);
        const right = await call(`${W}/mobile/verify`, { token, dial_code: '+91', mobile: mine, otp: code });
        const after = await fresh(social.id);
        ok('the right code saves the number as verified and proved', right.status === 200 && after.mobile === mine && after.mobile_verified === 1 && after.mobile_proved === `+91${mine}`, right);

        /* ── M1: OTP_ACCEPT_ANY, on and off, in each place it opens ── */
        const host = await account();
        event = await m.Event.create({ website_client_id: host.id, company_id: 1, name: TAG, status: 'upcoming', privacy: 'public', start_date: '2027-02-01', end_date: '2027-02-02' });
        const qr = eventQr.encrypt(eventQr.buildPayload(event));
        const places = {
            'mobile login': {
                ask: (c) => call(`${W}/login/otp/request`, { mobile: c.mobile }),
                check: (c, otp) => call(`${W}/login/otp/verify`, { mobile: c.mobile, otp }),
            },
            'join by QR': {
                ask: (c) => call('/public/events/join/otp/request', { token: qr, mobile: c.mobile, dial_code: '+91', name: 'QA' }),
                check: (c, otp) => call('/public/events/join/otp/verify', { token: qr, mobile: c.mobile, otp }),
            },
            'phone step': {
                social: true,
                ask: (c) => call(`${W}/mobile/send-otp`, { token: oauth.signMobileToken(c.id), dial_code: '+91', mobile: c.number }),
                check: (c, otp) => call(`${W}/mobile/verify`, { token: oauth.signMobileToken(c.id), dial_code: '+91', mobile: c.number, otp }),
            },
        };
        for (const [place, p] of Object.entries(places)) {
            const person = async () => {
                const c = await account(p.social ? { mobile: null, source: 'google', email_verified: 1 } : { mobile_verified: 0 });
                if (p.social) { c.number = phone(); phones.push(c.number); }
                return c;
            };
            mode('production', true);
            let c = await person();
            let asked = await p.ask(c);
            const let_in = await p.check(c, other(sent.at(-1).code));
            let row = await fresh(c.id);
            ok(`${place}, switch ON, wrong code: let in, number NOT verified, NOT proved`, asked.status === 200 && let_in.status === 200 && row.mobile_verified === 0 && !row.mobile_proved, [asked, let_in]);
            c = await person();
            await p.ask(c);
            const real = await p.check(c, sent.at(-1).code);
            row = await fresh(c.id);
            ok(`${place}, switch ON, right code: verified and proved`, real.status === 200 && row.mobile_verified === 1 && Boolean(row.mobile_proved), real);
            mode('production', false);
            c = await person();
            await p.ask(c);
            const no = await p.check(c, other(sent.at(-1).code));
            const noCookie = !no.cookies.some((x) => x.startsWith('website_client_access_token='));
            const yes = await p.check(c, sent.at(-1).code);
            row = await fresh(c.id);
            ok(`${place}, switch OFF: wrong code refused, right code works and is verified`, no.status === 400 && noCookie && yes.status === 200 && row.mobile_verified === 1, [no, yes]);
        }
        const old = await account({ mobile_verified: 1 });
        mode('production', true);
        await places['mobile login'].ask(old);
        await places['mobile login'].check(old, other(sent.at(-1).code));
        ok('a number verified before stays verified', (await fresh(old.id)).mobile_verified === 1);
        works = false;
        const lost = await places['mobile login'].ask(await account());
        ok('mobile login, switch ON, nothing sent: the test login still goes on', lost.status === 200 && lost.data.delivered === false && !lost.data.dev_code, lost);
        mode('production', false);
        const lost2 = await places['mobile login'].ask(await account());
        ok('mobile login, switch OFF, nothing sent: 503, not "code sent"', lost2.status === 503, lost2);

        /* ── M3 + M4 ── */
        const text = () => written.join('');
        const codes = () => [...new Set(sent.map((x) => x.code))];
        ok('no code in any log or console line (production)', codes().every((x) => !new RegExp(`(?<!\\d)${x}(?!\\d)`).test(text())), codes().length);
        ok('no full phone number in any log or console line (production)', phones.every((x) => !text().includes(x)), phones.filter((x) => text().includes(x)).length);
        for (const env of [null, 'staging']) {
            mode(env, false);
            const before = written.length;
            works = false;
            wa.sendOtp = async (x) => { sent.push(x); return { delivered: false, reason: 'disabled' }; };
            const c = await account();
            const r = await places['mobile login'].ask(c);
            const said = written.slice(before).join('');
            ok(`NODE_ENV ${env || 'missing'}: a code that was not sent is never shown (answer or log)`, r.status === 503 && !JSON.stringify(r.json).includes(sent.at(-1).code) && !said.includes(sent.at(-1).code) && !said.includes(c.mobile), r);
            const { COOKIE_OPTIONS } = require('../src/utils/jwt');
            ok(`NODE_ENV ${env || 'missing'}: cookies are secure`, Object.values(COOKIE_OPTIONS).filter((o) => o && typeof o === 'object').every((o) => o.secure === true) || COOKIE_OPTIONS.secure === true, COOKIE_OPTIONS);
        }
        mode(null, false);
        const handler = require('../src/middleware/errorHandler');
        const answer = (err) => { let out; handler(err, { method: 'POST' }, { status: () => ({ json: (j) => { out = j; } }) }, () => {}); return out; };
        ok('NODE_ENV missing: no error details in the answer', answer(new Error('secret path C:/x')).message === 'Internal server error');
        mode('development', false);
        const dev = await places['mobile login'].ask(await account());
        ok('development with WhatsApp off still shows the code on screen', dev.status === 200 && dev.data.dev_code === sent.at(-1).code, dev);
        const start = spawnSync(process.execPath, ['-e', "delete process.env.NODE_ENV; process.env.OTP_ACCEPT_ANY='true'; require('./src/utils/env').warnAtStart()"], { cwd: `${__dirname}/..`, encoding: 'utf8' });
        ok('the server says at start that NODE_ENV is missing and that the switch is on', /NODE_ENV is not set/.test(start.stderr) && /OTP_ACCEPT_ANY is on/.test(start.stderr), start.stderr);
        ok('nothing tried to leave this computer', blocked.length === 0, blocked);
    } finally {
        if (event) {
            await sql('DELETE FROM event_participants WHERE event_id = ?', [event.id]);
            await sql('DELETE FROM guests WHERE event_id = ?', [event.id]);
            await sql('DELETE FROM events WHERE id = ?', [event.id]);
        }
        const ids = (await m.WebsiteClient.unscoped().findAll({ where: { [Op.or]: [{ email: { [Op.like]: `${TAG}%` } }, { mobile: phones.length ? phones : ['-'] }] }, attributes: ['id'], paranoid: false })).map((c) => c.id);
        if (ids.length) {
            await sql('DELETE FROM client_sessions WHERE website_client_id IN (?)', [ids]);
            await sql('DELETE FROM website_clients WHERE id IN (?)', [ids]);
        }
        if (phones.length) await sql('DELETE FROM signup_otps WHERE mobile IN (?)', [phones]);
        await sql("DELETE FROM rate_limit_hits WHERE rl_key LIKE '%:10.79.%'");
        ok('cleanup', (await m.WebsiteClient.unscoped().count({ where: { email: { [Op.like]: `${TAG}%` } }, paranoid: false })) === 0);
        await new Promise((r) => { server.close(r); server.closeAllConnections(); });
    }
})().catch((e) => { console.info('ERROR', e.stack); process.exitCode = 1; }).finally(async () => {
    console.info(`\n${passed} passed, ${failed} failed`);
    await m.sequelize.close();
    process.exit();
});
