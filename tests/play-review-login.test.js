/**
 * Google Play's review login (2026-12-24): one number signs in with a fixed code, off unless both
 * settings are valid, nothing is sent, no organizer access, no other use. In-process, local
 * database, nothing leaves this PC (helpers/offline.js). Deletes every row it makes.
 *
 *   node tests/play-review-login.test.js
 */
const { proveOff, blocked } = require('./helpers/offline');
process.env.OTP_DEV_ECHO = 'false';
process.env.OTP_ACCEPT_ANY = 'false';
delete process.env.PLAY_REVIEW_MOBILE; delete process.env.PLAY_REVIEW_CODE_HASH;
const http = require('http');
const bcrypt = require('bcryptjs');
const app = require('../src/app');
const m = require('../src/models');
const wa = require('../src/services/msg91Whatsapp.service');
const sms = require('../src/services/msg91Sms.service');
const review = require('../src/services/reviewLogin.service');
const mobileProof = require('../src/services/mobileProof.service');
const { prepare, newCode } = require('../src/database/tools/play-review-account');
const { checkMobile } = require('../src/utils/phone');

const TAG = `qa-review-${Date.now()}`;
let passed = 0; let failed = 0;
const written = [];
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else { failed += 1; process.exitCode = 1; }
    process.stdout.write(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : (JSON.stringify(extra) || '').slice(0, 400)}\n`);
};
for (const stream of [process.stdout, process.stderr]) {
    const w = stream.write.bind(stream);
    stream.write = (c, ...a) => { written.push(String(c)); return /^(PASS|FAIL|ERROR|\n\d+ passed)/.test(String(c)) ? w(c, ...a) : (a.find((f) => typeof f === 'function')?.(), true); };
}
const fails = async (p) => { try { await p; return null; } catch (e) { return e.message; } };

(async () => {
    proveOff();
    await require('../src/database/ensureMobileProof').ensureMobileProof();
    await require('../src/database/ensureAccountDeletion').ensureAccountDeletion();
    const sent = [];
    wa.sendOtp = async (x) => { sent.push(x); return { delivered: true }; };
    sms.sendOtp = async () => ({ delivered: false, reason: 'disabled' });

    const server = http.createServer(app);
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    let ip = Math.floor(Math.random() * 40000);
    const call = async (method, path, body, { token, from } = {}) => {
        ip += 1;
        const r = await fetch(`${base}${path}`, {
            method, body: body && JSON.stringify(body),
            headers: {
                'content-type': 'application/json', 'x-client': 'flutter', 'x-forwarded-for': from || `10.83.${(ip >> 8) & 255}.${ip & 255}`,
                ...(token ? { authorization: `Bearer ${token}` } : {}),
            },
        });
        const json = await r.json().catch(() => null);
        return { status: r.status, code: json?.code, message: json?.message, data: json?.data, json };
    };
    const W = '/public/website-clients';
    const ask = (mobile, extra) => call('POST', `${W}/login/otp/request`, { mobile, ...extra });
    const enter = (mobile, otp, extra, opts) => call('POST', `${W}/login/otp/verify`, { mobile, otp, ...extra }, opts);

    const phones = [];
    const phone = async () => {
        for (;;) {
            const x = `70006${String(Math.floor(Math.random() * 100000)).padStart(5, '0')}`;
            // eslint-disable-next-line no-await-in-loop
            if (!phones.includes(x) && checkMobile('+91', x).ok && !(await m.WebsiteClient.count({ where: { mobile: x }, paranoid: false }))) { phones.push(x); return x; }
        }
    };
    const made = [];
    const account = async (extra = {}) => {
        const c = await m.WebsiteClient.create({ name: 'QA Review', dial_code: '+91', mobile: await phone(), vendor_id: review.DEFAULT_VENDOR_ID, company_id: 1, source: 'website', is_active: 1, ...extra });
        made.push(c.id);
        return c;
    };
    const fresh = (id) => m.WebsiteClient.unscoped().findByPk(id);
    const events = [];
    const event = async (owner, extra = {}) => {
        const e = await m.Event.create({ website_client_id: owner.id, company_id: 1, name: `${TAG} sample`, event_date: '2027-06-01', status: 'upcoming', ...extra });
        events.push(e.id);
        return e;
    };

    const CODE = newCode();
    const WRONG = String((Number(CODE) + 1) % 1000000).padStart(6, '0');
    const HASH = await bcrypt.hash(CODE, 10);
    const NUMBER = await phone();
    const on = (mobile = `+91${NUMBER}`, hash = HASH) => { process.env.PLAY_REVIEW_MOBILE = mobile; process.env.PLAY_REVIEW_CODE_HASH = hash; };

    try {
        const host = await account({ name: 'QA Review Host' });
        const party = await event(host);
        const other = await account();

        /* ── the tool ── */
        ok('tool: refuses while the settings are missing', /missing or not valid/.test(await fails(prepare({ eventId: party.id, apply: true })) || ''));
        on();
        const env = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        ok('tool: refuses a production server without the flag', /--production/.test(await fails(prepare({ eventId: party.id, apply: true })) || ''));
        process.env.NODE_ENV = env;
        const dbHost = process.env.DB_HOST; process.env.DB_HOST = 'db.example.test';
        ok('tool: refuses a database on another machine without the flag', /--production/.test(await fails(prepare({ eventId: party.id, apply: true })) || ''));
        process.env.DB_HOST = dbHost;
        ok('tool: refuses an event that does not exist', /sample event/.test(await fails(prepare({ eventId: 999999999, apply: true })) || ''));
        const dry = await prepare({ eventId: party.id });
        ok('tool: a dry run changes nothing', dry.done.length === 2 && !(await m.WebsiteClient.count({ where: { mobile: NUMBER } })), dry);
        await prepare({ eventId: party.id, apply: true });
        const reviewer = await m.WebsiteClient.findOne({ where: { mobile: NUMBER } });
        made.push(reviewer.id);
        const again = await prepare({ eventId: party.id, apply: true });
        ok('tool: a second run does nothing', again.done.length === 0
            && await m.WebsiteClient.count({ where: { mobile: NUMBER } }) === 1
            && await m.EventParticipant.count({ where: { event_id: party.id } }) === 1, again);
        on(`+91${host.mobile}`);
        ok('tool: refuses the number of somebody who hosts events', /hosts events/.test(await fails(prepare({ eventId: party.id, apply: true, useExisting: true })) || ''));
        const person = await account({ email: `${TAG}@example.test` });
        on(`+91${person.mobile}`);
        ok('tool: refuses somebody\'s own account without --use-existing', /--use-existing/.test(await fails(prepare({ eventId: party.id, apply: true })) || ''));

        /* ── the login ── */
        on();
        const a = await ask(NUMBER);
        ok('request: accepted, says nothing about a code', a.status === 200 && a.data.delivered === true && !JSON.stringify(a.json).match(/\d{6}/), a);
        ok('request: nothing is sent', sent.length === 0, sent);
        const wrong = await enter(NUMBER, WRONG);
        ok('wrong code: refused', wrong.status === 400 && /not correct/.test(wrong.message), wrong);
        const good = await enter(NUMBER, CODE);
        const token = good.data?.access_token;
        ok('right code: signed in as that account', good.status === 200 && good.data.client.id === reviewer.id && Boolean(token), good);
        const session = await m.ClientSession.findOne({ where: { website_client_id: reviewer.id }, order: [['id', 'DESC']] });
        const row = await fresh(reviewer.id);
        ok('session is marked as opened without a real code', session.mobile_unproved === true);
        ok('the number is not proved or verified', !row.mobile_proved && !Number(row.mobile_verified) && !mobileProof.isProved(row));
        const mine = await call('GET', '/client/events/joined', undefined, { token });
        ok('the reviewer sees the sample event', mine.status === 200 && JSON.stringify(mine.data).includes(party.name), mine);
        ok('the code is used up: another try needs a new request', (await enter(NUMBER, CODE)).status === 400);
        const full = await ask(`+91${NUMBER}`);
        ok('the same code works again, number typed with +91', full.status === 200 && (await enter(`+91 ${NUMBER}`, CODE)).status === 200);
        ok('a spaced number works', (await ask(NUMBER.replace(/^(\d{5})/, '$1 '))).status === 200 && (await enter(NUMBER, CODE)).status === 200);

        /* ── limits ── */
        await ask(NUMBER);
        for (let i = 0; i < 5; i += 1) await enter(NUMBER, WRONG); // eslint-disable-line no-await-in-loop
        const capped = await enter(NUMBER, CODE);
        ok('five wrong codes: also the right one is refused', capped.status === 400 && /Too many/.test(capped.message), capped);
        await ask(NUMBER);
        ok('a new request opens it again: no lasting lock', (await enter(NUMBER, CODE)).status === 200);
        await ask(NUMBER);
        await m.WebsiteClient.update({ otp_expires_at: new Date(Date.now() - 1000) }, { where: { id: reviewer.id }, hooks: false });
        ok('a waiting login expires', /expired/.test((await enter(NUMBER, CODE)).message));
        let limited;
        for (let i = 0; i < 11; i += 1) limited = await enter(NUMBER, WRONG, {}, { from: `10.84.${ip & 255}.7`.replace(/\d+\.7$/, '9.7') }); // eslint-disable-line no-await-in-loop
        ok('the address limit still stops guessing', limited.status === 429, limited);

        /* ── nobody and nothing else ── */
        await ask(other.mobile);
        ok('another number: gets a real code', sent.length === 1 && sent[0].mobile === other.mobile);
        ok('another number: the review code does not work', (await enter(other.mobile, CODE)).status === 400);
        ok('another number: its own code works and proves it', (await enter(other.mobile, sent[0].code)).status === 200 && mobileProof.isProved(await fresh(other.id)));
        sent.length = 0;
        await ask(NUMBER);
        ok('same digits typed with another country: the code does not work', (await enter(`+44${NUMBER}`, CODE)).status === 400);
        ok('as organizer: refused before and after', (await ask(NUMBER, { login_as: 'organizer' })).status === 403
            && (await enter(NUMBER, CODE, { login_as: 'organizer' })).status === 400);
        const contact = await event(host, { organizer: 'QA', contact_phone: `+91${NUMBER}` });
        // Even when the team really proved this number once: the session stays without organizer access.
        await fresh(reviewer.id).then((c) => c.update(mobileProof.provedPatch(`+91${NUMBER}`), { hooks: false }));
        const access = require('../src/middleware/eventOrganizerAccess');
        const open = async () => { access.forget(); return (await call('GET', `/client/events/${contact.id}`, undefined, { token })).status; };
        const shut = await open();
        const { jti } = await m.ClientSession.findOne({ where: { website_client_id: reviewer.id }, order: [['id', 'ASC']] });
        await m.ClientSession.update({ mobile_unproved: false }, { where: { jti } });
        const control = await open();
        await m.ClientSession.update({ mobile_unproved: true }, { where: { jti } });
        ok('contact person of an event: refused (a really proved session would get in)', [403, 404].includes(shut) && control === 200, [shut, control]);
        await fresh(reviewer.id).then((c) => c.update({ mobile_proved: null, mobile_proved_at: null, mobile_verified: 0 }, { hooks: false }));
        await m.Event.destroy({ where: { id: contact.id }, force: true }); access.forget();
        const eventQr = require('../src/utils/eventQr');
        const joinToken = eventQr.encrypt(eventQr.buildPayload(party));
        await party.update({ qr_token: joinToken }, { hooks: false });
        const join = await call('POST', '/public/events/join/otp/request', { token: joinToken, mobile: NUMBER, dial_code: '+91' });
        ok('joining by QR: nothing is sent to the number', join.status === 503 && sent.length === 0, join);
        await ask(NUMBER);
        ok('joining by QR: the review code does not work', (await call('POST', '/public/events/join/otp/verify', { token: joinToken, mobile: NUMBER, otp: CODE })).status === 400);
        await fresh(reviewer.id).then((c) => c.update({ email: `${TAG}-r@example.test`, email_verified: 1 }, { hooks: false }));
        await ask(NUMBER);
        const reset = await call('POST', `${W}/password/verify`, { email: `${TAG}-r@example.test`, otp: CODE });
        ok('password reset: the review code does not work', reset.status === 400, reset);
        ok('password reset: nor to set one', (await call('POST', `${W}/password/reset`, { email: `${TAG}-r@example.test`, otp: CODE, password: 'Review@123', new_password: 'Review@123' })).status === 400 && !(await fresh(reviewer.id)).password);
        await fresh(reviewer.id).then((c) => c.update({ email: null, email_verified: 0 }, { hooks: false }));
        const oauth = require('../src/services/websiteClientOAuth.service');
        const social = await account({ mobile: null, source: 'google', email: `${TAG}-g@example.test`, email_verified: 1 });
        const linkToken = oauth.signMobileToken(social.id);
        const link = await call('POST', `${W}/mobile/send-otp`, { token: linkToken, dial_code: '+91', mobile: NUMBER });
        const linked = await call('POST', `${W}/mobile/verify`, { token: linkToken, dial_code: '+91', mobile: NUMBER, otp: CODE });
        ok('Google / Facebook phone step: not sent, and the code links nothing', link.status !== 200 && linked.status >= 400 && !(await fresh(social.id)).mobile && sent.length === 0, [link, linked]);

        /* ── an account that hosts, two-step ── */
        const booked = await event(reviewer);
        ok('the account hosts an event: the fixed code is off', (await ask(NUMBER)).status === 503 && (await enter(NUMBER, CODE)).status === 400 && sent.length === 0);
        await m.Event.destroy({ where: { id: booked.id }, force: true });
        await m.ClientTwoFactor.create({ website_client_id: reviewer.id, secret: 'QA', is_enabled: true, confirmed_at: new Date() });
        await ask(NUMBER);
        const twoStep = await enter(NUMBER, CODE);
        ok('two-step verification is not skipped', twoStep.status === 403 && /two-step/.test(twoStep.message), twoStep);
        const repaired = await prepare({ eventId: party.id, apply: true });
        await ask(NUMBER);
        ok('the tool removes it and the login works again', repaired.done.length === 1 && (await enter(NUMBER, CODE)).status === 200, repaired);

        /* ── Delete Account ── */
        const P = '/public/account-deletion';
        await call('POST', '/client/me/deletion/code', { method: 'mobile' }, { token });
        const outside = await call('POST', `${P}/confirm`, { dial_code: '+91', mobile: NUMBER, code: CODE });
        ok('public deletion page: the review code does not work', outside.status === 400 && Boolean((await fresh(reviewer.id)).mobile), outside);
        const badDelete = await call('POST', '/client/me/deletion', { code: WRONG }, { token });
        ok('delete account: a wrong code is refused', badDelete.status === 400 && badDelete.code === 'deletion_code_wrong', badDelete);
        const removed = await call('POST', '/client/me/deletion', { code: CODE }, { token });
        ok('delete account: works with the fixed code, nothing sent', removed.status === 200 && sent.length === 0
            && !(await m.WebsiteClient.count({ where: { mobile: NUMBER }, paranoid: false })), removed);
        // The host's own entry for this number stays, so the next login makes the account again by itself.
        const back = await ask(NUMBER);
        const second = await m.WebsiteClient.findOne({ where: { mobile: NUMBER } });
        if (second) made.push(second.id);
        const inAgain = await enter(NUMBER, CODE);
        const seen = await call('GET', '/client/events/joined', undefined, { token: inAgain.data?.access_token });
        ok('the next reviewer signs in with the same code: a new account, on the same event', back.status === 200 && inAgain.status === 200
            && second.id !== reviewer.id && JSON.stringify(seen.data).includes(party.name) && sent.length === 0, [back, inAgain]);
        ok('the deleted account\'s session is dead', (await call('GET', '/client/me', undefined, { token })).status === 401);
        await m.EventParticipant.destroy({ where: { event_id: party.id }, force: true });
        await m.sequelize.query('DELETE FROM client_sessions WHERE website_client_id = :id', { replacements: { id: second.id } });
        await m.sequelize.query('DELETE FROM website_clients WHERE id = :id', { replacements: { id: second.id } });
        ok('account and entry both gone: no account', (await ask(NUMBER)).status === 401);
        await prepare({ eventId: party.id, apply: true });
        const third = await m.WebsiteClient.findOne({ where: { mobile: NUMBER } });
        made.push(third.id);
        await ask(NUMBER);
        ok('...and the tool makes both again', (await enter(NUMBER, CODE)).status === 200 && await m.EventParticipant.count({ where: { event_id: party.id } }) === 1);

        /* ── off ── */
        await ask(NUMBER);
        delete process.env.PLAY_REVIEW_CODE_HASH;
        ok('switched off while a login waits: refused', (await enter(NUMBER, CODE)).status === 400);
        const offs = {
            'nothing set': [undefined, undefined], 'only the number': [`+91${NUMBER}`, undefined], 'only the hash': [undefined, HASH],
            'no country code': [NUMBER, HASH], 'spaces inside': [`+91 ${NUMBER}`, HASH], 'too short': ['+9112345', HASH],
            'two numbers': [`+91${NUMBER},+91${other.mobile}`, HASH], 'the plain code instead of a hash': [`+91${NUMBER}`, CODE],
            'a cut hash': [`+91${NUMBER}`, HASH.slice(0, -1)], 'a weak hash': [`+91${NUMBER}`, HASH.replace('$10$', '$04$')],
        };
        for (const [label, [mobile, hash]] of Object.entries(offs)) {
            delete process.env.PLAY_REVIEW_MOBILE; delete process.env.PLAY_REVIEW_CODE_HASH;
            if (mobile) process.env.PLAY_REVIEW_MOBILE = mobile;
            if (hash) process.env.PLAY_REVIEW_CODE_HASH = hash;
            sent.length = 0;
            const r = await ask(NUMBER); // eslint-disable-line no-await-in-loop
            const v = await enter(NUMBER, CODE); // eslint-disable-line no-await-in-loop
            ok(`off (${label}): an ordinary login, the review code is refused`, review.config() === null && r.status === 200 && sent.length === 1 && v.status === 400, [r, v]);
        }

        const all = written.join('');
        ok('the use is in the log', /\[play-review\] login with the fixed code: website_client \d+/.test(all));
        ok('neither the code nor the hash is in any log', !all.includes(CODE) && !all.includes(HASH));
        ok('nothing tried to leave this PC', blocked.length === 0, blocked);
    } catch (e) {
        failed += 1; process.exitCode = 1;
        process.stdout.write(`ERROR ${e.stack}\n`);
    } finally {
        const ids = made.length ? made : [0];
        const q = (sql) => m.sequelize.query(sql, { replacements: { ids, ev: events.length ? events : [0], phones } }).catch((e) => process.stdout.write(`ERROR clean-up ${e.message}\n`));
        await new Promise((r) => { setTimeout(r, 800); });
        await q('DELETE FROM event_participants WHERE event_id IN (:ev) OR participant_client_id IN (:ids)');
        await q('DELETE FROM events WHERE id IN (:ev)');
        for (const t of ['client_sessions', 'client_two_factor', 'client_backup_codes', 'client_deletion_codes', 'client_notifications']) {
            if ((await m.sequelize.query('SHOW TABLES LIKE :t', { replacements: { t } }))[0].length) await q(`DELETE FROM ${t} WHERE website_client_id IN (:ids)`); // eslint-disable-line no-await-in-loop
        }
        await q('DELETE FROM signup_otps WHERE mobile IN (:phones)');
        await q('DELETE FROM website_clients WHERE id IN (:ids)');
        ok('nothing is left behind', !(await m.WebsiteClient.count({ where: { id: ids }, paranoid: false })) && !(await m.Event.count({ where: { id: events }, paranoid: false })));
        process.stdout.write(`\n${passed} passed, ${failed} failed\n`);
        server.close();
        await m.sequelize.close();
        process.exit();
    }
})();
