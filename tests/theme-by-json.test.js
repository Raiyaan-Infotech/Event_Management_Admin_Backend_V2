/**
 * Themes are created only from a theme JSON (2026-12-23): what is accepted, what is refused in
 * plain words, all or nothing, old themes without a design, App Studio creating nothing.
 * Local database, no server needed. Works in a company number nobody uses, with its own copy
 * of the project library, and deletes every row and file it makes.
 *
 *   node tests/theme-by-json.test.js "<path of the library ZIP>"
 */
require('dotenv').config();
const fs = require('fs');
const http = require('http');
const path = require('path');
const app = require('../src/app');
const m = require('../src/models');
const lib = require('../src/services/appStudioLibrary.service');
const { generateAccessToken } = require('../src/utils/jwt');
const { ensureAppStudio } = require('../src/database/ensureAppStudio');

const CO = 990002;
const ZIP = process.argv[2] || path.join(require('os').homedir(), 'Downloads/EventInvit_UI_Library_v2.0.0.zip');
let passed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else process.exitCode = 1;
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 700)}`);
};
const asFile = (buffer) => ({ buffer, size: buffer.length, originalname: 'lib.zip', mimetype: 'application/zip' });

(async () => {
    if (!/localhost|127\.0\.0\.1/.test(process.env.DB_HOST)) throw new Error('Local database only.');
    m.sequelize.options.logging = false;
    console.info = () => {};
    await ensureAppStudio();
    const server = http.createServer(app).listen(0);
    const root = `http://127.0.0.1:${server.address().port}/api/v1`;
    const tail = String(Date.now()).slice(-6);
    const roles = [], users = [];
    const call = async (token, method, url, body, company = CO) => {
        const res = await fetch(root + url, { method, headers: { 'content-type': 'application/json', 'x-company-id': String(company), ...(token ? { cookie: `access_token=${token}` } : {}) }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    const person = async (n, slugs) => {
        const role = await m.Role.create({ name: `QA ${n} ${tail}`, slug: `qa_${n}_${tail}`, level: 1, is_active: 1, company_id: 1 });
        roles.push(role.id);
        for (const p of await m.Permission.findAll({ where: { slug: slugs.map((s) => `home_screen_templates.${s}`) } })) await m.RolePermission.create({ role_id: role.id, permission_id: p.id, company_id: 1, requires_approval: false });
        const user = await m.User.create({ full_name: `QA ${n}`, email: `qa.${n}.${tail}@eventinvite-test.com`, password: `Qa!${tail}aA9`, role_id: role.id, company_id: 1, is_active: 1, login_access: 1 });
        users.push(user.id);
        user.role = role;
        return generateAccessToken(user);
    };
    const tables = ['app_studio_themes', 'home_screen_templates', 'app_studio_libraries', 'app_studio_fonts', 'app_studio_icon_sets', 'app_studio_palettes'];
    const outside = async () => JSON.stringify(await Promise.all(tables.map(async (t) => (await m.sequelize.query(`SELECT * FROM ${t} WHERE company_id <> ${CO} OR company_id IS NULL ORDER BY id`))[0])));
    const count = async () => (await Promise.all([m.HomeScreenTemplate, m.AppStudioTheme].map((M) => M.count({ where: { company_id: CO }, paranoid: false })))).join();
    /** Only the files of this test's own library rows: somebody may be uploading at the same time. */
    const ownFiles = async () => {
        const rows = [...await m.AppStudioFont.findAll({ where: { company_id: [CO, 990003] }, raw: true }), ...await m.AppStudioIconSet.findAll({ where: { company_id: [CO, 990003] }, raw: true })];
        return [...new Set(JSON.stringify(rows).match(/app-studio-(?:fonts|icons)\/[\w.-]+/g) || [])].map((f) => path.join(__dirname, '../uploads', f));
    };
    const before = await outside();
    try {
        const boss = generateAccessToken(await m.User.findOne({ where: { email: 'superadmin@admin.com' }, include: [{ model: m.Role, as: 'role' }] }));
        const [cat, cat2] = await m.EventCategory.findAll({ where: { is_active: 1 }, limit: 2, order: [['id', 'ASC']] });
        const make = (name, schema, more = {}, t = boss) => call(t, 'POST', '/home-screen-templates', { name: `QA ${tail} ${name}`, event_category_id: cat.id, app_studio_only: 1, schema, ...more });
        const check = async (schema, forNew = true, t = boss) => (await call(t, 'POST', '/app-studio-themes/validate', { schema, forNew })).body?.data;
        const hello = (more = {}) => ({ id: 'hello', type: 'text', properties: { text: 'Welcome', fontSize: 20 }, ...more });
        const one = (w, more = {}) => ({ schemaVersion: 1, screens: [{ id: 'home', name: 'Home', widgets: [w] }], ...more });
        const good = one(hello());

        console.log('\n— no project library yet');
        const none = await make('no library', good);
        ok('refused, says where to upload it', none.status === 400 && /No project library is uploaded yet.*Project library/.test(none.body.message), none);
        ok('Check says the same', (await check(good)).errors[0] === none.body.message);
        ok('Import JSON (not a new theme) still works without one', (await check(good, false)).valid);
        ok('nothing was made', await count() === '0,0');

        const zip = asFile(fs.readFileSync(ZIP));
        await lib.importZip(zip, { token: (await lib.check(zip, CO)).token, accept: true, licence: true }, 1, CO);
        const look = await lib.get(CO);
        const ids = { headingFontId: look.heading_font.id, bodyFontId: look.body_font.id, iconSetId: look.icons.id, paletteId: look.palettes.find((p) => p.name === 'Royal').id };
        // The library "forgotten" for a moment: its fonts, icons and colours are still there.
        await m.AppStudioLibrary.update({ company_id: 990003 }, { where: { company_id: CO } });
        const ownIds = await make('own ids', { ...good, theme: ids });
        ok('no library, but the JSON names its own four ids: created', ownIds.status === 201, ownIds);
        ok('three of the four is not enough', (await make('three ids', { ...good, theme: { ...ids, paletteId: null } })).status === 400);
        const wrongId = await make('wrong id', { ...good, theme: { ...ids, paletteId: 99999999 } });
        ok('an id that is not there: refused by name', wrongId.status === 400 && /colour palette #99999999 is not in/.test(wrongId.body.message), wrongId);
        await m.AppStudioLibrary.update({ company_id: CO }, { where: { company_id: 990003 } });
        ok('only that one theme', await count() === '1,1', await count());

        console.log('\n— nothing is created without a good JSON');
        const start = await count();
        const refuse = async (label, schema, words, more) => {
            const r = await make(label, schema, more);
            ok(`${label} → "${r.body?.message?.slice(0, 110)}"`, r.status === 400 && words.test(r.body.message), r);
        };
        await refuse('no JSON', undefined, /Paste the theme JSON first/);
        await refuse('null', null, /Paste the theme JSON first/);
        await refuse('empty text', '   ', /Paste the theme JSON first/);
        await refuse('empty object', {}, /Paste the theme JSON first/);
        await refuse('broken JSON', '{ "screens": [\n{ "id": "home",\n "name" "Home" } ] }', /not valid JSON near line 3/);
        await refuse('cut off JSON', JSON.stringify(good).slice(0, -5), /end is missing/);
        await refuse('a list', '[1,2]', /not a theme/);
        await refuse('a number', 5, /not a theme/);
        await refuse('other JSON', { hello: 1 }, /no "screens" list/);
        await refuse('no screens', { screens: [] }, /at least one screen/);
        await refuse('Dart code', "import 'package:flutter/material.dart';\nclass Home extends StatelessWidget {\n  Widget build(BuildContext context) => Text('x');\n}", /Dart code, not a theme JSON/);
        await refuse('Dart code in a fence', "Here it is:\n```dart\nclass Home extends StatelessWidget {}\n```", /Dart code, not a theme JSON/);
        const raiyaan = { export_info: { format: 'raiyaan-app-ai-studio-screen' }, project: {}, screen: { versions: [{ source_code: 'class A extends StatelessWidget {}' }] } };
        await refuse('Raiyaan export', raiyaan, /Raiyaan App AI Studio project file/);
        await refuse('Raiyaan export, cut off', JSON.stringify(raiyaan, null, 1).slice(0, -1), /Raiyaan App AI Studio project file/);
        await refuse('the format itself', (await call(boss, 'GET', '/app-studio-themes/format')).body.data.format, /format description, not a theme/);
        await refuse('too large', `{"screens":[],"x":"${'a'.repeat(1024 * 1024)}"}`, /too large/);
        await refuse('unknown component', one({ id: 'magic', type: 'magic_box' }), /magic: unknown component "magic_box"/);
        await refuse('unknown icon', one({ id: 'go', type: 'button', properties: { text: 'Go', icon: 'no_such_icon' } }), /go → icon: icon "no_such_icon" is not in/);
        await refuse('nested children', one({ id: 'box', type: 'container', children: [hello()] }), /box: components inside a component are not read.*"parentId": "box"/);
        await refuse('no widgets list', { screens: [{ id: 'home', name: 'Home', components: [] }] }, /no "widgets" list/);
        await refuse('no name', good, /Theme Name/, { name: ' ' });
        await refuse('no category', good, /Event Category/, { event_category_id: null });
        await refuse('unknown category', good, /category does not exist/, { event_category_id: 999999 });
        await refuse('description too long', good, /at most 250 characters/, { description: 'x'.repeat(251) });
        for (const v of [-1, 1.5, 'abc', '', null, 12345678]) await refuse(`display order ${JSON.stringify(v)}`, good, /whole number, 0 or more/, { sort_order: v });
        for (const v of ['maybe', 7, null]) await refuse(`status ${JSON.stringify(v)}`, good, /Active or Inactive/, { is_active: v });
        await refuse('Multi Day from a JSON without days', good, /a screen for each of the 7 days/, { screen_type: 'multi' });
        await refuse('as default', good, /not published yet.*set it as default/, { is_default: 1 });
        await refuse('shown to organizers', good, /not published yet.*show it to organizers/, { show_to_organizer: 1 });
        const many = await make('many', { screens: [{ id: 'home', name: 'Home', widgets: [1, 2, 3].map((n) => ({ id: `w${n}`, type: 'nope' })) }] });
        ok('several problems: all in the answer', many.body.errors?.length === 3 && /and 2 more problems/.test(many.body.message), many);
        const bad = await call(boss, 'POST', '/home-screen-templates', '{ not json');
        ok('a broken request body = 400', bad.status === 400, bad);
        const direct = await call(boss, 'POST', '/app-studio-themes', { name: `QA ${tail} direct`, event_category_id: cat.id });
        ok('App Studio creates nothing (direct call)', direct.status === 400 && /only edits themes.*Create Theme/.test(direct.body.message), direct);
        ok('after all of these: nothing was made', await count() === start, await count());

        console.log('\n— all or nothing');
        for (const [what, Model] of [['the theme row', m.HomeScreenTemplate], ['the design row', m.AppStudioTheme]]) {
            const real = Model.create;
            Model.create = async (...a) => { await real.apply(Model, a); throw new Error('database gone'); };
            const r = await make(`fails at ${what}`, good);
            Model.create = real;
            ok(`a failure after ${what}: error, nothing left`, r.status === 500 && await count() === start, [r, await count()]);
        }

        console.log('\n— settings outside "properties"');
        const outsideOne = one({ id: 'hello', type: 'text', text: 'Welcome', fontSize: 31, sparkle: true, properties: { align: 'center' } });
        const c1 = await check(outsideOne);
        ok('moved inside, with the component id', c1.valid && c1.design.screens[0].widgets[0].properties.fontSize === 31 && c1.design.screens[0].widgets[0].properties.text === 'Welcome' && c1.warnings.some((w) => /Home → hello: "text", "fontSize" were outside "properties"; moved inside/.test(w)), c1);
        ok('a key nobody knows is named too', c1.warnings.some((w) => /hello: "sparkle" is not used/.test(w)), c1.warnings);
        const c2 = await check(one({ id: 'hello', type: 'text', fontSize: 31, properties: { text: 'a', fontSize: 20 } }));
        ok('written twice: the one inside is used, and it says so', c2.valid && c2.design.screens[0].widgets[0].properties.fontSize === 20 && c2.warnings.some((w) => /hello: "fontSize" is written twice/.test(w)), c2);
        const c3 = await check(one({ id: 'hello', type: 'text', fontSize: 'big', properties: { text: 'a' } }));
        ok('moved but wrong: refused with the id', !c3.valid && /hello → fontSize: must be a number/.test(c3.errors[0]), c3);
        const c4 = await check({ ...good, music: 'x', theme: { shadow: 1 }, screens: [{ ...good.screens[0], padding: 3 }] });
        ok('unused keys of the JSON, theme and screen are named', c4.valid && ['The JSON: "music"', 'Theme: "shadow"', 'Screen Home: "padding"'].every((w) => c4.warnings.some((x) => x.startsWith(w))), c4.warnings);
        ok('a clean JSON has no notes', (await check(good)).warnings.length === 0);

        console.log('\n— created with exactly that design');
        const text = `Sure! Here is your theme:\n\n\`\`\`json\n${JSON.stringify({ ...outsideOne, themeName: 'From JSON', category: 'From JSON', themeId: 23, name: 'x' }, null, 2)}\n\`\`\`\nEnjoy.`;
        const made = await make('text with a fence', text);
        const t = made.body?.data?.homeScreenTemplate;
        ok('pasted text with ```json is accepted', made.status === 201, made);
        const d = (await call(boss, 'GET', `/app-studio-themes/${t.app_studio_theme_id}/design`)).body.data.design;
        const checked = (await check(text)).design;
        ok('saved = what Check showed', JSON.stringify([d.draft.theme, d.draft.screens].map(sort)) === JSON.stringify([checked.theme, checked.screens].map(sort)), d.draft);
        ok('the form wins over the name, category and id in the JSON', d.name === t.name && d.draft.themeName === t.name && d.draft.category === cat.name && d.draft.themeId === d.id && t.event_category_id === cat.id, d.draft);
        ok('takes the look of the project library', d.draft.theme.iconSetId === look.icons.id && d.draft.theme.headingFontFamily === look.heading_font.name, d.draft.theme);
        ok('Single Day, hidden from organizers, not published', t.screen_type === 'single' && t.show_to_organizer === 0 && d.version === 0 && d.home_theme.id === t.id, t);
        ok('without them: order 1, active, no description', t.sort_order === 1 && Number(t.is_active) === 1 && t.description === null, t);
        const full = (await make('all fields', good, { description: ` ${'d'.repeat(250)} `, sort_order: 7, is_active: 0, screen_type: 'single' })).body?.data?.homeScreenTemplate;
        const again = full && (await call(boss, 'GET', `/home-screen-templates/${full.id}`)).body.data.homeScreenTemplate;
        ok('description, order and status are saved', again?.description === 'd'.repeat(250) && again.sort_order === 7 && Number(again.is_active) === 0 && again.is_default === 0 && again.show_to_organizer === 0, again);
        const zero = (await make('order 0', good, { sort_order: 0, is_active: 1, description: '' })).body?.data?.homeScreenTemplate;
        ok('order 0 stays 0, an empty description is none', zero?.sort_order === 0 && zero.description === null, zero);
        const obj = await make('as an object', { screens: [{ id: 'home', name: 'Home', widgets: [{ id: 'box', type: 'container' }, hello({ parentId: 'box', dataSource: 'event.name' })] }] }, { event_category_id: cat2.id });
        const od = (await call(boss, 'GET', `/app-studio-themes/${obj.body.data.homeScreenTemplate.app_studio_theme_id}/design`)).body.data.design.draft.screens[0].widgets[1];
        ok('sent as an object, its camelCase keys survive', od.parentId === 'box' && od.dataSource === 'event.name' && od.properties.fontSize === 20, od);
        const royal = await make('another colour set', good, { palette_id: ids.paletteId });
        const rd = (await call(boss, 'GET', `/app-studio-themes/${royal.body.data.homeScreenTemplate.app_studio_theme_id}/design`)).body.data.design.draft.theme;
        ok('the colour set chosen in the form is used', rd.paletteId === ids.paletteId && d.draft.theme.paletteId !== ids.paletteId && rd.iconSetId === look.icons.id, rd);
        const noSet = await make('unknown colour set', good, { palette_id: 99999999 });
        ok('a colour set that is not there = 400', noSet.status === 400 && /colour palette #99999999/.test(noSet.body.message), noSet);
        const live = await call(boss, 'POST', `/app-studio-themes/${d.id}/publish`);
        ok('it can be updated (published)', live.status === 200 && live.body.data.design.version === 1, live);
        const back = await check(live.body.data.design.published, false);
        ok('a published design pastes back without notes', back.valid && !back.warnings.length, back);

        console.log('\n— an old theme without a design');
        const old = await m.HomeScreenTemplate.create({ name: `QA ${tail} old`, event_category_id: cat.id, theme_code: 'THM-99871', screen_type: 'single', is_active: 1, is_default: 0, show_to_organizer: 1, sort_order: 1, colors: [], image_url: 'https://x.test/a.png', company_id: CO });
        const rowOf = async () => JSON.stringify(await m.HomeScreenTemplate.findByPk(old.id, { raw: true }));
        const oldBefore = await rowOf(), n = await count();
        const opened = await call(boss, 'POST', `/home-screen-templates/${old.id}/design`);
        ok('opening it says "none" and changes nothing', opened.status === 200 && opened.body.data.app_studio_theme_id === null && await rowOf() === oldBefore && await count() === n, opened);
        const badJson = await call(boss, 'POST', `/home-screen-templates/${old.id}/design`, { schema: '{ nope' });
        ok('a bad JSON changes nothing', badJson.status === 400 && await rowOf() === oldBefore && await count() === n, badJson);
        const [p1, p2] = await Promise.all([1, 2].map(() => call(boss, 'POST', `/home-screen-templates/${old.id}/design`, { schema: good })));
        ok('a good JSON sent twice at once = one design', [p1.status, p2.status].sort().join() === '200,409' && await m.AppStudioTheme.count({ where: { company_id: CO } }) === Number(n.split(',')[1]) + 1, [p1, p2]);
        const after = JSON.parse(await rowOf());
        const linked = (await call(boss, 'GET', `/app-studio-themes/${after.app_studio_theme_id}/design`)).body.data.design;
        ok('only the link was added to the theme', JSON.stringify({ ...after, app_studio_theme_id: null, updated_at: 0 }) === JSON.stringify({ ...JSON.parse(oldBefore), app_studio_theme_id: null, updated_at: 0 }) && linked.draft.themeName === old.name, after);

        console.log('\n— who may do it');
        ok('no sign-in = 401', (await make('x', good, {}, null)).status === 401);
        const editor = await person('jeditor', ['view', 'edit']), creator = await person('jcreator', ['view', 'create']), viewer = await person('jviewer', ['view']);
        ok('no create permission = 403', (await make('x', good, {}, editor)).status === 403);
        ok('no create permission: App Studio = 403', (await call(editor, 'POST', '/app-studio-themes', { name: 'x' }, 1)).status === 403);
        ok('someone who may only create can Check', (await call(creator, 'POST', '/app-studio-themes/validate', { schema: good, forNew: true }, 1)).status === 200);
        ok('someone who may only edit can Check', (await call(editor, 'POST', '/app-studio-themes/validate', { schema: good }, 1)).status === 200);
        ok('someone who may only look cannot', (await call(viewer, 'POST', '/app-studio-themes/validate', { schema: good }, 1)).status === 403);
        ok('create alone cannot add a design to an old theme', (await call(creator, 'POST', '/home-screen-templates/4/design', { schema: good }, 1)).status === 403);
    } catch (e) {
        ok('no error', false, e.stack);
    } finally {
        const files = await ownFiles();
        ok('the test found its own files', files.length > 0 && files.every((f) => fs.existsSync(f)), files);
        await m.HomeScreenTemplate.destroy({ where: { company_id: CO }, force: true });
        for (const M of [m.AppStudioTheme, m.AppStudioLibrary, m.AppStudioFont, m.AppStudioIconSet, m.AppStudioPalette, m.AppStudioComponent]) await M.destroy({ where: { company_id: [CO, 990003] }, force: true });
        files.forEach((f) => fs.rmSync(f, { force: true }));
        await m.User.destroy({ where: { id: users }, force: true });
        await m.RolePermission.destroy({ where: { role_id: roles }, force: true });
        await m.Role.destroy({ where: { id: roles }, force: true });
        ok('every other company unchanged', await outside() === before);
        console.log(`done: ${passed} passed`);
        process.exit();
    }
})();

/** MySQL sorts JSON keys. */
function sort(v) {
    if (Array.isArray(v)) return v.map(sort);
    if (v === null || typeof v !== 'object') return v;
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])]));
}
