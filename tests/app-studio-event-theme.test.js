/**
 * The App Studio theme of an event, as the mobile app reads it (2026-12-22):
 * GET /client/events/:id/app-theme and `app_studio_theme` on GET /client/events/:id.
 * Local database, no server needed; every row it makes is deleted again.
 *
 *   node tests/app-studio-event-theme.test.js
 */
require('dotenv').config();
const http = require('http');
const app = require('../src/app');
const m = require('../src/models');
const { generateWebsiteClientAccessToken } = require('../src/utils/jwt');

const ok = (label, cond, extra = '') => {
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : extra}`);
    if (!cond) process.exitCode = 1;
};

(async () => {
    const server = http.createServer(app).listen(0);
    const root = `http://127.0.0.1:${server.address().port}/api/v1/client/events`;
    const made = [];
    const make = async (Model, values) => {
        const row = await Model.create(values, { hooks: false });
        made.unshift(row);
        return row;
    };
    const tail = String(Date.now()).slice(-6);
    try {
        const person = (n) => make(m.WebsiteClient, {
            name: `Theme test ${n}`, mobile: `7${n}00${tail}`, email: `theme.${n}.${tail}@eventinvite-test.com`,
            password: 'x', is_active: 1, company_id: 1, vendor_id: 1,
        });
        const [owner, guest, blocked, stranger] = [await person(1), await person(2), await person(3), await person(4)];
        const live = { schemaVersion: 1, screens: [{ id: 'home', name: 'LIVE' }] };
        const draft = { schemaVersion: 1, screens: [{ id: 'home', name: 'DRAFT' }] };
        const theme = await make(m.AppStudioTheme, { name: `T ${tail}`, draft_schema: draft, published_schema: live, version: 3, company_id: 1 });
        const unpublished = await make(m.AppStudioTheme, { name: `U ${tail}`, draft_schema: draft, version: 0, company_id: 1 });
        const event = await make(m.Event, { name: 'Theme test', website_client_id: owner.id, company_id: 1, app_studio_theme_id: theme.id });
        const join = (c, extra = {}) => make(m.EventParticipant, {
            event_id: event.id, website_client_id: owner.id, company_id: 1, name: c.name, mobile: c.mobile, participant_client_id: c.id, ...extra,
        });
        await join(guest);
        await join(blocked, { is_blocked: true });

        const get = async (who, path, headers = {}) => {
            const auth = who ? { Authorization: `Bearer ${generateWebsiteClientAccessToken(who)}` } : {};
            // max-age=0: fetch adds "no-cache" next to If-None-Match by itself, which asks for a full answer.
            const res = await fetch(`${root}${path}`, { headers: { ...auth, 'X-Client': 'flutter', 'Cache-Control': 'max-age=0', ...headers } });
            const text = await res.text();
            return { status: res.status, etag: res.headers.get('etag'), text, data: text ? JSON.parse(text).data : null };
        };
        const path = `/${event.id}/app-theme`;

        const a = await get(guest, path);
        ok('guest gets the published design', a.status === 200 && a.data.theme.schema.screens[0].name === 'LIVE' && a.data.theme.version === 3, a.text);
        ok('never the draft', !a.text.includes('DRAFT'));
        ok('owner gets it too', (await get(owner, path)).data?.theme?.id === theme.id);
        ok('no sign-in = 401', (await get(null, path)).status === 401);
        ok('a stranger = 404', (await get(stranger, path)).status === 404);
        ok('a blocked guest = 404', (await get(blocked, path)).status === 404);
        ok('an event that does not exist = 404', (await get(guest, '/99999999/app-theme')).status === 404);

        const same = await get(guest, path, { 'If-None-Match': a.etag });
        ok('same version = 304 with no body', same.status === 304 && same.text === '', `${same.status}`);
        ok('a stranger with the ETag = 404, not 304', (await get(stranger, path, { 'If-None-Match': a.etag })).status === 404);
        await theme.update({ version: 4 });
        const next = await get(guest, path, { 'If-None-Match': a.etag });
        ok('published again = 200 with the new version', next.status === 200 && next.data.theme.version === 4 && next.etag !== a.etag);

        const full = await get(guest, `/${event.id}`);
        ok('event carries { id, version }', JSON.stringify(full.data.event.app_studio_theme) === JSON.stringify({ id: theme.id, version: 4 }), full.text.slice(0, 300));
        ok('the raw id is not sent', !('app_studio_theme_id' in full.data.event));

        const none = async (label) => {
            const t = await get(guest, path);
            const e = await get(guest, `/${event.id}`);
            ok(label, t.status === 200 && t.data.theme === null && e.data.event.app_studio_theme === null, t.text);
        };
        await event.update({ app_studio_theme_id: unpublished.id });
        await none('a theme that was never published = none');
        await event.update({ app_studio_theme_id: null });
        await none('an event with no theme = none');
        await event.update({ app_studio_theme_id: theme.id });
        await theme.destroy();
        await none('a deleted theme = none');
    } finally {
        for (const row of made) await row.destroy({ force: true, hooks: false }); // eslint-disable-line no-await-in-loop
        server.close();
        await m.sequelize.close();
    }
})().then(() => process.exit()).catch((e) => { console.error(e); process.exit(1); });
