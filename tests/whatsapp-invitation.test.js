/**
 * WhatsApp invitations through MSG91 (2026-12-30). NOTHING IS SENT: axios.post is replaced before
 * the services load, every connection to another computer is stopped (helpers/offline.js), and the
 * key is a made-up one. Local database; deletes every row and file it makes.
 *
 *   node tests/whatsapp-invitation.test.js
 */
const { proveOff, blocked } = require('./helpers/offline');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const axios = require('axios');

const calls = [];
let answer = () => ({ status: 200, data: { status: 'success', hasError: false, data: 'Message sent', request_id: `req-${calls.length}` } });
axios.post = async (url, body, opts) => { calls.push({ url, body, key: opts?.headers?.authkey }); return answer(body); };

const m = require('../src/models');
const settings = require('../src/services/msg91Settings.service');
const msg91 = require('../src/services/msg91Whatsapp.service');
const config = require('../src/services/msg91Config.service');
const wa = require('../src/services/whatsappInvitation.service');
const sends = require('../src/services/clientInvitationSend.service');
const { ensureWhatsappInvitations } = require('../src/database/ensureWhatsappInvitations');

const TAG = `qa-wa-${Date.now()}`;
const UPLOADS = path.resolve(__dirname, '../uploads');
let passed = 0, failed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else { failed += 1; process.exitCode = 1; }
    console.info(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 700)}`);
};
const sql = async (q, r) => (await m.sequelize.query(q, { replacements: r }))[0];
const refusal = async (fn) => { try { await fn(); return null; } catch (e) { return `${e.statusCode || ''} ${e.message}`; } };
const real = { load: settings.load, current: settings.current };
const fake = { active: true, otpChannel: true, authKey: 'made-up-key', invitationsEnabled: true, otp: { wa_number: '15550000000', wa_template: 'otp_verify', wa_language: 'en', wa_namespace: '', whatsapp_enabled: false } };

(async () => {
    proveOff();
    await Promise.all([ensureWhatsappInvitations(), ensureWhatsappInvitations()]);
    ok('schema: two starts at once', (await sql("SHOW COLUMNS FROM invitation_sends LIKE 'provider'")).length === 1
        && (await sql("SHOW COLUMNS FROM msg91_configs LIKE 'whatsapp'")).length === 1 && (await sql("SHOW TABLES LIKE 'whatsapp_messages'")).length === 1);

    /* ── The admin's switch (the saved row is put back) ── */
    const before = await m.Msg91Config.findOne({ order: [['id', 'ASC']] });
    if (before) {
        const [was, by] = [before.whatsapp, before.updated_by];
        try {
            await before.update({ whatsapp: null });
            ok('switch: off when never set', (await settings.refresh()).invitationsEnabled === false && (await config.get()).whatsapp.invitations_enabled === false);
            await config.updateSection('whatsapp', { invitations_enabled: true, junk: 1 });
            ok('switch: saved and read, unknown fields dropped', (await settings.refresh()).invitationsEnabled === true
                && JSON.stringify((await before.reload()).whatsapp) === '{"invitations_enabled":true}');
            await before.update({ is_active: true });
            process.env.MSG91_INVITATIONS_ENABLED = 'false';
            ok('switch: MSG91_INVITATIONS_ENABLED=false wins', !(await msg91.invitationsReady()));
            delete process.env.MSG91_INVITATIONS_ENABLED;
            const mode = process.env.NODE_ENV;
            process.env.NODE_ENV = 'development';
            ok('switch: a development computer needs =true too', !(await msg91.invitationsReady()));
            process.env.NODE_ENV = mode;
        } finally {
            await before.update({ whatsapp: was, updated_by: by });
            await settings.refresh();
        }
    }
    settings.load = async () => fake;
    settings.current = () => fake;
    process.env.MSG91_INVITATIONS_ENABLED = 'true';

    const files = [];
    const picture = async (name, format, w = 600, h = 800) => {
        const dir = path.join(UPLOADS, 'event-covers');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `${TAG}-${name}`);
        await sharp({ create: { width: w, height: h, channels: 3, background: '#aa3366' } }).toFormat(format).toFile(file);
        files.push(file);
        return `/uploads/event-covers/${TAG}-${name}`;
    };
    let client, event;
    try {
        client = await m.WebsiteClient.create({ name: 'QA Host', email: `${TAG}@example.test`, vendor_id: 1, company_id: 1, source: 'website', email_verified: 1, is_active: 1 });
        const card = await picture('card.png', 'png');
        const cover = await picture('cover.jpg', 'jpeg');
        const webp = await picture('cover.webp', 'webp');
        event = await m.Event.create({
            website_client_id: client.id, company_id: 1, name: 'Arjun & Priya *Wedding*', host_one: 'Arjun', host_two: 'Priya', status: 'upcoming', privacy: 'public',
            start_date: '2027-02-14', end_date: '2027-02-14', start_time: '10:00:00', venue_name: 'Grand Palace Hall', venue_address: 'Anna Salai,\n\tChennai',
            invitation_image: card, cover_image: cover, qr_token: 'EVQ1.aaa.bbb.ccc-_1',
        });
        const guest = (name, extra) => m.Guest.create({ website_client_id: client.id, event_id: event.id, name, ...extra });
        const g = {
            ok: await guest('Rahul Sharma', { dial_code: '+91', mobile: '9876500001' }),
            dubai: await guest('Dubai', { dial_code: '+91', mobile: '9876500002', whatsapp: '+971501234567' }),
            sg: await guest('Singapore', { dial_code: '+65', mobile: '81234567' }),
            none: await guest('No number', { email: 'x@example.test' }),
            bad: await guest('Bad number', { dial_code: '+91', mobile: '12345' }),
            badWa: await guest('Bad WhatsApp', { dial_code: '+91', mobile: '9876500003', whatsapp: '111' }),
        };
        const all = Object.values(g).map((x) => x.id);
        const invite = (extra = {}) => ({ event_id: event.id, audience: 'both', channels: ['whatsapp'], messages: { whatsapp: 'my own words' }, guest_ids: [g.ok.id], timezone: 'Asia/Kolkata', request_key: `${TAG}-${Math.random().toString(36).slice(2)}`, ...extra });
        const counted = async (fn) => { const n = calls.length; const out = await fn(); return { out, sent: calls.slice(n) }; };
        const rowsOf = (batch) => m.InvitationSend.findAll({ where: { batch_key: batch }, order: [['id', 'ASC']], raw: true });
        const partsOf = (c) => c.body.payload.template.to_and_components[0];
        const ledger = async () => (await sql('SELECT COUNT(*) n FROM whatsapp_messages WHERE event_id = ?', [event.id]))[0].n;

        /* ── Numbers ── */
        const num = (x) => wa.numberOf(x)?.to ?? null;
        ok('numbers: country code added, own +code wins, short national numbers', num(g.ok) === '919876500001' && num(g.dubai) === '971501234567' && num(g.sg) === '6581234567', [num(g.ok), num(g.dubai), num(g.sg)]);
        ok('numbers: none / wrong / wrong WhatsApp are not guessed', [g.none, g.bad, g.badWa].every((x) => num(x) === null));
        ok('numbers: typed with the code or a leading 0', num({ dial_code: '+91', mobile: '919876500001' }) === '919876500001' && num({ dial_code: '+91', mobile: '098765 00001' }) === '919876500001');

        /* ── Switched off ── */
        fake.invitationsEnabled = false;
        let t = await counted(() => refusal(() => sends.send(client, invite())));
        ok('switch off: refused, nothing sent or saved', /^400 .*not available yet/.test(t.out) && !t.sent.length && !(await m.InvitationSend.count({ where: { event_id: event.id } })), t);
        ok('switch off: the portal is told', (await sends.getAudience(client, { eventId: event.id })).whatsapp.available === false);
        ok('switch off: sendInvitation itself refuses', (await msg91.sendInvitation({ to: '1', name: 'x', language: 'en', components: {} })).reason === 'disabled' && !calls.length);
        fake.invitationsEnabled = true;

        /* ── What the portal gets ── */
        const audience = await sends.getAudience(client, { eventId: event.id });
        ok('portal: on, the real text, who can get it', audience.whatsapp.available && audience.whatsapp.text.includes('*Arjun & Priya Wedding*, hosted by Arjun & Priya.') && audience.whatsapp.text.startsWith('Dear {guest_name},')
            && audience.guests.filter((x) => x.whatsapp_ok).length === 3, audience.whatsapp);

        /* ── The message ── */
        t = await counted(() => sends.send(client, invite({ guest_ids: all })));
        const first = t.out;
        ok('send: three guests, three skipped', first.status === 'sent' && first.recipients === 3 && first.delivered === 3 && first.failed === 0 && first.skipped === 3 && t.sent.length === 3, first);
        const mine = t.sent.find((c) => partsOf(c).to[0] === '919876500001');
        const tpl = mine.body.payload.template;
        ok('payload: endpoint, number, template, language', mine.url === msg91.ENDPOINT && mine.body.integrated_number === '15550000000' && tpl.name === 'event_invitation_v1' && tpl.language.code === 'en' && mine.key === 'made-up-key');
        ok('payload: header picture + six values + button token', JSON.stringify(partsOf(mine).components) === JSON.stringify({
            header_1: { type: 'image', value: `https://api.eventinvit.in${card}` },
            body_1: { type: 'text', value: 'Rahul Sharma' }, body_2: { type: 'text', value: 'Arjun & Priya Wedding' }, body_3: { type: 'text', value: 'Arjun & Priya' },
            body_4: { type: 'text', value: '14 February 2027' }, body_5: { type: 'text', value: '10:00 AM' }, body_6: { type: 'text', value: 'Grand Palace Hall, Anna Salai, Chennai' },
            button_1: { subtype: 'url', type: 'text', value: partsOf(mine).components.button_1.value },
        }), partsOf(mine).components);
        let rows = await rowsOf(first.batch_key);
        const tracking = require('../src/services/invitationTracking.service');
        const links = t.sent.map((c) => partsOf(c).components.button_1.value.split('~'));
        ok('button: event token, then each guest\'s own code', links.every((l) => l.length === 2 && l[0] === 'EVQ1.aaa.bbb.ccc-_1')
            && links.map((l) => tracking.idFromToken(l[1])).sort().join() === rows.map((r) => r.id).sort().join(), links);
        ok('rows: sent (never delivered), marked msg91, own words not used', rows.length === 3 && rows.every((r) => r.status === 'sent' && r.provider === 'msg91' && !r.delivered_at && r.message.includes('warmly invited') && !r.message.includes('my own words')), rows[0]);
        const led = await sql('SELECT country_code c, request_id r FROM whatsapp_messages WHERE event_id = ? ORDER BY country_code', [event.id]);
        ok('ledger: one row per message, with country and id', led.length === 3 && led.map((x) => x.c).sort().join() === '65,91,971' && led.every((x) => /^req-/.test(x.r)), led);

        const bare = wa.valuesFor({ name: 'X' }, { name: '' }, '  ');
        ok('no blank values', Object.values(bare).every(Boolean) && bare.event_date === 'To be announced' && bare.venue === 'To be announced' && bare.guest_name === 'Guest', bare);
        const long = wa.valuesFor({ name: '🎉'.repeat(300), venue_name: 'v'.repeat(255), venue_address: 'a'.repeat(500), host_one: 'h'.repeat(120), host_two: 'k'.repeat(120) }, client, 'n'.repeat(200));
        ok('long values stay under 1,024 characters', wa.TEMPLATE.body.length + Object.values(long).join('').length < 1024, wa.TEMPLATE.body.length + Object.values(long).join('').length);

        /* ── History ── */
        const report = async (token) => { const res = { status: () => res, json: () => res }; await require('../src/controllers/invitationTracking.controller').report({ body: { token, action: 'click' } }, res); };
        const history = async () => (await sends.campaigns(client, { event_id: event.id, limit: 50 }));
        let h = await history();
        ok('history: sent 3, delivered 0, completed', h.rows[0].status === 'completed' && h.rows[0].sent === 3 && h.rows[0].delivered === 0 && h.stats.sent === 3 && h.stats.delivered === 0 && h.stats.trackable === 0, h);

        /* ── Click ── */
        const tapped = links[0][1];
        await report(`${tapped.slice(0, -1)}${tapped.endsWith('A') ? 'B' : 'A'}`);
        await report(undefined);
        ok('click: a made-up code changes nothing', (await rowsOf(first.batch_key)).every((r) => !r.clicked_at && !r.opened_at));
        await report(tapped);
        const after = await rowsOf(first.batch_key);
        const hit = after.filter((r) => r.clicked_at);
        ok('click: only that guest, opened too', hit.length === 1 && hit[0].id === tracking.idFromToken(tapped) && Boolean(hit[0].opened_at), after);
        h = await history();
        ok('click: counted in the history', h.rows[0].clicked === 1 && h.rows[0].opened === 1 && h.stats.clicked === 1 && h.rows[0].delivered === 0, h.rows[0]);
        await sql('UPDATE invitation_sends SET clicked_at = NULL, opened_at = NULL WHERE batch_key = ?', [first.batch_key]);

        /* ── Double send ── */
        const key = invite();
        t = await counted(() => Promise.all([sends.send(client, key), sends.send(client, key), sends.send(client, key)]));
        ok('double click, three at once: one message', t.sent.length === 1 && t.out.filter((r) => r.duplicate).length === 2 && t.out.every((r) => r.status === 'sent' && r.delivered === 1), t.out);
        t = await counted(() => sends.send(client, key));
        ok('retry later with the same key: nothing sent', !t.sent.length && t.out.duplicate === true);

        /* ── Resend ── */
        const one = rows.find((r) => r.guest_id === g.ok.id);
        t = await counted(() => refusal(() => sends.resend(client, one.id)));
        ok('resend within a minute: refused', /^409/.test(t.out) && !t.sent.length, t.out);
        await sql('UPDATE invitation_sends SET sent_at = sent_at - INTERVAL 2 MINUTE WHERE batch_key = ?', [first.batch_key]);
        const n0 = await ledger();
        t = await counted(() => sends.resend(client, one.id));
        ok('resend one guest: one message, counted again', t.sent.length === 1 && t.out.status === 'sent' && (await ledger()) === n0 + 1, t.out);
        await sql('UPDATE invitation_sends SET sent_at = sent_at - INTERVAL 2 MINUTE WHERE batch_key = ?', [first.batch_key]);
        t = await counted(() => sends.resendCampaign(client, first.campaign_key));
        ok('resend all: three messages', t.sent.length === 3 && t.out.delivered === 3, t.out);
        fake.invitationsEnabled = false;
        await sql('UPDATE invitation_sends SET sent_at = sent_at - INTERVAL 2 MINUTE WHERE batch_key = ?', [first.batch_key]);
        t = await counted(() => refusal(() => sends.resend(client, one.id)));
        ok('resend while switched off: refused, the row stays sent', /not available/.test(t.out) && !t.sent.length && (await m.InvitationSend.findByPk(one.id)).status === 'sent', t.out);
        fake.invitationsEnabled = true;

        /* ── MSG91 says no ── */
        const good = answer;
        for (const [label, reply, want] of [
            ['http 200 with hasError', { status: 200, data: { status: 'fail', hasError: true, errors: { template: ['Template is paused'] } } }, /did not accept the message: Template is paused/],
            ['http 200 with type error', { status: 200, data: { type: 'error', message: 'Insufficient balance' } }, /Insufficient balance/],
            ['http 401 without text', { status: 401, data: '' }, /http_401/],
        ]) {
            answer = () => reply;
            const n = await ledger();
            const r = await sends.send(client, invite());
            const [row] = await rowsOf(r.batch_key);
            ok(`refusal, ${label}: failed with the reason, not counted`, r.status === 'failed' && row.status === 'failed' && want.test(row.failed_reason) && want.test(r.by_channel.whatsapp.reasons[0]) && (await ledger()) === n, [r, row]);
        }
        answer = () => { throw Object.assign(new Error('timeout of 10000ms exceeded'), { code: 'ECONNABORTED' }); };
        const slow = await sends.send(client, invite());
        ok('no answer in time: says it may still arrive', /may still arrive/.test(slow.by_channel.whatsapp.reasons[0]), slow);
        answer = (body) => (body.payload.template.to_and_components[0].to[0].startsWith('971') ? { status: 400, data: { message: 'Not on WhatsApp' } } : good());
        const mixed = await sends.send(client, invite({ guest_ids: all }));
        ok('one of three refused: the others are sent', mixed.status === 'sent' && mixed.delivered === 2 && mixed.failed === 1, mixed);
        answer = good;

        /* ── Pictures ── */
        await event.update({ invitation_image: null });
        t = await counted(() => sends.send(client, invite()));
        ok('no card: the cover photo', partsOf(t.sent[0]).components.header_1.value === `https://api.eventinvit.in${cover}`);
        await event.update({ cover_image: webp });
        t = await counted(() => sends.send(client, invite()));
        const made = partsOf(t.sent[0]).components.header_1.value;
        const madeFile = path.join(UPLOADS, new URL(made).pathname.replace(/^\/uploads\//, ''));
        files.push(madeFile);
        ok('a WebP cover: sent as a JPEG copy', /^https:.*\.jpg$/.test(made) && (await sharp(fs.readFileSync(madeFile)).metadata()).format === 'jpeg', made);
        await sql('UPDATE invitation_sends SET sent_at = sent_at - INTERVAL 2 MINUTE WHERE batch_key = ?', [t.out.batch_key]);
        t = await counted(async () => sends.resend(client, (await rowsOf(t.out.batch_key))[0].id));
        ok('...and resending uses that copy again', partsOf(t.sent[0]).components.header_1.value === made);
        const count = () => m.InvitationSend.count({ where: { event_id: event.id } });
        let n = await count();
        await event.update({ cover_image: '/uploads/event-covers/not-there.jpg' });
        t = await counted(() => refusal(() => sends.send(client, invite())));
        ok('a picture that is gone: refused before anything', /^400 .*could not be opened/.test(t.out) && !t.sent.length && (await count()) === n, t.out);
        await event.update({ cover_image: null });
        t = await counted(() => refusal(() => sends.send(client, invite())));
        ok('no picture at all: refused before anything', /^400 WhatsApp needs a picture/.test(t.out) && !t.sent.length && (await count()) === n, t.out);
        await event.update({ cover_image: cover, qr_token: null });
        t = await counted(() => refusal(() => sends.send(client, invite())));
        ok('no invitation link: refused', /no invitation link/.test(t.out) && !t.sent.length, t.out);
        await event.update({ qr_token: 'EVQ1.x' });
        t = await counted(() => refusal(() => sends.send(client, invite({ guest_ids: [g.none.id, g.bad.id] }))));
        ok('nobody with a number: refused', /^400 None of the selected/.test(t.out) && !t.sent.length, t.out);

        /* ── Scheduled ── */
        const later = await sends.send(client, invite({ scheduled_at: new Date(Date.now() + 3600_000).toISOString() }));
        ok('scheduled: nothing sent yet', later.status === 'scheduled' && (await rowsOf(later.batch_key))[0].status === 'scheduled');
        const off = await sends.send(client, invite({ scheduled_at: new Date(Date.now() + 3600_000).toISOString() }));
        const due = (b) => sql('UPDATE invitation_sends SET scheduled_at = NOW() - INTERVAL 1 MINUTE WHERE batch_key = ?', [b]);
        // Old rows, as the portal wrote them before WhatsApp was connected.
        const old = await m.InvitationSend.bulkCreate(['recorded', 'scheduled'].map((status) => ({
            website_client_id: client.id, event_id: event.id, guest_id: g.ok.id, batch_key: `abcdef${status === 'recorded' ? '01' : '02'}${String(Date.now()).slice(-8)}`, channel: 'whatsapp', message: 'old', status,
            scheduled_at: status === 'scheduled' ? new Date(Date.now() - 60_000) : null, sent_at: status === 'recorded' ? new Date(Date.now() - 86400_000) : null,
        })));
        const others = await m.InvitationSend.count({ where: { status: 'scheduled', scheduled_at: { [m.Sequelize.Op.lte]: new Date() }, event_id: { [m.Sequelize.Op.ne]: event.id } } });
        if (others) throw new Error('Other scheduled invitations are due in this database: not run.');
        await due(later.batch_key);
        t = await counted(() => sends.deliverDue());
        ok('due: one message; the old scheduled row stays where it is', t.sent.length === 1 && (await rowsOf(later.batch_key))[0].status === 'sent' && (await old[1].reload()).status === 'scheduled', t.out);
        t = await counted(() => sends.deliverDue());
        ok('due again: nothing', t.out === 0 && !t.sent.length);
        fake.invitationsEnabled = false;
        await due(off.batch_key);
        t = await counted(() => sends.deliverDue());
        ok('due while switched off: failed, not sent', !t.sent.length && (await rowsOf(off.batch_key))[0].status === 'failed');
        fake.invitationsEnabled = true;

        /* ── Old `recorded` rows ── */
        t = await counted(() => refusal(() => sends.resend(client, old[0].id)));
        const t2 = await counted(() => refusal(() => sends.resendCampaign(client, `${old[0].batch_key}.whatsapp`)));
        const t3 = await counted(() => wa.deliver(client, event, [old[0]]));
        ok('old recorded row: resend, resend all and the sender itself leave it', /only saved/.test(t.out) && /only saved/.test(t2.out) && !(t.sent.length + t2.sent.length + t3.sent.length) && (await old[0].reload()).status === 'recorded', [t.out, t2.out]);
        h = await history();
        ok('old recorded row: shown as Recorded', h.rows.find((r) => r.batch_key === old[0].batch_key)?.status === 'recorded');

        /* ── Other channels unchanged ── */
        const inApp = await sends.send(client, { event_id: event.id, audience: 'both', channels: ['in_app'], guest_ids: [g.ok.id], messages: { in_app: 'Hi' }, payload: { in_app: { title: 'T', short_message: 'S', button_label: 'B' } } }).catch((e) => e.message);
        ok('in-app without an account: still refused as before', /None of the selected guests can be reached on In App/.test(inApp), inApp);
        ok('nothing tried to leave this computer', blocked.length === 0 && calls.every((c) => c.url === msg91.ENDPOINT), blocked);
    } finally {
        Object.assign(settings, real);
        if (event) {
            for (const table of ['whatsapp_messages', 'invitation_sends', 'guests']) await sql(`DELETE FROM ${table} WHERE event_id = ?`, [event.id]);
            await sql('DELETE FROM events WHERE id = ?', [event.id]);
        }
        if (client) {
            await sql('DELETE FROM invitation_send_requests WHERE website_client_id = ?', [client.id]);
            await sql('DELETE FROM website_clients WHERE id = ?', [client.id]);
        }
        files.forEach((f) => fs.rmSync(f, { force: true }));
    }
})().catch((e) => { console.error('ERROR', e); process.exitCode = 1; }).finally(async () => {
    console.info(`\n${passed} passed, ${failed} failed`);
    await m.sequelize.close();
    process.exit();
});
