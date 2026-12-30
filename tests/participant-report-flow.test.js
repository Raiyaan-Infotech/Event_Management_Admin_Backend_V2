/**
 * Participant reports, who handles them (2026-12-30): the organizer for their own event, staff for
 * every event, one status and one block for both. Local database, no server needed; nothing is
 * sent. Makes its own accounts and events and deletes them.
 *
 *   node tests/participant-report-flow.test.js
 */
require('dotenv').config();
for (const k of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'SES_ACCESS_KEY_ID', 'SES_SECRET_ACCESS_KEY']) process.env[k] = '';
process.env.NODE_ENV = 'test';
const http = require('http');
const app = require('../src/app');
const m = require('../src/models');
const { ensureParticipantReports } = require('../src/database/ensureParticipantReports');
const { generateAccessToken, generateWebsiteClientAccessToken } = require('../src/utils/jwt');

const TAG = 'QA report flow';
let passed = 0, failed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else { failed += 1; process.exitCode = 1; }
    console.info(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 700)}`);
};
const sql = async (q, r) => (await m.sequelize.query(q, { replacements: r }))[0];
const cleanup = async () => {
    const ids = (await sql('SELECT id FROM website_clients WHERE provider_id LIKE ?', [`${TAG}%`])).map((x) => x.id);
    await sql('DELETE FROM events WHERE name LIKE ?', [`${TAG}%`]);
    for (const id of ids) {
        await sql('DELETE FROM rate_limit_hits WHERE rl_key = ?', [`participant-report:${id}`]).catch(() => {});
        await sql('DELETE FROM website_clients WHERE id = ?', [id]);
    }
};

(async () => {
    if (!/localhost|127\.0\.0\.1/.test(process.env.DB_HOST)) throw new Error('Local database only.');
    m.sequelize.options.logging = false;
    await ensureParticipantReports();
    await cleanup();
    const server = http.createServer(app);
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    const roleUser = (slug) => m.User.findOne({ include: [{ model: m.Role, as: 'role', where: { slug } }] });
    const [boss, plain] = [await roleUser('super_admin'), await roleUser('admin')];
    const go = async (method, path, body, headers) => {
        const r = await fetch(base + path, { method, body: body && JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });
        const j = await r.json().catch(() => null);
        return { status: r.status, data: j?.data, message: j?.message };
    };
    const admin = (method, path, body, user = boss, company = 1) => go(method, `/participant-reports${path}`, body, { 'x-company-id': String(company), cookie: `access_token=${generateAccessToken(user)}` });
    const as = (client) => ({ authorization: `Bearer ${generateWebsiteClientAccessToken(client)}` });

    try {
        const person = (n, extra) => m.WebsiteClient.create({ name: `${TAG} P${n}`, vendor_id: 1, company_id: 1, dial_code: '+91', mobile: `900000${7300 + n}`, email: `qa.flow${n}@example.test`, is_active: 1, provider_id: `${TAG} ${n}`, ...extra });
        const [host, other, anna, ben, contact, mailed] = [await person(0), await person(1), await person(2), await person(3), await person(4, { mobile_verified: 1 }), await person(5)];
        const event = (n, owner, extra) => m.Event.create({ website_client_id: owner.id, vendor_id: 1, company_id: 1, name: `${TAG} E${n}`, start_date: '2027-06-20', end_date: '2027-06-20', status: 'upcoming', ...extra }, { hooks: false });
        const one = await event(1, host, { contact_phone: `+91 ${contact.mobile}`, contact_email: mailed.email.toUpperCase() });
        const two = await event(2, other), hostTwo = await event(3, host);
        const join = async (e, c, owner) => (await m.EventParticipant.create({ event_id: e.id, website_client_id: owner.id, participant_client_id: c.id, company_id: 1, name: c.name, dial_code: '+91', mobile: c.mobile }, { hooks: false })).id;
        const row = {};
        for (const [k, c] of Object.entries({ anna, ben, host, contact, mailed })) row[k] = await join(one, c, host);
        const benTwo = await join(two, ben, other);
        await join(two, anna, other); await join(hostTwo, ben, host);
        const say = (e, p, who, body = { reason: 'harassment', note: 'Rude messages' }) => go('POST', `/client/events/${e.id}/participants/${p}/report`, body, as(who));
        for (const k of ['ben', 'host', 'contact', 'mailed']) ok(`anna reports ${k}`, (await say(one, row[k], anna)).status === 201);
        ok('anna reports ben in the other event', (await say(two, benTwo, anna)).status === 201);
        const mine = (e, who, q = '') => go('GET', `/client/events/${e.id ?? e}/participant-reports${q}`, null, as(who));
        const idOf = async (e, c) => (await sql('SELECT id FROM participant_reports WHERE event_id = ? AND reported_client_id = ?', [e.id, c.id]))[0].id;
        const benOne = await idOf(one, ben), hostOne = await idOf(one, host), benInTwo = await idOf(two, ben);
        const status = (e, id, to, who) => go('PATCH', `/client/events/${e.id}/participant-reports/${id}/status`, { status: to }, as(who));

        // ---- what the organizer sees
        let r = await mine(one, host);
        ok('organizer: only the report about a guest', r.status === 200 && r.data.rows.map((x) => x.id).join() === String(benOne), r);
        ok('about the organizer / contact person: not in the counts either', r.data.counts.open === 1 && r.data.counts.closed === 0 && r.data.pagination.totalItems === 1, r.data);
        const seen = r.data.rows[0];
        ok('reason, note, times and the person', seen.reason_label === 'Harassment' && seen.note === 'Rude messages' && seen.times_reported === 1 && seen.reported.name === ben.name && seen.participant.id === row.ben && seen.participant.state === 'in_event', seen);
        ok('the time of the report is now, in any time zone', Math.abs(Date.now() - new Date(seen.created_at)) < 60000 && Math.abs(Date.now() - new Date(seen.last_reported_at)) < 60000, seen);
        ok('the reporter is nowhere in the answer', !JSON.stringify(r.data).includes(anna.name) && !('reporter' in seen), seen);
        ok('the hidden ones cannot be closed by their id', (await status(one, hostOne, 'closed', host)).status === 404);

        // ---- whose event
        const missing = (await mine(99999999, host)).message;
        for (const [label, x] of [["another organizer's event", await mine(one, other)], ['a participant', await mine(one, anna)], ['an odd id', await mine('1e3', host)]]) ok(`${label} -> 404, same words as no event`, x.status === 404 && x.message === missing, x);
        ok('not signed in -> 401', (await go('GET', `/client/events/${one.id}/participant-reports`)).status === 401);
        r = await status(one, benInTwo, 'closed', host); ok("another event's report under my event -> 404", r.status === 404, r);
        r = await status(two, benInTwo, 'closed', host); ok("another organizer's report -> 404", r.status === 404, r);

        // ---- the contact person, with and without the Participants menu
        await sql('UPDATE website_clients SET mobile_proved = ?, mobile_proved_at = NOW() WHERE id = ?', [`+91${contact.mobile}`, contact.id]);
        const access = require('../src/middleware/eventOrganizerAccess');
        access.forget();
        const session = await require('../src/services/clientSession.service').issueSession({ client: await contact.reload(), req: { headers: {}, get: () => undefined, body: {}, socket: {} } });
        const asContact = { authorization: `Bearer ${session.accessToken}` };
        const contactRead = () => go('GET', `/client/events/${one.id}/participant-reports`, null, asContact);
        r = await contactRead(); ok('contact person: the same list, without the one about them', r.status === 200 && r.data.rows.length === 1 && r.data.rows[0].id === benOne, r);
        r = await go('GET', `/client/events/${hostTwo.id}/participant-reports`, null, asContact); ok("and not the host's other event", r.status === 404, r);
        await sql("UPDATE events SET contact_menu_ids = '[]' WHERE id = ?", [one.id]);
        const list = await go('GET', `/client/participants?event_id=${one.id}`, null, asContact);
        r = await contactRead(); ok('opens and closes together with Participants', (r.status === 200) === (list.status === 200 && list.data.length > 0), [r.status, list.status]);
        await sql('UPDATE events SET contact_menu_ids = NULL WHERE id = ?', [one.id]);

        // ---- one status for both sides
        r = await status(one, benOne, 'closed', host); ok('organizer closes', r.status === 200 && r.data.status === 'closed' && r.data.closed_at && r.data.closed_by === 'You', r);
        r = await admin('GET', `?search=${encodeURIComponent(TAG)}&limit=100`);
        const staffSees = (id) => r.data.rows.find((x) => x.id === id);
        ok('staff see all five, the reporter, and who closed it', r.data.rows.length === 5 && staffSees(benOne).status === 'closed' && staffSees(benOne).closed_by === 'the event organizer' && staffSees(benOne).reporter.name === anna.name, r.data);
        ok('staff see who runs the event', staffSees(hostOne).participant.state === 'team' && ['contact', 'mailed'].every((k) => r.data.rows.find((x) => x.reported.name === { contact, mailed }[k].name).participant.state === 'team'));
        r = await admin('PATCH', `/${benOne}/status`, { status: 'open' }); ok('staff open it again', r.status === 200 && (await mine(one, host)).data.counts.open === 1, r);
        r = await admin('PATCH', `/${benOne}/status`, { status: 'closed' });
        const after = (await mine(one, host, '?status=closed')).data;
        ok('staff close it: the organizer sees that, not which person', after.rows[0]?.closed_by === 'EventInvit team' && !JSON.stringify(after).includes(boss.full_name), after);
        r = await status(one, benOne, 'gone', host); ok('another status -> 422', r.status === 422, r);
        await status(one, benOne, 'open', host);

        // ---- one block for both sides
        const inEvent = async (e) => (await go('GET', `/client/events/${e.id}/participants`, null, as(ben))).status === 200;
        const noticesOf = async () => (await sql('SELECT COUNT(*) n FROM client_notifications WHERE website_client_id = ?', [ben.id]))[0].n;
        const notices = await noticesOf();
        ok('ben is in both events', await inEvent(one) && await inEvent(two));
        r = await go('PUT', `/client/participants/${row.ben}`, { is_blocked: true, block_reason: 'Misuse / Spam', block_note: 'After a report' }, as(host));
        ok('organizer blocks', r.status === 200 && r.data.participant.is_blocked, r);
        ok('ben is out of this event only', !(await inEvent(one)) && await inEvent(two));
        r = (await mine(one, host)).data.rows[0]; ok('the report shows the block and stays open', r.participant.is_blocked && r.participant.block_reason === 'Misuse / Spam' && r.status === 'open', r);
        r = await admin('PATCH', `/${benOne}/block`, { is_blocked: false }); ok('staff unblock', r.status === 200 && !r.data.participant.is_blocked && await inEvent(one), r);
        r = await admin('PATCH', `/${benOne}/block`, { is_blocked: true }); ok('staff must give a reason', r.status === 422 && await inEvent(one), r);
        r = await admin('PATCH', `/${benOne}/block`, { is_blocked: 'yes', block_reason: 'Other' }); ok('is_blocked must be true or false', r.status === 422, r);
        r = await admin('PATCH', `/${benOne}/block`, { is_blocked: true, block_reason: 'Misuse / Spam', block_note: 'Checked' });
        ok('staff block', r.status === 200 && r.data.participant.is_blocked && r.data.status === 'open' && !(await inEvent(one)) && await inEvent(two), r);
        r = (await go('GET', `/client/participants/${row.ben}`, null, as(host))).data.participant;
        ok('the organizer sees who blocked and why', r.block_reason === 'EventInvit team: Misuse / Spam' && r.block_note === 'Checked', r);
        ok('the account itself is untouched', (await sql('SELECT is_active FROM website_clients WHERE id = ?', [ben.id]))[0].is_active === 1);
        ok('ben is told nothing', await noticesOf() === notices);
        r = await admin('PATCH', `/${hostOne}/block`, { is_blocked: true, block_reason: 'Other' }); ok('somebody who runs the event cannot be blocked in it', r.status === 400 && /runs the event/.test(r.message), r);

        // ---- borders
        r = await admin('PATCH', `/${benOne}/block`, { is_blocked: false }, boss, 990033); ok('another company -> 404', r.status === 404, r);
        r = await go('PATCH', `/participant-reports/${benOne}/block`, { is_blocked: false }, as(host)); ok('an organizer session on the admin route -> refused', [401, 403].includes(r.status), r);
        const has = (await sql("SELECT COUNT(*) n FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ? AND p.slug = 'participant_reports.edit'", [plain.role_id]))[0].n;
        r = await admin('PATCH', `/${benOne}/block`, { is_blocked: false }, plain, plain.company_id); ok('a role without the permission -> 403', has || r.status === 403, r);
        r = await go('PUT', `/client/participants/${row.ben}`, { is_blocked: false }, as(other)); ok('another organizer cannot unblock', r.status === 404, r);

        // ---- the person is removed from the event
        await go('DELETE', `/client/participants/${row.ben}`, null, as(host));
        r = (await mine(one, host)).data.rows[0]; ok('removed: the report stays and says so', r.participant.state === 'left' && r.participant.id === null, r);
        r = await admin('PATCH', `/${benOne}/block`, { is_blocked: true, block_reason: 'Other' }); ok('and no block', r.status === 400 && /no longer/.test(r.message), r);
        r = await status(one, benOne, 'closed', host); ok('it can still be closed', r.status === 200, r);
        await sql('UPDATE events SET deleted_at = NOW() WHERE id = ?', [two.id]);
        r = (await admin('GET', `?search=PR-${benInTwo}&limit=100`)).data.rows.find((x) => x.id === benInTwo);
        ok('deleted event: staff are not offered a block', r?.participant.state === 'left' && r.participant.id === null, r);
        r = await admin('PATCH', `/${benInTwo}/block`, { is_blocked: true, block_reason: 'Other' }); ok('and none is made', r.status === 400, r);
        ok('an event without reports: empty', (await mine(hostTwo, host)).data.rows.length === 0);
    } finally {
        await cleanup();
        await new Promise((r) => { server.close(r); });
    }
    console.info(`\n${passed} passed, ${failed} failed`);
    process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
