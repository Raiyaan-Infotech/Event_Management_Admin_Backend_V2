/**
 * The preview picture of a published App Studio design (2026-12-23): POST
 * /app-studio-themes/:id/picture puts it on the design's home theme. The admin portal makes the
 * picture in the browser; here it is a plain test image. Local database and local file storage,
 * no server needed; every row and file it makes is deleted again.
 *
 *   node tests/app-studio-picture.test.js
 */
require('dotenv').config();
const fs = require('fs');
const http = require('http');
const path = require('path');
const sharp = require('sharp');
const { Op } = require('sequelize');
const app = require('../src/app');
const m = require('../src/models');
const { generateAccessToken } = require('../src/utils/jwt');
const media = require('../src/services/media.service');
const themes = require('../src/services/homeScreenTemplate.service');

let passed = 0, failed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else { failed += 1; process.exitCode = 1; }
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 400)}`);
};
const DIR = path.join(__dirname, '../uploads/home-screen-themes');
const fileOf = (url) => path.join(DIR, path.basename(url));

(async () => {
    if (!/localhost|127\.0\.0\.1/.test(process.env.DB_HOST)) throw new Error('Local database only.');
    m.sequelize.options.logging = false;
    if (((await media.getMediaSettings(1)).driver || 'local') !== 'local') throw new Error('Local file storage only.');
    const server = http.createServer(app).listen(0);
    const root = `http://127.0.0.1:${server.address().port}/api/v1`;
    const tail = String(Date.now()).slice(-6), Q = `QA picture ${tail}`;
    const filesBefore = new Set(fs.readdirSync(DIR));
    const emerald = async () => JSON.stringify(await m.HomeScreenTemplate.findOne({ where: { theme_code: 'THM-007' }, raw: true }));
    const emeraldBefore = await emerald();
    let role, user;
    try {
        const boss = generateAccessToken(await m.User.findOne({ where: { email: 'superadmin@admin.com' }, include: [{ model: m.Role, as: 'role' }] }));
        const call = async (token, method, url, body, company = 1) => {
            const form = body instanceof FormData;
            const res = await fetch(root + url, { method, headers: { ...(form ? {} : { 'content-type': 'application/json' }), 'x-company-id': String(company), ...(token ? { cookie: `access_token=${token}` } : {}) }, body: form ? body : body && JSON.stringify(body) });
            const json = await res.json().catch(() => null);
            return { status: res.status, data: json?.data, message: json?.message };
        };
        const image = (type, color) => sharp({ create: { width: 40, height: 90, channels: 3, background: color } })[type]().toBuffer();
        const webp = await image('webp', '#0b5d4b'), png = await image('png', '#aa0000');
        const send = (id, version, { data = webp, type = 'image/webp', name = 'x.webp', token = boss } = {}) => {
            const form = new FormData();
            form.append('version', String(version));
            if (data) form.append('file', new Blob([data], { type }), name);
            return call(token, 'POST', `/app-studio-themes/${id}/picture`, form);
        };

        const cat = await m.EventCategory.findOne({ where: { is_active: 1 } });
        const look = await m.AppStudioTheme.scope('withSchema').findOne({ where: { name: 'Emerald Garden' }, raw: true });
        const { headingFontId, bodyFontId, iconSetId, paletteId } = (typeof look.draft_schema === 'string' ? JSON.parse(look.draft_schema) : look.draft_schema).theme;
        const schema = { theme: { headingFontId, bodyFontId, iconSetId, paletteId }, screens: [{ id: 'home', name: 'Home', widgets: [{ id: 'hi', type: 'text', properties: { text: 'Welcome' } }] }] };
        const made = await call(boss, 'POST', '/home-screen-templates', { name: Q, event_category_id: cat.id, app_studio_only: 1, schema });
        const theme = made.data.homeScreenTemplate, design = theme.app_studio_theme_id;
        const now = () => m.HomeScreenTemplate.findByPk(theme.id, { raw: true });

        let r = await send(design, 0); ok('not published yet: refused', r.status === 409, r);
        r = await call(boss, 'POST', `/app-studio-themes/${design}/publish`); ok('publishing works without a picture', r.status === 200 && r.data.design.version === 1 && !(await now()).image_url, r);
        r = await send(design, 1);
        const first = await now();
        ok('saved on the home theme, with name and size', r.status === 200 && first.image_url === r.data.image_url && first.image_name === `app-studio-design-${design}-v1.webp` && first.image_size > 0 && fs.existsSync(fileOf(first.image_url)), [r, first]);
        r = await send(design, 2); ok('another version than the live one: refused', r.status === 409 && (await now()).image_url === first.image_url, r);
        await call(boss, 'PUT', `/home-screen-templates/${theme.id}`, { show_to_organizer: 1 });
        ok('the client portal gets the picture', (await themes.listForClient({ eventCategoryId: cat.id })).templates.find((t) => t.id === theme.id)?.image_url === first.image_url);

        await call(boss, 'POST', `/app-studio-themes/${design}/publish`);
        r = await send(design, 1); ok('a slow picture of the older version is refused', r.status === 409 && (await now()).image_url === first.image_url, r);
        r = await send(design, 2, { data: png, type: 'image/png', name: 'x.png' });
        const second = await now();
        ok('published again: new picture, the old file is gone', r.status === 200 && second.image_url !== first.image_url && second.image_name.endsWith('-v2.png') && fs.existsSync(fileOf(second.image_url)) && !fs.existsSync(fileOf(first.image_url)), [r, second]);

        for (const [label, over] of [['no file', { data: null }], ['not a picture', { data: Buffer.from('hello'), type: 'text/plain', name: 'x.txt' }], ['a text file named webp', { data: Buffer.from('hello there, not an image') }], ['larger than 3 MB', { data: Buffer.concat([webp, Buffer.alloc(3 * 1024 * 1024)]) }]]) {
            r = await send(design, 2, over); ok(`${label}: 400, old picture kept`, r.status === 400 && (await now()).image_url === second.image_url, r);
        }
        const upload = media.upload;
        media.upload = async () => { throw new Error('storage is down'); };
        r = await send(design, 2); media.upload = upload;
        ok('storage down: an error, old picture kept', r.status >= 500 && (await now()).image_url === second.image_url && fs.existsSync(fileOf(second.image_url)), r);

        const byHand = `/uploads/home-screen-themes/qa-by-hand-${tail}.webp`;
        fs.writeFileSync(fileOf(byHand), webp);
        await m.HomeScreenTemplate.update({ image_url: byHand, image_name: 'my picture.webp' }, { where: { id: theme.id } });
        r = await send(design, 2); ok('a picture uploaded by hand is replaced, its file kept', r.status === 200 && (await now()).image_url !== byHand && fs.existsSync(fileOf(byHand)), r);

        const lone = await m.AppStudioTheme.create({ name: `${Q} lone`, company_id: 1, version: 1 });
        r = await send(lone.id, 1); ok('a design without a home theme: 400', r.status === 400, r);
        await m.AppStudioTheme.update({ company_id: 990077 }, { where: { id: lone.id } });
        r = await send(lone.id, 1); ok("another company's design: 404", r.status === 404, r);
        r = await send(99999999, 1); ok('unknown design: 404', r.status === 404, r);

        role = await m.Role.create({ name: `QA pic ${tail}`, slug: `qa_pic_${tail}`, level: 1, is_active: 1, company_id: 1 });
        const view = await m.Permission.findOne({ where: { slug: 'home_screen_templates.view' } });
        await m.RolePermission.create({ role_id: role.id, permission_id: view.id, company_id: 1 });
        user = await m.User.create({ full_name: 'QA pic', email: `qa.pic.${tail}@eventinvite-test.com`, password: `Qa!${tail}aA9`, role_id: role.id, company_id: 1, is_active: 1, login_access: 1 });
        r = await send(design, 2, { token: generateAccessToken(user) }); ok('view permission only: 403', r.status === 403, r);
        r = await send(design, 2, { token: null }); ok('not signed in: 401', r.status === 401, r);
    } catch (e) {
        ok('no error', false, e.stack);
    } finally {
        const like = { name: { [Op.like]: `${Q}%` } };
        await m.HomeScreenTemplate.destroy({ where: like, force: true });
        await m.AppStudioTheme.destroy({ where: like, force: true });
        if (user) await m.User.destroy({ where: { id: user.id }, force: true });
        if (role) { await m.RolePermission.destroy({ where: { role_id: role.id }, force: true }); await m.Role.destroy({ where: { id: role.id }, force: true }); }
        for (const f of fs.readdirSync(DIR)) if (!filesBefore.has(f) && (/^app-studio-design-/.test(f) || f.includes(`qa-by-hand-${tail}`))) fs.unlinkSync(path.join(DIR, f));
        ok('Emerald Garden theme unchanged', await emerald() === emeraldBefore);
        console.log(`\n${passed} passed, ${failed} failed`);
        process.exit();
    }
})();
