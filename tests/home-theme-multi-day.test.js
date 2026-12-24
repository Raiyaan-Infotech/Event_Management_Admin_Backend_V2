/**
 * Multi Day themes made in App Studio (2026-12-24): a design with a screen per day and its own
 * colours per screen, from the JSON to the app. Local database, no server needed; every row it
 * makes is deleted again.
 *
 *   node tests/home-theme-multi-day.test.js
 */
require('dotenv').config();
const http = require('http');
const media = require('../src/services/media.service');
// Nothing is stored: the pictures go nowhere.
const removed = [];
media.upload = async (file) => ({ url: `https://files.test/${file.originalname}`, size: file.size });
media.deleteByUrl = async (url) => { removed.push(url); };
const app = require('../src/app');
const m = require('../src/models');
const { generateAccessToken, generateWebsiteClientAccessToken } = require('../src/utils/jwt');
const { loadUsage } = require('../src/services/appStudioContext');

let passed = 0;
const ok = (label, cond, extra) => {
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 500)}`);
    if (cond) passed += 1; else process.exitCode = 1;
};
const roles = (primary) => ({
    primary, on_primary: '#FFFFFF', secondary: '#B08D4C', background: '#F6F8F5', surface: '#FFFFFF', text: '#17231F', muted: '#5B6B65', border: '#D9E2DC', success: '#1E7B45', error: '#B3261E',
});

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
    try {
        const admin = await m.User.findOne({ where: { email: 'superadmin@admin.com' } });
        const boss = { cookie: `access_token=${generateAccessToken(admin)}`, 'x-company-id': '1' };
        const owner = await make(m.WebsiteClient, { name: 'QA days', mobile: `7800${tail}`, email: `qa.days.${tail}@eventinvite-test.com`, password: 'x', is_active: 1, vendor_id: 1 });
        const mine = { authorization: `Bearer ${generateWebsiteClientAccessToken(owner)}`, 'x-client': 'flutter' };
        const call = async (headers, method, path, body) => {
            const form = body instanceof FormData;
            const res = await fetch(root + path, { method, headers: { ...(form ? {} : { 'content-type': 'application/json' }), ...headers }, body: form ? body : body && JSON.stringify(body) });
            return { status: res.status, body: await res.json().catch(() => null) };
        };
        const cat = await make(m.EventCategory, { name: `QA days ${tail}`, slug: `qa-days-${tail}`, is_active: 1 });
        const theirs = await make(m.AppStudioPalette, { company_id: 1, name: `QA own ${tail}`, light: roles('#AA1155'), dark: roles('#FF99CC') });
        const button = { id: 'go', type: 'button', properties: { text: 'Go', background: 'primary' } };
        const [font, icons, palette] = await Promise.all([m.AppStudioFont, m.AppStudioIconSet, m.AppStudioPalette].map((M) => M.findOne({ where: { company_id: 1, is_active: 1 }, order: [['id', 'ASC']] })));
        const look = { headingFontId: font.id, bodyFontId: font.id, iconSetId: icons.id, paletteId: palette.id };
        const days = (list, patch = {}) => ({ schemaVersion: 1, theme: look, screens: list.map((day) => ({ id: `d${day}`, name: `Day ${day}`, day, background: 'background', widgets: [button], ...(day === 2 ? { paletteId: theirs.id } : {}), ...patch })) });
        const all = days([1, 2, 3, 4, 5, 6, 7]);
        const single = { schemaVersion: 1, theme: look, screens: [{ id: 'home', name: 'Home', widgets: [button] }] };
        const check = async (schema) => (await call(boss, 'POST', '/app-studio-themes/validate', { schema, forNew: true })).body.data;

        console.log('\n— the check');
        const good = await check(all);
        ok('seven days are good, day and palette are kept', good.valid && !good.warnings.length && good.design.screens[1].day === 2 && good.design.screens[1].paletteId === theirs.id, good);
        const says = async (what, schema, words) => { const a = await check(schema); ok(what, !a.valid && a.errors.some((e) => words.test(e)), a); };
        await says('a missing day is named', days([1, 2, 3, 5, 6, 7]), /Missing: Day 4/);
        await says('the same day twice', { ...all, screens: [...all.screens, { ...all.screens[0], id: 'again' }] }, /same day/);
        await says('Day 1 must be first (older apps draw the first screen)', { ...all, screens: [...all.screens].reverse() }, /must be Day 1/);
        for (const day of [0, 8, 1.5, 'x']) await says(`day ${day}`, { ...all, screens: [...all.screens, { ...all.screens[0], id: 'odd', day }] }, /day must be 1 to 7/);
        await says('an unknown palette', { ...all, screens: all.screens.map((s) => ({ ...s, paletteId: 99999999 })) }, /palette #99999999 is not in/);

        console.log('\n— making the theme');
        const post = (values) => call(boss, 'POST', '/home-screen-templates', { app_studio_only: 1, name: `QA days ${tail}`, event_category_id: cat.id, ...values });
        ok('Single Day with a day design = 400', (await post({ schema: all })).status === 400);
        ok('Multi Day without days = 400', (await post({ schema: single, screen_type: 'multi' })).status === 400);
        const res = await post({ schema: all, screen_type: 'multi' });
        const theme = await m.HomeScreenTemplate.findByPk(res.body.data?.homeScreenTemplate?.id);
        ok('made: Multi Day, hidden, no pictures yet', res.status === 201 && theme.screen_type === 'multi' && theme.show_to_organizer === 0, res);
        if (!theme) throw new Error('No theme was made.');
        made.unshift(theme);
        const designId = theme.app_studio_theme_id;
        made.push(await m.AppStudioTheme.findByPk(designId));
        const put = (body) => call(boss, 'PUT', `/home-screen-templates/${theme.id}`, body);
        ok('its details can be saved without pictures', (await put({ name: `QA days ${tail}`, description: 'x' })).status === 200);
        ok('its type is fixed', (await put({ screen_type: 'single' })).status === 400);
        ok('not published: not offered', /not published yet/.test((await put({ show_to_organizer: 1 })).body.message));
        ok('Edit Theme opens its design', (await call(boss, 'POST', `/home-screen-templates/${theme.id}/design`)).body.data?.app_studio_theme_id === designId);
        const draft = (await call(boss, 'GET', `/app-studio-themes/${designId}/design`)).body.data.design;
        ok('a design without days cannot replace it', (await call(boss, 'PUT', `/app-studio-themes/${designId}/design`, { schema: single, revision: draft.draft_revision })).status === 400);

        console.log('\n— publishing');
        const pub = await call(boss, 'POST', `/app-studio-themes/${designId}/publish`);
        const [one, two] = pub.body.data.design.published.screens;
        ok('each day has its real colours, light and dark', two.widgets[0].colors.light.background === '#AA1155' && two.widgets[0].colors.dark.background === '#FF99CC' && one.widgets[0].colors.light.background !== '#AA1155', pub);
        ok('a screen with own colours carries its palette, the others none', two.palette?.id === theirs.id && !one.palette);
        ok('older app versions may still draw it (Day 1)', pub.body.data.design.published.minAppVersion === '2.0.0' && one.day === 1);
        const usage = await loadUsage(1);
        ok('the palette of a day counts as used', usage('paletteId', theirs.id).includes(`QA days ${tail}`));
        await theirs.update({ version: 2 });
        ok('an edited day palette = library changed', (await call(boss, 'GET', `/app-studio-themes/${designId}/design`)).body.data.design.library_changed === true);
        ok('published without pictures: not offered yet', /day pictures/.test((await put({ show_to_organizer: 1 })).body.message));
        const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
        const picture = (day, version = 1) => {
            const f = new FormData();
            f.append('version', String(version));
            if (day !== undefined) f.append('day', String(day));
            f.append('file', new Blob([png], { type: 'image/png' }), 'x.png');
            return call(boss, 'POST', `/app-studio-themes/${designId}/picture`, f);
        };
        ok('a picture without a day, or of Day 8 = 400', (await picture()).status === 400 && (await picture(8)).status === 400);
        const sent = [];
        for (const d of [3, 1, 2, 7, 5, 4, 6]) sent.push((await picture(d)).status); // eslint-disable-line no-await-in-loop
        await theme.reload();
        const kept = typeof theme.day_images === 'string' ? JSON.parse(theme.day_images) : theme.day_images;
        ok('seven day pictures, in order, Day 1 is the main one', sent.every((s) => s === 200) && kept.map((d) => d.day).join('') === '1234567' && theme.image_url === kept[0].image_url && /-day1\./.test(theme.image_url), { sent, kept });
        await call(boss, 'POST', `/app-studio-themes/${designId}/publish`);
        await picture(2, 2);
        ok('a new publish replaces only that day and removes its old file', removed.length === 1 && /v1-day2/.test(removed[0]), removed);
        ok('an old version\'s picture = 409', (await picture(2, 1)).status === 409);
        ok('now it can be offered', (await put({ show_to_organizer: 1 })).status === 200);

        console.log('\n— an event');
        const event = await make(m.Event, { name: 'QA days event', website_client_id: owner.id, event_category_id: cat.id, start_date: '2027-03-01', end_date: '2027-03-03', home_screen_template_id: theme.id, home_day_order: [4, 1, 7] });
        const seen = (await call(mine, 'GET', `/client/events/${event.id}`)).body.data.event;
        ok('the app gets the design and which day design goes on which date', seen.app_studio_theme?.id === designId && seen.home_screen_type === 'multi' && seen.home_day_images.map((d) => `${d.date}:${d.design_day}`).join() === '2027-03-01:4,2027-03-02:1,2027-03-03:7', seen);
        const page = (await call(mine, 'GET', `/client/events/${event.id}/app-theme`)).body.data.theme;
        ok('the published design has all the days', page.schema.screens.map((s) => s.day).join('') === '1234567');
        const offered = (await call(mine, 'GET', `/client/home-screen-templates?event_category_id=${cat.id}`)).body.data.templates;
        ok('the client portal is offered it with its 7 pictures', offered.find((t) => t.id === theme.id)?.day_images.length === 7, offered);
    } catch (e) {
        ok('no error', false, e.stack);
    } finally {
        for (const row of made) await row.destroy({ force: true, hooks: false }); // eslint-disable-line no-await-in-loop
        console.log(`\n${passed} passed`);
        server.close();
        process.exit();
    }
})();
