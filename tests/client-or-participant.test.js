/**
 * website_clients.is_client (2026-12-30): who Admin -> Clients lists and counts. Every way an account
 * is made, the one-time marking of older accounts, and a participant who becomes a client. Local
 * database, nothing is sent. Deletes every row it makes.
 *
 *   node tests/client-or-participant.test.js
 */
const { proveOff } = require('./helpers/offline');
const crypto = require('crypto');
const m = require('../src/models');
const eventQr = require('../src/utils/eventQr');
const signupOtp = require('../src/services/signupOtp.service');
signupOtp.checkSignupOtp = async () => () => {}; // the code itself has its own test
const clients = require('../src/services/websiteClient.service');
const oauth = require('../src/services/websiteClientOAuth.service');
const registration = require('../src/services/guestRegistration.service');
const emailJoin = require('../src/services/eventJoinEmail.service');
const { ensureIsClient, NAME } = require('../src/database/ensureIsClient');

const { Op } = m.Sequelize;
const TAG = `qa-isclient-${Date.now()}`;
const addr = (n) => `${TAG}-${n}@example.test`;
let passed = 0, failed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else { failed += 1; process.exitCode = 1; }
    console.info(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 500)}`);
};
const sql = async (q, r) => (await m.sequelize.query(q, { replacements: r }))[0];

(async () => {
    proveOff();
    await ensureIsClient();

    let n = 0;
    const phones = [];
    const phone = () => { n += 1; phones.push(`602${String(Date.now()).slice(-5)}${String(n).padStart(2, '0')}`); return phones.at(-1); };
    const account = (name, extra = {}) => m.WebsiteClient.create({
        name: `${TAG} ${name}`, email: addr(name), dial_code: '+91', mobile: phone(), vendor_id: 1, company_id: 1, source: 'website', is_active: 1, ...extra,
    });
    const mark = async (id) => (await m.WebsiteClient.unscoped().findByPk(id, { attributes: ['is_client'], paranoid: false }))?.is_client;
    const byPhone = (p) => m.WebsiteClient.unscoped().findOne({ where: { mobile: p }, attributes: ['id', 'is_client'] });
    const events = [];
    const makeEvent = async (owner, extra = {}, options = {}) => {
        const e = await m.Event.create({
            website_client_id: owner.id, company_id: 1, name: `${TAG} event`, status: 'upcoming', privacy: 'public',
            start_date: '2027-02-01', end_date: '2027-02-02', ...extra,
        }, options);
        if (!options.transaction) events.push(e.id);
        return e;
    };
    const qr = (e) => eventQr.encrypt(eventQr.buildPayload(e));
    const list = async () => (await clients.getAll({ limit: 100, search: TAG }, 1)).data;
    const has = async (id) => (await list()).some((c) => c.id === id);

    try {
        /* ── Clients ── */
        const signed = await clients.register({ name: `${TAG} signup`, email: addr('signup'), mobile: phone(), password: 'Passw0rd!x', is_client: 0 });
        ok('organizer signup: client', (await mark(signed.id)) === true);
        const made = await clients.create({ name: `${TAG} admin`, email: addr('admin'), mobile: phone(), password: 'Passw0rd!x', is_client: 0 }, null, 1);
        ok('added by an admin: client', (await mark(made.id)) === true);
        const g = await oauth.findOrCreateFromProfile({ providerName: 'google', profile: { provider_id: `${TAG}-g`, email: addr('google'), name: `${TAG} google`, email_verified: true } });
        const googled = await m.WebsiteClient.findOne({ where: { email: addr('google') } });
        ok('Google signup: client', Boolean(g) && googled.is_client === true);

        /* ── Participants ── */
        const host = await account('host');
        const party = await makeEvent(host);
        ok('making an event: client', (await mark(host.id)) === true);

        const scanned = phone();
        await registration.requestOtp({ token: qr(party), mobile: scanned, dial_code: '+91', name: `${TAG} scan`, is_client: 1 }).catch(() => {});
        const scan = await byPhone(scanned);
        ok('joined by QR and mobile code: not a client', scan?.is_client === false, scan);

        const ticket = crypto.randomBytes(32).toString('hex');
        await m.EventJoinEmailCode.create({
            event_id: party.id, email: addr('mailjoin'), attempts: 0,
            ticket_hash: crypto.createHash('sha256').update(ticket).digest('hex'), ticket_expires_at: new Date(Date.now() + 600000),
        });
        const joined = await emailJoin.confirm({ token: qr(party), email: addr('mailjoin'), join_ticket: ticket, name: `${TAG} mailjoin`, mobile: '6020000001', is_client: 1 });
        ok('joined by email code: not a client', (await mark(joined.client.id)) === false, joined.client?.id);

        const invited = phone();
        await m.EventParticipant.create({ event_id: party.id, website_client_id: host.id, company_id: 1, name: `${TAG} login`, dial_code: '+91', mobile: invited, invite_source: 'manual', rsvp_status: 'invited' });
        await clients.requestLoginOtp({ mobile: invited, dial_code: '+91', is_client: 1 }).catch(() => {});
        const login = await byPhone(invited);
        ok('first app login of a participant: not a client', login?.is_client === false, login);

        /* ── The list and its counts ── */
        const guest = await account('adminguest', { source: 'admin' }); // the 2026-12-29 case
        ok('list: the clients', (await has(signed.id)) && (await has(made.id)) && (await has(googled.id)) && (await has(host.id)));
        ok('list: no participant, whatever its source', !(await has(scan.id)) && !(await has(joined.client.id)) && !(await has(login.id)) && !(await has(guest.id)));
        const total = (await clients.getAll({ limit: 1 }, 1)).pagination?.totalItems;
        const stats = await clients.getStats(1);
        ok('list and counts agree', total > 0 && total === stats.total, [total, stats]);
        const before = stats.cannot_sign_in;
        await account('nopassword');
        ok('a participant without a password is not "cannot sign in"', (await clients.getStats(1)).cannot_sign_in === before);
        ok('a participant can still be opened by id', (await clients.getById(guest.id, 1)).id === guest.id);

        await clients.update(guest.id, { name: `${TAG} renamed`, is_client: 1 }, null, 1);
        ok('an admin edit cannot set it', (await mark(guest.id)) === false);
        await clients.update(made.id, { is_client: 0 }, null, 1);
        ok('an admin edit cannot clear it', (await mark(made.id)) === true);

        /* ── A participant becomes a client ── */
        await makeEvent(guest, { status: 'draft' });
        ok('a participant who starts a draft: client, and in the list', (await mark(guest.id)) === true && (await has(guest.id)));
        await m.Event.destroy({ where: { website_client_id: guest.id } });
        ok('deleting the event does not take it back', (await mark(guest.id)) === true);

        const booker = await account('booker');
        const [plan] = await sql('SELECT id FROM subscription_plans WHERE deleted_at IS NULL LIMIT 1');
        await m.EventBooking.create({ website_client_id: booker.id, company_id: 1, start_date: '2027-03-01', subscription_plan_id: plan.id, plan_name: 'QA', amount: 0, currency_code: 'INR', payment_status: 'free', status: 'reserved' });
        ok('a participant who books a date: client', (await mark(booker.id)) === true);

        const undone = await account('undone');
        await m.sequelize.transaction(async (transaction) => { await makeEvent(undone, {}, { transaction }); throw new Error('undo'); }).catch(() => {});
        ok('an event that was not saved leaves no mark', (await mark(undone.id)) === false);

        const twice = await account('twice');
        const both = await Promise.allSettled([1, 2].map(() => m.sequelize.transaction((transaction) => makeEvent(twice, {}, { transaction }))));
        both.forEach((r) => r.value && events.push(r.value.id));
        ok('two events at the same moment: both saved', both.every((r) => r.status === 'fulfilled') && (await mark(twice.id)) === true, both.map((r) => r.reason?.message));

        /* ── Accounts from before the column ── */
        const old = {
            password: await account('oldpw', { password: 'Passw0rd!x' }),
            google: await account('oldgoogle', { source: 'google' }),
            event: await account('oldevent'),
            booking: await account('oldbooking'),
            arun: await account('oldguest', { source: 'admin' }),
        };
        await makeEvent(old.event); await m.Event.destroy({ where: { website_client_id: old.event.id } });
        await m.EventBooking.create({ website_client_id: old.booking.id, company_id: 1, start_date: '2027-03-01', subscription_plan_id: plan.id, plan_name: 'QA', amount: 0, currency_code: 'INR', payment_status: 'free', status: 'cancelled' });
        const oldIds = Object.values(old).map((c) => c.id);
        await sql("UPDATE website_clients SET is_client = 0, updated_at = '2026-01-01 00:00:00' WHERE id IN (?)", [oldIds]);
        // As after a stop between adding the column and marking: the column is there, the record is not.
        await sql('DELETE FROM data_migrations WHERE name = ?', [NAME]);
        const runs = await Promise.all([ensureIsClient(), ensureIsClient()]); // two PM2 copies
        ok('marking runs once, also with two servers starting', runs.filter(Boolean).length === 1, runs);
        ok('older accounts: password, Google, deleted event, booking = client',
            (await mark(old.password.id)) && (await mark(old.google.id)) && (await mark(old.event.id)) && (await mark(old.booking.id)));
        ok('older guest added as "admin" without any of these: participant', (await mark(old.arun.id)) === false);
        const [t] = await sql('SELECT CAST(updated_at AS CHAR) AS u FROM website_clients WHERE id = ?', [old.google.id]);
        ok('marking leaves "last changed" alone', String(t.u).startsWith('2026-01-01'), t);
        await m.WebsiteClient.update({ password: 'x'.repeat(60) }, { where: { id: old.arun.id }, hooks: false });
        ok('a later start does nothing', (await ensureIsClient()) === null && (await mark(old.arun.id)) === false);
    } finally {
        await ensureIsClient().catch(() => {});
        await new Promise((r) => { setTimeout(r, 300); });
        const ids = (await m.WebsiteClient.unscoped().findAll({
            where: { [Op.or]: [{ email: { [Op.like]: `${TAG}%` } }, { name: { [Op.like]: `${TAG}%` } }, { mobile: { [Op.in]: phones } }] }, attributes: ['id'], paranoid: false,
        })).map((x) => x.id);
        const clean = (q, r) => sql(q, r).catch((e) => { console.info(`clean-up: ${e.message}`); process.exitCode = 1; });
        if (events.length) {
            await clean('DELETE l FROM event_participant_response_logs l JOIN event_participants p ON p.id = l.participant_id WHERE p.event_id IN (?)', [events]);
            await clean('DELETE FROM event_participants WHERE event_id IN (?)', [events]);
            await clean('DELETE FROM guests WHERE event_id IN (?)', [events]);
            await clean('DELETE FROM event_join_email_codes WHERE event_id IN (?)', [events]);
        }
        if (ids.length) {
            await clean('DELETE FROM event_bookings WHERE website_client_id IN (?)', [ids]);
            if (events.length) await clean('DELETE FROM events WHERE id IN (?)', [events]);
            for (const t of ['client_sessions', 'client_notifications']) await clean(`DELETE FROM ${t} WHERE website_client_id IN (?)`, [ids]);
            await clean('DELETE FROM website_clients WHERE id IN (?)', [ids]);
        }
        console.info(`\n${passed} passed, ${failed} failed`);
        setTimeout(() => process.exit(), 200);
    }
})().catch((e) => { console.error(e); process.exit(1); });
