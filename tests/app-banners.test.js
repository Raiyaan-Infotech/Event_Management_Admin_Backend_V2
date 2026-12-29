/**
 * Ad Management (2026-12-28): the admin CRUD, its rules, order, permissions and company borders,
 * and what the mobile app gets. Local database, no server needed. Works in company numbers
 * nobody uses (one short-lived ad in company 1, for the app's own address) and deletes its rows.
 *
 *   node tests/app-banners.test.js
 */
require('dotenv').config();
process.env.NODE_ENV = 'test';
const http = require('http');
const app = require('../src/app');
const m = require('../src/models');
const service = require('../src/services/appBanner.service');
const { ensureAppBanners } = require('../src/database/ensureAppBanners');
const { generateAccessToken, generateWebsiteClientAccessToken } = require('../src/utils/jwt');

const A = 990021, B = 990022;
const PIC = 'https://cdn.example.com/a.jpg';
let passed = 0, failed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else { failed += 1; process.exitCode = 1; }
    console.info(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 500)}`);
};
const sql = async (q, r) => (await m.sequelize.query(q, { replacements: r }))[0];
const cleanup = () => sql("DELETE FROM app_banners WHERE company_id IN (?, ?) OR title = 'QA app banner test'", [A, B]);

(async () => {
    if (!/localhost|127\.0\.0\.1/.test(process.env.DB_HOST)) throw new Error('Local database only.');
    m.sequelize.options.logging = false;
    await ensureAppBanners();
    ok('second start changes nothing', (await ensureAppBanners()) === false);
    // A database from 2026-12-28, as on live: the table without the column. Both PM2 copies start at once.
    const kept = await sql('SELECT id, title, updated_at FROM app_banners ORDER BY id');
    const chosen = await sql('SELECT id, transition, updated_at FROM app_banners');
    await sql('ALTER TABLE app_banners DROP COLUMN transition');
    const starts = await Promise.all([ensureAppBanners(), ensureAppBanners()]);
    ok('an existing table gets the transition column once, also with two starts together', starts.includes(true) && (await sql("SELECT COLUMN_DEFAULT d FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'app_banners' AND COLUMN_NAME = 'transition'"))[0]?.d === 'slide', starts);
    ok('its ads are untouched and slide', JSON.stringify(await sql('SELECT id, title, updated_at FROM app_banners ORDER BY id')) === JSON.stringify(kept) && (await sql("SELECT COUNT(*) n FROM app_banners WHERE transition <> 'slide'"))[0].n === 0);
    for (const c of chosen) await sql('UPDATE app_banners SET transition = ?, updated_at = ? WHERE id = ?', [c.transition, c.updated_at, c.id]);
    ok('the four permissions exist once', (await sql("SELECT slug FROM permissions WHERE slug LIKE 'app\\_banners.%'")).length === 4);
    await cleanup();
    const server = http.createServer(app);
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    const boss = await m.User.findOne({ include: [{ model: m.Role, as: 'role', where: { slug: 'super_admin' } }] });
    const plain = await m.User.findOne({ include: [{ model: m.Role, as: 'role', where: { slug: 'admin' } }] });
    const call = async (method, path, body, { company = A, user = boss, headers } = {}) => {
        const r = await fetch(base + path, {
            method, body: body && JSON.stringify(body),
            headers: { 'content-type': 'application/json', 'x-company-id': String(company), ...(user ? { cookie: `access_token=${generateAccessToken(user)}` } : {}), ...headers },
        });
        const j = await r.json();
        return { status: r.status, data: j.data, message: j.message };
    };
    try {
        const btn = (x) => ({ enabled: true, label: 'Open', style: 'Primary', link_type: 'page', link: 'my_events', ...x });
        const good = { type: 'text', title: '  Plan with us ', description: 'Hello', image_url: PIC, button_1_json: btn(), button_2_json: btn({ style: 'Outline', link_type: 'url', link: 'https://eventinvit.in/pricing' }), button_layout: 'space-between', content_alignment: 'center', title_color: '#ffee00', overlay_opacity: 0, overlay_enabled: false };
        let r = await call('POST', '/app-banners', good);
        const one = r.data?.appBanner;
        ok('text ad saves', r.status === 201 && one.title === 'Plan with us' && one.title_color === '#FFEE00' && one.overlay_opacity === 0 && one.overlay_enabled === 0 && one.company_id === A && one.sort_order === 1, r);
        r = await call('POST', '/app-banners', { type: 'image', image_url: PIC, title: 'dropped', button_1_json: btn() });
        const two = r.data?.appBanner;
        ok('image ad saves without words or buttons, and goes last', r.status === 201 && !two.title && !two.button_1_json && two.sort_order === 2, r);
        r = await call('POST', '/app-banners', { type: 'text', title: 'Only a title', company_id: B, id: 1 });
        const three = r.data?.appBanner;
        ok('text ad needs only a title; company and id cannot be set', r.status === 201 && three.company_id === A && three.button_1_json.enabled === false && three.overlay_opacity === 60, r);

        // ---- "Open enquiry form"
        r = await call('POST', '/app-banners', { type: 'text', title: 'Ask', button_1_json: btn({ link_type: 'enquiry', link: 'https://x.com' }) });
        ok('a button can open the enquiry form; it keeps no link', r.status === 201 && r.data.appBanner.button_1_json.link_type === 'enquiry' && r.data.appBanner.button_1_json.link === '', r);
        await service.remove(r.data.appBanner.id, null, A);
        r = await call('POST', '/app-banners', { type: 'image', image_url: PIC, button_1_json: { enabled: true, link_type: 'enquiry' }, button_2_json: btn() });
        ok('an image ad can open it when tapped', r.status === 201 && r.data.appBanner.button_1_json?.link_type === 'enquiry' && !r.data.appBanner.button_2_json, r);
        const tapped = r.data.appBanner.id;
        r = await call('PUT', `/app-banners/${tapped}`, { button_1_json: null }); ok('and stop doing so', r.status === 200 && r.data.appBanner.button_1_json === null, r);
        await service.remove(tapped, null, A);

        for (const [label, body] of [
            ['no type', { title: 'x' }], ['unknown type', { type: 'video', title: 'x' }], ['image ad without a picture', { type: 'image' }],
            ['text ad without a title', { ...good, title: ' ' }], ['title too long', { ...good, title: 'a'.repeat(51) }], ['description too long', { ...good, description: 'a'.repeat(151) }],
            ['description on four lines', { ...good, description: 'a\nb\nc\nd' }], ['unknown transition', { ...good, transition: 'spin' }],
            ['script as picture', { ...good, image_url: 'javascript:alert(1)' }], ['pasted picture data', { ...good, image_url: 'data:image/png;base64,AAAA' }],
            ['http link', { ...good, button_1_json: btn({ link_type: 'url', link: 'http://x.com' }) }], ['script link', { ...good, button_1_json: btn({ link_type: 'url', link: 'javascript:alert(1)' }) }],
            ['unknown app page', { ...good, button_1_json: btn({ link: 'constructor' }) }], ['button without words', { ...good, button_1_json: btn({ label: '' }) }],
            ['unknown button style', { ...good, button_1_json: btn({ style: 'Neon' }) }], ['unknown position', { ...good, content_alignment: 'top' }], ['unknown layout', { ...good, button_layout: 'x' }],
            ['bad colour', { ...good, title_color: 'red' }], ['opacity over 100', { ...good, overlay_opacity: 101 }], ['bad order', { ...good, sort_order: -1 }],
        ]) { r = await call('POST', '/app-banners', body); ok(`refused: ${label}`, r.status === 400, r); }

        r = await call('PUT', `/app-banners/${one.id}`, { title: 'New title' });
        ok('a partial edit keeps the rest', r.status === 200 && r.data.appBanner.title === 'New title' && r.data.appBanner.button_2_json.link === 'https://eventinvit.in/pricing' && r.data.appBanner.content_alignment === 'center', r);

        // ---- limits and transition
        r = await call('POST', '/app-banners', { ...good, title: 'a'.repeat(50), description: `${'b'.repeat(74)}\r\n${'c'.repeat(73)}\n${'d'}`, transition: 'fade' });
        ok('50 and 150 characters on three lines fit; the transition is kept', r.status === 201 && r.data.appBanner.title.length === 50 && r.data.appBanner.description.length === 150 && r.data.appBanner.transition === 'fade', r);
        const full = r.data.appBanner;
        r = await call('PUT', `/app-banners/${full.id}`, { type: 'image', transition: 'zoom' }); ok('an image ad has a transition too', r.status === 200 && r.data.appBanner.transition === 'zoom', r);
        ok('the app gets the transition', (await service.forApp(A)).find((x) => x.id === full.id)?.transition === 'zoom');
        ok('an ad without a choice slides', one.transition === 'slide' && two.transition === 'slide');
        await service.remove(full.id, null, A);
        const old = await m.AppBanner.create({ company_id: A, type: 'text', title: 'o'.repeat(70), description: 'p'.repeat(300), sort_order: 50 });
        r = await call('PATCH', `/app-banners/${old.id}/status`, { is_active: false }); ok('an ad longer than the new limits can be switched off', r.status === 200, r);
        r = await call('PATCH', '/app-banners/reorder', { items: [{ id: old.id, sort_order: 60 }] }); ok('and moved', r.status === 200, r);
        r = await call('PUT', `/app-banners/${old.id}`, { title: old.title, description: old.description, transition: 'none' });
        ok('and edited; its words are not cut', r.status === 200 && r.data.appBanner.title.length === 70 && r.data.appBanner.description.length === 300 && r.data.appBanner.transition === 'none', r);
        r = await call('PUT', `/app-banners/${old.id}`, { title: 'n'.repeat(60) }); ok('but new words keep the limit', r.status === 400, r);
        await service.remove(old.id, null, A);

        r = await call('PUT', `/app-banners/${three.id}`, { type: 'image' }); ok('text → image needs a picture', r.status === 400, r);
        r = await call('PUT', `/app-banners/${three.id}`, { type: 'image', image_url: PIC }); ok('text → image drops the words', r.status === 200 && r.data.appBanner.title === null, r);
        const ids = async () => (await call('GET', '/app-banners?limit=100')).data.map((x) => x.id);
        ok('list is in sort order', JSON.stringify(await ids()) === JSON.stringify([one.id, two.id, three.id]));
        r = await call('PATCH', '/app-banners/reorder', { items: [three, one, two].map((x, i) => ({ id: x.id, sort_order: i + 1 })) });
        ok('reorder', r.status === 200 && JSON.stringify(await ids()) === JSON.stringify([three.id, one.id, two.id]), r);

        r = await call('PATCH', `/app-banners/${one.id}/status`, { is_active: false }); ok('switched off', r.status === 200, r);
        const pending = await service.create({ type: 'text', title: 'Waiting', is_active: 2 }, null, A);
        let shown = await service.forApp(A);
        ok('the app gets active ads only, in order', JSON.stringify(shown.map((x) => x.id)) === JSON.stringify([three.id, two.id]), shown);
        ok('the app gets nothing about who made it', !('created_by' in shown[0].toJSON()) && !('company_id' in shown[0].toJSON()));
        await service.update(pending.id, { is_active: 1 }, null, A);
        ok('an approved ad appears', (await service.forApp(A)).some((x) => x.id === pending.id));

        for (const [me, p, b] of [['GET', ''], ['PUT', '', { title: 'x' }], ['PATCH', '/status', { is_active: false }], ['DELETE', '']]) {
            r = await call(me, `/app-banners/${two.id}${p}`, b, { company: B }); ok(`another company: ${me}${p} -> 404`, r.status === 404, r);
        }
        await call('PATCH', '/app-banners/reorder', { items: [{ id: two.id, sort_order: 0 }] }, { company: B });
        ok("another company cannot move it", (await ids())[0] === three.id);
        r = await call('GET', '/app-banners', null, { user: null }); ok('not signed in -> 401', r.status === 401, r);
        const has = (await sql("SELECT COUNT(*) n FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ? AND p.slug LIKE 'app\\_banners.%'", [plain.role_id]))[0].n;
        r = await call('GET', '/app-banners', null, { user: plain, company: 1 }); ok('a role without the permission -> 403', has ? r.status === 200 : r.status === 403, r);

        r = await call('DELETE', `/app-banners/${two.id}`); ok('delete', r.status === 200 && !(await ids()).includes(two.id), r);

        // ---- the app's own address
        await service.create({ type: 'text', title: 'QA app banner test' }, null, null);
        const client = await m.WebsiteClient.findOne({ where: { is_active: 1 } });
        r = await call('GET', '/client/app-banners', null, { user: null }); ok('app: not signed in -> 401', r.status === 401, r);
        r = await call('GET', '/client/app-banners', null, { user: null, headers: { authorization: `Bearer ${generateWebsiteClientAccessToken(client)}` } });
        ok('app: a signed-in guest gets the ads (a developer’s ad belongs to company 1)', r.status === 200 && r.data.banners.some((x) => x.title === 'QA app banner test') && !r.data.banners.some((x) => x.id === three.id), r);
    } finally {
        await cleanup();
        server.close();
    }
    console.info(`\n${passed} passed, ${failed} failed`);
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => m.sequelize.close().then(() => process.exit()));
