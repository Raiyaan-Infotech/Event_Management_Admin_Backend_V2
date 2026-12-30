/**
 * The RSVP answer that comes WITH the join (2026-12-30, invitation-link flow): stored once, under the
 * organizer's RSVP Settings, and never able to stop a join; the private-event check is as strict as
 * before; app versions that send no answer behave as they did. Local database, no server needed.
 * Nothing is sent: every message to the host or the guest is only counted. Deletes every row it makes.
 *
 *   node tests/event-join-rsvp.test.js
 */
const { proveOff } = require('./helpers/offline');
const crypto = require('crypto');
const http = require('http');
const app = require('../src/app');
const m = require('../src/models');
const eventQr = require('../src/utils/eventQr');
const portal = require('../src/services/clientPortal.service');
const rsvps = require('../src/services/clientRsvp.service');
const trigger = require('../src/services/notificationTrigger.service');
const registration = require('../src/services/guestRegistration.service');

const { Op } = m.Sequelize;
const TAG = `qa-join-rsvp-${Date.now()}`;
const addr = (n) => `${TAG}-${n}@example.test`;
let passed = 0, failed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else { failed += 1; process.exitCode = 1; }
    console.info(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 500)}`);
};
const sql = async (q, r) => (await m.sequelize.query(q, { replacements: r }))[0];
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

(async () => {
    proveOff();

    const told = { host: [], guest: [], welcome: [] };
    trigger.triggerWelcomeInvitation = async (x) => { told.welcome.push(x.guest.id); };
    trigger.notifyGuests = (key, o) => { told.guest.push({ key, id: o.guests[0].id, values: o.values }); };
    rsvps.notifyRsvpReceived = (hostId, guest, answer) => { told.host.push({ id: guest.id, answer }); };

    const server = http.createServer(app);
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    const post = async (path, body) => {
        const r = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-client': 'flutter' }, body: JSON.stringify(body) });
        const json = await r.json().catch(() => null);
        return { status: r.status, data: json?.data, message: json?.message };
    };
    const qr = (e) => eventQr.encrypt(eventQr.buildPayload(e));
    const resolve = async (e) => (await post('/public/events/qr/resolve', { token: qr(e) })).data;

    let n = 0;
    const phone = () => { n += 1; return `601${String(Date.now()).slice(-5)}${String(n).padStart(2, '0')}`; };
    const account = (name, extra = {}) => m.WebsiteClient.create({
        name: `QA ${name}`, email: addr(name), dial_code: '+91', mobile: phone(), vendor_id: 1, company_id: 1, source: 'website', is_active: 1, ...extra,
    });
    const events = [];
    const entry = (e, c) => m.EventParticipant.findOne({ where: { event_id: e.id, participant_client_id: c.id } });
    const history = (p) => m.EventParticipantResponseLog.count({ where: { participant_id: p.id } });
    const fails = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };

    const realGrants = portal.eventGrantedMenuIds;
    try {
        const menu = (await m.EventMenu.findAll({ where: { is_active: 1 } })).find((x) => /^rsvp(-\d+)?$/.test(x.slug));
        if (!menu) throw new Error('No RSVP menu in the local database.');
        portal.eventGrantedMenuIds = async () => [Number(menu.id)]; // the plan grants RSVP
        const host = await account('host');
        const make = async (name, extra = {}) => {
            const e = await m.Event.create({
                website_client_id: host.id, company_id: 1, name: `${TAG} ${name}`, status: 'upcoming', privacy: 'public',
                start_date: '2027-02-01', end_date: '2027-02-02', menu_ids: [menu.id], ...extra,
            });
            events.push(e.id);
            return e;
        };
        const settings = (extra) => ({ rsvp_settings: { enabled: true, response_options: ['yes', 'no', 'maybe'], deadline: null, allow_guest_count: true, allow_food_preference: true, allow_special_requests: true, allow_relationship: false, ...extra } });
        const join = (c, e, body = {}) => registration.join(c, { token: qr(e), ...body });

        /* ── What the form is told ── */
        const open = await make('open');
        const o = await resolve(open);
        ok('never configured: all answers, head count, food and special request', JSON.stringify(o.rsvp_form) === JSON.stringify({
            response_options: ['yes', 'no', 'maybe'], allow_guest_count: true, allow_food_preference: true, allow_special_requests: true, allow_relationship: false,
        }), o.rsvp_form);
        ok('...and what installed versions read is still there', o.rsvp_enabled === true && o.is_private === false && Array.isArray(o.relationship_options) && o.event.id === open.id);
        const strict = await make('strict', settings({ response_options: ['yes', 'no'], allow_guest_count: false, allow_food_preference: false, allow_special_requests: false, allow_relationship: true }));
        const s = (await resolve(strict)).rsvp_form;
        ok('saved settings are followed', s.response_options.join() === 'yes,no' && !s.allow_guest_count && !s.allow_food_preference && !s.allow_special_requests && s.allow_relationship, s);
        const off = await make('off', settings({ enabled: false }));
        const late = await make('late', settings({ deadline: '2026-01-01' }));
        const noMenu = await make('nomenu', { menu_ids: [] });
        ok('RSVP switched off, deadline gone by, no RSVP menu: no RSVP step', (await resolve(off)).rsvp_form === null && (await resolve(late)).rsvp_form === null && (await resolve(noMenu)).rsvp_form === null);
        const hidden = await make('hidden', { privacy: 'private' });
        const h = await resolve(hidden);
        ok('private event: the form object has no date and no place', h.is_private === true && !/2027|deadline|venue|date/.test(JSON.stringify(h.rsvp_form)), h.rsvp_form);

        /* ── Joining with an answer ── */
        const a = await account('a');
        const r = await join(a, open, { name: 'QA A', guest_count: 2, response_type: 'yes', message: 'Looking forward!' });
        const pa = await entry(open, a);
        ok('yes: stored with the head count and the message', pa.response_type === 'yes' && pa.rsvp_status === 'accepted' && pa.party_size === 3 && pa.plus_one_count === 2 && pa.notes === 'Looking forward!' && pa.responded_at, pa);
        ok('...the answer says what was stored', JSON.stringify(r.rsvp) === JSON.stringify({ response_type: 'yes', party_size: 3, notes: 'Looking forward!' }), r.rsvp);
        ok('...the event does not ask again', (await registration.getMyRsvp(a.id, open.id)).can_respond === false);
        ok('...history, host and guest told once', (await history(pa)) === 1 && told.host.filter((x) => x.id === pa.id).length === 1
            && told.guest.filter((x) => x.id === pa.id).length === 1 && told.guest.find((x) => x.id === pa.id).key === 'rsvp_confirmation'
            && told.guest.find((x) => x.id === pa.id).values.guest_count === '3');
        const again = await join(a, open, { response_type: 'no', message: 'Changed', guest_count: 0 });
        const pa2 = await entry(open, a);
        ok('a second answer changes nothing and is not claimed', again.created === false && again.rsvp.response_type === 'yes' && pa2.party_size === 3 && pa2.notes === 'Looking forward!' && (await history(pa2)) === 1, again.rsvp);
        await join(a, open, { guest_count: 0 });
        ok('a plain re-scan keeps it too', (await entry(open, a)).response_type === 'yes' && (await entry(open, a)).party_size === 3);

        const b = await account('b');
        await join(b, open, { response_type: 'no', guest_count: 4 });
        const pb = await entry(open, b);
        ok('no: counts nobody', pb.response_type === 'no' && pb.rsvp_status === 'declined' && pb.party_size === 1 && pb.plus_one_count === 0, pb);
        ok('...and gets the "declined" message', told.guest.find((x) => x.id === pb.id)?.key === 'rsvp_declined');

        /* ── An answer that is not allowed never stops the join ── */
        const c = await account('c');
        for (const [name, e, body] of [
            ['RSVP switched off', off, { response_type: 'yes', guest_count: 2 }],
            ['deadline gone by', late, { response_type: 'yes', guest_count: 2 }],
            ['no RSVP menu', noMenu, { response_type: 'yes', guest_count: 2 }],
            ['answer not on offer', strict, { response_type: 'maybe' }],
        ]) {
            const x = await join(c, e, body);
            const p = await entry(e, c);
            ok(`${name}: joined, no answer stored, and says so`, x.created === true && x.rsvp.response_type === 'none' && p.response_type === 'none' && p.party_size === 1 && p.responded_at === null, x.rsvp);
        }
        const d = await account('d');
        await join(d, strict, { response_type: 'yes', guest_count: 5, rsvp_side: 'bride' });
        const pd = await entry(strict, d);
        ok('head count off: ignored; side asked: stored', pd.party_size === 1 && pd.rsvp_side === 'bride', pd);
        const d2 = await account('d2');
        await join(d2, open, { response_type: 'yes', rsvp_side: 'bride' });
        await join(await account('d3'), strict, { response_type: 'yes', rsvp_side: 'x' });
        ok('side not asked, or made up: not stored', (await entry(open, d2)).rsvp_side === null);

        /* ── Installed app versions: no answer in the body ── */
        const old = await account('old');
        const before = told.guest.length;
        const w = await join(old, open, { name: 'QA Old', guest_count: 0, relationship: 'Friend' });
        ok('no answer sent: joined, and asked when the event opens', w.created && (await registration.getMyRsvp(old.id, open.id)).can_respond === true && told.guest.length === before && told.welcome.includes(w.guest.id));
        const later = await registration.submitMyRsvp(old.id, open.id, { response_type: 'maybe', party_size: 2 });
        ok('...answering there works, with one message as before', later.can_respond === false && later.rsvp.party_size === 2 && told.guest.length === before + 1 && told.guest.at(-1).values.rsvp_status === 'Maybe');

        /* ── By email: the whole join in one call ── */
        const mailbox = addr('new'), ticket = 'f'.repeat(64);
        await m.EventJoinEmailCode.create({ event_id: open.id, email: mailbox, ticket_hash: crypto.createHash('sha256').update(ticket).digest('hex'), ticket_expires_at: new Date(Date.now() + 600000) });
        const form = { token: qr(open), email: mailbox, join_ticket: ticket, name: 'QA New', mobile: phone(), guest_count: 1, response_type: 'maybe', message: 'Let me check' };
        const e1 = await post('/public/events/join/email/confirm', form);
        ok('new person by email: joined, answered, signed in', e1.status === 201 && Boolean(e1.data.access_token) && e1.data.rsvp.response_type === 'maybe' && e1.data.rsvp.party_size === 2 && e1.data.rsvp.notes === 'Let me check', e1);
        const e2 = await post('/public/events/join/email/confirm', form);
        ok('Confirm again (lost answer): the same answer, one history line', e2.status === 200 && e2.data.rsvp.response_type === 'maybe' && (await history({ id: (await entry(open, { id: e1.data.client.id })).id })) === 1, e2);

        /* ── Private event: exactly as strict ── */
        const stranger = await account('stranger');
        const no = await fails(() => join(stranger, hidden, { response_type: 'yes' }));
        ok('private, not on the list: refused with or without an answer', no?.statusCode === 403 && (await fails(() => join(stranger, hidden)))?.statusCode === 403 && !(await entry(hidden, stranger)), no?.message);
        const nophone = await account('nophone', { mobile: null });
        const listed = await account('listed');
        await m.Guest.create({ website_client_id: host.id, event_id: hidden.id, name: 'Listed', mobile: listed.mobile, dial_code: '+91' });
        ok('private: typing a listed number does not open it', (await fails(() => join(nophone, hidden, { mobile: listed.mobile, response_type: 'yes' })))?.statusCode === 403);
        const inn = await join(listed, hidden, { response_type: 'yes' });
        ok('private, on the list: joined and answered', inn.created && inn.rsvp.response_type === 'yes' && Boolean((await entry(hidden, listed)).guest_id));

        // Two taps at once.
        const two = await account('two');
        await Promise.all([join(two, open, { response_type: 'yes' }), join(two, open, { response_type: 'yes' })]);
        const rows = await m.EventParticipant.findAll({ where: { event_id: open.id, participant_client_id: two.id } });
        ok('Confirm twice at once: one entry, one history line', rows.length === 1 && (await history(rows[0])) === 1, [rows.length, await history(rows[0])]);
    } finally {
        portal.eventGrantedMenuIds = realGrants;
        await sleep(300);
        const ids = (await m.WebsiteClient.unscoped().findAll({ where: { email: { [Op.like]: `${TAG}%` } }, attributes: ['id'], paranoid: false })).map((x) => x.id);
        if (events.length) {
            await sql('DELETE l FROM event_participant_response_logs l JOIN event_participants p ON p.id = l.participant_id WHERE p.event_id IN (?)', [events]);
            await sql('DELETE FROM event_participants WHERE event_id IN (?)', [events]);
            await sql('DELETE FROM guests WHERE event_id IN (?)', [events]);
            await sql('DELETE FROM event_join_email_codes WHERE event_id IN (?)', [events]);
            await sql('DELETE FROM events WHERE id IN (?)', [events]);
        }
        if (ids.length) {
            for (const t of ['client_sessions', 'client_notifications']) await sql(`DELETE FROM ${t} WHERE website_client_id IN (?)`, [ids]).catch((e) => console.info(`clean-up ${t}: ${e.message}`));
            await sql('DELETE FROM website_clients WHERE id IN (?)', [ids]);
        }
        server.close();
        console.info(`\n${passed} passed, ${failed} failed`);
        setTimeout(() => process.exit(), 200);
    }
})().catch((e) => { console.error(e); process.exit(1); });
