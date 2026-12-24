/**
 * An invitation is not sent twice (2026-12-24): double click, retry, two server PROCESSES at once,
 * portals without a request key, and that a second send on purpose still works. Starts two small
 * copies of this app on free ports; the mail goes to a catcher on this computer
 * (helpers/offline.js). Local database; deletes every row it makes. Run it alone: suites that catch
 * mail share the local mail settings.
 *
 *   node tests/invitation-send-once.test.js
 */
const { proveOff, blocked } = require('./helpers/offline');
const http = require('http');

if (process.argv[2] === 'serve') {
    proveOff();
    const server = http.createServer(require('../src/app'));
    server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));
    process.on('message', () => process.send({ blocked: blocked.length }));
    process.on('disconnect', () => process.exit());
    return;
}

const { fork } = require('child_process');
const crypto = require('crypto');
const m = require('../src/models');
const sessions = require('../src/services/clientSession.service');
const { ensureInvitationSendRequests } = require('../src/database/ensureInvitationSendRequests');
const catcher = require('./helpers/smtpCatcher');

const { Op } = m.Sequelize;
const TAG = `qa-once-${Date.now()}`;
let passed = 0, failed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else { failed += 1; process.exitCode = 1; }
    console.info(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 600)}`);
};
const sql = async (q, r) => (await m.sequelize.query(q, { replacements: r }))[0];

(async () => {
    proveOff();
    await ensureInvitationSendRequests();
    await ensureInvitationSendRequests();
    ok('the table is there; the start step may run twice', (await sql('SHOW TABLES LIKE "invitation_send_requests"')).length === 1);

    const mail = await catcher();
    const children = await Promise.all([1, 2].map(() => new Promise((resolve, reject) => {
        const child = fork(__filename, ['serve'], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
        child.once('message', ({ port }) => resolve({ child, port }));
        child.once('exit', reject);
    })));
    let configId = null, event;
    const clients = [];
    try {
        configId = (await m.sequelize.query(
            `INSERT INTO email_configs (name, driver, host, port, encryption, from_name, from_email, is_default, is_active, created_at, updated_at)
             VALUES (?, 'smtp', '127.0.0.1', ?, 'none', 'EventInvit', 'qa@example.test', 1, 1, NOW(), NOW())`,
            { replacements: [TAG, mail.port], type: m.Sequelize.QueryTypes.INSERT },
        ))[0];
        const tokens = [];
        for (const who of ['host', 'other']) {
            const c = await m.WebsiteClient.create({
                name: `QA ${who}`, email: `${TAG}-${who}@example.test`, vendor_id: 1, company_id: 1, source: 'website', email_verified: 1, is_active: 1,
            });
            clients.push(c);
            tokens.push((await sessions.issueSession({ client: c, req: { headers: {}, ip: '127.0.0.1' } })).accessToken);
        }
        event = await m.Event.create({ website_client_id: clients[0].id, company_id: 1, name: TAG, status: 'upcoming', privacy: 'public', start_date: '2027-02-01', end_date: '2027-02-02' });
        const guests = await Promise.all([1, 2, 3].map((i) => m.Guest.create({ website_client_id: clients[0].id, event_id: event.id, name: `Guest ${i}`, email: `${TAG}-g${i}@example.test` })));

        const call = async (path, body, { server = 0, token = tokens[0] } = {}) => {
            const r = await fetch(`http://127.0.0.1:${children[server].port}/api/v1/client/invitation-sends${path}`, {
                method: 'POST', body: JSON.stringify(body || {}), headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
            });
            const json = await r.json();
            return { status: r.status, data: json.data, message: json.message };
        };
        const invite = (extra = {}) => ({
            event_id: event.id, audience: 'both', channels: ['email'], subject: 'Hello {guest_name}',
            messages: { email: '<p>Dear {guest_name}, please come.</p>' }, guest_ids: guests.map((g) => g.id), ...extra,
        });
        const key = () => crypto.randomUUID();
        const mails = () => mail.mails.filter((x) => x.to.some((t) => t.includes('-g'))).length;
        const rows = () => m.InvitationSend.count({ where: { event_id: event.id } });
        /** Runs `fn`; returns its result and how many guest emails it made. */
        const counted = async (fn) => { const [a, b] = [mails(), await rows()]; const out = await fn(); return { out, mails: mails() - a, rows: await rows() - b }; };

        /* ── With a key ── */
        const k = key();
        let t = await counted(() => call('', invite({ request_key: k })));
        const first = t.out;
        ok('a normal send: 201, one email per guest', first.status === 201 && first.data.duplicate === false && t.mails === 3 && t.rows === 3 && first.data.delivered === 3, t);
        t = await counted(() => call('', invite({ request_key: k }), { server: 1 }));
        const same = ['batch_key', 'campaign_key', 'campaign_name', 'channel', 'channels', 'by_channel', 'status', 'recipients', 'delivered', 'failed', 'skipped', 'audience', 'delivery_connected', 'scheduled_at'];
        ok('the same key again, at the other process: 200, nothing sent', t.out.status === 200 && t.out.data.duplicate === true && t.mails === 0 && t.rows === 0, t);
        ok('...with the answer of the first send', same.every((f) => JSON.stringify(t.out.data[f]) === JSON.stringify(first.data[f])), same.filter((f) => JSON.stringify(t.out.data[f]) !== JSON.stringify(first.data[f])).map((f) => [f, first.data[f], t.out.data[f]]));
        t = await counted(() => call('', invite({ request_key: k, subject: 'Another' })));
        ok('the same key with other content: 409, nothing sent', t.out.status === 409 && t.mails === 0 && t.rows === 0, t);
        for (const badKey of ['short', 'has space in it', 'x'.repeat(65), 12345678]) {
            t = await counted(() => call('', invite({ request_key: badKey })));
            ok(`a bad key is refused (${String(badKey).slice(0, 16)})`, t.out.status === 400 && t.rows === 0, t);
        }
        t = await counted(() => call('', invite({ request_key: key() })));
        ok('a new key: the same invitation goes out again, on purpose, at once', t.out.status === 201 && t.mails === 3, t);

        for (let round = 1; round <= 3; round += 1) {
            const both = key();
            t = await counted(() => Promise.all([0, 1, 0, 1, 0, 1].map((server) => call('', invite({ request_key: both }), { server }))));
            ok(`six at once over two processes (${round}): one send`, t.mails === 3 && t.rows === 3 && t.out.filter((r) => r.status === 201).length === 1
                && t.out.filter((r) => r.status === 200 && r.data.duplicate && r.data.delivered === 3).length === 5, t);
        }

        const unused = key();
        const refused = await call('', invite({ request_key: unused, guest_ids: [] }));
        t = await counted(() => call('', invite({ request_key: unused })));
        ok('a refused request does not use its key up', refused.status === 400 && t.out.status === 201 && t.mails === 3, [refused, t]);
        const foreign = await call('', invite({ request_key: k }), { token: tokens[1] });
        ok("another client cannot read a send by its key", foreign.status === 404, foreign);

        /* ── Without a key (portals from before) ── */
        const text = { subject: 'Old portal' };
        t = await counted(() => Promise.all([0, 1, 0, 1].map((server) => call('', invite(text), { server }))));
        ok('no key, four at once over two processes: one send', t.mails === 3 && t.rows === 3 && t.out.filter((r) => r.status === 201).length === 1, t);
        t = await counted(() => call('', invite({ ...text, guest_ids: guests.map((g) => g.id).reverse() })));
        ok('no key, again within 5 minutes (guests in another order): 200, nothing sent', t.out.status === 200 && t.out.data.duplicate === true && t.mails === 0, t);
        t = await counted(() => call('', invite({ ...text, messages: { email: '<p>Changed</p>' } })));
        ok('no key, other text: goes out', t.out.status === 201 && t.mails === 3, t);
        t = await counted(() => call('', invite({ ...text, guest_ids: [guests[0].id] })));
        ok('no key, other guests: goes out', t.out.status === 201 && t.mails === 1, t);
        await sql('UPDATE invitation_send_requests SET created_at = created_at - INTERVAL 6 MINUTE WHERE website_client_id = ?', [clients[0].id]);
        t = await counted(() => call('', invite(text)));
        ok('no key, after 5 minutes: goes out again', t.out.status === 201 && t.mails === 3, t);

        await sql('UPDATE email_configs SET port = 1 WHERE id = ?', [configId]);
        const down = invite({ subject: 'Mail server down' });
        const lost = await call('', down);
        await sql('UPDATE email_configs SET port = ? WHERE id = ?', [mail.port, configId]);
        t = await counted(() => call('', down));
        ok('every message of the first send failed: trying again is allowed at once', lost.data.status === 'failed' && t.out.status === 201 && t.mails === 3, [lost, t]);

        /* ── Scheduled ── */
        const at = new Date(Date.now() + 3600_000).toISOString();
        const later = invite({ subject: 'Later', scheduled_at: at, request_key: key() });
        t = await counted(() => Promise.all([0, 1].map((server) => call('', later, { server }))));
        ok('scheduled, double click: planned once', t.rows === 3 && t.mails === 0 && t.out.every((r) => r.data.status === 'scheduled'), t);

        /* ── Resend ── */
        const [one] = await m.InvitationSend.findAll({ where: { batch_key: first.data.batch_key }, order: [['id', 'ASC']] });
        await sql("UPDATE invitation_sends SET sent_at = sent_at - INTERVAL 2 MINUTE WHERE batch_key = ?", [first.data.batch_key]);
        t = await counted(() => Promise.all([0, 1, 0, 1].map((server) => call(`/${one.id}/resend`, null, { server }))));
        ok('Resend one guest, four at once: one email, the others 409', t.mails === 1 && t.out.filter((r) => r.status === 200).length === 1 && t.out.filter((r) => r.status === 409).length === 3, t);
        await sql("UPDATE invitation_sends SET sent_at = sent_at - INTERVAL 2 MINUTE WHERE batch_key = ?", [first.data.batch_key]);
        t = await counted(() => Promise.all([0, 1].map((server) => call(`/campaigns/${first.data.campaign_key}/resend`, null, { server }))));
        ok('Resend a whole invitation, double click: one email per guest, the other 409', t.mails === 3 && t.out.map((r) => r.status).sort().join() === '200,409', t);
        await sql("UPDATE invitation_sends SET status = 'failed', sent_at = NOW() WHERE id = ?", [one.id]);
        t = await counted(() => call(`/${one.id}/resend`));
        ok('a failed one can be resent at once', t.out.status === 200 && t.mails === 1, t);

        await sql('UPDATE invitation_send_requests SET created_at = NOW() - INTERVAL 40 DAY WHERE website_client_id = ?', [clients[0].id]);
        await call('', invite({ request_key: key(), subject: 'Clean' }));
        await new Promise((r) => { setTimeout(r, 300); });
        ok('requests older than 30 days are forgotten', (await sql('SELECT COUNT(*) n FROM invitation_send_requests WHERE website_client_id = ?', [clients[0].id]))[0].n === 1);

        const counts = await Promise.all(children.map(({ child }) => new Promise((r) => { child.once('message', (x) => r(x.blocked)); child.send('?'); })));
        ok('nothing tried to leave this computer; every email went to the test addresses', blocked.length + counts[0] + counts[1] === 0 && mail.mails.every((x) => x.to.every((y) => y.endsWith('@example.test'))), counts);
    } finally {
        children.forEach(({ child }) => { child.removeAllListeners('exit'); child.disconnect(); });
        if (configId) await sql('DELETE FROM email_configs WHERE id = ?', [configId]);
        if (event) {
            await sql('DELETE FROM invitation_sends WHERE event_id = ?', [event.id]);
            await sql('DELETE FROM guests WHERE event_id = ?', [event.id]);
            await sql('DELETE FROM events WHERE id = ?', [event.id]);
        }
        const ids = clients.map((c) => c.id);
        if (ids.length) {
            await sql('DELETE FROM client_sessions WHERE website_client_id IN (?)', [ids]);
            await sql('DELETE FROM website_clients WHERE id IN (?)', [ids]);
        }
        ok('cleanup', (await m.WebsiteClient.unscoped().count({ where: { email: { [Op.like]: `${TAG}%` } }, paranoid: false })) === 0
            && (await sql('SELECT COUNT(*) n FROM invitation_send_requests WHERE website_client_id IN (?)', [ids]))[0].n === 0);
        await mail.close();
    }
})().catch((e) => { console.error('ERROR', e); process.exitCode = 1; }).finally(async () => {
    console.info(`\n${passed} passed, ${failed} failed`);
    await m.sequelize.close();
    process.exit();
});
