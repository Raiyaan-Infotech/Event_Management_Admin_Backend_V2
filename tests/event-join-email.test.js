/**
 * A new participant joins a public event with a code sent to their EMAIL (2026-12-24): the account
 * cases, that a typed mobile never reaches anybody else's account or entry, the code and ticket
 * rules, limits, and the endpoints of installed app versions. Local database, no server needed.
 * No email leaves the machine: Amazon SES is switched off here and the mail goes to a catcher on
 * this computer. Makes its own host and events and deletes every row it makes.
 *
 *   node tests/event-join-email.test.js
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
const eventQr = require('../src/utils/eventQr');
const participants = require('../src/services/clientParticipant.service');
const rsvps = require('../src/services/clientRsvp.service');
const trigger = require('../src/services/notificationTrigger.service');
const logger = require('../src/utils/logger');
const { ensureEventJoinEmail } = require('../src/database/ensureEventJoinEmail');
const catcher = require('./helpers/smtpCatcher');

const { Op } = m.Sequelize;
const TAG = `qa-join-email-${Date.now()}`;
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
    await ensureEventJoinEmail();
    ok('second start changes nothing', (await ensureEventJoinEmail()) === false);

    const welcomes = [];
    trigger.triggerWelcomeInvitation = async (x) => { welcomes.push(x.guest.id); };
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
                'x-forwarded-for': sameIp || `10.78.${ip >> 8}.${ip & 255}`,
                ...(token ? { authorization: `Bearer ${token}` } : {}),
            },
        });
        const json = await r.json().catch(() => null);
        return { status: r.status, data: json?.data, message: json?.message };
    };

    let host, open, other, hidden, small;
    const qr = (e) => eventQr.encrypt(eventQr.buildPayload(e));
    const J = '/public/events/join/email';
    const ask = (email, e = open, o) => call(`${J}/request`, { token: qr(e), email }, o);
    const verify = (email, otp, e = open, o) => call(`${J}/verify`, { token: qr(e), email, otp }, o);
    const confirm = (email, ticket, form = {}, e = open) => call(`${J}/confirm`, {
        token: qr(e), email, join_ticket: ticket, name: 'QA Guest', mobile: '6001112223', dial_code: '+91', ...form,
    });
    const sentTo = (email) => mail.mails.filter((x) => x.to.includes(email));
    const decoded = (x) => x.raw.replace(/=\n/g, '').replace(/=3D/g, '=');
    const codeIn = (email) => /<strong>Code:<\/strong>\s*(\d{6})/.exec(decoded(sentTo(email).at(-1) || { raw: '' }))?.[1];
    const not = (code) => String((Number(code) + 1) % 1000000).padStart(6, '0');
    const row = (email, e = open) => m.EventJoinEmailCode.findOne({ where: { event_id: e.id, email } });
    const cooled = (email) => sql('UPDATE event_join_email_codes SET last_sent_at = last_sent_at - INTERVAL 2 MINUTE WHERE email = ?', [email]);
    /** request + verify; returns the verify answer. */
    const proven = async (email, e = open) => { await ask(email, e); return verify(email, codeIn(email), e); };
    const joinBy = async (email, form, e = open) => confirm(email, (await proven(email, e)).data?.join_ticket, form, e);
    const byEmail = (email) => m.WebsiteClient.unscoped().findOne({ where: { email } });
    const entries = (e, where = {}) => m.EventParticipant.findAll({ where: { event_id: e.id, ...where } });

    const made = [];
    let n = 0;
    const phone = () => { n += 1; return `600${String(Date.now()).slice(-5)}${String(n).padStart(2, '0')}`; };
    const account = async (name, extra = {}) => {
        const c = await m.WebsiteClient.create({
            name: `QA ${name}`, email: addr(name), dial_code: '+91', mobile: phone(),
            vendor_id: 1, company_id: 1, source: 'website', is_active: 1, ...extra,
        });
        made.push(c.id);
        return c;
    };
    const plain = async (id) => JSON.stringify(await m.WebsiteClient.unscoped().findByPk(id, { raw: true, paranoid: false }));
    let configId = null, planId = null;

    try {
        [configId] = await m.sequelize.query(
            `INSERT INTO email_configs (name, driver, host, port, encryption, from_name, from_email, is_default, is_active, created_at, updated_at)
             VALUES (?, 'smtp', '127.0.0.1', ?, 'none', 'EventInvit', 'qa@example.test', 1, 1, NOW(), NOW())`,
            { replacements: [TAG, mail.port], type: m.Sequelize.QueryTypes.INSERT },
        );
        host = await account('host');
        const make = (name, extra = {}) => m.Event.create({
            website_client_id: host.id, company_id: 1, name: `${TAG} ${name}`, status: 'upcoming', privacy: 'public',
            start_date: '2027-02-01', end_date: '2027-02-02', ...extra,
        });
        open = await make('open'); other = await make('other'); hidden = await make('hidden', { privacy: 'private' }); small = await make('small');

        /* ── A new person ── */
        const newbie = addr('new');
        const typed = phone();
        const asked = await ask(`  ${newbie.toUpperCase()} `);
        ok('request: 200, says delivered, no code in the answer', asked.status === 200 && asked.data.delivered === true
            && asked.data.expires_in === 600 && asked.data.resend_in === 60 && !/dev_code|\d{6}/.test(JSON.stringify(asked.data)), asked);
        const code = codeIn(newbie);
        ok('one email, to that address only, with a 6-digit code', mail.mails.length === 1 && sentTo(newbie).length === 1 && Boolean(code));
        ok('it is the "Join code" template and names the event', /Your EventInvit join code/.test(sentTo(newbie)[0].raw) && decoded(sentTo(newbie)[0]).includes(open.name));
        ok('the subject does not show the code', !new RegExp(`Subject:.*${code}`).test(sentTo(newbie)[0].raw));
        ok('the code is stored hashed', /^\$2/.test((await row(newbie)).code_hash));
        const wrong = await verify(newbie, not(code));
        ok('OTP_ACCEPT_ANY does not apply: a wrong code is refused', wrong.status === 400 && /not correct. 4 attempts left/.test(wrong.message), wrong);
        const good = await verify(` ${newbie.toUpperCase()}`, ` ${code} `);
        ok('the right code gives a ticket, not a session', good.status === 200 && good.data.join_ticket.length === 64
            && good.data.existing_account === false && !good.data.access_token, good);
        ok('no account and no participant exist before Confirm', !(await byEmail(newbie)) && !(await entries(open)).length);
        ok('the ticket is stored hashed', (await row(newbie)).ticket_hash !== good.data.join_ticket);
        const again = await verify(newbie, code);
        ok('a used code does not work again', again.status === 400 && /request a code first/.test(again.message), again);

        const inn = await confirm(newbie, good.data.join_ticket, { mobile: typed, gender: 'female', relationship: 'Friend', food_preference: 'Veg', special_request: 'Window' });
        ok('Confirm: 201, joined, with a session', inn.status === 201 && inn.data.created === true && Boolean(inn.data.access_token && inn.data.refresh_token) && inn.data.event.id === open.id, inn);
        const acc = await byEmail(newbie);
        ok('the account: email verified, name and gender filled', acc && acc.email_verified === 1 && acc.name === 'QA Guest' && acc.gender === 'female' && acc.is_active === 1);
        ok('the typed mobile is NOT on the account, nor verified', acc.mobile === null && acc.mobile_verified === 0);
        const [entry] = await entries(open);
        ok('one participant, linked to it, with the form', (await entries(open)).length === 1 && Number(entry.participant_client_id) === acc.id
            && entry.relationship === 'Friend' && entry.dietary_preference === 'Veg' && entry.special_requirements === 'Window' && entry.email === newbie);
        ok('the typed mobile is on it as unverified only', entry.mobile === null && entry.unverified_mobile === typed && entry.dial_code === '+91');
        ok('a direct joiner: no guest row', entry.guest_id === null && entry.invite_source === 'qr' && !(await m.Guest.count({ where: { event_id: open.id } })));
        ok('one Welcome message', welcomes.filter((x) => x === entry.id).length === 1);
        const session = { token: inn.data.access_token };
        const me = await call('/client/me', null, session);
        ok('signed in: /client/me', me.status === 200 && me.data.client.id === acc.id && Number(me.data.client.mobile_verified) === 0, me);
        const mine = await call('/client/events/joined', null, session);
        const mineIds = (mine.data?.events || []).map((e) => e.id);
        ok('My Events shows that event and no other', mineIds.join() === String(open.id), mine);

        const list = await participants.listParticipants(host.id, { event_id: open.id });
        ok('the organizer sees the number, marked unverified', list.rows[0].mobile === typed && list.rows[0].mobile_unverified === true && list.rows[0].invite_status === 'direct', list.rows[0]);
        ok('...and finds the person by it', (await participants.listParticipants(host.id, { event_id: open.id, search: typed })).rows.length === 1);
        const board = (await rsvps.getById(host.id, entry.id)).rsvp;
        ok('...and on the RSVP screen', board.guest.mobile === typed && board.guest.mobile_unverified === true, board);

        /* ── Asking twice ── */
        const replay = await confirm(newbie, good.data.join_ticket, { mobile: typed });
        ok('Confirm again (lost answer): same account, no second entry', replay.status === 200 && replay.data.client.id === acc.id && (await entries(open)).length === 1, replay);
        await sql('UPDATE event_join_email_codes SET ticket_expires_at = NOW() - INTERVAL 1 DAY WHERE email = ?', [newbie]);
        const stale = await confirm(newbie, good.data.join_ticket);
        ok('an old ticket is refused and says to verify again', stale.status === 412, stale);
        const rescan = await call('/client/events/join', { token: qr(open), guest_count: 0 }, session);
        ok('scanning again later: the same entry, details kept', rescan.status === 200 && (await entries(open)).length === 1
            && (await entries(open))[0].relationship === 'Friend' && (await entries(open))[0].unverified_mobile === typed, rescan);

        const twin = addr('twin');
        const twinTicket = (await proven(twin)).data.join_ticket;
        const six = await Promise.all(Array.from({ length: 6 }, () => confirm(twin, twinTicket)));
        ok('6 Confirms at once: all answered, one account, one entry', six.every((x) => x.status < 300)
            && (await m.WebsiteClient.count({ where: { email: twin } })) === 1 && (await entries(open, { email: twin })).length === 1, six.map((x) => [x.status, x.message]));
        ok('...one is "joined", one Welcome message', six.filter((x) => x.status === 201).length === 1
            && welcomes.filter((x) => x === six[0].data.guest?.id).length <= 1 && new Set(welcomes).size === welcomes.length, six.map((x) => x.status));
        const nomob = await account('nomob', { mobile: null });
        const nmTicket = (await proven(nomob.email)).data.join_ticket;
        const pair = await Promise.all([confirm(nomob.email, nmTicket), confirm(nomob.email, nmTicket), confirm(nomob.email, nmTicket)]);
        ok('the same for an existing account without a mobile', pair.every((x) => x.status < 300) && (await entries(open, { participant_client_id: nomob.id })).length === 1, pair.map((x) => [x.status, x.message]));
        const race = addr('race');
        await ask(race);
        const both = await Promise.all([verify(race, codeIn(race)), verify(race, codeIn(race))]);
        ok('the right code used twice at once gives one ticket', both.filter((x) => x.status === 200).length === 1, both.map((x) => x.status));

        /* ── The email already has an account ── */
        const known = await account('known', { name: 'QA Known', gender: 'male', avatar_url: '/uploads/x.png' });
        const knownBefore = await plain(known.id);
        const k = await proven(known.email);
        ok('known email: told so only after the right code', k.status === 200 && k.data.existing_account === true, k);
        const kin = await confirm(known.email, k.data.join_ticket, { name: 'Somebody Else', gender: 'female', mobile: phone() });
        ok('joins as that account', kin.status === 201 && kin.data.client.id === known.id, kin);
        const strip = (s) => { const o = JSON.parse(s); for (const f of ['email_verified', 'last_login_at', 'updated_at']) delete o[f]; return JSON.stringify(o); };
        ok('nothing on the account changed (name, gender, mobile, photo)', strip(await plain(known.id)) === strip(knownBefore));
        const [kEntry] = await entries(open, { participant_client_id: known.id });
        ok('the entry carries the account\'s own mobile, not the typed one', kEntry.mobile === known.mobile && kEntry.unverified_mobile === null);
        ok('...already joined: a second join updates that entry', (await joinBy(known.email, { relationship: 'Uncle' }).then(async (x) => { if (x.status !== 200) { await cooled(known.email); return joinBy(known.email, { relationship: 'Uncle' }); } return x; })).status === 200
            && (await entries(open, { participant_client_id: known.id })).length === 1);

        /* ── The typed mobile belongs to somebody ── */
        const owner = await account('owner');
        const ownerBefore = await plain(owner.id);
        await m.EventParticipant.create({ event_id: open.id, website_client_id: host.id, company_id: 1, name: 'Owner Entry', mobile: owner.mobile, participant_client_id: owner.id, relationship: 'Brother' });
        const listed = phone();
        const g = await m.Guest.create({ website_client_id: host.id, event_id: open.id, name: 'Listed Guest', mobile: listed, dial_code: '+91', invited_at: new Date() });
        const gHidden = await m.Guest.create({ website_client_id: host.id, event_id: hidden.id, name: 'Listed Guest', mobile: listed, dial_code: '+91', invited_at: new Date() });
        const hostAdded = phone();
        await m.EventParticipant.create({ event_id: open.id, website_client_id: host.id, company_id: 1, name: 'Host Added', mobile: hostAdded, relationship: 'Cousin' });

        const thief = addr('thief');
        const t = await joinBy(thief, { mobile: owner.mobile, name: 'Thief' });
        ok("another account's mobile: joins as a new account, not that one", t.status === 201 && t.data.client.id !== owner.id && t.data.client.mobile === null, t);
        ok('...the answer does not say the number is known', !/mobile|number|account/i.test(t.message) && !JSON.stringify(t.data).includes(owner.mobile), t.message);
        ok('...that account is untouched', (await plain(owner.id)) === ownerBefore);
        const ownerEntry = (await entries(open, { mobile: owner.mobile }));
        ok('...its entry is untouched', ownerEntry.length === 1 && ownerEntry[0].name === 'Owner Entry' && ownerEntry[0].relationship === 'Brother' && Number(ownerEntry[0].participant_client_id) === owner.id);
        const tEvents = await call('/client/events/joined', null, { token: t.data.access_token });
        ok('...and My Events opens nothing of that person', (tEvents.data.events || []).map((e) => e.id).join() === String(open.id), tEvents.data);

        const spy = await joinBy(addr('spy'), { mobile: listed, name: 'Spy' });
        const [spyEntry] = await entries(open, { participant_client_id: spy.data.client.id });
        ok("a listed guest's mobile: not linked to that guest", spy.status === 201 && spyEntry.guest_id === null && spyEntry.name === 'Spy');
        const spyEvents = await call('/client/events/joined', null, { token: spy.data.access_token });
        ok('...the private event they are invited to does not appear', !(spyEvents.data.events || []).some((e) => e.id === hidden.id), spyEvents.data);
        const access = await call('/client/events/join/access', { token: qr(hidden) }, { token: spy.data.access_token });
        ok('...and cannot be entered', access.status === 200 && access.data.allowed === false, access);
        ok('...nor joined', (await call('/client/events/join', { token: qr(hidden), mobile: listed }, { token: spy.data.access_token })).status === 403);
        const claim = await joinBy(addr('claim'), { mobile: hostAdded, name: 'Claimer' });
        const added = await entries(open, { mobile: hostAdded });
        ok('a participant the host added by hand is not taken over', claim.status === 201 && added.length === 1 && added[0].name === 'Host Added' && added[0].participant_client_id === null);

        // The number's real owner signs in later: they must not land in, or see, the other person's account.
        const later = phone();
        const first = await joinBy(addr('first'), { mobile: later, name: 'First' });
        const old1 = await call('/public/events/join/otp/request', { token: qr(open), mobile: later, name: 'Real Owner' });
        const old2 = await call('/public/events/join/otp/verify', { mobile: later, otp: '123456' });
        ok('installed app versions: the phone code still joins, as its own account', old1.status === 200 && old1.data.account_created === true && old2.status === 200
            && old2.data.client.id !== first.data.client.id && Boolean(old2.data.access_token), [old1, old2.status]);
        if (old2.data?.client) made.push(old2.data.client.id);
        const old3 = await call('/client/events/join', { token: qr(open), name: 'Real Owner', guest_count: 0 }, { token: old2.data.access_token });
        const fEntry = await entries(open, { participant_client_id: first.data.client.id });
        ok('...with its own entry; the first person keeps theirs', old3.status === 201 && fEntry.length === 1 && fEntry[0].name === 'First'
            && (await entries(open, { participant_client_id: old2.data.client.id }))[0].mobile === later, old3);

        const e1 = await account('both');
        const mix = await joinBy(e1.email, { mobile: owner.mobile });
        ok('email of one account, mobile of another: the email decides', mix.status === 201 && mix.data.client.id === e1.id
            && (await entries(open, { participant_client_id: e1.id }))[0].mobile === e1.mobile && (await plain(owner.id)) === ownerBefore, mix);

        /* ── The organizer saves the entry without touching the number ── */
        const tEntry = (await entries(open, { participant_client_id: t.data.client.id }))[0];
        await participants.updateParticipant(host.id, tEntry.id, { mobile: owner.mobile, dial_code: '+91', table_number: '7' });
        const saved = await m.EventParticipant.findByPk(tEntry.id);
        ok('saving a table number does not make the typed number trusted', saved.table_number === '7' && saved.mobile === null && Number(saved.participant_client_id) === t.data.client.id, saved);
        await rsvps.update(host.id, tEntry.id, { mobile: owner.mobile, dial_code: '+91', party_size: 2 });
        ok('...the same on the RSVP screen', (await m.EventParticipant.findByPk(tEntry.id)).mobile === null);

        /* ── Accounts that may not be opened ── */
        const off = await account('off', { is_active: 0 }), blocked = await account('blocked', { is_active: 2 });
        const offAsk = await ask(off.email);
        const newAsk = await ask(addr('plain'));
        ok('request answers the same for a known, an inactive and an unknown email', offAsk.status === 200 && JSON.stringify(offAsk.data) === JSON.stringify(newAsk.data) && offAsk.message === newAsk.message);
        const offTry = await verify(off.email, codeIn(off.email));
        ok('inactive account: refused after the right code, no ticket', offTry.status === 403 && /not active/.test(offTry.message) && !offTry.data, offTry);
        ok('blocked account: the same', (await proven(blocked.email)).status === 403);
        const tfa = await account('tfa');
        await m.ClientTwoFactor.create({ website_client_id: tfa.id, is_enabled: true, secret_enc: 'x', secret: 'x', confirmed_at: new Date() });
        const tfaTry = await proven(tfa.email);
        ok('two-factor account: not opened by an email code', tfaTry.status === 403 && /two-step/.test(tfaTry.message) && !tfaTry.data, tfaTry);
        const stops = await account('stops');
        const sTicket = (await proven(stops.email)).data.join_ticket;
        await m.WebsiteClient.update({ is_active: 0 }, { where: { id: stops.id } });
        ok('switched off between the code and Confirm: refused', (await confirm(stops.email, sTicket)).status === 403 && !(await entries(open, { participant_client_id: stops.id })).length);
        const gone = await account('gone');
        await gone.destroy();
        const back = await joinBy(gone.email);
        ok('deleted account: a fresh account, the old one stays deleted', back.status === 201 && back.data.client.id !== gone.id
            && (await m.WebsiteClient.unscoped().findByPk(gone.id, { paranoid: false })).deleted_at !== null, back);
        await account('accent', { email: `${TAG}-jose@example.test` });
        const look = `${TAG}-josé@example.test`;
        await ask(look); // the catcher cannot read this address, so the code is set by hand
        await m.EventJoinEmailCode.update({ code_hash: await require('bcryptjs').hash('123456', 4) }, { where: { event_id: open.id, email: look } });
        const accent = await verify(look, '123456');
        ok('a look-alike address (é for e) does not open the account', accent.status === 400 && /cannot be used/.test(accent.message) && !accent.data, accent);
        const own = await joinBy(host.email, { mobile: phone() });
        ok('the host by their own email: joins as the host account', own.status === 201 && own.data.client.id === host.id, own);
        const [v] = await sql('SELECT id FROM vendors WHERE id <> 1 LIMIT 1');
        if (v) {
            const far = await account('far', { vendor_id: v.id });
            const r = await joinBy(far.email);
            ok("another vendor's account is not opened", r.status === 201 && r.data.client.id !== far.id, r);
        } else console.info('SKIP  another vendor (only one locally)');

        /* ── Never across flows, events or addresses ── */
        const a = await account('a'), b = addr('b');
        await ask(a.email); await ask(b);
        const codeA = codeIn(a.email), codeB = codeIn(b);
        ok("another address's code is refused", codeA === codeB || (await verify(b, codeA)).status === 400);
        ok('the code of one event does not work for another', (await verify(a.email, codeA, other)).status === 400);
        ok('a join code does not sign in', (await call('/public/website-clients/login/email/verify', { email: a.email, otp: codeA })).status === 400);
        await call('/public/website-clients/login/email/request', { email: a.email });
        const loginCode = codeIn(a.email);
        ok('a login code does not join', loginCode === codeA || (await verify(a.email, loginCode)).status === 400);
        const aTicket = (await verify(a.email, codeA)).data?.join_ticket;
        ok("a's own code still works after all that", Boolean(aTicket));
        ok('the ticket of one event does not work for another', (await confirm(a.email, aTicket, {}, other)).status === 412);
        ok('...nor for another address', (await confirm(b, aTicket)).status === 412);
        for (const bad of [undefined, '', 'x', { $ne: '' }, 'f'.repeat(64)]) {
            const r = await confirm(a.email, bad);
            ok(`a made-up ticket (${JSON.stringify(bad)?.slice(0, 12)}) is refused`, r.status === 412, r);
        }
        ok('nothing was made by these', !(await byEmail(b)) && !(await entries(other)).length);
        const noName = await confirm(a.email, aTicket, { name: ' ' }), noMob = await confirm(a.email, aTicket, { mobile: '12' });
        ok('name and mobile are still required', noName.status === 400 && /name/.test(noName.message) && noMob.status === 400 && /mobile/.test(noMob.message));

        /* ── Resend, expiry, tries ── */
        const d = addr('d');
        const two = await Promise.all([ask(d), ask(d)]);
        ok('two requests at once send one email', two.filter((x) => x.status === 200).length === 1 && sentTo(d).length === 1, two);
        const soon = await ask(d);
        ok('a new code within 60 s is refused with the wait', soon.status === 400 && /Please wait \d+ seconds/.test(soon.message), soon);
        const one = codeIn(d);
        await cooled(d);
        ok('after the wait a new code is sent and cancels the old one', (await ask(d)).status === 200 && (codeIn(d) === one || (await verify(d, one)).status === 400));
        await sql('UPDATE event_join_email_codes SET expires_at = NOW() - INTERVAL 1 DAY WHERE email = ?', [d]);
        const late = await verify(d, codeIn(d));
        ok('an expired code is refused', late.status === 400 && /expired/.test(late.message), late);
        await cooled(d); await ask(d);
        const burst = await Promise.all(Array.from({ length: 8 }, () => verify(d, not(codeIn(d)))));
        ok('8 wrong guesses at once count as 5 at most', burst.every((x) => x.status === 400) && (await row(d)).attempts === 5);
        const locked = await verify(d, codeIn(d));
        ok('after 5 wrong tries even the right code is refused', locked.status === 400 && /Too many incorrect/.test(locked.message), locked);
        const f = addr('f');
        const five = [];
        for (let i = 0; i < 5; i += 1) { five.push((await ask(f)).status); await cooled(f); }
        const sixth = await ask(` ${f.toUpperCase()}`);
        ok('5 codes an hour to one address, from any IP', five.every((s) => s === 200) && sixth.status === 429 && sentTo(f).length === 5, { five, sixth });
        const tries = [];
        for (let i = 0; i < 11; i += 1) tries.push((await verify(addr('nobody'), '123456', open, { sameIp: '10.78.250.1' })).status);
        ok('10 wrong tries from one IP, then 429', tries.slice(0, 10).every((s) => s === 400) && tries[10] === 429, tries);
        for (const bad of ['', 'abc', 'a@b', { $ne: '' }, ['x@y.zz'], `${'x'.repeat(250)}@example.test`]) {
            ok(`not an email (${JSON.stringify(bad).slice(0, 20)}): 400`, (await ask(bad)).status === 400);
        }

        /* ── Which event ── */
        const mails = mail.mails.length;
        const priv = await ask(addr('p'), hidden);
        ok('private event: refused, pointed to the mobile number', priv.status === 400 && /private event/.test(priv.message) && /mobile/.test(priv.message), priv);
        ok('...the phone way still works there', (await call('/public/events/join/otp/request', { token: qr(hidden), mobile: host.mobile })).status === 200);
        await m.Event.update({ status: 'cancelled' }, { where: { id: other.id } });
        ok('cancelled event: refused', (await ask(addr('p'), other)).status === 400);
        const dead = await call(`${J}/request`, { token: eventQr.encrypt(eventQr.buildPayload({ id: 4294967000 })), email: addr('p') });
        ok('deleted event: 410 (404 means an older server)', dead.status === 410, dead);
        ok('not a QR code: refused', (await call(`${J}/request`, { token: 'EVQ1.x', email: addr('p') })).status === 400);
        ok('none of these sent an email', mail.mails.length === mails);

        // Ended: as before, still possible (people come for the photos).
        await m.Event.update({ status: 'upcoming', start_date: '2026-01-01', end_date: '2026-01-02' }, { where: { id: other.id } });
        ok('ended event: unchanged, still possible', (await joinBy(addr('ended'), {}, other)).status === 201);

        // Full: one place, taken between the code and Confirm.
        const [plan] = await sql('SELECT * FROM subscription_plans WHERE deleted_at IS NULL LIMIT 1').catch(async () => sql('SELECT * FROM subscription_plans LIMIT 1'));
        if (plan) {
            const cols = Object.keys(plan).filter((c) => c !== 'id');
            const vals = cols.map((c) => (c === 'max_rsvp_per_event' ? 1 : ['slug', 'code', 'name'].includes(c) ? `${TAG}` : plan[c] !== null && typeof plan[c] === 'object' && !(plan[c] instanceof Date) ? JSON.stringify(plan[c]) : plan[c]));
            [planId] = await m.sequelize.query(`INSERT INTO subscription_plans (${cols.map((c) => `\`${c}\``).join()}) VALUES (${cols.map(() => '?').join()})`, { replacements: vals, type: m.Sequelize.QueryTypes.INSERT });
            await m.Event.update({ subscription_plan_id: planId }, { where: { id: small.id } });
            const l = (await proven(addr('l'), small)).data, r = (await proven(addr('r'), small)).data;
            const last = await Promise.all([confirm(addr('l'), l.join_ticket, {}, small), confirm(addr('r'), r.join_ticket, {}, small)]);
            ok('last place, two people at once: one joins, one is told it is full', last.map((x) => x.status).sort().join() === '201,400' && last.some((x) => /full/.test(x.message)), last.map((x) => [x.status, x.message]));
            const loser = last[0].status === 400 ? addr('l') : addr('r'), winner = last[0].status === 400 ? addr('r') : addr('l');
            ok('...and no account is left without its participant', !(await byEmail(loser)) && (await entries(small)).length === 1);
            const full = await proven(addr('q'), small);
            ok('full event, new person: told right after the code', full.status === 400 && /full/.test(full.message), full);
            await cooled(winner);
            ok('...somebody already on it gets back in', (await joinBy(winner, {}, small)).status === 200 && (await entries(small)).length === 1);
        } else console.info('SKIP  full event (no plan locally)');
        await m.EventParticipant.update({ is_blocked: true }, { where: { event_id: open.id, participant_client_id: known.id } });
        await m.EventParticipant.update({ is_blocked: true }, { where: { event_id: open.id, participant_client_id: nomob.id } });
        await cooled(nomob.email);
        const bl = await joinBy(nomob.email);
        ok('blocked by the organizer: cannot come back in by email', bl.status === 403 && (await entries(open, { participant_client_id: nomob.id })).length === 1, bl);

        /* ── Signed in by email, joining a second event ── */
        const second = await call('/client/events/join', { token: qr(other), name: 'QA Guest', mobile: owner.mobile, guest_count: 0 }, session);
        const sEntry = await entries(other, { participant_client_id: acc.id });
        ok('second event, signed in: the typed mobile is unverified there too', second.status === 201 && sEntry.length === 1 && sEntry[0].mobile === null && sEntry[0].unverified_mobile === owner.mobile, second);
        const okPhone = await call('/client/events/join', { token: qr(other), mobile: owner.mobile, guest_count: 0 }, { token: kin.data.access_token });
        ok('an account WITH a mobile: a number in the body is ignored, as before', okPhone.status === 201 && (await entries(other, { participant_client_id: known.id }))[0].mobile === known.mobile, okPhone);

        /* ── Template off, mail server down ── */
        const h = addr('h');
        await m.NotificationTemplate.update({ is_active: 0 }, { where: { trigger_key: 'event_join_code' } });
        const simple = await ask(h);
        await m.NotificationTemplate.update({ is_active: 1 }, { where: { trigger_key: 'event_join_code' } });
        ok('template switched off: the code still goes out', simple.status === 200 && />\d{6}</.test(decoded(sentTo(h)[0])), simple);
        await cooled(h);
        await sql('UPDATE email_configs SET port = 1 WHERE id = ?', [configId]);
        const down = await ask(h);
        ok('sending failed: said so (503), not "code sent"', down.status === 503 && /could not send/.test(down.message), down);
        ok('...no live code is left', (await row(h)).code_hash === null);
        await sql('UPDATE email_configs SET port = ? WHERE id = ?', [mail.port, configId]);
        ok('...and the guest may try again at once', (await ask(h)).status === 200);

        await sql('UPDATE event_join_email_codes SET updated_at = NOW() - INTERVAL 3 DAY WHERE email = ?', [race]);
        await ask(addr('z')); await sleep(300);
        ok('addresses of people who never finished are forgotten', !(await row(race)));
        const codes = mail.mails.map((x) => /(?:Code:<\/strong>\s*|letter-spacing:6px">)(\d{6})/.exec(decoded(x))?.[1]).filter(Boolean);
        ok('no code and no ticket is written to the log', codes.length > 20 && !codes.some((x) => logs.join('\n').includes(x)) && !logs.join('\n').includes(good.data.join_ticket), codes.length);
        ok('no email went to a real address', mail.mails.every((x) => x.to.every((y) => y.endsWith('@example.test'))), [...new Set(mail.mails.flatMap((x) => x.to).filter((y) => !y.endsWith('@example.test')).map((y) => y.replace(/^[^@]+/, '...')))]);
    } finally {
        await sleep(300);
        if (configId) await sql('DELETE FROM email_configs WHERE id = ?', [configId]);
        const events = [open, other, hidden, small].filter(Boolean).map((e) => e.id);
        const mine = (await m.WebsiteClient.unscoped().findAll({ where: { [Op.or]: [{ id: made.length ? made : 0 }, { email: { [Op.like]: `${TAG}%` } }] }, attributes: ['id'], paranoid: false })).map((c) => c.id);
        if (events.length) {
            await sql('DELETE FROM event_participants WHERE event_id IN (?)', [events]);
            await sql('DELETE FROM guests WHERE event_id IN (?)', [events]);
            await sql('DELETE FROM events WHERE id IN (?)', [events]);
        }
        if (planId) await sql('DELETE FROM subscription_plans WHERE id = ?', [planId]);
        if (mine.length) {
            await sql('DELETE FROM client_two_factor WHERE website_client_id IN (?)', [mine]).catch(() => {});
            await m.ClientSession.destroy({ where: { website_client_id: mine }, force: true });
            await sql('DELETE FROM website_clients WHERE id IN (?)', [mine]);
        }
        await sql("DELETE FROM rate_limit_hits WHERE rl_key LIKE '%:10.78.%' OR rl_key LIKE 'join-email-code:%' OR rl_key LIKE 'email-code:%'");
        ok('cleanup', (await m.WebsiteClient.unscoped().count({ where: { email: { [Op.like]: `${TAG}%` } }, paranoid: false })) === 0
            && (await m.EventJoinEmailCode.count({ where: { email: { [Op.like]: `${TAG}%` } } })) === 0
            && (await m.Event.count({ where: { name: { [Op.like]: `${TAG}%` } }, paranoid: false })) === 0);
        await new Promise((r) => { server.close(r); });
        await mail.close();
    }
})().catch((e) => { console.error('ERROR', e); process.exitCode = 1; }).finally(async () => {
    console.info(`\n${passed} passed, ${failed} failed`);
    await m.sequelize.close();
    process.exit();
});
