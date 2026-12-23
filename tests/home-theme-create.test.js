/**
 * Create Theme with a name, a category and a theme JSON (2026-12-23): the theme and its App
 * Studio design are made together and stay hidden from organizers. What the JSON itself may
 * hold is in theme-by-json.test.js.
 * Local database, no server needed; every row it makes is deleted again.
 *
 *   node tests/home-theme-create.test.js
 */
require('dotenv').config();
const http = require('http');
const { Op } = require('sequelize');
const app = require('../src/app');
const m = require('../src/models');
const { generateAccessToken } = require('../src/utils/jwt');
const themes = require('../src/services/homeScreenTemplate.service');

const ok = (label, cond, extra) => {
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 400)}`);
    if (!cond) process.exitCode = 1;
};
const say = console.log;

(async () => {
    if (!/localhost|127\.0\.0\.1/.test(process.env.DB_HOST)) throw new Error('Local database only.');
    const server = http.createServer(app).listen(0);
    const root = `http://127.0.0.1:${server.address().port}/api/v1`;
    const tail = String(Date.now()).slice(-6);
    const Q = `QA theme ${tail}`;
    const roles = [], users = [], extra = [];
    const person = async (n, slugs, approve = []) => {
        const role = await m.Role.create({ name: `QA ${n} ${tail}`, slug: `qa_${n}_${tail}`, level: 1, is_active: 1, company_id: 1 });
        roles.push(role.id);
        const perms = await m.Permission.findAll({ where: { slug: slugs.map((s) => `home_screen_templates.${s}`) } });
        for (const p of perms) await m.RolePermission.create({ role_id: role.id, permission_id: p.id, company_id: 1, requires_approval: approve.includes(p.slug.split('.')[1]) });
        const user = await m.User.create({ full_name: `QA ${n}`, email: `qa.${n}.${tail}@eventinvite-test.com`, password: `Qa!${tail}aA9`, role_id: role.id, company_id: 1, is_active: 1, login_access: 1 });
        users.push(user.id);
        user.role = role;
        return generateAccessToken(user);
    };
    const call = async (token, method, path, body) => {
        const res = await fetch(root + path, { method, headers: { 'content-type': 'application/json', 'x-company-id': '1', ...(token ? { cookie: `access_token=${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    const emerald = async () => JSON.stringify(await m.AppStudioTheme.scope('withSchema').findOne({ where: { name: 'Emerald Garden' }, raw: true }));
    const emeraldBefore = await emerald();
    try {
        const admin = await m.User.findOne({ where: { email: 'superadmin@admin.com' }, include: [{ model: m.Role, as: 'role' }] });
        const boss = generateAccessToken(admin);
        const [cat, cat2] = await m.EventCategory.findAll({ where: { is_active: 1 }, limit: 2, order: [['id', 'ASC']] });
        // Names its own fonts, icons and colours, so it needs no project library in company 1.
        const look = JSON.parse(emeraldBefore).draft_schema;
        const { headingFontId, bodyFontId, iconSetId, paletteId } = (typeof look === 'string' ? JSON.parse(look) : look).theme;
        const schema = { theme: { headingFontId, bodyFontId, iconSetId, paletteId }, screens: [{ id: 'home', name: 'Home', widgets: [{ id: 'hi', type: 'text', properties: { text: 'Welcome', fontSize: 20 } }] }] };
        const make = (t, name, category = cat.id, more = {}) => call(t, 'POST', '/home-screen-templates', { name, event_category_id: category, app_studio_only: 1, schema, ...more });

        const expected = await themes.nextThemeCode();
        const a = await make(boss, `  ${Q}  `, cat.id, { theme_code: 'THM-999', app_studio_theme_id: 23, description: 'x' });
        const t = a.body?.data?.homeScreenTemplate;
        ok('name + category make a theme', a.status === 201 && t.name === Q && t.theme_code === expected, a);
        ok('defaults: active, single day, hidden, not default, no picture', t.is_active === 1 && t.screen_type === 'single' && t.show_to_organizer === 0 && t.is_default === 0 && !t.image_url && t.description === 'x' && t.app_studio_only === 1, t);
        const d = (await call(boss, 'GET', `/app-studio-themes/${t.app_studio_theme_id}/design`)).body.data.design;
        ok('its design is linked, saved, unpublished', d.name === Q && d.event_category_id === cat.id && d.draft.screens[0].widgets[0].properties.fontSize === 20 && d.draft.themeId === d.id && d.version === 0 && d.home_theme.id === t.id && d.event_count === 0, d);
        const again = await call(boss, 'POST', `/home-screen-templates/${t.id}/design`);
        ok('Edit Theme opens the same design', again.body.data.app_studio_theme_id === d.id && !again.body.data.created, again);

        for (const [label, name, category] of [['no name', '   ', cat.id], ['no category', `${Q} x`, null], ['unknown category', `${Q} x`, 999999]]) {
            const r = await make(boss, name, category);
            ok(`${label} = 400`, r.status === 400, r);
        }
        const dup = await make(boss, Q.toUpperCase());
        ok('same name in the category = 400 with its Theme ID', dup.status === 400 && dup.body.message.includes(t.theme_code), dup);
        ok('same name in another category is fine', (await make(boss, Q, cat2.id)).status === 201);

        const twice = await Promise.all([1, 2, 3].map(() => make(boss, `${Q} twice`)));
        ok('sent 3 times at once = 1 theme', twice.filter((r) => r.status === 201).length === 1 && twice.filter((r) => r.status === 400).length === 2, twice);
        ok('and 1 design', await m.AppStudioTheme.count({ where: { name: `${Q} twice` } }) === 1);
        const many = await Promise.all([1, 2, 3, 4].map((n) => make(boss, `${Q} many ${n}`, n % 2 ? cat.id : cat2.id)));
        const codes = many.map((r) => r.body?.data?.homeScreenTemplate?.theme_code);
        ok('4 people at once = 4 different Theme IDs', many.every((r) => r.status === 201) && new Set(codes).size === 4, many.map((r) => [r.status, r.body.message]));

        const put = (body) => call(boss, 'PUT', `/home-screen-templates/${t.id}`, body);
        const shown = await put({ show_to_organizer: 1 });
        ok('not published: cannot be shown to organizers, with the reason', shown.status === 400 && /not published yet/.test(shown.body.message), shown);
        ok('not published: cannot be the default (form)', (await put({ is_default: 1 })).status === 400);
        ok('not published: cannot be the default (Set as Default)', (await call(boss, 'PATCH', `/home-screen-templates/${t.id}/default`)).status === 400);
        ok('cannot become Multi Day', (await put({ screen_type: 'multi' })).status === 400);
        const edit = await put({ name: `${Q} new`, description: 'words', sort_order: 4, app_studio_only: 0 });
        ok('Theme Details saves without a picture; the mark stays', edit.status === 200 && edit.body.data.homeScreenTemplate.app_studio_only === 1 && edit.body.data.homeScreenTemplate.description === 'words', edit);
        ok('never in the organizer list', !(await themes.listForClient({ eventCategoryId: cat.id })).templates.some((x) => x.name.startsWith('QA theme')));

        const old = await call(boss, 'POST', '/home-screen-templates', { theme_code: 'THM-998', name: `${Q} old`, event_category_id: cat.id });
        ok('the old full form still needs a picture', old.status === 400 && /Theme Screenshot/.test(old.body.message), old);
        const days = Array.from({ length: 7 }, (_, i) => ({ day: i + 1, image_url: `https://x.test/${i}.png` }));
        const multi = await call(boss, 'POST', '/home-screen-templates', { theme_code: await themes.nextThemeCode(), name: `${Q} multi`, event_category_id: cat.id, screen_type: 'multi', day_images: days, show_to_organizer: 0 });
        ok('Multi Day creation still works in the API', multi.status === 201 && multi.body.data.homeScreenTemplate.day_count === 7, multi);

        ok('no sign-in = 401', (await make(null, `${Q} no`)).status === 401);
        const viewer = await person('viewer', ['view', 'edit']);
        ok('no create permission = 403', (await make(viewer, `${Q} no`)).status === 403);
        const asker = await person('asker', ['view', 'create'], ['create']);
        const wait = await make(asker, `${Q} wait`);
        const row = await m.HomeScreenTemplate.findOne({ where: { name: `${Q} wait` } });
        ok('approval rule: 202, saved as pending with its design', wait.status === 202 && row?.is_active === 2 && !!row.app_studio_theme_id && row.show_to_organizer === 0, [wait, row]);
        const approvals = require('../src/services/approval.service');
        const req1 = await m.ApprovalRequest.findOne({ where: { resource_id: row.id, module_slug: 'home_screen_templates' }, order: [['id', 'DESC']] });
        extra.push(req1.id);
        await (approvals.approveRequest || approvals.approve)(req1.id, admin.id, null);
        await row.reload();
        ok('approved: active, still hidden, one design', row.is_active === 1 && row.show_to_organizer === 0 && row.app_studio_only === 1, row);
        await make(asker, `${Q} no thanks`);
        const row2 = await m.HomeScreenTemplate.findOne({ where: { name: `${Q} no thanks` } });
        const req2 = await m.ApprovalRequest.findOne({ where: { resource_id: row2.id, module_slug: 'home_screen_templates' }, order: [['id', 'DESC']] });
        extra.push(req2.id);
        await approvals.rejectRequest(req2.id, admin.id, null);
        ok('rejected: theme and design are gone', !(await m.HomeScreenTemplate.findByPk(row2.id)) && !(await m.AppStudioTheme.findByPk(row2.app_studio_theme_id)));

        const event = await m.Event.create({ name: Q, website_client_id: (await m.WebsiteClient.findOne()).id, company_id: 1, app_studio_theme_id: d.id }, { hooks: false });
        const used = await call(boss, 'GET', `/app-studio-themes/${d.id}/design`);
        const del = await call(boss, 'DELETE', `/home-screen-templates/${t.id}`);
        await event.destroy({ force: true });
        ok('the design counts its events', used.body.data.design.event_count === 1, used.body.data.design.event_count);
        ok('not deleted while an event uses the design', del.status === 400, del);
        const gone = await call(boss, 'DELETE', `/home-screen-templates/${t.id}`);
        ok('deleted with its design', gone.status === 200 && !(await m.AppStudioTheme.findByPk(d.id)), gone);
        ok('its Theme ID is not used again', await themes.nextThemeCode() > t.theme_code);
    } catch (e) {
        ok('no error', false, e.stack);
    } finally {
        const like = { name: { [Op.like]: `${Q}%` } };
        await m.Event.destroy({ where: { name: Q }, force: true });
        await m.HomeScreenTemplate.destroy({ where: like, force: true });
        await m.AppStudioTheme.destroy({ where: like, force: true });
        if (extra.length) await m.ApprovalRequest.destroy({ where: { id: extra }, force: true });
        await m.User.destroy({ where: { id: users }, force: true });
        await m.RolePermission.destroy({ where: { role_id: roles }, force: true });
        await m.Role.destroy({ where: { id: roles }, force: true });
        ok('Emerald Garden unchanged', await emerald() === emeraldBefore);
        say('done');
        process.exit();
    }
})();
