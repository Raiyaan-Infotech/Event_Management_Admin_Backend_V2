/**
 * Event → home theme → published App Studio design → app (2026-12-23): what the app gets when
 * the theme changes, when a theme may be offered, themes for all categories, and that a design
 * in use cannot be deleted.
 * Local database, no server needed; every row it makes is deleted again.
 *
 *   node tests/home-theme-event-design.test.js
 */
require('dotenv').config();
const http = require('http');
const app = require('../src/app');
const m = require('../src/models');
const { generateAccessToken, generateWebsiteClientAccessToken } = require('../src/utils/jwt');
const themes = require('../src/services/homeScreenTemplate.service');
const events = require('../src/services/clientEvent.service');

let passed = 0;
const ok = (label, cond, extra) => {
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 400)}`);
    if (cond) passed += 1; else process.exitCode = 1;
};

(async () => {
    if (!/localhost|127\.0\.0\.1/.test(process.env.DB_HOST)) throw new Error('Local database only.');
    const server = http.createServer(app).listen(0);
    const root = `http://127.0.0.1:${server.address().port}/api/v1`;
    const tail = String(Date.now()).slice(-6);
    const made = [];
    const make = async (Model, values) => {
        const row = await Model.create({ company_id: 1, ...values }, { hooks: false });
        made.unshift(row);
        return row;
    };
    const defaults = (await m.HomeScreenTemplate.findAll({ where: { is_default: 1 }, attributes: ['id'] })).map((r) => r.id);
    try {
        const admin = await m.User.findOne({ where: { email: 'superadmin@admin.com' }, include: [{ model: m.Role, as: 'role' }] });
        const boss = { cookie: `access_token=${generateAccessToken(admin)}`, 'x-company-id': '1' };
        const owner = await make(m.WebsiteClient, { name: 'QA design', mobile: `7900${tail}`, email: `qa.design.${tail}@eventinvite-test.com`, password: 'x', is_active: 1, vendor_id: 1 });
        const mine = { authorization: `Bearer ${generateWebsiteClientAccessToken(owner)}`, 'x-client': 'flutter', 'cache-control': 'max-age=0' };
        const call = async (headers, method, path, body) => {
            const res = await fetch(root + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
            const text = await res.text();
            return { status: res.status, etag: res.headers.get('etag'), body: text ? JSON.parse(text) : null };
        };
        const cat = await make(m.EventCategory, { name: `QA cat ${tail}`, slug: `qa-cat-${tail}`, is_active: 1 });
        const cat2 = await make(m.EventCategory, { name: `QA cat two ${tail}`, slug: `qa-cat-two-${tail}`, is_active: 1 });
        const design = (n, version) => make(m.AppStudioTheme, {
            name: `QA ${n} ${tail}`, version, draft_schema: { screens: [{ id: 'home', name: 'DRAFT' }] },
            published_schema: version ? { schemaVersion: 1, screens: [{ id: 'home', name: n }] } : null,
        });
        let code = 99800;
        const theme = (n, values) => make(m.HomeScreenTemplate, {
            name: `QA ${n} ${tail}`, theme_code: `THM-${code += 1}`, event_category_id: cat.id, screen_type: 'single', colors: [],
            is_active: 1, is_default: 0, show_to_organizer: 0, app_studio_only: 1, ...values,
        });
        const [dA, dB, dNew, dHand] = [await design('A', 2), await design('B', 5), await design('New', 0), await design('Hand', 1)];
        const [a, b, unpublished] = [
            await theme('A', { app_studio_theme_id: dA.id }), await theme('B', { app_studio_theme_id: dB.id }), await theme('New', { app_studio_theme_id: dNew.id }),
        ];
        const classic = await theme('Classic', { app_studio_only: 0, image_url: '/x.png' });

        console.log('\n— what the app gets');
        const event = await make(m.Event, { name: 'QA design event', website_client_id: owner.id, event_category_id: cat.id, start_date: '2027-03-01', end_date: '2027-03-01', home_screen_template_id: a.id });
        const page = (headers = {}) => call({ ...mine, ...headers }, 'GET', `/client/events/${event.id}/app-theme`);
        const detail = async () => (await call(mine, 'GET', `/client/events/${event.id}`)).body.data.event;
        const first = await page();
        ok('the design of the event\'s home theme', first.body.data.theme?.id === dA.id && first.body.data.theme.schema.screens[0].name === 'A', first);
        ok('same shape as before: id, version, schema', Object.keys(first.body.data.theme).join() === 'id,version,schema', first.body.data.theme);
        ok('the event names it', JSON.stringify((await detail()).app_studio_theme) === JSON.stringify({ id: dA.id, version: 2 }));
        const list = (await call(mine, 'GET', '/client/events')).body.data;
        ok('its list row names it (offline)', JSON.stringify(list).includes(`"app_studio_theme_id":${dA.id}`), list);
        ok('same version = 304', (await page({ 'if-none-match': first.etag })).status === 304);
        await event.update({ home_screen_template_id: b.id });
        const second = await page({ 'if-none-match': first.etag });
        ok('another theme = 200 with the other design', second.status === 200 && second.body.data.theme.id === dB.id && second.etag !== first.etag, second);
        await event.update({ home_screen_template_id: unpublished.id });
        ok('a theme whose design is not published = none', (await page()).body.data.theme === null);
        ok('never the draft', !JSON.stringify((await page()).body).includes('DRAFT'));
        await event.update({ home_screen_template_id: null, app_studio_theme_id: dHand.id });
        ok('no home theme: the design set on the event still works', (await page()).body.data.theme?.id === dHand.id);
        await event.update({ home_screen_template_id: classic.id });
        ok('a home theme without a design: the one on the event still works', (await page()).body.data.theme?.id === dHand.id);
        await event.update({ home_screen_template_id: a.id });
        ok('both: the home theme wins', (await page()).body.data.theme?.id === dA.id);
        await a.update({ is_active: 0, show_to_organizer: 0 });
        ok('a switched-off theme keeps its events', (await page()).body.data.theme?.id === dA.id);
        await a.update({ is_active: 1 });

        console.log('\n— offering a theme');
        const put = (t, body) => call(boss, 'PUT', `/home-screen-templates/${t.id}`, body);
        const no = await put(unpublished, { show_to_organizer: 1 });
        ok('not published: cannot be shown, with the reason', no.status === 400 && /not published yet/.test(no.body.message), no);
        ok('not published: cannot be the default', (await call(boss, 'PATCH', `/home-screen-templates/${unpublished.id}/default`)).status === 400);
        const yes = await put(a, { show_to_organizer: 1 });
        ok('published: can be shown', yes.status === 200 && yes.body.data.homeScreenTemplate.design_published === true, yes);
        ok('published: can be the default', (await call(boss, 'PATCH', `/home-screen-templates/${a.id}/default`)).status === 200);
        const offered = async (c) => (await call(mine, 'GET', `/client/home-screen-templates?event_category_id=${c.id}`)).body.data.templates.map((t) => t.id);
        ok('clients are offered it, in its category only', (await offered(cat)).includes(a.id) && !(await offered(cat2)).includes(a.id));
        ok('a new event without a pick gets it', await themes.defaultThemeId(cat.id, '2027-03-01', '2027-03-03') === a.id);

        console.log('\n— a theme for all categories');
        const all = await theme('All', { event_category_id: null, app_studio_theme_id: dHand.id });
        ok('it can be saved without a category', (await put(all, { name: `QA All ${tail}`, event_category_id: null, show_to_organizer: 1 })).status === 200);
        ok('a theme with a category cannot lose it', (await put(b, { event_category_id: null })).status === 400);
        ok('it is offered in every category', (await offered(cat)).includes(all.id) && (await offered(cat2)).includes(all.id));
        ok('it can be the default', (await call(boss, 'PATCH', `/home-screen-templates/${all.id}/default`)).status === 200);
        await a.reload();
        ok('then it is the default of every category', a.is_default === 0 && await themes.defaultThemeId(cat.id) === all.id && await themes.defaultThemeId(cat2.id) === all.id);
        await call(boss, 'PATCH', `/home-screen-templates/${a.id}/default`);
        ok('a category can have its own default again', await themes.defaultThemeId(cat.id) === a.id && await themes.defaultThemeId(cat2.id) === all.id);
        const filtered = await call(boss, 'GET', `/home-screen-templates?event_category_id=${cat2.id}&limit=100`);
        ok('the admin\'s category filter shows it too', filtered.body.data.some((t) => t.id === all.id), filtered);

        console.log('\n— a design in use');
        const used = await call(boss, 'GET', `/app-studio-themes/${dA.id}/design`);
        ok('App Studio counts the events of its theme', used.body.data.design.event_count === 1, used.body.data.design.event_count);
        const del = await call(boss, 'DELETE', `/app-studio-themes/${dA.id}`);
        ok('it cannot be deleted while an event uses it', del.status === 400 && /used by 1 event/.test(del.body.message) && (await page()).body.data.theme?.id === dA.id, del);
        const offeredDel = await call(boss, 'DELETE', `/app-studio-themes/${dHand.id}`);
        ok('nor while its theme is offered to clients', offeredDel.status === 400, offeredDel);
        ok('one nobody uses can be deleted', (await call(boss, 'DELETE', `/app-studio-themes/${dNew.id}`)).status === 200);
        await event.update({ app_studio_theme_id: null });
        await dA.destroy();
        const gone = await page();
        ok('deleted anyway (by hand): the event still opens, without a design', gone.status === 200 && gone.body.data.theme === null && (await detail()).app_studio_theme === null, gone);
        await dA.restore();

        console.log('\n— picking another theme in the portal');
        await event.update({ home_screen_template_id: classic.id, app_studio_theme_id: dHand.id });
        const realOptions = require('../src/services/clientPortal.service');
        const { getEventOptions } = realOptions;
        const plan = await m.SubscriptionPlan.findOne();
        realOptions.getEventOptions = async () => ({ plan: plan.toJSON(), categories: [{ id: cat.id }], menus: [], templates: [], reason: null });
        try {
            await put(b, { show_to_organizer: 1 });
            await events.updateEvent(owner.id, event.id, { home_screen_template_id: classic.id });
            await event.reload();
            ok('the same theme saved again: nothing changes', event.app_studio_theme_id === dHand.id, event);
            await events.updateEvent(owner.id, event.id, { home_screen_template_id: b.id });
            await event.reload();
            ok('another one: the app gets that design', event.home_screen_template_id === b.id && event.app_studio_theme_id === null && (await page()).body.data.theme?.id === dB.id, event);
        } finally { realOptions.getEventOptions = getEventOptions; }
    } catch (e) {
        ok('no error', false, e.stack);
    } finally {
        for (const row of made) await row.destroy({ force: true, hooks: false }); // eslint-disable-line no-await-in-loop
        await m.HomeScreenTemplate.update({ is_default: 1 }, { where: { id: defaults }, silent: true });
        console.log(`\n${passed} passed`);
        server.close();
        process.exit();
    }
})();
