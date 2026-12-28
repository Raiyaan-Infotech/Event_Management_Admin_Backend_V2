/**
 * Lead Management (2026-12-28): the app's enquiry form and the admin side of it. The admin side
 * runs the code of Contact Messages (tests/contact-messages.test.js checks its rules one by one);
 * here: that it works on the lead tables, shows the lead's own fields, and leaves Contact alone.
 * Local database, no server needed. Makes three accounts and deletes every row it makes. No email
 * leaves the machine: Amazon SES is switched off and replies go to a catcher on this computer.
 *
 *   node tests/leads.test.js
 */
require('dotenv').config();
for (const k of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'SES_ACCESS_KEY_ID', 'SES_SECRET_ACCESS_KEY', 'AWS_REGION', 'SES_REGION']) process.env[k] = '';
process.env.NODE_ENV = 'test';
const http = require('http');
const app = require('../src/app');
const m = require('../src/models');
const ses = require('../src/services/sesMailer.service');
const { ensureLeads } = require('../src/database/ensureLeads');
const { erase } = require('../src/services/accountErasure.service');
const { generateAccessToken, generateWebsiteClientAccessToken } = require('../src/utils/jwt');
const { zonedDay, addDays } = require('../src/utils/zonedTime');
const catcher = require('./helpers/smtpCatcher');

const A = 1, B = 990032, TZ = 'Asia/Kolkata', TAG = 'QA lead test';
let passed = 0, failed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else { failed += 1; process.exitCode = 1; }
    console.info(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 600)}`);
};
const sql = async (q, r) => (await m.sequelize.query(q, { replacements: r }))[0];
const cleanup = async () => {
    const ids = (await sql('SELECT id FROM website_clients WHERE name LIKE ? OR provider_id LIKE ?', [`${TAG}%`, `${TAG}%`])).map((x) => x.id);
    await sql('DELETE FROM leads WHERE event_location LIKE ? OR company_id = ?', [`${TAG}%`, B]);
    await sql('DELETE FROM email_configs WHERE name = ?', [TAG]);
    await sql('DELETE FROM event_categories WHERE name LIKE ?', [`${TAG}%`]);
    for (const id of ids) {
        await sql('DELETE FROM rate_limit_hits WHERE rl_key = ?', [`lead:${id}`]).catch(() => {});
        await sql('DELETE FROM website_clients WHERE id = ?', [id]);
    }
};

(async () => {
    if (!/localhost|127\.0\.0\.1/.test(process.env.DB_HOST)) throw new Error('Local database only.');
    m.sequelize.options.logging = false;
    if (ses.isConfigured()) throw new Error('Amazon SES must be off in this test.');
    await ensureLeads();
    ok('second start changes nothing', (await ensureLeads()) === false);
    ok('the three permissions exist once', (await sql("SELECT slug FROM permissions WHERE slug LIKE 'leads.%'")).length === 3);
    await cleanup();
    const contactsBefore = (await sql('SELECT COUNT(*) n FROM company_website_contact_messages'))[0].n;

    const mail = await catcher();
    const server = http.createServer(app);
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    const boss = await m.User.findOne({ include: [{ model: m.Role, as: 'role', where: { slug: 'super_admin' } }] });
    const plain = await m.User.findOne({ include: [{ model: m.Role, as: 'role', where: { slug: 'admin' } }] });
    const go = async (method, path, body, headers) => {
        const form = body instanceof FormData;
        const r = await fetch(base + path, { method, body: form ? body : body && JSON.stringify(body), headers: { ...(form ? {} : { 'content-type': 'application/json' }), ...headers } });
        const raw = await r.text();
        let j = null; try { j = JSON.parse(raw); } catch { /* CSV */ }
        return { status: r.status, data: j?.data, message: j?.message, pagination: j?.pagination, raw };
    };
    const call = (method, path, body, { company = A, user = boss } = {}) => go(method, path, body, { 'x-company-id': String(company), ...(user ? { cookie: `access_token=${generateAccessToken(user)}` } : {}) });
    const as = (client) => ({ authorization: `Bearer ${generateWebsiteClientAccessToken(client)}` });

    try {
        const person = (n, extra) => m.WebsiteClient.create({ name: `${TAG} ${n}`, vendor_id: 1, company_id: 1, dial_code: '+91', mobile: `900000${String(7000 + n)}`, is_active: 1, provider_id: `${TAG} ${n}`, ...extra });
        const [one, two, three] = [await person(1, { email: 'qa-lead-1@example.com' }), await person(2, { email: null }), await person(3, { company_id: null })];
        const cat = await m.EventCategory.create({ name: `${TAG} Wedding`, company_id: A, is_active: 1, sort_order: 999 });
        const off = await m.EventCategory.create({ name: `${TAG} Off`, company_id: A, is_active: 0 });
        const foreign = await m.EventCategory.create({ name: `${TAG} Other`, company_id: B, is_active: 1 });
        const today = zonedDay(new Date(), TZ);
        const good = { event_category_id: cat.id, event_date: addDays(today, 60), event_location: `${TAG} Hall, Chennai` };
        const mine = () => sql('SELECT * FROM leads WHERE event_location LIKE ? ORDER BY id', [`${TAG}%`]);

        // ---- the app's form
        let r = await go('GET', '/client/lead-options', null, as(one));
        const names = r.data?.categories?.map((c) => c.name) || [];
        ok('form: active categories of the platform company only', names.includes(cat.name) && !names.includes(off.name) && !names.includes(foreign.name), r);
        r = await go('GET', '/client/lead-options'); ok('form: not signed in -> 401', r.status === 401, r);
        r = await go('POST', '/client/leads', good); ok('sending: not signed in -> 401', r.status === 401, r);
        r = await go('POST', '/client/leads', { ...good, name: 'Someone Else', email: 'x@evil.com', phone: '1', website_client_id: three.id, company_id: B, status: 'spam' }, as(one));
        let [row] = await mine();
        ok('an enquiry is saved', r.status === 201 && row, r);
        ok('who sent it comes from the account, not from the form', row.name === one.name && row.email === one.email && row.phone === '+919000007001' && row.website_client_id === one.id && row.company_id === A && row.status === 'new', row);
        ok('category, date and place are kept', row.event_category === cat.name && row.event_date === good.event_date && row.event_location === good.event_location, row);
        for (const [label, change] of [
            ['no category', { event_category_id: null }], ['switched-off category', { event_category_id: off.id }], ["another company's category", { event_category_id: foreign.id }],
            ['no date', { event_date: '' }], ['date that does not exist', { event_date: '2027-02-31' }], ['past date', { event_date: addDays(today, -2) }], ['date in 20 years', { event_date: addDays(today, 7300) }],
            ['no place', { event_location: '  ' }], ['place too long', { event_location: 'a'.repeat(256) }], ['object as place', { event_location: { a: 1 } }],
        ]) { r = await go('POST', '/client/leads', { ...good, ...change }, as(three)); ok(`refused: ${label}`, r.status === 422, r); }
        r = await go('POST', '/client/leads', good, as(three)); ok('after ten tries -> 429 with a plain message', r.status === 429 && /wait/i.test(r.message), r);
        await sql('DELETE FROM leads WHERE website_client_id = ?', [three.id]);
        const twice = await Promise.all([1, 2, 3].map(() => go('POST', '/client/leads', { ...good, event_location: `${TAG} Beach` }, as(two))));
        ok('three taps at once save one lead', twice.every((x) => x.status === 201) && (await mine()).filter((x) => x.website_client_id === two.id).length === 1, twice);
        r = await go('POST', '/client/leads', { ...good, event_location: `${TAG} Garden` }, as(two));
        ok('another enquiry of the same person is a new lead', (await mine()).length === 3, r);

        // ---- the admin list
        const id = row.id;
        const other = (await m.Lead.create({ company_id: B, name: 'Other', event_category: 'X', event_date: good.event_date, event_location: 'secret' })).id;
        const list = async (q = '') => (await call('GET', `/leads?limit=100&search=${encodeURIComponent(TAG)}${q}`)).data;
        const rows = await list();
        const first = rows.find((x) => x.id === id);
        ok('list: the leads, phone masked, own fields, no message', rows.length === 3 && first.code === `LD-${String(id).padStart(4, '0')}` && first.phone.endsWith('*****') && first.event_category === cat.name && first.event_date === good.event_date && first.event_location === good.event_location && !('message' in first), rows);
        ok('a lead without an email is listed', rows.some((x) => x.email === null));
        const found = async (q) => (await call('GET', `/leads?${q}`)).data.map((x) => x.id);
        ok('search by code, place, email', (await found(`search=LD-${id}`)).join() === String(id) && (await found(`search=${encodeURIComponent('Hall, Chennai')}`)).includes(id) && (await found('search=qa-lead-1@')).join() === String(id));
        ok('filters: status and received date', (await list('&status=resolved')).length === 0 && (await list(`&date_from=${today}&date_to=${today}`)).length === 3);
        r = await call('GET', '/lead-follow-ups/reminders'); ok('bell: new leads with category and date', r.data.new_messages.count >= 3 && r.data.new_messages.items.some((x) => x.text.startsWith(cat.name)), r.data);
        const bell = r.data.new_messages.count;

        // ---- borders and permissions
        for (const [me, p, b] of [['GET', ''], ['DELETE', ''], ['PATCH', '/status', { status: 'resolved' }], ['GET', '/notes'], ['GET', '/reply'], ['GET', '/follow-ups']]) {
            r = await call(me, `/leads/${other}${p}`, b); ok(`another company's lead: ${me} ${p || '/'} -> 404`, r.status === 404, r);
        }
        r = await call('GET', '/leads', null, { user: null }); ok('not signed in -> 401', r.status === 401, r);
        const has = (await sql("SELECT COUNT(*) n FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ? AND p.slug LIKE 'leads.%'", [plain.role_id]))[0].n;
        for (const p of ['/leads', '/lead-follow-ups/reminders']) { r = await call('GET', p, null, { user: plain, company: plain.company_id }); ok(`a role without the permission: ${p} -> 403`, has ? r.status === 200 : r.status === 403, r); }
        r = await call('GET', '/leads/alert-email'); ok("Contact's alert address is not part of leads", r.status === 400, r);

        // ---- working on a lead
        r = await call('GET', `/leads/${id}`); ok('details: full phone, timeline', r.data.phone === '+919000007001' && r.data.timeline.at(-1).type === 'received', r);
        ok('opening it clears the bell', (await call('GET', '/lead-follow-ups/reminders')).data.new_messages.count === bell - 1);
        r = await call('PATCH', `/leads/${id}/status`, { status: 'in_progress', note: 'Called' }); ok('status with a note', r.status === 200 && r.data.status === 'in_progress', r);
        r = await call('PATCH', `/leads/${id}/status`, { status: 'in_progress' }); ok('same status refused, and says lead', r.status === 400 && /This lead is already/.test(r.message), r);
        r = await call('POST', `/leads/${id}/notes`, { note: 'Wants a hall', is_pinned: true }); ok('notes', r.status === 201 && r.data.length === 2 && r.data[0].is_pinned, r);
        const plan = { contact_id: id, title: 'Call back', channel: 'phone', date: addDays(today, 1), time: '10:00', timezone: TZ, reminder_minutes: 1440, notes: 'Ask about guests' };
        r = await call('POST', '/lead-follow-ups', plan); const f = r.data?.id;
        ok('follow-up scheduled', r.status === 201 && r.data.code.startsWith('LF-') && r.data.contact.code === first.code, r);
        r = await call('GET', `/lead-follow-ups?from=${today}&to=${addDays(today, 7)}`); ok('on the calendar', r.data.some((x) => x.id === f), r);
        ok('next follow-up in the list', (await list()).find((x) => x.id === id).next_follow_up_at !== null);
        await sql('UPDATE lead_follow_ups SET scheduled_at = UTC_TIMESTAMP() - INTERVAL 2 DAY WHERE id = ?', [f]);
        r = await call('GET', '/lead-follow-ups/overdue'); ok('overdue list', r.data.rows.some((x) => x.id === f) && r.data.summary.count >= 1, r);
        ok('reminder in the bell', (await call('GET', '/lead-follow-ups/reminders')).data.items.some((x) => x.id === f));
        r = await call('POST', `/lead-follow-ups/${f}/complete`, { outcome: 'Customer responded', notes: '' }); ok('completed', r.status === 200 && r.data.status === 'completed', r);
        r = await call('GET', `/leads/${id}/follow-ups`); ok('history of the lead', r.data.counts.completed === 1, r);

        // ---- reply: one-way, and only to people with an address
        const noMail = rows.find((x) => x.email === null).id;
        r = await call('GET', `/leads/${noMail}/reply`); ok('no email address: says so', r.status === 400 && /no email address/.test(r.message), r);
        const had = await sql('SELECT id FROM email_configs WHERE company_id = 1 AND is_active = 1');
        await sql("INSERT INTO email_configs (company_id, name, driver, host, port, encryption, from_email, from_name, is_active, is_default) VALUES (1, ?, 'smtp', '127.0.0.1', ?, 'none', 'qa@eventinvit.test', 'QA', 1, 0)", [TAG, mail.port]);
        r = await call('GET', `/leads/${id}/reply`);
        const from = r.data.senders.find((s) => s.email === 'qa@eventinvit.test')?.id;
        ok('reply form', r.data.to === one.email && r.data.subject === `Re: Your ${cat.name} enquiry` && from && r.data.senders.length === had.length + 1, r.data);
        const form = new FormData();
        for (const [k, v] of Object.entries({ from, subject: 'Re: QA', body: '<p>Hello</p>', set_awaiting: 'true' })) form.append(k, v);
        r = await call('POST', `/leads/${id}/reply`, form);
        ok('reply caught here, to the lead, without Reply-To', r.status === 201 && mail.mails.length === 1 && mail.mails[0].to.join() === one.email && !/^Reply-To:/im.test(mail.mails[0].raw), r);
        r = await call('GET', `/leads/${id}`); ok('reply in the history, status Awaiting Reply', r.data.replies.length === 1 && r.data.status === 'awaiting_reply', r.data);

        // ---- export, spam, archive, delete
        r = await call('GET', `/leads/export?ids=${id}`); ok('export', r.raw.includes('Event Category') && r.raw.includes(good.event_location) && r.raw.includes(`LD-${String(id).padStart(4, '0')}`), r.raw);
        r = await call('GET', '/lead-follow-ups/export?list=history'); ok('follow-up export', r.raw.includes('Lead ID') && r.raw.includes('Call back'), r.raw);
        r = await call('POST', `/leads/${noMail}/spam`, { reason: 'Other' }); ok('spam', r.status === 200 && (await list()).length === 2, r);
        r = await call('POST', `/leads/${id}/archive`, { reason: '' }); ok('archive', r.status === 200 && r.message === 'Lead archived' && (await list()).length === 1 && (await list('&status=archived')).length === 1, r);
        r = await call('DELETE', `/leads/${noMail}`); ok('delete', r.status === 200 && r.message === 'Lead deleted' && (await list('&status=spam')).length === 0, r);

        ok('Contact Messages were not touched', (await sql('SELECT COUNT(*) n FROM company_website_contact_messages'))[0].n === contactsBefore);

        // ---- deleting the account takes its leads along
        await m.sequelize.transaction(async (t) => erase(await m.WebsiteClient.scope('withPassword').findByPk(one.id, { transaction: t }), t));
        ok('account deleted: its lead, notes and follow-ups are gone', (await sql('SELECT id FROM leads WHERE id = ?', [id])).length === 0 && (await sql('SELECT id FROM lead_notes WHERE lead_id = ?', [id])).length === 0 && (await sql('SELECT id FROM lead_follow_ups WHERE lead_id = ?', [id])).length === 0);
        await sql('DELETE FROM website_clients WHERE id = ?', [one.id]);
    } finally {
        await cleanup();
        ok('nothing left behind', (await sql('SELECT COUNT(*) n FROM leads WHERE event_location LIKE ?', [`${TAG}%`]))[0].n === 0);
        server.close();
        await mail.close?.();
    }
    console.info(`\n${passed} passed, ${failed} failed`);
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => m.sequelize.close().then(() => process.exit()));
