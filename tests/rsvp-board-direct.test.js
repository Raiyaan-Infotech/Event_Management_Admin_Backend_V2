/**
 * RSVP Responses (client portal): everybody on the event is one row, invited or joined by QR, and
 * its numbers agree with the event's other RSVP counts. Local database, no server needed.
 * Makes its own accounts and events and deletes every row it makes.
 *
 *   node tests/rsvp-board-direct.test.js
 */
require('dotenv').config();
const m = require('../src/models');
const board = require('../src/services/clientRsvpBoard.service');
const rsvps = require('../src/services/clientRsvp.service');
const participants = require('../src/services/clientParticipant.service');
const clientEvent = require('../src/services/clientEvent.service');
const analytics = require('../src/services/clientAnalytics.service');
const guests = require('../src/services/clientGuest.service');
const registration = require('../src/services/guestRegistration.service');
const { erase } = require('../src/services/accountErasure.service');
const trigger = require('../src/services/notificationTrigger.service');
const eventQr = require('../src/utils/eventQr');

const { Op } = m.Sequelize;
const TAG = `qa-rsvp-board-${Date.now()}`;
const addr = (n) => `${TAG}-${n}@example.test`;
let passed = 0, failed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else { failed += 1; process.exitCode = 1; }
    console.info(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 500)}`);
};
const sql = async (q, r) => (await m.sequelize.query(q, { replacements: r }))[0];
const refused = async (p) => { try { await p; return null; } catch (e) { return e.statusCode; } };

const made = [];
const events = [];
let n = 0;
const base = String(Date.now()).slice(-7);
const phone = () => { n += 1; return `6${base}${String(n).padStart(2, '0')}`; };

(async () => {
    if (!/localhost|127\.0\.0\.1/.test(process.env.DB_HOST)) throw new Error('Local database only.');
    trigger.triggerWelcomeInvitation = async () => {};
    const account = async (name, extra = {}) => {
        const c = await m.WebsiteClient.create({
            name: `QA ${name}`, email: addr(name), dial_code: '+91', mobile: phone(),
            vendor_id: 1, company_id: 1, source: 'website', is_active: 1, ...extra,
        });
        made.push(c.id);
        return c;
    };
    const event = async (name, extra = {}) => {
        const e = await m.Event.create({
            website_client_id: host.id, company_id: 1, name: `${TAG} ${name}`, status: 'upcoming', privacy: 'public',
            start_date: '2027-02-01', end_date: '2027-02-02', menu_ids: menu, subscription_plan_id: planId, ...extra,
        });
        events.push(e.id);
        return e;
    };
    const guest = (e, name, extra = {}) => m.Guest.create({
        website_client_id: host.id, company_id: 1, event_id: e.id, name: `QA ${name}`, first_name: `QA ${name}`,
        mobile: phone(), dial_code: '+91', source: 'manual', ...extra,
    });
    const scan = (e, who, form = {}) => registration.join(who, { token: eventQr.encrypt(eventQr.buildPayload(e)), name: who.name, ...form });
    /** The guest's own answer, sent the way the app sends it. */
    const answer = (p, response, heads = 1) => registration.submitMyRsvp(p.participant_client_id, p.event_id, { response_type: response, party_size: heads });
    const all = (e, q = {}) => board.list(host.id, e.id, { limit: 'all', ...q });
    const rowOf = (b, name) => b.rows.filter((r) => r.name === `QA ${name}`);

    let host, planId, menu;
    try {
        const rsvpMenu = await m.EventMenu.findOne({ where: { slug: 'rsvp', is_active: 1 } });
        menu = [rsvpMenu.id];
        for (const p of await m.SubscriptionPlan.findAll({ attributes: ['id'] })) {
            // eslint-disable-next-line no-await-in-loop
            if (!planId && await registration.rsvpEnabledFor({ menu_ids: menu, subscription_plan_id: p.id })) planId = p.id;
        }
        if (!planId) throw new Error('No local plan grants the RSVP menu.');
        host = await account('host');
        const party = await event('party');

        /* ── Who is on the event ── */
        const invited = await guest(party, 'invited', { invited_at: new Date(), invite_channels: ['email'] });
        await guest(party, 'not sent');
        const both = await account('both');
        const bothGuest = await guest(party, 'both', { mobile: both.mobile, invited_at: new Date(), invite_channels: ['whatsapp'] });
        await answer((await scan(party, both)).guest, 'yes', 2);
        for (const [name, response, heads] of [['yes', 'yes', 3], ['no', 'no', 1], ['maybe', 'maybe', 2]]) {
            const joined = await scan(party, await account(name)); // eslint-disable-line no-await-in-loop
            await answer(joined.guest, response, heads); // eslint-disable-line no-await-in-loop
        }
        await scan(party, await account('silent'));
        const mailed = await account('mailed', { mobile: null, email_verified: 1 });
        const mailedGuest = await guest(party, 'mailed', { email: mailed.email, invited_at: new Date(), invite_channels: ['email'] });
        const typo = await account('typed', { mobile: null, email_verified: 0, email: addr('typed') });
        const typedGuest = await guest(party, 'typed', { email: addr('typed'), invited_at: new Date(), invite_channels: ['email'] });
        const m1 = (await scan(party, mailed)).guest;
        await answer(m1, 'yes');
        const m2 = (await scan(party, typo)).guest;

        /* ── The list ── */
        let b = await all(party);
        const [yes] = rowOf(b, 'yes');
        ok('a QR guest who said Yes is in the list', yes?.rsvp.state === 'confirmed' && yes.is_direct === true && yes.guest_id === null, b.rows.map((r) => r.name));
        ok('...with their head count, source and answer date', yes?.rsvp.attending_count === 3 && yes.rsvp.source === 'qr' && Boolean(yes.rsvp.responded_at), yes);
        ok('...an id no guest can have', yes?.id === -yes?.rsvp.participant_id);
        ok('No and Maybe are listed as such', rowOf(b, 'no')[0]?.rsvp.state === 'declined' && rowOf(b, 'no')[0].rsvp.attending_count === 0
            && rowOf(b, 'maybe')[0]?.rsvp.state === 'maybe' && rowOf(b, 'maybe')[0].rsvp.attending_count === 2);
        ok('a QR guest who has not answered is Pending', rowOf(b, 'silent')[0]?.rsvp.state === 'pending');
        ok('invited and joined by QR: one row, the guest\'s', rowOf(b, 'both').length === 1 && rowOf(b, 'both')[0].id === bothGuest.id
            && rowOf(b, 'both')[0].rsvp.state === 'confirmed' && rowOf(b, 'both')[0].rsvp.attending_count === 2, rowOf(b, 'both'));
        ok('invited by email and joined with that proven email: one row', m1.guest_id === mailedGuest.id && rowOf(b, 'mailed').length === 1, rowOf(b, 'mailed'));
        ok('an unproven email never takes a guest\'s place', m2.guest_id === null && rowOf(b, 'typed').length === 2
            && rowOf(b, 'typed').find((r) => r.id === typedGuest.id)?.rsvp.joined === false, rowOf(b, 'typed'));
        ok('an invited guest who has not joined is still Pending', rowOf(b, 'invited')[0]?.id === invited.id && rowOf(b, 'invited')[0].rsvp.state === 'pending');

        /* ── The counts ── */
        const s = b.stats;
        ok('tiles', s.invited === 9 && s.confirmed === 3 && s.declined === 1 && s.maybe === 1 && s.pending === 4 && s.responded === 5
            && s.not_invited === 1 && s.total_guests === 10 && s.direct === 5, s);
        ok('tabs say the same as the tiles', b.tabs.all === 9 && b.tabs.confirmed === 3 && b.tabs.declined === 1 && b.tabs.maybe === 1 && b.tabs.pending === 4, b.tabs);
        ok('the list is as long as its tab', b.rows.length === 9 && b.pagination.totalItems === 9);
        for (const tab of ['confirmed', 'pending', 'declined', 'maybe']) {
            const t = await all(party, { tab }); // eslint-disable-line no-await-in-loop
            ok(`tab ${tab}: rows = count`, t.rows.length === b.tabs[tab], [t.rows.length, b.tabs[tab]]);
        }
        const others = await Promise.all([
            rsvps.list(host.id, { event_id: party.id }), participants.getParticipantStats(host.id, { event_id: party.id }),
            clientEvent.listEvents(host.id, {}), analytics.getAnalytics(host.id, { event_id: party.id }),
        ]);
        const card = (others[2].events || others[2].rows || []).find((e) => Number(e.id) === party.id);
        ok('the RSVP API agrees', others[0].stats.accepted === 3 && others[0].stats.declined === 1 && others[0].stats.maybe === 1
            && others[0].stats.no_response === 2, others[0].stats);
        const [silentOnes, maybes] = await Promise.all(['no_response', 'maybe'].map((status) => rsvps.list(host.id, { event_id: party.id, status, search: 'QA' })));
        ok('...and its filters', silentOnes.rsvps.length === 2 && silentOnes.rsvps.every((x) => x.bucket === 'no_response')
            && maybes.rsvps.length === 1 && maybes.rsvps[0].guest.name === 'QA maybe', [silentOnes.rsvps.length, maybes.rsvps.length]);
        const slices = Object.fromEntries((JSON.stringify(others[3]).match(/"key":"(?:attending|not_attending|maybe|no_response)","count":\d+/g) || [])
            .map((x) => [x.split('"')[3], Number(x.split(':').pop())]));
        ok('Reports agree', slices.attending === 3 && slices.not_attending === 1 && slices.maybe === 1 && slices.no_response === 2, slices);
        ok('the Participants tiles agree', others[1].accepted === 3 && others[1].declined === 1, others[1]);
        ok('the event card agrees', Number(card?.confirmed_count ?? card?.guests_confirmed ?? card?.stats?.confirmed) === 3, card && Object.fromEntries(Object.entries(card).filter(([k]) => /count|stat|guest/.test(k))));
        ok('search and source find a QR guest', (await all(party, { search: 'QA yes' })).rows.length === 1 && (await all(party, { source: 'qr' })).rows.some((r) => r.name === 'QA yes'));
        ok('paging covers everybody once', new Set([...(await all(party, { limit: 5, page: 1 })).rows, ...(await all(party, { limit: 5, page: 2 })).rows].map((r) => r.id)).size === 9);
        ok('the Guests list is unchanged: no guest was made', (await m.Guest.count({ where: { event_id: party.id } })) === 5);

        /* ── The organizer works on a QR guest's row ── */
        const silent = rowOf(b, 'silent')[0].id;
        let r = await board.update(host.id, silent, { response: 'yes', attending_count: 4, admin_note: 'x' });
        ok('Mark as Confirmed', r.id === silent && r.rsvp.state === 'confirmed' && r.rsvp.attending_count === 4, r);
        r = await board.clear(host.id, silent);
        ok('Delete response: back to Pending, still listed', r.rsvp.state === 'pending' && rowOf(await all(party), 'silent').length === 1, r);
        ok('Hide is refused clearly', await refused(board.hide(host.id, silent, { reason: 'Other' })) === 400);
        const stranger = await account('stranger');
        ok('another organizer cannot reach the row', await refused(board.update(stranger.id, silent, { response: 'no' })) === 404
            && await refused(board.clear(stranger.id, silent)) === 404 && await refused(board.list(stranger.id, party.id)) === 404);

        /* ── A deleted account ── */
        const gone = await m.WebsiteClient.findByPk(yes && (await m.EventParticipant.findByPk(-yes.id)).participant_client_id);
        await m.sequelize.transaction((t) => erase(gone, t));
        const bothFull = await m.WebsiteClient.findByPk(both.id);
        await m.sequelize.transaction((t) => erase(bothFull, t));
        b = await all(party);
        ok('a QR guest who deleted the account is in no list and no count', rowOf(b, 'yes').length === 0 && b.stats.invited === 8 && b.stats.direct === 4, b.stats);
        ok('an invited guest who deleted the account stays as invited, answer gone', rowOf(b, 'both').length === 1
            && rowOf(b, 'both')[0].rsvp.state === 'pending' && b.stats.confirmed === 1, b.stats);
        const book = await guests.listGuests(host.id, { event_id: party.id, limit: 50 });
        const inBook = (book.guests || book.rows || []).find((g) => g.id === bothGuest.id);
        ok('...and is not Confirmed in the Guests list either', Boolean(inBook) && inBook.status !== 'confirmed', inBook?.status);

        /* ── An event that collects no RSVPs: joining is the yes ── */
        const quiet = await event('quiet', { menu_ids: [] });
        await scan(quiet, await account('comer'));
        await guest(quiet, 'awaited', { invited_at: new Date() });
        b = await all(quiet);
        ok('RSVP off: who joined is Confirmed, who did not is Pending', rowOf(b, 'comer')[0]?.rsvp.state === 'confirmed'
            && rowOf(b, 'awaited')[0]?.rsvp.state === 'pending' && b.stats.invited === 2, b.stats);

        /* ── A private event ── */
        const closed = await event('closed', { privacy: 'private' });
        const asker = await account('asker');
        ok('a stranger cannot join a private event', await refused(scan(closed, asker)) === 403);
        await registration.requestToJoin(asker, { token: eventQr.encrypt(eventQr.buildPayload(closed)), name: 'QA asker', email: addr('asker'), reason: 'Friend' });
        b = await all(closed);
        ok('a join request that is not approved counts nowhere', (await m.EventJoinRequest.count({ where: { event_id: closed.id } })) === 1
            && b.rows.length === 0 && b.stats.total_guests === 0 && b.stats.invited === 0, b.stats);
    } finally {
        const ids = events.length ? events : [0];
        for (const t of ['event_participant_response_logs']) await sql(`DELETE FROM ${t} WHERE participant_id IN (SELECT id FROM event_participants WHERE event_id IN (?))`, [ids]).catch(() => {}); // eslint-disable-line no-await-in-loop
        for (const t of ['event_join_requests', 'event_participants', 'guests']) await sql(`DELETE FROM ${t} WHERE event_id IN (?)`, [ids]); // eslint-disable-line no-await-in-loop
        await sql('DELETE FROM events WHERE id IN (?)', [ids]);
        if (made.length) {
            await sql('DELETE FROM client_notifications WHERE website_client_id IN (?)', [made]).catch(() => {});
            await sql('DELETE FROM website_clients WHERE id IN (?)', [made]);
        }
        ok('cleanup', (await m.Event.count({ where: { name: { [Op.like]: `${TAG}%` } }, paranoid: false })) === 0
            && (await m.WebsiteClient.unscoped().count({ where: { id: made }, paranoid: false })) === 0);
    }
})().catch((e) => { console.error('ERROR', e); process.exitCode = 1; }).finally(async () => {
    console.info(`\n${passed} passed, ${failed} failed`);
    await m.sequelize.close();
    process.exit();
});
