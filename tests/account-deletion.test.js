/**
 * Deleting an account (2026-12-24): app Settings, client portal and the public page.
 *
 *   node tests/account-deletion.test.js
 *
 * Runs its own copy of the app on a free port, on the LOCAL database. Nothing leaves this PC
 * (helpers/offline.js; the code senders are replaced). A row is made in every table that can name an
 * account, for the person who leaves AND for somebody who stays: the first must be gone, the second
 * unchanged to the last value. Every row and file is removed again; table counts are compared.
 */
const { blocked, proveOff } = require('./helpers/offline');
process.env.OTP_ACCEPT_ANY = 'true'; // must never delete an account

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const app = require('../src/app');
const m = require('../src/models');
const whatsapp = require('../src/services/msg91Whatsapp.service');
const sms = require('../src/services/msg91Sms.service');
const mailer = require('../src/services/emailSender.service');
const twoFactor = require('../src/services/clientTwoFactor.service');
const { COLUMNS, NAME } = require('../src/services/accountErasure.service');
const { UPLOADS_ROOT } = require('../src/utils/uploadPath');
const { checkMobile } = require('../src/utils/phone');

const { sequelize } = m;
const VENDOR = Number(process.env.WEBSITE_CLIENT_DEFAULT_VENDOR_ID || 1);
const STAMP = `qa-del-${Date.now()}`;
const PASSWORD = 'Delete@123';
let passed = 0; let failed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else { failed += 1; process.exitCode = 1; }
    console.info(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : (JSON.stringify(extra) || '').slice(0, 600)}`);
};
const section = (t) => console.info(`\n== ${t}`);
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

const codes = []; const mails = [];
let delivers = true;
whatsapp.sendOtp = async (msg) => {
    if (!delivers) return { delivered: false, reason: 'test' };
    codes.push(msg);
    return { delivered: true };
};
sms.sendOtp = async () => ({ delivered: false, reason: 'test' });
mailer.sendDirect = async (mail) => { if (!delivers) throw new Error('test'); mails.push(mail); return { success: true }; };

const rowsOf = (sql, replacements) => sequelize.query(sql, { replacements, type: sequelize.QueryTypes.SELECT });

(async () => {
    proveOff();
    await require('../src/database/ensureAccountDeletion').ensureAccountDeletion();
    const tables = (await rowsOf("SELECT TABLE_NAME t FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'")).map((r) => r.t)
        .filter((t) => !/rate_limit/.test(t));
    const counts = async () => Object.fromEntries((await rowsOf(tables.map((t) => `SELECT '${t}' t, COUNT(*) n FROM \`${t}\``).join(' UNION ALL '))).map((r) => [r.t, Number(r.n)]));
    const before = await counts();
    const schema = {};
    for (const c of await rowsOf(`SELECT TABLE_NAME t, COLUMN_NAME c, DATA_TYPE y, COLUMN_TYPE f, IS_NULLABLE n, COLUMN_DEFAULT d, EXTRA e, COLUMN_KEY k
        FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() ORDER BY ORDINAL_POSITION`)) (schema[c.t] ??= []).push(c);

    const server = http.createServer(app);
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    let ip = 0;
    const call = async (method, url, body, token, from) => {
        ip += 1;
        const r = await fetch(`${base}${url}`, {
            method, body: body === undefined ? undefined : JSON.stringify(body),
            headers: {
                'content-type': 'application/json', 'x-client': 'flutter', 'x-forwarded-for': from || `10.77.${ip >> 8}.${ip & 255}`,
                ...(token ? { authorization: `Bearer ${token}` } : {}),
            },
        });
        const json = await r.json().catch(() => null);
        return { status: r.status, code: json?.code, message: json?.message, data: json?.data, json };
    };

    // ── making and removing rows ──
    const made = []; // [table, key column, key]
    let n = 0;
    const dummy = (c) => {
        n += 1;
        if (c.y === 'enum') return /'([^']+)'/.exec(c.f)[1];
        if (c.y === 'json') return '{}';
        if (/int|decimal|double|float/.test(c.y)) return /_id$/.test(c.c) ? 900000000 + n : 1; // nobody's id
        if (c.y === 'datetime' || c.y === 'timestamp') return '2027-01-01 10:00:00';
        if (c.y === 'date') return '2027-01-01';
        if (c.y === 'time') return '10:00:00';
        const size = Number(/\((\d+)\)/.exec(c.f)?.[1] || 40);
        return `${n}${crypto.randomBytes(20).toString('hex')}`.slice(0, Math.min(size, 40));
    };
    /** Foreign keys are not checked while making rows: many of them hang on a table that does not matter here. */
    const insert = async (table, values) => {
        const row = { ...values };
        for (const c of schema[table]) if (!(c.c in row) && c.n === 'NO' && c.d === null && !/auto_increment|GENERATED/i.test(c.e)) row[c.c] = dummy(c);
        const names = Object.keys(row);
        const id = await sequelize.transaction(async (transaction) => {
            await sequelize.query('SET FOREIGN_KEY_CHECKS = 0', { transaction });
            try {
                const [key] = await sequelize.query(
                    `INSERT INTO \`${table}\` (${names.map((x) => `\`${x}\``).join(',')}) VALUES (${names.map(() => '?').join(',')})`,
                    { replacements: names.map((x) => (row[x] && typeof row[x] === 'object' && !(row[x] instanceof Date) ? JSON.stringify(row[x]) : row[x])), transaction },
                );
                return key;
            } finally { await sequelize.query('SET FOREIGN_KEY_CHECKS = 1', { transaction }); }
        });
        const keyColumn = schema[table].some((c) => c.c === 'id') ? 'id' : schema[table][0].c;
        made.push([table, keyColumn, keyColumn === 'id' ? id : row[keyColumn]]);
        return id;
    };
    const numbers = new Set();
    const number = async () => {
        for (;;) {
            const x = `70005${String(Math.floor(Math.random() * 100000)).padStart(5, '0')}`;
            // eslint-disable-next-line no-await-in-loop
            if (!numbers.has(x) && checkMobile('+91', x).ok && !(await rowsOf('SELECT id FROM website_clients WHERE mobile = ?', [x])).length) { numbers.add(x); return x; }
        }
    };
    const hash = bcrypt.hashSync(PASSWORD, 10);
    const account = async (name, extra = {}) => {
        const values = {
            vendor_id: VENDOR, company_id: 1, name: `QA ${name}`, email: `${STAMP}-${name}@example.test`, dial_code: '+91', mobile: await number(),
            source: 'website', is_active: 1, email_verified: 1, password: hash, ...extra,
        };
        return { id: await insert('website_clients', values), ...values };
    };
    const files = [];
    const file = (relative) => {
        const full = path.join(UPLOADS_ROOT, relative);
        let top = path.dirname(full); const fresh = [];
        while (!fs.existsSync(top)) { fresh.push(top); top = path.dirname(top); }
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, 'x');
        files.push({ full, fresh });
        return { url: `${(process.env.APP_URL || '').replace(/\/+$/, '')}/uploads/${relative}`, there: () => fs.existsSync(full) };
    };
    /*
      A real session, as signing in makes it.
    */
    const session = async (c) => {
        const r = await call('POST', '/public/website-clients/login', { email: c.email, password: PASSWORD });
        const token = r.data?.access_token ?? r.data?.tokens?.access_token ?? r.data?.accessToken;
        if (token) return token;
        const { generateWebsiteClientAccessToken } = require('../src/utils/jwt');
        const jti = crypto.randomUUID();
        await insert('client_sessions', { website_client_id: c.id, jti, expires_at: '2030-01-01 00:00:00' });
        return generateWebsiteClientAccessToken(await m.WebsiteClient.findByPk(c.id), jti);
    };
    /** As if the minute (and the hour of the request limit) had passed, for this account only. */
    const cooled = async (id) => {
        await sequelize.query('UPDATE client_deletion_codes SET last_sent_at = last_sent_at - INTERVAL 2 MINUTE WHERE website_client_id = ?', { replacements: [id] });
        await sequelize.query('DELETE FROM rate_limit_hits WHERE rl_key LIKE ?', { replacements: [`%${crypto.createHash('sha256').update(`c:${id}`).digest('hex')}`] });
    };
    const same = (...answers) => new Set(answers.map((a) => JSON.stringify({ ...a.json, timestamp: null, status: a.status }))).size === 1;
    const alive = async (id) => (await rowsOf('SELECT deleted_at, mobile FROM website_clients WHERE id = ?', [id]))[0]?.deleted_at === null;
    const wrong = (code) => String((Number(code) + 1) % 1000000).padStart(6, '0');
    const P = '/public/account-deletion';

    /** One row in every table and column that can name an account, plus rows for what hangs on them. */
    const life = async (c, host, hostEvent) => {
        const at = made.length;
        const gone = await insert('events', { website_client_id: c.id, name: `${STAMP} old ${c.name}`, start_date: '2026-01-01', end_date: '2026-01-02', deleted_at: '2026-02-01 00:00:00' });
        const typedGuest = await insert('guests', { website_client_id: host.id, event_id: hostEvent, name: 'Host name', email: null, source: 'manual', rsvp_response: 'yes', rsvp_note: 'my note' });
        const scannedGuest = await insert('guests', { website_client_id: host.id, event_id: hostEvent, name: c.name, email: c.email, source: 'qr' });
        const typed = await insert('event_participants', {
            event_id: hostEvent, website_client_id: host.id, guest_id: typedGuest, participant_client_id: c.id, name: c.name, email: c.email, mobile: c.mobile,
            invite_source: 'manual', rsvp_status: 'accepted', response_type: 'yes', dietary_preference: 'vegan', notes: 'secret note', city: 'Chennai', photo: '/uploads/x/none.jpg', custom_answers: { a: 1 },
        });
        const joined = await insert('event_participants', {
            event_id: hostEvent, website_client_id: host.id, guest_id: scannedGuest, participant_client_id: c.id, name: c.name, email: c.email, mobile: `${c.mobile.slice(0, 9)}x`, invite_source: 'qr',
        });
        const wish = await insert('event_wishes', { event_id: hostEvent, website_client_id: host.id, author_client_id: c.id, guest_name: c.name, message: 'Congratulations' });
        const chat = await insert('event_contact_chats', { event_id: hostEvent, participant_client_id: c.id, last_message: 'hello' });
        await insert('event_contact_chat_messages', { chat_id: chat, sender_side: 'participant', sender_client_id: c.id, body: 'hello' });
        await insert('client_notifications', { website_client_id: host.id, participant_id: joined, type: 'participant_joined', title: `${c.name} joined` });
        await insert('client_notifications', { website_client_id: host.id, type: 'contact_chat_message', title: c.name, meta: { chat_id: chat } });
        await insert('client_notifications', { website_client_id: host.id, type: 'wish_new', title: c.name, meta: { wish_id: wish } });
        await insert('event_participant_response_logs', { website_client_id: host.id, participant_id: typed, event_id: hostEvent, to_response_type: 'yes', notes: 'secret' });
        await insert('contact_person_logins', { vendor_id: VENDOR, mobile: c.mobile });
        await insert('signup_otps', { vendor_id: VENDOR, dial_code: '+91', mobile: c.mobile });
        await insert('event_join_email_codes', { event_id: hostEvent, email: c.email });
        await insert('client_qr_contacts', { owner_client_id: host.id, owner_key: `c:${host.id}`, person_kind: 'client', person_id: c.id, name: c.name, mobile: c.mobile });
        const log = await insert('activity_logs', { action: 'update', module: 'WebsiteClient', new_values: { email: c.email, name: c.name }, old_values: { mobile: c.mobile } });
        const invoice = await insert('client_invoices', { website_client_id: c.id, invoice_number: `${STAMP}-${c.id}-paid`.slice(0, 40), total: 500, billing_name: c.name, billing_email: c.email, billing_address: 'Street 1', billing_gstin: 'GST1' });
        const free = await insert('client_invoices', { website_client_id: c.id, invoice_number: `${STAMP}-${c.id}-free`.slice(0, 40), total: 0, billing_name: c.name, billing_email: c.email, billing_address: 'Street 1' });
        const done = new Set(['events.website_client_id', 'event_participants.participant_client_id', 'event_wishes.author_client_id', 'event_contact_chats.participant_client_id', 'client_invoices.website_client_id']);
        for (const key of COLUMNS) {
            const [table, column] = key.split('.');
            if (done.has(key)) continue;
            const has = (x) => schema[table].some((s) => s.c === x);
            const values = { [column]: c.id };
            // Rows of the account as a host hang on its deleted event; as a guest, on the host's.
            const asHost = column === 'website_client_id';
            if (has('event_id')) values.event_id = asHost ? gone : hostEvent;
            if (!asHost && has('website_client_id')) values.website_client_id = host.id;
            if (table === 'event_contact_chat_messages') values.sender_side = 'team';
            if (table === 'events') { values.website_client_id = host.id; values.name = `${STAMP} organised`; values.start_date = '2027-05-01'; values.end_date = '2027-05-02'; }
            if (table === 'client_qr_contacts') { values.owner_key = `c:${c.id}`; values.person_kind = 'event'; }
            if (table === 'event_bookings') values.status = 'used';
            if (table === 'client_two_factor') values.is_enabled = 0;
            // eslint-disable-next-line no-await-in-loop
            await insert(table, values);
        }
        const outsider = await insert('event_wish_comments', { event_id: hostEvent, wish_id: wish, website_client_id: host.id, guest_name: 'Reply under it' });
        return { rows: made.slice(at), gone, typedGuest, scannedGuest, typed, joined, wish, chat, log, invoice, free, outsider };
    };
    const snapshot = async (rows) => {
        const out = [];
        for (const [table, key, id] of rows) out.push([table, id, (await rowsOf(`SELECT * FROM \`${table}\` WHERE \`${key}\` = ?`, [id]))[0] ?? null]); // eslint-disable-line no-await-in-loop
        return JSON.stringify(out);
    };

    try {
        section('Every table that can name an account is dealt with');
        const known = new Set(COLUMNS);
        const skip = new Set(['client_refresh_tokens.client_id']); // vendor_clients, another kind of account
        const inDb = Object.values(schema).flat().filter((c) => /client_id$|^uploaded_by$/.test(c.c) && /int/.test(c.y)
            && !/^oauth|google_client/.test(c.c) && !(c.c === 'uploaded_by' && c.t !== 'event_gallery_items')).map((c) => `${c.t}.${c.c}`);
        ok('no column of the database is missing in accountErasure', !inDb.filter((x) => !known.has(x) && !skip.has(x)).length, inDb.filter((x) => !known.has(x)));
        ok('and none is listed that does not exist', !COLUMNS.size || ![...COLUMNS].filter((x) => !schema[x.split('.')[0]]?.some((c) => c.c === x.split('.')[1])).length);

        section('Setting up two whole accounts and a host');
        const host = await account('host');
        const hostEvent = await insert('events', { website_client_id: host.id, company_id: 1, name: `${STAMP} party`, start_date: '2027-05-01', end_date: '2027-05-02', status: 'upcoming', contact_phone: '+91 99999 00000' });
        const avatar = file(`client-avatars/${STAMP}-a.jpg`);
        const shared = file(`client-avatars/${STAMP}-shared.jpg`);
        const outside = file(`${STAMP}-elsewhere/theme.jpg`);
        const leaver = await account('leaver', { avatar_url: avatar.url, cover_image_url: shared.url });
        const stayer = await account('stayer', { avatar_url: shared.url });
        const L = await life(leaver, host, hostEvent);
        const S = await life(stayer, host, hostEvent);
        await sequelize.query('UPDATE event_wishes SET photo = ? WHERE id = ?', { replacements: [outside.url, L.wish] });
        const token = await session(leaver);
        const stayToken = await session(stayer);
        const G = (u, t = token) => call('GET', u, undefined, t);
        const D = (b, t = token) => call('POST', '/client/me/deletion', b, t);
        ok('the account is signed in', (await G('/client/me')).status === 200);

        section('What the screen is told');
        let r = await G('/client/me/deletion');
        ok('three ways to confirm', r.data?.methods?.map((x) => x.type).join() === 'password,mobile,email', r);
        ok('addresses are masked', !JSON.stringify(r.json).includes(leaver.mobile) && !JSON.stringify(r.json).includes(leaver.email) && r.data.methods[1].to.endsWith(leaver.mobile.slice(-4)), r.data);
        ok('no event and no booking in the way (a deleted event does not count)', r.data?.events?.length === 0 && r.data?.bookings === 0, r.data);
        ok('without a session: 401', (await call('GET', '/client/me/deletion')).status === 401 && (await call('POST', '/client/me/deletion', { password: PASSWORD })).status === 401);

        section('Refusals: nothing is deleted');
        const whole = [...L.rows, ['website_clients', 'id', leaver.id]];
        const fullBefore = await snapshot(whole);
        ok('no proof', (await D({})).code === 'deletion_proof_needed');
        ok('typing the email is no proof', (await D({ confirm_email: leaver.email })).code === 'deletion_proof_needed');
        r = await D({ password: 'nope' });
        ok('wrong password is a 400, not a sign-out', r.status === 400 && r.code === 'deletion_password_wrong', r);
        ok('a code nobody asked for (OTP_ACCEPT_ANY is on)', (await D({ code: '123456' })).code === 'deletion_code_missing');
        ok('made-up digits', (await D({ code: 'abc' })).code === 'deletion_code_invalid');
        ok('an unknown way', (await call('POST', '/client/me/deletion/code', { method: 'pigeon' }, token)).code === 'deletion_method_invalid');
        delivers = false;
        r = await call('POST', '/client/me/deletion/code', { method: 'mobile' }, token);
        ok('a code that cannot be sent: 503, says nothing was deleted, shows no code', r.status === 503 && /nothing was deleted/.test(r.message) && !/\d{6}/.test(JSON.stringify(r.json)), r);
        ok('the same for email', (await call('POST', '/client/me/deletion/code', { method: 'email' }, token)).code === 'deletion_code_not_sent');
        delivers = true;
        r = await call('POST', '/client/me/deletion/code', { method: 'mobile' }, token);
        const c1 = codes.at(-1);
        ok('the code goes to the account\'s own mobile', r.status === 200 && c1.mobile === leaver.mobile && c1.dialCode === '+91' && !JSON.stringify(r.json).includes(c1.code), r);
        r = await call('POST', '/client/me/deletion/code', { method: 'mobile' }, token);
        ok('asking again at once: wait', r.code === 'deletion_wait' && r.json.retry_after > 0 && r.json.retry_after <= 60, r);
        r = await D({ code: wrong(c1.code) });
        ok('wrong code (OTP_ACCEPT_ANY is on)', r.code === 'deletion_code_wrong' && r.json.attempts_left === 4, r);
        await sequelize.query('UPDATE client_deletion_codes SET expires_at = NOW() - INTERVAL 1 DAY WHERE website_client_id = ?', { replacements: [leaver.id] });
        ok('expired code', (await D({ code: c1.code })).code === 'deletion_code_expired');
        ok('the code of one account does not work on another', (await D({ code: c1.code }, stayToken)).code === 'deletion_code_missing');
        const loginAsk = await call('POST', '/public/website-clients/login/otp/request', { mobile: leaver.mobile });
        ok('a login code does not delete', loginAsk.status === 200 && (await D({ code: codes.at(-1).code })).status === 400, loginAsk);
        await cooled(leaver.id);
        await call('POST', '/client/me/deletion/code', { method: 'mobile' }, token);
        const c2 = codes.at(-1).code;
        const tries = [];
        for (let i = 0; i < 6; i += 1) tries.push((await D({ code: wrong(c2) })).code); // eslint-disable-line no-await-in-loop
        ok('five wrong tries lock it', tries[3] === 'deletion_code_wrong' && tries[4] === 'deletion_code_locked' && tries[5] === 'deletion_code_locked', tries);
        ok('then the right code is refused too', (await D({ code: c2 })).code === 'deletion_code_locked');
        const mid = JSON.parse(await snapshot(whole)).filter(([t]) => !['client_deletion_codes', 'website_clients', 'client_sessions'].includes(t));
        ok('all rows are as before', JSON.stringify(mid) === JSON.stringify(JSON.parse(fullBefore).filter(([t]) => !['client_deletion_codes', 'website_clients', 'client_sessions'].includes(t))));
        ok('the account is open', await alive(leaver.id));

        section('A failure half way undoes everything');
        const real = sequelize.query.bind(sequelize);
        const watch = whole.filter(([t]) => !['client_sessions'].includes(t));
        const preFail = await snapshot(watch);
        sequelize.query = (sql, o) => (String(sql).startsWith('UPDATE `website_clients` SET `name`') ? Promise.reject(new Error('test failure')) : real(sql, o));
        r = await D({ password: PASSWORD });
        sequelize.query = real;
        ok('the answer is an error', r.status >= 500, r);
        ok('every row is still there, unchanged', (await snapshot(watch)) === preFail);
        ok('the photo is still there', avatar.there());

        section('Owner of a live event, and booked dates');
        const live = await insert('events', { website_client_id: leaver.id, name: `${STAMP} live`, start_date: '2027-06-01', end_date: '2027-06-02', status: 'upcoming' });
        r = await D({ password: PASSWORD });
        ok('refused with the event named', r.status === 409 && r.code === 'account_owns_events' && r.json.events?.[0]?.id === live && /client portal/.test(r.message), r);
        ok('the screen knows it before', (await G('/client/me/deletion')).data?.events?.[0]?.name === `${STAMP} live`);
        await sequelize.query('UPDATE events SET deleted_at = NOW() WHERE id = ?', { replacements: [live] });
        const booking = await insert('event_bookings', { website_client_id: leaver.id, plan_name: 'QA', status: 'reserved', created_at: new Date(), updated_at: new Date() });
        r = await D({ password: PASSWORD });
        ok('an unused booked date needs a yes', r.status === 409 && r.code === 'account_has_bookings' && r.json.bookings === 1, r);
        ok('the account is still open', await alive(leaver.id));

        section('Deleting with the mobile code');
        const stayBefore = await snapshot(S.rows);
        const hostBefore = await snapshot([['website_clients', 'id', host.id], ['events', 'id', hostEvent]]);
        await cooled(leaver.id);
        await call('POST', '/client/me/deletion/code', { method: 'mobile' }, token);
        const c3 = codes.at(-1).code;
        const mailsBefore = mails.length;
        const both = await Promise.all([D({ code: c3, accept_booking_loss: true }), D({ code: c3, accept_booking_loss: true })]);
        ok('it is deleted; a double tap does no harm', both.some((x) => x.status === 200) && both.every((x) => [200, 400, 401].includes(x.status)), both);
        const [row] = await rowsOf('SELECT * FROM website_clients WHERE id = ?', [leaver.id]);
        const personal = ['email', 'mobile', 'dial_code', 'password', 'provider_id', 'avatar_url', 'cover_image_url', 'bio', 'date_of_birth', 'gender', 'address', 'city', 'otp_hash', 'mobile_proved', 'qr_token', 'last_login_at'];
        ok('the account row is empty and closed', row?.name === NAME && row.deleted_at && Number(row.is_active) === 0 && personal.every((x) => row[x] === null), row);
        const KEEPS = ['client_invoices', 'client_transactions', 'client_subscriptions', 'client_subscription_events', 'event_bookings', 'whatsapp_messages'];
        const left = [];
        for (const key of COLUMNS) {
            const [table, column] = key.split('.');
            // eslint-disable-next-line no-await-in-loop
            if (!KEEPS.includes(table) && (await rowsOf(`SELECT 1 FROM \`${table}\` WHERE \`${column}\` = ? LIMIT 1`, [leaver.id])).length) left.push(key);
        }
        ok(`no row names the account any more (${COLUMNS.size - KEEPS.length} columns checked)`, !left.length, left);
        const text = [];
        for (const [table, cols] of Object.entries(schema)) {
            const chars = cols.filter((c) => /char|text|json/.test(c.y)).map((c) => `CAST(\`${c.c}\` AS CHAR) COLLATE utf8mb4_bin LIKE :mail OR CAST(\`${c.c}\` AS CHAR) COLLATE utf8mb4_bin LIKE :mobile OR CAST(\`${c.c}\` AS CHAR) COLLATE utf8mb4_bin LIKE :name`);
            // eslint-disable-next-line no-await-in-loop
            if (chars.length && (await rowsOf(`SELECT 1 FROM \`${table}\` WHERE ${chars.join(' OR ')} LIMIT 1`, { mail: `%${leaver.email}%`, mobile: `%${leaver.mobile}%`, name: `%${leaver.name}%` })).length) text.push(table);
        }
        // The host typed that number; a paid invoice must name its buyer.
        ok('the name, email and mobile are nowhere else in the whole database', text.sort().join() === 'client_invoices,event_participants', text);
        const [kept] = await rowsOf('SELECT * FROM event_participants WHERE id = ?', [L.typed]);
        ok('the host\'s own entry stays, with only what the host knew', kept && kept.name === 'Host name' && kept.email === null && kept.mobile === leaver.mobile && kept.rsvp_status === 'invited'
            && ['notes', 'dietary_preference', 'custom_answers', 'photo', 'city', 'responded_at', 'participant_client_id'].every((x) => kept[x] === null), kept);
        ok('the place made by joining is gone', !(await rowsOf('SELECT 1 FROM event_participants WHERE id = ?', [L.joined])).length);
        const [guest] = await rowsOf('SELECT * FROM guests WHERE id = ?', [L.typedGuest]);
        ok('the host\'s guest book keeps the guest without the answer', guest?.name === 'Host name' && guest.rsvp_response === null && guest.rsvp_note === null, guest);
        ok('and loses the copy made by the scan', !(await rowsOf('SELECT 1 FROM guests WHERE id = ?', [L.scannedGuest])).length);
        ok('the replies under a deleted wish are gone', !(await rowsOf('SELECT 1 FROM event_wish_comments WHERE id = ?', [L.outsider])).length);
        const [paid] = await rowsOf('SELECT * FROM client_invoices WHERE id = ?', [L.invoice]);
        const [free] = await rowsOf('SELECT * FROM client_invoices WHERE id = ?', [L.free]);
        ok('a paid invoice keeps buyer and amount, not the email', Number(paid?.total) === 500 && paid.billing_name === leaver.name && paid.billing_gstin === 'GST1' && paid.billing_email === null, paid);
        ok('a free invoice names nobody', free?.billing_name === NAME && free.billing_address === null && free.billing_email === null, free);
        ok('the booked date is cancelled', (await rowsOf('SELECT status FROM event_bookings WHERE id = ?', [booking]))[0]?.status === 'cancelled');
        const [log] = await rowsOf('SELECT * FROM activity_logs WHERE id = ?', [L.log]);
        ok('the admin\'s log line stays without the values', log && log.new_values === null && log.old_values === null, log);

        section('Other people');
        ok('the other account\'s rows are unchanged to the last value', (await snapshot(S.rows)) === stayBefore);
        ok('the host and the event are unchanged', (await snapshot([['website_clients', 'id', host.id], ['events', 'id', hostEvent]])) === hostBefore);
        ok('the other account is still signed in', (await G('/client/me', stayToken)).status === 200);
        await wait(300);
        ok('the photo of the account is removed', !avatar.there());
        ok('a photo another account shows stays', shared.there());
        ok('a file outside the upload folders stays', outside.there());
        ok('the goodbye mail goes to the old address, or is off', mails.slice(mailsBefore).every((x) => String(x.to) === leaver.email));

        section('After it');
        ok('the session is dead', (await G('/client/me')).status === 401);
        ok('deleting again: 401', (await D({ code: c3 })).status === 401);
        ok('login with the password fails', (await call('POST', '/public/website-clients/login', { email: leaver.email, password: PASSWORD })).status >= 400);
        r = await call('POST', '/public/website-clients/login/otp/request', { mobile: leaver.mobile });
        const [fresh] = await rowsOf('SELECT * FROM website_clients WHERE vendor_id = ? AND mobile = ?', [VENDOR, leaver.mobile]);
        if (fresh) made.push(['website_clients', 'id', fresh.id]);
        ok('the same mobile gets a NEW, empty account (it is still on the host\'s list)', r.status === 200 && fresh && fresh.id !== leaver.id && fresh.name === 'Host name' && !fresh.email, r);
        let again = null;
        try { again = await account('again', { email: leaver.email }); } catch (e) { r = e.message; }
        ok('the same email can register again', again && again.id !== leaver.id, r);

        section('An account with only a mobile, and one with only Google');
        const bare = await account('bare', { email: null, password: null, email_verified: 0 });
        const bareToken = await session(bare);
        r = await G('/client/me/deletion', bareToken);
        ok('it can use a mobile code', r.data?.methods?.map((x) => x.type).join() === 'mobile', r);
        await call('POST', '/client/me/deletion/code', { method: 'mobile' }, bareToken);
        r = await call('DELETE', '/client/me', { code: codes.at(-1).code }, bareToken);
        ok('and is deleted (the portal\'s DELETE does the same)', r.status === 200 && !(await alive(bare.id)), r);
        const google = await account('google', { password: null, mobile: null, dial_code: null, source: 'google' });
        const googleToken = await session(google);
        await call('POST', '/client/me/deletion/code', { method: 'email' }, googleToken);
        const mail = mails.at(-1);
        ok('the email says what the code does', mail.to === google.email && /delete/i.test(mail.subject), mail?.subject);
        ok('and its code deletes', (await D({ code: />(\d{6})</.exec(mail.body)?.[1] }, googleToken)).status === 200 && !(await alive(google.id)));
        const unproved = await account('unproved', { password: null, mobile: null, dial_code: null, email_verified: 0 });
        ok('an email never confirmed is no proof', (await G('/client/me/deletion', await session(unproved))).data?.methods?.length === 0);

        section('Public page');
        const enabled = [whatsapp.isDisabled, whatsapp.isConfigured];
        r = await call('POST', `${P}/code`, { dial_code: '+91', mobile: stayer.mobile });
        ok('sending is switched off here: 503 for everybody', r.status === 503 && r.code === 'deletion_code_not_sent', r);
        whatsapp.isDisabled = () => false; whatsapp.isConfigured = () => true;
        const nobody = await number();
        const had = codes.length;
        const real1 = await call('POST', `${P}/code`, { dial_code: '+91', mobile: stayer.mobile });
        const none1 = await call('POST', `${P}/code`, { dial_code: '+91', mobile: nobody });
        const again1 = await call('POST', `${P}/code`, { dial_code: '+91', mobile: stayer.mobile });
        await wait(700);
        ok('the same answer with and without an account, and when repeated', real1.status === 200 && same(real1, none1, again1), [real1, none1, again1]);
        ok('only the account got a code, once', codes.length === had + 1 && codes.at(-1).mobile === stayer.mobile, codes.length - had);
        const pc = codes.at(-1).code;
        const bad1 = await call('POST', `${P}/confirm`, { dial_code: '+91', mobile: stayer.mobile, code: wrong(pc) });
        const bad2 = await call('POST', `${P}/confirm`, { dial_code: '+91', mobile: nobody, code: wrong(pc) });
        ok('a wrong code reads the same with and without an account', bad1.status === 400 && same(bad1, bad2), [bad1, bad2]);
        ok('another country code with the same digits is another number', (await call('POST', `${P}/confirm`, { dial_code: '+971', mobile: stayer.mobile, code: pc })).status === 400);
        ok('a number that is no number', (await call('POST', `${P}/code`, { dial_code: '+91', mobile: '12' })).code === 'mobile_invalid');
        ok('nothing was deleted so far', await alive(stayer.id));
        const check2fa = twoFactor.isEnabledFor; const verify2fa = twoFactor.verifyForLogin;
        twoFactor.isEnabledFor = async (id) => id === stayer.id; twoFactor.verifyForLogin = async (id, code) => code === '654321';
        const body = { dial_code: '+91', mobile: stayer.mobile, code: pc };
        ok('two-step account: the second code is asked', (await call('POST', `${P}/confirm`, body)).code === 'two_factor_needed');
        ok('a wrong second code is refused', (await call('POST', `${P}/confirm`, { ...body, two_factor_code: '111111' })).code === 'two_factor_wrong' && await alive(stayer.id));
        r = await call('POST', `${P}/confirm`, { ...body, two_factor_code: '654321' });
        ok('both codes: deleted', r.status === 200 && !(await alive(stayer.id)), r);
        twoFactor.isEnabledFor = check2fa; twoFactor.verifyForLogin = verify2fa;
        r = await call('POST', `${P}/confirm`, body);
        ok('using the code again reads like any wrong code', r.status === 400 && r.message === bad1.message, r);
        await call('POST', `${P}/code`, { dial_code: '+91', mobile: host.mobile });
        await wait(700);
        r = await call('POST', `${P}/confirm`, { dial_code: '+91', mobile: host.mobile, code: codes.at(-1).code });
        ok('an event owner is refused here too, with the way to do it', r.status === 409 && r.code === 'account_owns_events' && await alive(host.id), r);
        const limited = [];
        for (let i = 0; i < 6; i += 1) limited.push((await call('POST', `${P}/code`, { dial_code: '+91', mobile: nobody })).status); // eslint-disable-line no-await-in-loop
        ok('five codes an hour for one number, account or not', limited.at(-1) === 429, limited);
        [whatsapp.isDisabled, whatsapp.isConfigured] = enabled;
    } finally {
        section('Cleaning up');
        await sequelize.transaction(async (transaction) => {
            await sequelize.query('SET FOREIGN_KEY_CHECKS = 0', { transaction });
            const accounts = made.filter(([t]) => t === 'website_clients').map(([, , id]) => id);
            for (const t of ['client_sessions', 'client_deletion_codes', 'client_notifications', 'client_preferences']) await sequelize.query(`DELETE FROM ${t} WHERE website_client_id IN (?)`, { replacements: [accounts], transaction }); // eslint-disable-line no-await-in-loop
            for (const [table, key, id] of made) await sequelize.query(`DELETE FROM \`${table}\` WHERE \`${key}\` = ?`, { replacements: [id], transaction }); // eslint-disable-line no-await-in-loop
            await sequelize.query('SET FOREIGN_KEY_CHECKS = 1', { transaction });
        });
        for (const f of files) { fs.rmSync(f.full, { force: true }); f.fresh.forEach((d) => { try { fs.rmdirSync(d); } catch { /* not empty */ } }); }
        const after = await counts();
        const changed = tables.filter((t) => after[t] !== before[t]).map((t) => `${t} ${before[t]} -> ${after[t]}`);
        ok('every table has as many rows as before', !changed.length, changed);
        ok('nothing tried to leave this PC', !blocked.length, blocked);
        server.close();
        await sequelize.close();
    }
    console.info(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
