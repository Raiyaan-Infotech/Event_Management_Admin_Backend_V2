/**
 * Report participant (2026-12-29): the app's report, the admin list, and what account deletion does
 * with reports. Local database, no server needed. Makes its own accounts and events and deletes them.
 *
 *   node tests/participant-reports.test.js
 */
require('dotenv').config();
for (const k of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'SES_ACCESS_KEY_ID', 'SES_SECRET_ACCESS_KEY']) process.env[k] = '';
process.env.NODE_ENV = 'test';
const http = require('http');
const app = require('../src/app');
const m = require('../src/models');
const { ensureParticipantReports } = require('../src/database/ensureParticipantReports');
const { erase } = require('../src/services/accountErasure.service');
const { generateAccessToken, generateWebsiteClientAccessToken } = require('../src/utils/jwt');

const A = 1, B = 990033, TAG = 'QA report test';
let passed = 0, failed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else { failed += 1; process.exitCode = 1; }
    console.info(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 600)}`);
};
const sql = async (q, r) => (await m.sequelize.query(q, { replacements: r }))[0];
const cleanup = async () => {
    const ids = (await sql('SELECT id FROM website_clients WHERE provider_id LIKE ? OR name LIKE ?', [`${TAG}%`, `${TAG}%`])).map((x) => x.id);
    await sql('DELETE FROM events WHERE name LIKE ?', [`${TAG}%`]);
    for (const id of ids) {
        await sql('DELETE FROM rate_limit_hits WHERE rl_key = ?', [`participant-report:${id}`]).catch(() => {});
        await sql('DELETE FROM website_clients WHERE id = ?', [id]);
    }
};

(async () => {
    if (!/localhost|127\.0\.0\.1/.test(process.env.DB_HOST)) throw new Error('Local database only.');
    m.sequelize.options.logging = false;
    await sql('SELECT 1');
    await ensureParticipantReports();
    ok('second start changes nothing', (await ensureParticipantReports()) === false);
    // Two PM2 copies starting together on a database without the table.
    const had = (await sql('SELECT COUNT(*) n FROM participant_reports'))[0].n;
    if (!had) {
        await sql('DROP TABLE participant_reports');
        const both = await Promise.allSettled([ensureParticipantReports(), ensureParticipantReports()]);
        ok('two copies starting at once both succeed', both.every((x) => x.status === 'fulfilled'), both.map((x) => x.reason?.message));
    }
    ok('the two permissions exist once', (await sql("SELECT slug FROM permissions WHERE slug LIKE 'participant_reports.%'")).length === 2);
    await cleanup();

    const server = http.createServer(app);
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    const boss = await m.User.findOne({ include: [{ model: m.Role, as: 'role', where: { slug: 'super_admin' } }] });
    const plain = await m.User.findOne({ include: [{ model: m.Role, as: 'role', where: { slug: 'admin' } }] });
    const go = async (method, path, body, headers) => {
        const r = await fetch(base + path, { method, body: body && JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });
        const j = await r.json().catch(() => null);
        return { status: r.status, data: j?.data, message: j?.message };
    };
    const call = (method, path, body, { company = A, user = boss } = {}) => go(method, path, body, { 'x-company-id': String(company), ...(user ? { cookie: `access_token=${generateAccessToken(user)}` } : {}) });
    const as = (client) => ({ authorization: `Bearer ${generateWebsiteClientAccessToken(client)}` });

    try {
        const person = (n, extra) => m.WebsiteClient.create({ name: `${TAG} P${n}`, vendor_id: 1, company_id: 1, dial_code: '+91', mobile: `900000${7100 + n}`, is_active: 1, provider_id: `${TAG} ${n}`, ...extra });
        const host = await person(0), anna = await person(1), ben = await person(2), cara = await person(3), outsider = await person(4), contact = await person(5, { mobile_verified: 1 });
        const event = (n, extra) => m.Event.create({ website_client_id: host.id, vendor_id: 1, company_id: 1, name: `${TAG} E${n}`, start_date: '2027-06-20', end_date: '2027-06-20', status: 'upcoming', ...extra }, { hooks: false });
        const one = await event(1), two = await event(2);
        const join = async (e, c, extra) => (await m.EventParticipant.create({ event_id: e.id, website_client_id: host.id, participant_client_id: c?.id ?? null, company_id: 1, name: c ? c.name : `${TAG} typed`, dial_code: '+91', mobile: c ? c.mobile : '9000007199', ...extra }, { hooks: false })).id;
        const annaRow = await join(one, anna), benRow = await join(one, ben), caraTwo = await join(two, cara), typed = await join(one, null);
        const url = (e, p) => `/client/events/${e?.id ?? e}/participants/${p}/report`;
        const reports = () => sql('SELECT * FROM participant_reports WHERE event_id IN (?, ?) ORDER BY id', [one.id, two.id]);
        const good = { reason: 'harassment', note: '  Sent rude\nmessages\u0007 ' };

        // ---- who may report whom
        let r = await go('POST', url(one, benRow), good); ok('not signed in -> 401', r.status === 401, r);
        r = await go('POST', url(one, benRow), good, as(outsider)); ok('somebody who is not in the event -> 404', r.status === 404, r);
        const refusal = r.message;
        r = await go('POST', url(two, caraTwo), good, as(anna)); ok('a person of another event -> 404', r.status === 404 && r.message === refusal, r);
        r = await go('POST', url(one, caraTwo), good, as(anna)); ok("another event's row under my event -> 404", r.status === 404 && r.message === refusal, r);
        r = await go('POST', url(one, typed), good, as(anna)); ok('a row without an account -> 404', r.status === 404, r);
        r = await go('POST', url(one, 99999999), good, as(anna)); ok('nobody there -> 404', r.status === 404, r);
        r = await go('POST', url('1e3', benRow), good, as(anna)); ok('odd event id -> refused', r.status === 404, r);
        r = await go('POST', url(one, annaRow), good, as(anna)); ok('myself -> 400', r.status === 400 && /yourself/.test(r.message), r);
        ok('nothing was saved so far', (await reports()).length === 0);
        await sql('DELETE FROM rate_limit_hits WHERE rl_key LIKE ?', [`participant-report:${anna.id}`]);

        // ---- what is checked
        for (const [label, body] of [['no reason', {}], ['unknown reason', { reason: 'boring' }], ['a name of every object as reason', { reason: 'constructor' }], ['a list as reason', { reason: ['spam'] }], ['note too long', { reason: 'spam', note: 'a'.repeat(501) }], ['an object as note', { reason: 'spam', note: { a: 1 } }]]) {
            r = await go('POST', url(one, benRow), body, as(anna)); ok(`refused: ${label}`, r.status === 422, r);
        }

        // ---- a report
        r = await go('POST', url(one, benRow), { ...good, reporter_client_id: cara.id, reporter_name: 'X', status: 'closed', company_id: B }, as(anna));
        let [row] = await reports();
        ok('a report is saved', r.status === 201 && r.data === null && row, r);
        ok('the reporter comes from the session, nothing else from the body', row.reporter_client_id === anna.id && row.reporter_name === anna.name && row.reported_client_id === ben.id && row.company_id === A && row.status === 'open', row);
        ok('reason and note are kept, control characters are not', row.reason === 'harassment' && row.note === 'Sent rude\nmessages', row);
        const twice = await Promise.all([1, 2].map(() => go('POST', url(one, benRow), { reason: 'spam' }, as(anna))));
        [row] = await reports();
        ok('reporting again makes no second row', twice.every((x) => x.status === 201) && (await reports()).length === 1 && row.times_reported === 3 && row.reason === 'spam' && row.note === 'Sent rude\nmessages', [twice, row]);
        ok('the reported person is told nothing', (await sql('SELECT COUNT(*) n FROM client_notifications WHERE website_client_id = ?', [ben.id]))[0].n === 0);
        r = await go('POST', url(one, benRow), { reason: 'spam' }, as(anna)); r = await go('POST', url(one, benRow), { reason: 'spam' }, as(anna));
        ok('after ten tries -> 429 with a plain message', r.status === 429 && /wait/i.test(r.message), r);
        r = await go('POST', url(one, annaRow), { reason: 'other' }, as(ben)); ok('the other way round is its own report', r.status === 201 && (await reports()).length === 2, r);
        r = await go('POST', url(one, benRow), { reason: 'fake_profile' }, as(host)); ok('the host may report too', r.status === 201 && (await reports()).length === 3, r);
        await sql('UPDATE event_participants SET is_blocked = 1 WHERE id = ?', [annaRow]);
        await sql('DELETE FROM rate_limit_hits WHERE rl_key = ?', [`participant-report:${anna.id}`]);
        r = await go('POST', url(one, benRow), { reason: 'spam' }, as(anna)); ok('blocked by the host -> no longer in the event', r.status === 404, r);
        await sql('UPDATE event_participants SET is_blocked = 0 WHERE id = ?', [annaRow]);

        // ---- the contact person acts for the host, but the report is their own
        await sql('UPDATE events SET contact_phone = ? WHERE id = ?', [`+91 ${contact.mobile}`, one.id]);
        await sql('UPDATE website_clients SET mobile_proved = ?, mobile_proved_at = NOW() WHERE id = ?', [`+91${contact.mobile}`, contact.id]);
        require('../src/middleware/eventOrganizerAccess').forget?.();
        // Only a session from a real code opens the event to them.
        const signedIn = await require('../src/services/clientSession.service').issueSession({ client: await contact.reload(), req: { headers: {}, get: () => undefined, body: {}, socket: {} } });
        const asContact = { authorization: `Bearer ${signedIn.accessToken}` };
        r = await go('POST', url(one, benRow), { reason: 'other' }, asContact);
        const byContact = (await reports()).filter((x) => x.reporter_client_id === contact.id);
        ok('a contact person reports as themselves', r.status === 201 && byContact.length === 1 && byContact[0].reporter_name === contact.name, r);
        r = await go('POST', url(two, caraTwo), { reason: 'other' }, asContact);
        ok("and not in the host's other event", r.status === 404, r);

        // ---- the directory marks my own row
        r = await go('GET', `/client/events/${one.id}/participants`, null, as(anna));
        ok('the list marks only my own row', r.data.filter((x) => x.is_me).map((x) => x.id).join() === String(annaRow) && r.data.length === 2, r);

        // ---- admin
        const list = async (q = '', opt) => (await call('GET', `/participant-reports?limit=100&search=${encodeURIComponent(TAG)}${q}`, null, opt));
        r = await list();
        const mine = r.data.rows.find((x) => x.id === row.id);
        ok('list: reason, note, event and both people', mine.reason_label === 'Spam' && mine.note === row.note && mine.event.name === one.name && mine.reporter.name === anna.name && mine.reported.name === ben.name && mine.times_reported >= 3 && mine.code.startsWith('PR-'), mine);
        const all = r.data.rows.length;
        ok('counts match', r.data.counts.open === all && r.data.counts.closed === 0 && r.data.pagination.totalItems === all, r.data);
        ok('filters: reason, page size, search by code', (await list('&reason=fake_profile')).data.rows.length === 1 && (await call('GET', `/participant-reports?limit=1&search=${encodeURIComponent(TAG)}`)).data.rows.length === 1 && (await call('GET', `/participant-reports?search=${mine.code}`)).data.rows.some((x) => x.id === row.id));
        r = await call('GET', '/participant-reports/options');
        ok('options: five reasons and the time zone', r.data.reasons.length === 5 && typeof r.data.timezone === 'string' && r.data.timezone.length > 2, r);
        ok('% and _ are plain characters', (await call('GET', '/participant-reports?search=%25_%25')).data.rows.length === 0);
        r = await call('PATCH', `/participant-reports/${row.id}/status`, { status: 'closed' });
        ok('close: status, time and who', r.status === 200 && r.data.status === 'closed' && r.data.closed_at && r.data.closed_by === boss.full_name, r);
        r = await list('&status=open'); ok('a closed report leaves the open list', !r.data.rows.some((x) => x.id === row.id) && r.data.counts.closed === 1 && r.data.pagination.totalItems === all - 1, r.data.counts);
        r = await call('PATCH', `/participant-reports/${row.id}/status`, { status: 'gone' }); ok('another status -> 422', r.status === 422, r);
        await go('POST', url(one, benRow), { reason: 'harassment', note: 'Again' }, as(anna));
        [row] = await reports(); ok('reported again: open again, new words', row.status === 'open' && row.closed_by === null && row.note === 'Again', row);

        // ---- borders and permissions
        r = await call('GET', '/participant-reports', null, { user: null }); ok('admin list, not signed in -> 401', r.status === 401, r);
        r = await go('GET', '/participant-reports', null, as(anna)); ok('admin list with an app session -> refused', [401, 403].includes(r.status), r);
        const has = (await sql("SELECT COUNT(*) n FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ? AND p.slug LIKE 'participant_reports.%'", [plain.role_id]))[0].n;
        for (const [me, p, b] of [['GET', ''], ['GET', '/options'], ['PATCH', `/${row.id}/status`, { status: 'closed' }]]) {
            r = await call(me, `/participant-reports${p}`, b, { user: plain, company: plain.company_id });
            ok(`a role without the permission: ${me} ${p || '/'} -> 403`, has || r.status === 403, r);
        }
        await sql('UPDATE participant_reports SET company_id = ? WHERE id = ?', [B, row.id]);
        r = await call('PATCH', `/participant-reports/${row.id}/status`, { status: 'closed' }); ok("another company's report -> 404", r.status === 404 && !(await list()).data.rows.some((x) => x.id === row.id), r);
        await sql('UPDATE participant_reports SET company_id = ? WHERE id = ?', [A, row.id]);

        // ---- deleting an account
        await m.sequelize.transaction((t) => m.WebsiteClient.scope(null).findByPk(anna.id, { transaction: t }).then((c) => erase(c, t)));
        let left = await reports();
        const kept = left.find((x) => x.id === row.id);
        ok('the reporter leaves: the report stays without name and words', kept && kept.reporter_client_id === null && kept.reporter_name === 'Deleted user' && kept.note === null && kept.status === 'open', kept);
        ok('reports ABOUT the deleted person are gone', !left.some((x) => x.reported_client_id === anna.id), left);
        await m.sequelize.transaction((t) => m.WebsiteClient.scope(null).findByPk(ben.id, { transaction: t }).then((c) => erase(c, t)));
        left = await reports(); ok('the reported person leaves: their reports go', left.length === 0, left);
    } finally {
        await cleanup();
        await new Promise((r) => { server.close(r); });
    }
    console.info(`\n${passed} passed, ${failed} failed`);
    process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
