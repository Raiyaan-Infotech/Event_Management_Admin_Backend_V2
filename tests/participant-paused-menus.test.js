/**
 * Wishes and Chat are not sent to PARTICIPANTS (2026-12-28), and nothing else changes:
 * the host and the contact person still get both, and the event keeps its saved menus.
 * Local database, no server needed; every row it makes is deleted again.
 *
 *   node tests/participant-paused-menus.test.js
 */
require('dotenv').config();
const http = require('http');
const { Op } = require('sequelize');
const app = require('../src/app');
const m = require('../src/models');
const events = require('../src/services/clientEvent.service');
const { generateWebsiteClientAccessToken } = require('../src/utils/jwt');

let pass = 0; let fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) pass += 1; else fail += 1;
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : extra}`);
};
const base = (slug) => slug.replace(/-\d+$/, '');
const PAUSED = ['wishes', 'chat'];

(async () => {
    const server = http.createServer(app).listen(0);
    const root = `http://127.0.0.1:${server.address().port}/api/v1/client`;
    const made = [];
    const make = async (Model, values) => {
        const row = await Model.create(values, { hooks: false });
        made.unshift(row);
        return row;
    };
    const tail = String(Date.now()).slice(-6);
    try {
        const menus = await m.EventMenu.findAll({
            where: { is_active: 1, menu_group: { [Op.ne]: 'quick_action' } },
            attributes: ['id', 'slug'],
            raw: true,
        });
        const pausedIds = menus.filter((x) => PAUSED.includes(base(x.slug))).map((x) => Number(x.id));
        const other = menus.find((x) => base(x.slug) === 'agenda');
        ok('the database has both menus and Agenda', PAUSED.every((s) => menus.some((x) => base(x.slug) === s)) && other);

        const plan = await make(m.SubscriptionPlan, { name: `Paused menus ${tail}`, plan_code: `PM${tail}`, billing_cycle: 'monthly', currency_code: 'INR', company_id: 1, is_active: 1, price: 0 });
        for (const id of [...pausedIds, Number(other.id)]) {
            await make(m.SubscriptionPlanMenu, { plan_id: plan.id, menu_id: id });
        }
        const person = (n) => make(m.WebsiteClient, {
            name: `Paused menus ${n}`, mobile: `7${n}00${tail}`, email: `paused.${n}.${tail}@eventinvite-test.com`,
            password: 'x', is_active: 1, company_id: 1, vendor_id: 1,
        });
        const [owner, guest] = [await person(1), await person(2)];
        const menuIds = [...pausedIds, Number(other.id)];
        const event = await make(m.Event, {
            name: 'Paused menus', website_client_id: owner.id, company_id: 1, subscription_plan_id: plan.id, menu_ids: menuIds,
        });
        await make(m.EventParticipant, {
            event_id: event.id, website_client_id: owner.id, company_id: 1, name: guest.name, mobile: guest.mobile, participant_client_id: guest.id,
        });

        const read = async (who, client) => {
            const res = await fetch(`${root}/events/${event.id}`, {
                headers: { Authorization: `Bearer ${generateWebsiteClientAccessToken(who)}`, 'X-Client': client },
            });
            const body = await res.json();
            return { status: res.status, event: body.data?.event, slugs: (body.data?.event?.menus || []).map((x) => base(x.slug)) };
        };
        const both = (slugs) => PAUSED.every((s) => slugs.includes(s));
        const none = (slugs) => !PAUSED.some((s) => slugs.includes(s));

        const g = await read(guest, 'flutter');
        ok('participant: no Wishes, no Chat', g.status === 200 && none(g.slugs), g.slugs.join());
        ok('participant: the other menus stay', g.slugs.includes('agenda'), g.slugs.join());

        for (const client of ['flutter', 'web']) {
            const o = await read(owner, client);
            ok(`host (${client}): both menus stay`, o.status === 200 && both(o.slugs), o.slugs.join());
        }
        const contact = events.limitForContactPerson(await events.getEventById(owner.id, event.id));
        ok('contact person: both menus stay', both(contact.menu_slugs.map(base)), contact.menu_slugs.join());
        const { rows } = await events.listEvents(owner.id, {});
        ok('host list: both menus stay', both(rows.find((r) => r.id === event.id).menu_slugs.map(base)));

        await guest.update({ favourite_events: [event.id] }, { hooks: false });
        await owner.update({ favourite_events: [event.id] }, { hooks: false });
        const names = async (id) => (await events.getWishlist(id))[0].menus.map((x) => base(x.slug));
        ok('participant wishlist: no Wishes, no Chat', none(await names(guest.id)));
        ok('host wishlist: both menus stay', both(await names(owner.id)));

        await event.reload();
        ok('the saved menus are unchanged', JSON.stringify(event.menu_ids.map(Number)) === JSON.stringify(menuIds));
    } catch (e) {
        ok('no error', false, e.stack);
    } finally {
        for (const row of made) await row.destroy({ force: true, hooks: false }).catch((e) => ok('clean up', false, e.message));
        server.close();
        console.log(`\n${pass} passed, ${fail} failed`);
        process.exit(fail ? 1 : 0);
    }
})();
