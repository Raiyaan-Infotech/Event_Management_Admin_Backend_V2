/**
 * Organizer Support (2026-12-30): the organizer's chat, the admin side, and account deletion.
 * Local database, no server needed. Makes its own accounts and deletes them. Nothing is sent.
 *
 *   node tests/organizer-support.test.js
 */
const { blocked, proveOff } = require('./helpers/offline');
process.env.NODE_ENV = 'test';
const http = require('http');
const sharp = require('sharp');
const media = require('../src/services/media.service');
// Pictures stay in this test: the local media settings may point at the real storage.
const stored = [], removed = [];
media.upload = async (file, options) => {
    const url = `https://qa.invalid/${options.folder}/${stored.length}.jpg`;
    stored.push({ url, folder: options.folder });
    await new Promise((r) => { setTimeout(r, 30); });
    return { url, size: file.size };
};
media.deleteByUrl = async (url) => { removed.push(url); return true; };
const app = require('../src/app');
const m = require('../src/models');
const service = require('../src/services/organizerSupport.service');
const { ensureOrganizerSupport } = require('../src/database/ensureOrganizerSupport');
const { erase } = require('../src/services/accountErasure.service');
const { generateAccessToken, generateWebsiteClientAccessToken } = require('../src/utils/jwt');

const TAG = 'QA support test';
let passed = 0, failed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else { failed += 1; process.exitCode = 1; }
    console.info(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 600)}`);
};
const sql = async (q, r) => (await m.sequelize.query(q, { replacements: r }))[0];
const cleanup = async () => {
    const ids = (await sql('SELECT id FROM website_clients WHERE provider_id LIKE ? OR name LIKE ?', [`${TAG}%`, `${TAG}%`])).map((x) => x.id);
    for (const id of ids) {
        await sql('DELETE FROM rate_limit_hits WHERE rl_key = ?', [`support-chat:${id}`]).catch(() => {});
        await sql('DELETE FROM website_clients WHERE id = ?', [id]);
    }
};

(async () => {
    proveOff();
    m.sequelize.options.logging = false;
    await ensureOrganizerSupport();
    ok('second start changes nothing', (await ensureOrganizerSupport()) === false);
    if (!(await sql('SELECT COUNT(*) n FROM organizer_support_chats'))[0].n) {
        await sql('DROP TABLE organizer_support_requests');
        await sql('DROP TABLE organizer_support_presence');
        await sql('DROP TABLE organizer_support_messages');
        await sql('DROP TABLE organizer_support_chats');
        const both = await Promise.allSettled([ensureOrganizerSupport(), ensureOrganizerSupport()]);
        ok('two copies starting at once both succeed', both.every((x) => x.status === 'fulfilled'), both.map((x) => x.reason?.message));
        // The live database has the first two tables only.
        await sql('DROP TABLE organizer_support_requests');
        await sql('DROP TABLE organizer_support_presence');
        await sql('ALTER TABLE organizer_support_chats DROP COLUMN status');
        const update = await Promise.allSettled([ensureOrganizerSupport(), ensureOrganizerSupport()]);
        ok('the update on the tables of 30 Dec, two copies at once', update.every((x) => x.status === 'fulfilled') && (await sql("SHOW COLUMNS FROM organizer_support_chats LIKE 'status'")).length === 1, update.map((x) => x.reason?.message));
        await sql('DROP TABLE organizer_support_presence');
        ok('an update that stopped halfway is finished at the next start', (await ensureOrganizerSupport()) === true && (await ensureOrganizerSupport()) === false);
    }
    ok('the two permissions exist once', (await sql("SELECT slug FROM permissions WHERE slug IN ('organizer_support.view', 'organizer_support.edit')")).length === 2);
    await cleanup();

    const server = http.createServer(app);
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    const boss = await m.User.findOne({ include: [{ model: m.Role, as: 'role', where: { slug: 'super_admin' } }] });
    const plain = await m.User.findOne({ include: [{ model: m.Role, as: 'role', where: { slug: 'admin' } }] });
    const go = async (method, path, body, headers) => {
        const form = body instanceof FormData;
        const r = await fetch(base + path, { method, body: form ? body : body && JSON.stringify(body), headers: { ...(form ? {} : { 'content-type': 'application/json' }), ...headers } });
        const j = await r.json().catch(() => null);
        return { status: r.status, data: j?.data, message: j?.message };
    };
    const staff = (method, path, body, { company = 1, user = boss } = {}) => go(method, `/organizer-support${path}`, body, { 'x-company-id': String(company), ...(user ? { cookie: `access_token=${generateAccessToken(user)}` } : {}) });
    const as = (c) => ({ authorization: `Bearer ${generateWebsiteClientAccessToken(c)}` });
    let n = 0;
    const key = () => `qa-key-${String(n += 1).padStart(4, '0')}`;
    const mine = (c, method, path = '', body = undefined) => go(method, `/client/support-chat${path}`, body, as(c));
    const say = (c, body, k = key()) => mine(c, 'POST', '/messages', { body, client_key: k });
    const reply = (c, body, k = key(), o = {}) => staff('POST', `/${c.id}/messages`, { body, client_key: k }, o);
    const chatRow = async (c) => (await sql('SELECT * FROM organizer_support_chats WHERE website_client_id = ?', [c.id]))[0];
    const count = async (c) => (await sql('SELECT COUNT(*) n FROM organizer_support_messages x JOIN organizer_support_chats s ON s.id = x.chat_id WHERE s.website_client_id = ?', [c.id]))[0].n;
    const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#0a8' } }).png().toBuffer();
    const form = (extra, bytes = png, type = 'image/png') => {
        const f = new FormData();
        for (const [k, v] of Object.entries(extra)) f.append(k, v);
        f.append('photo', new Blob([bytes], { type }), 'a.png');
        return f;
    };
    const q = encodeURIComponent(TAG);

    try {
        const person = (i, extra) => m.WebsiteClient.create({ name: `${TAG} P${i}`, vendor_id: 1, company_id: 1, dial_code: '+91', mobile: `900000${7300 + i}`, is_active: 1, is_client: 1, provider_id: `${TAG} ${i}`, ...extra });
        const anna = await person(1), ben = await person(2, { email: 'qa.support.ben@example.invalid' }), guest = await person(3, { is_client: 0 });
        const elsewhere = await person(4, { company_id: null });

        // ---- who may use it
        let r = await go('GET', '/client/support-chat'); ok('organizer side, not signed in -> 401', r.status === 401, r);
        r = await staff('GET', '', undefined, { user: null }); ok('admin side, not signed in -> 401', r.status === 401, r);
        r = await go('GET', '/organizer-support', undefined, as(anna)); ok('an organizer cannot open the admin side', r.status === 401 || r.status === 403, r);
        r = await go('GET', '/client/support-chat', undefined, { cookie: `access_token=${generateAccessToken(boss)}` }); ok('a staff login is no organizer', r.status === 401, r);
        const role = plain?.role;
        const had = role && (await sql("SELECT p.id FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ? AND p.module = 'organizer_support'", [role.id])).length;
        if (role && !had) {
            for (const [method, path] of [['GET', ''], ['GET', '/unread'], ['GET', `/${anna.id}/messages`], ['POST', `/${anna.id}/messages`]]) {
                r = await staff(method, path, method === 'POST' ? { body: 'x', client_key: key() } : undefined, { user: plain });
                ok(`a role without the permission: ${method} ${path || '/'} -> 403`, r.status === 403, r);
            }
            const [view] = await sql("SELECT id FROM permissions WHERE slug = 'organizer_support.view'");
            await sql('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [role.id, view.id]);
            try {
                r = await staff('GET', '', undefined, { user: plain }); ok('view permission: the list opens', r.status === 200, r);
                r = await reply(anna, 'no', key(), { user: plain }); ok('view permission alone cannot reply', r.status === 403 && await count(anna) === 0, r);
            } finally { await sql('DELETE FROM role_permissions WHERE role_id = ? AND permission_id = ?', [role.id, view.id]); }
        } else ok('SKIPPED: no admin role without the permission in this database', false);
        r = await mine(guest, 'GET'); ok('a participant account -> 403', r.status === 403, r);
        r = await say(guest, 'hello'); ok('a participant account cannot write', r.status === 403 && !await chatRow(guest), r);
        r = await mine(guest, 'GET', '/unread'); ok('a participant account: no button', r.status === 200 && r.data.available === false, r);
        const contact = { is_contact_person: true, id: anna.id, is_client: true };
        ok('a contact person without an account: no button, no chat', (await service.organizerUnread(contact)).available === false
            && await service.organizerMessages(contact, {}).then(() => false, (e) => e.statusCode === 403));
        r = await staff('GET', `/${guest.id}/messages`); ok('staff cannot open a participant account', r.status === 404, r);
        r = await staff('GET', `/${elsewhere.id}/messages`); ok("staff cannot open another company's account", r.status === 404, r);
        for (const bad of ['0', '1e3', 'abc', '99999999']) { r = await staff('GET', `/${bad}/messages`); ok(`odd organizer id ${bad} -> 404`, r.status === 404, r); }

        // ---- before the first message
        r = await mine(anna, 'GET'); ok('no conversation yet: empty, and nothing is made', r.status === 200 && r.data.messages.length === 0 && r.data.title === 'EventInvit Support Team' && !await chatRow(anna), r);
        r = await mine(anna, 'GET', '/unread'); ok('badge 0', r.data.available === true && r.data.unread === 0, r);
        r = await staff('GET', `?search=${q}`); ok('staff see organizers without messages, not participants', r.data.organizers.length === 2 && r.data.organizers.every((o) => o.unread === 0 && o.last_message_at === null), r.data);
        r = await staff('GET', `/${ben.id}/messages`); ok('staff open an empty conversation', r.status === 200 && r.data.messages.length === 0 && r.data.organizer.email === ben.email, r);

        // ---- what is checked
        for (const [label, body] of [['nothing', { client_key: key() }], ['only spaces', { body: ' \n ', client_key: key() }], ['too long', { body: 'a'.repeat(2001), client_key: key() }], ['an object as text', { body: { a: 1 }, client_key: key() }], ['no key', { body: 'x' }], ['odd key', { body: 'x', client_key: "a' OR 1=1 --" }], ['a list as key', { body: 'x', client_key: ['aaaaaaaa'] }]]) {
            r = await mine(anna, 'POST', '/messages', body); ok(`refused: ${label}`, r.status === 422, r);
        }
        ok('nothing was saved so far', !await chatRow(anna));

        // ---- the organizer writes
        r = await mine(anna, 'POST', '/messages', { body: '  Hello\nteam\u0007 😀 ', client_key: key(), staff_user_id: 1, sender_side: 'team', website_client_id: ben.id });
        ok('a message is saved, cleaned', r.status === 201 && r.data.message.body === 'Hello\nteam 😀' && r.data.message.mine && r.data.message.seen === false, r);
        let row = await chatRow(anna);
        ok('the sender comes from the session', row && !await chatRow(ben) && row.team_unread === 1 && row.organizer_unread === 0 && row.last_message === 'Hello team 😀' && row.last_message_side === 'organizer', row);
        const same = key();
        const twice = await Promise.all([1, 2, 3, 4].map(() => say(anna, 'double tap', same)));
        row = await chatRow(anna);
        ok('four sends with one key make one message', twice.every((x) => x.status === 201 && x.data.message.id === twice[0].data.message.id) && await count(anna) === 2 && row.team_unread === 2, [twice.map((x) => [x.status, x.data?.message?.id, x.message]), row]);
        const first = await person(6);
        const starts = await Promise.all([1, 2, 3].map((i) => say(first, `start ${i}`)));
        row = await chatRow(first);
        ok('three first messages at once: one conversation, all counted', starts.every((x) => x.status === 201) && await count(first) === 3 && row.team_unread === 3, [starts.map((x) => x.message), row]);
        r = await say(ben, 'from ben', same); ok("another organizer's key does not clash", r.status === 201 && r.data.message.id !== twice[0].data.message.id, r);

        // ---- staff read and answer
        const waiting = (await staff('GET', '/unread')).data.unread;
        r = await staff('GET', `?search=${q}&unread=true`);
        ok('Unread: the three who wait, with their counts', r.data.organizers.length === 3 && r.data.organizers.find((o) => o.client_id === anna.id)?.unread === 2 && r.data.unread_total === waiting && waiting >= 3, r.data);
        r = await staff('GET', `/${anna.id}/messages`); row = await chatRow(anna);
        ok('opening shows both and clears unread', r.data.messages.length === 2 && !r.data.messages[0].mine && row.team_unread === 0 && row.team_read_id === r.data.messages[1].id, [r.data, row]);
        r = await staff('GET', '/unread'); ok('the sidebar number counts organizers: down by one', r.data.unread === waiting - 1, r);
        r = await mine(anna, 'GET'); ok('the organizer sees that it was opened', r.data.messages.every((x) => x.seen), r.data);
        const rk = key();
        const answers = await Promise.all([1, 2].map(() => reply(anna, 'How can we help?', rk)));
        row = await chatRow(anna);
        ok('a double reply makes one message', answers.every((x) => x.status === 201) && await count(anna) === 3 && row.organizer_unread === 1 && row.last_message_side === 'team', [answers, row]);
        ok('staff see who answered', answers[0].data.message.staff_name === boss.full_name && (await sql('SELECT staff_user_id u FROM organizer_support_messages WHERE id = ?', [answers[0].data.message.id]))[0].u === boss.id, answers[0]);
        const bell = await sql('SELECT * FROM client_notifications WHERE website_client_id = ?', [anna.id]);
        ok('one notification, without the staff name', bell.length === 1 && bell[0].type === 'organizer_support_reply' && bell[0].category === 'message' && bell[0].title === 'New message from EventInvit Support Team' && bell[0].body === 'How can we help?' && !bell[0].is_read, bell);
        r = await mine(anna, 'GET', '/unread'); ok('badge 1', r.data.unread === 1, r);
        r = await mine(anna, 'GET');
        ok('the organizer never gets a staff name', r.data.messages.at(-1).mine === false && !JSON.stringify(r.data).includes(boss.full_name) && !/staff/.test(JSON.stringify(r.data)), r.data);
        ok('reading clears the badge and the bell', (await mine(anna, 'GET', '/unread')).data.unread === 0 && Number((await sql('SELECT is_read FROM client_notifications WHERE website_client_id = ?', [anna.id]))[0].is_read) === 1);
        r = await staff('GET', `/${anna.id}/messages`); ok('staff see that the reply was opened', r.data.messages.at(-1).seen === true, r.data);
        const quiet = await person(5);
        r = await reply(quiet, 'Welcome'); ok('staff can start a conversation', r.status === 201 && (await mine(quiet, 'GET', '/unread')).data.unread === 1, r);

        // ---- nobody reads another's chat
        r = await go('GET', `/client/support-chat?website_client_id=${anna.id}&clientId=${anna.id}&event_id=1`, undefined, as(ben));
        ok('an organizer gets only their own chat, whatever the address says', r.data.messages.length === 1 && r.data.messages[0].body === 'from ben', r.data);

        // ---- pages
        const chatId = (await chatRow(ben)).id;
        const many = [];
        for (let i = 1; i <= 36; i += 1) many.push({ chat_id: chatId, sender_side: 'organizer', client_key: key(), body: `line ${i}` });
        await m.OrganizerSupportMessage.bulkCreate(many);
        await sql('UPDATE organizer_support_chats SET team_unread = 37 WHERE id = ?', [chatId]);
        r = await staff('GET', `/${ben.id}/messages?limit=30`);
        ok('30 newest, oldest first', r.data.messages.length === 30 && r.data.has_more && r.data.messages.at(-1).body === 'line 36' && r.data.messages[0].body === 'line 7', r.data?.messages?.length);
        const oldest = r.data.messages[0].id;
        await say(ben, 'arrives later');
        r = await staff('GET', `/${ben.id}/messages?before=${oldest}`);
        ok('the rest; an older page does not mark the new message as opened', r.data.messages.length === 7 && !r.data.has_more && r.data.messages.at(-1).body === 'line 6' && (await chatRow(ben)).team_unread === 1, r.data?.messages?.length);
        r = await mine(ben, 'GET', '?limit=9999&before=x'); ok('a page is 50 at most, odd values are ignored', r.data.messages.length === 38, r.data?.messages?.length);

        // ---- the list
        const p1 = (await staff('GET', `?search=${q}&limit=3`)).data, p2 = (await staff('GET', `?search=${q}&limit=3&page=2`)).data;
        ok('list pages', p1.organizers.length === 3 && p2.organizers.length === 1 && p1.pagination.totalItems === 4 && p1.pagination.totalPages === 2, [p1.pagination, p2.pagination]);
        await person(7);
        r = await staff('GET', `?search=${q}&limit=50`);
        const times = r.data.organizers.map((o) => (o.last_message_at ? Date.parse(o.last_message_at) : 0));
        ok('newest message first, without messages last', times.length === 5 && times[4] === 0 && times[3] > 0 && times.every((t, i) => !i || times[i - 1] >= t), times);
        for (const [label, s] of [['email', 'qa.support.ben'], ['mobile with code and spaces', '+91 90000 07302'], ['part of the mobile', '00007302']]) {
            r = await staff('GET', `?search=${encodeURIComponent(s)}`); ok(`search by ${label}`, r.data.organizers.length === 1 && r.data.organizers[0].client_id === ben.id, r.data?.organizers);
        }
        r = await staff('GET', '?search=%25'); ok('% is searched as a sign', r.data.organizers.length === 0, r.data?.organizers?.length);
        r = await staff('GET', '', undefined, { company: 990033 }); ok('another company sees nobody', r.status !== 200 || r.data.organizers.length === 0, r);

        // ---- photos
        r = await mine(anna, 'POST', '/messages', form({ client_key: key() })); row = await chatRow(anna);
        ok('a photo alone', r.status === 201 && r.data.message.photo === stored.at(-1).url && r.data.message.body === '' && row.last_message === '📷 Photo' && stored.at(-1).folder === `organizer-support/${anna.id}`, r);
        r = await staff('POST', `/${anna.id}/messages`, form({ client_key: key(), body: 'see' })); ok('staff photo with text', r.status === 201 && (await chatRow(anna)).last_message === '📷 see', r);
        const pk = key(), before = stored.length;
        const pics = await Promise.all([1, 2].map(() => mine(anna, 'POST', '/messages', form({ client_key: pk }))));
        ok('a double photo: one message, the spare picture is removed', pics.every((x) => x.status === 201) && pics[0].data.message.id === pics[1].data.message.id && stored.length - before - removed.length === 1, [pics, stored.length - before, removed]);
        const photos = stored.length;
        r = await mine(anna, 'POST', '/messages', form({ client_key: key() }, Buffer.from('<script>alert(1)</script>'))); ok('a script named .png -> 400', r.status === 400, r);
        r = await mine(anna, 'POST', '/messages', form({ client_key: key() }, Buffer.from('%PDF-1.4'), 'application/pdf')); ok('a PDF -> 400', r.status === 400 && /JPG/.test(r.message), r);
        r = await mine(anna, 'POST', '/messages', form({ client_key: key() }, Buffer.alloc(5 * 1024 * 1024 + 1))); ok('over 5 MB -> 400 with the reason', r.status === 400 && /5MB/.test(r.message), r);
        r = await mine(anna, 'POST', '/messages', form({ client_key: 'x' })); ok('a bad key stores no picture', r.status === 422 && stored.length === photos, r);

        // ---- End chat and feedback
        const chatty = await person(8), other = await person(9);
        const endMine = (c) => mine(c, 'POST', '/end', {});
        const rate = (c, id, body) => mine(c, 'POST', `/requests/${id}/feedback`, body);
        const endings = async (c) => sql('SELECT q.* FROM organizer_support_requests q JOIN organizer_support_chats s ON s.id = q.chat_id WHERE s.website_client_id = ? ORDER BY q.id', [c.id]);
        r = await endMine(chatty); ok('End chat without messages -> 400, nothing is made', r.status === 400 && !await chatRow(chatty), r);
        r = await staff('POST', `/${chatty.id}/end`); ok('the same for staff', r.status === 400, r);
        r = await go('POST', '/client/support-chat/end', {}); ok('End chat, not signed in -> 401', r.status === 401, r);
        r = await endMine(guest); ok('a participant account cannot end a chat', r.status === 403, r);
        await say(chatty, 'please help'); await reply(chatty, 'done'); await say(other, 'mine stays open');
        r = await mine(chatty, 'GET'); ok('open before', r.data.request.status === 'open' && r.data.request.ended === null, r.data?.request);
        r = await go('POST', `/client/support-chat/end?website_client_id=${chatty.id}`, { website_client_id: chatty.id, clientId: chatty.id }, as(other));
        ok('an organizer ends only their own chat', r.status === 200 && (await chatRow(chatty)).status === 'open' && (await chatRow(other)).status === 'resolved', r);
        const ends = await Promise.all([1, 2, 3].map(() => endMine(chatty)));
        let ended = await endings(chatty);
        ok('End chat three times at once: one request, resolved', ends.every((x) => x.status === 200 && x.data.request.status === 'resolved' && x.data.request.ended.feedback === 'pending' && x.data.request.ended.by === 'organizer') && ended.length === 1 && ended[0].ended_side === 'organizer' && ended[0].staff_user_id === null, [ends, ended]);
        r = await mine(chatty, 'GET'); ok('every message stays', r.data.messages.length === 2 && r.data.request.ended.id === ended[0].id, r.data);
        r = await staff('GET', `/${chatty.id}/messages`); ok('staff see resolved, not the feedback', r.data.request.status === 'resolved' && !('feedback' in r.data.request.ended), r.data?.request);
        r = await staff('GET', `?search=${encodeURIComponent('90000 07308')}`); ok('the list says resolved', r.data.organizers[0]?.status === 'resolved', r.data?.organizers);
        const first1 = ended[0].id;
        for (const [label, body] of [['nothing', {}], ['0 stars', { rating: 0 }], ['6 stars', { rating: 6 }], ['half a star', { rating: 4.5 }], ['stars as text', { rating: '5' }], ['a long comment', { rating: 5, comment: 'a'.repeat(501) }], ['an object as comment', { rating: 5, comment: { a: 1 } }]]) {
            r = await rate(chatty, first1, body); ok(`feedback refused: ${label}`, r.status === 422, r);
        }
        r = await rate(other, first1, { rating: 1 }); ok("nobody rates another's request", r.status === 404 && (await endings(chatty))[0].feedback_status === 'pending', r);
        for (const bad of ['0', 'abc', '99999999']) { r = await rate(chatty, bad, { rating: 5 }); ok(`odd request id ${bad} -> 404`, r.status === 404, r); }
        r = await rate(chatty, first1, { rating: 4, comment: '  Quick answer 👍 ' }); ended = await endings(chatty);
        ok('stars and comment are saved', r.status === 200 && r.data.request.ended.feedback === 'given' && ended[0].rating === 4 && ended[0].comment === 'Quick answer 👍' && ended[0].feedback_at, [r, ended]);
        await rate(chatty, first1, { rating: 1 }); await rate(chatty, first1, { skip: true }); ended = await endings(chatty);
        ok('the first answer stands', ended[0].rating === 4 && ended[0].feedback_status === 'given', ended);
        await say(chatty, 'one more thing'); r = await mine(chatty, 'GET');
        ok('the next message opens it again', r.data.request.status === 'open' && r.data.messages.length === 3, r.data?.request);
        const only = (await sql("SELECT id FROM permissions WHERE slug = 'organizer_support.view'"))[0];
        if (role && !had) {
            await sql('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [role.id, only.id]);
            try { r = await staff('POST', `/${chatty.id}/end`, undefined, { user: plain }); ok('view permission alone cannot end a chat', r.status === 403 && (await chatRow(chatty)).status === 'open', r); } finally { await sql('DELETE FROM role_permissions WHERE role_id = ? AND permission_id = ?', [role.id, only.id]); }
        }
        r = await staff('POST', `/${guest.id}/end`); ok('staff cannot end the chat of a participant account', r.status === 404, r);
        r = await staff('POST', `/${chatty.id}/end`); ended = await endings(chatty);
        ok('staff end the second request; who did it is kept, unread stays', r.status === 200 && !('feedback' in r.data.request.ended) && ended.length === 2 && ended[1].ended_side === 'team' && ended[1].staff_user_id === boss.id && ended[1].last_message_id > ended[0].last_message_id && (await chatRow(chatty)).team_unread === 1, [r, ended]);
        r = await mine(chatty, 'GET'); ok('the organizer is asked, without a staff name', r.data.request.ended.by === 'team' && r.data.request.ended.feedback === 'pending' && !/staff/.test(JSON.stringify(r.data)), r.data?.request);
        r = await rate(chatty, ended[1].id, { skip: true }); ended = await endings(chatty);
        ok('skipped is saved', r.data.request.ended.feedback === 'skipped' && ended[1].feedback_status === 'skipped' && ended[1].rating === null, [r, ended]);
        const again = key(); await reply(chatty, 'reopened by staff', again); await endMine(chatty); await reply(chatty, 'reopened by staff', again);
        ok('staff can open it again; a late repeat of an old message does not', (await chatRow(chatty)).status === 'resolved' && (await endings(chatty)).length === 3);

        // ---- Online / Offline
        const nap = () => new Promise((done) => { setTimeout(done, 150); });
        const ago = (min) => new Date(Date.now() - min * 60000);
        const mailOnly = await person(10, { mobile: null, email: 'qa.support.mailonly@example.invalid' });
        await say(mailOnly, 'hello'); await nap();
        r = await staff('GET', `/${mailOnly.id}/messages`); ok('an organizer without a mobile number is online while using it', r.data.organizer.online === true && !!r.data.organizer.last_seen_at || (await mine(mailOnly, 'GET', '/unread'), await nap(), (await staff('GET', `/${mailOnly.id}/messages`)).data.organizer.online === true), r.data?.organizer);
        await mine(mailOnly, 'GET', '/unread'); await nap();
        ok('one presence row per person', (await sql('SELECT COUNT(*) n FROM organizer_support_presence WHERE website_client_id = ?', [mailOnly.id]))[0].n === 1);
        await m.OrganizerSupportPresence.update({ last_seen_at: ago(4) }, { where: { website_client_id: mailOnly.id } });
        r = await staff('GET', `/${mailOnly.id}/messages`); ok('4 minutes later: offline, with the time', r.data.organizer.online === false && Math.abs(Date.parse(r.data.organizer.last_seen_at) - ago(4)) < 5000, r.data?.organizer);
        r = await staff('GET', `/${chatty.id}/messages`); ok('an organizer with a mobile number: online', r.data.organizer.online === true, r.data?.organizer);
        const never = await person(11);
        r = await staff('GET', `/${never.id}/messages`); ok('never here: offline, no time', r.data.organizer.online === false && r.data.organizer.last_seen_at === null, r.data?.organizer);
        r = await mine(chatty, 'GET'); ok('the team is online after staff used the admin portal', r.data.team.online === true, r.data?.team);
        const teamWas = await m.OrganizerSupportPresence.findOne({ where: { company_id: 1 } });
        await teamWas.update({ last_seen_at: ago(4) });
        r = await mine(chatty, 'GET'); ok('4 minutes later the team is offline', r.data.team.online === false && !!r.data.team.last_seen_at, r.data?.team);

        // ---- limit
        await sql('DELETE FROM rate_limit_hits WHERE rl_key = ?', [`support-chat:${ben.id}`]);
        let last;
        for (let i = 0; i < 61; i += 1) last = await mine(ben, 'POST', '/messages', {});
        ok('after 60 tries -> 429 with a plain message', last.status === 429 && /wait/i.test(last.message), last);
        r = await mine(ben, 'GET'); ok('reading still works', r.status === 200, r.status);

        // ---- the account is deleted
        const benHas = await count(ben);
        const files = await m.sequelize.transaction(async (transaction) => erase(await m.WebsiteClient.unscoped().findByPk(anna.id, { transaction, lock: true }), transaction));
        const [left] = await sql('SELECT COUNT(*) n FROM organizer_support_messages x LEFT JOIN organizer_support_chats s ON s.id = x.chat_id WHERE s.id IS NULL');
        ok('deleting the account removes its presence', (await sql('SELECT COUNT(*) n FROM organizer_support_presence WHERE website_client_id = ?', [anna.id]))[0].n === 0);
        ok('deleting the account removes the chat, messages and pictures', !await chatRow(anna) && left.n === 0 && files.filter((f) => /organizer-support/.test(f)).length === 3, files);
        r = await staff('GET', `/${anna.id}/messages`); ok('staff no longer find it', r.status === 404, r);
        ok("others' chats stay", await count(ben) === benHas && benHas > 0);
        ok('nothing tried to leave this computer', blocked.length === 0, blocked);
    } catch (e) { failed += 1; process.exitCode = 1; console.error(e); } finally {
        await cleanup();
        ok('no test rows left', (await sql('SELECT COUNT(*) n FROM website_clients WHERE provider_id LIKE ?', [`${TAG}%`]))[0].n === 0);
        server.close();
        console.info(`\n${passed} passed, ${failed} failed`);
        await m.sequelize.close();
        setTimeout(() => process.exit(), 200);
    }
})();
