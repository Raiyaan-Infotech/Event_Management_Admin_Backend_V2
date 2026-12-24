/**
 * Contact Messages (2026-12-23): the public form, the admin list, notes, status, replies,
 * follow-ups, permissions and company borders, the bell and the alert email. Local database, no server needed.
 * Works in company numbers nobody uses and deletes every row it makes. No email leaves the
 * machine: Amazon SES is switched off here and replies go to a catcher on this computer.
 *
 *   node tests/contact-messages.test.js
 */
require('dotenv').config();
for (const k of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'SES_ACCESS_KEY_ID', 'SES_SECRET_ACCESS_KEY', 'AWS_REGION', 'SES_REGION']) process.env[k] = '';
process.env.NODE_ENV = 'test'; // the "localhost" shortcut of the public form must be off
const http = require('http');
const net = require('net');
const app = require('../src/app');
const m = require('../src/models');
const ses = require('../src/services/sesMailer.service');
const { ensureContactMessages } = require('../src/database/ensureContactMessages');
const { ensureContactAlerts } = require('../src/database/ensureContactAlerts');
const { MySqlRateLimitStore } = require('../src/middleware/rateLimitStore');
const { PER_HOUR } = require('../src/services/contactAlert.service');
const { generateAccessToken } = require('../src/utils/jwt');
const { zonedToUtc, zonedDay, addDays, daysBetween } = require('../src/utils/zonedTime');
const catcher = require('./helpers/smtpCatcher');

const A = 990011, B = 990012, TZ = 'Asia/Kolkata';
const HOST_A = 'http://qa-contact-a.eventinvit.test', HOST_B = 'http://qa-contact-b.eventinvit.test';
let passed = 0, failed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else { failed += 1; process.exitCode = 1; }
    console.info(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 500)}`);
};
const sql = async (q, r) => (await m.sequelize.query(q, { replacements: r }))[0];
const cleanup = async () => {
    for (const t of ['company_website_contact_messages', 'company_website_contact_categories', 'company_website_contact_settings', 'company_websites', 'email_configs', 'email_templates', 'settings', 'contact_alert_settings']) {
        await sql(`DELETE FROM ${t} WHERE company_id IN (${A}, ${B})`); // notes, replies, events and follow-ups go with the message
    }
    await sql("DELETE FROM rate_limit_hits WHERE rl_key LIKE 'contact:10.9.0.%' OR rl_key = 'contact:10.8.8.8' OR rl_key LIKE 'contact-alert:9900%'").catch(() => {}); // table is made on first use
};

(async () => {
    if (!/localhost|127\.0\.0\.1/.test(process.env.DB_HOST)) throw new Error('Local database only.');
    m.sequelize.options.logging = false;
    if (ses.isConfigured()) throw new Error('Amazon SES must be off in this test.');
    await ensureContactMessages();
    await ensureContactAlerts();
    ok('second start changes nothing', (await ensureContactMessages()) === false && (await ensureContactAlerts()) === false);
    await cleanup();

    const mail = await catcher();
    const server = http.createServer(app);
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    const superAdmin = await m.User.findOne({ include: [{ model: m.Role, as: 'role', where: { slug: 'super_admin' } }] });
    const plain = await m.User.findOne({ include: [{ model: m.Role, as: 'role', where: { slug: 'admin' } }] });
    const token = generateAccessToken(superAdmin);
    const call = async (method, path, body, { company = A, auth = token } = {}) => {
        const form = body instanceof FormData;
        const r = await fetch(base + path, {
            method, body: form ? body : body && JSON.stringify(body),
            headers: { ...(form ? {} : { 'content-type': 'application/json' }), 'x-company-id': String(company), ...(auth ? { cookie: `access_token=${auth}` } : {}) },
        });
        const raw = await r.text();
        let json = null; try { json = JSON.parse(raw); } catch { /* CSV */ }
        return { status: r.status, data: json?.data, message: json?.message, pagination: json?.pagination, raw };
    };
    let ip = 0;
    const post = async (body, origin = HOST_A, sameIp) => {
        const r = await fetch(`${base}/public/contact`, { method: 'POST', headers: { 'content-type': 'application/json', origin, 'x-forwarded-for': sameIp || `10.9.0.${ip += 1}` }, body: JSON.stringify(body) });
        const j = await r.json();
        return { status: r.status, message: j.message };
    };

    try {
        for (const [co, slug] of [[A, 'qa-contact-a'], [B, 'qa-contact-b']]) await sql("INSERT INTO company_websites (company_id, slug, status, is_active) VALUES (?, ?, 'published', 1)", [co, slug]);
        await sql('INSERT INTO company_website_contact_categories (company_id, name, slug, is_active) VALUES (?, "QA Weddings", "qa-weddings", 1), (?, "QA Other", "qa-other", 1)', [A, B]);
        const cat = Object.fromEntries((await sql('SELECT company_id, id FROM company_website_contact_categories WHERE company_id IN (?, ?)', [A, B])).map((r) => [r.company_id, r.id]));

        // ---- public form
        const good = { name: 'Rahul Mehta', email: 'Rahul@Example.com', phone: '+91 98765 43210', category_id: cat[A], message: 'Hello,\nI need a wedding planner.', company_id: B, status: 'spam', assigned_to: 1 };
        let r = await post(good);
        ok('the form saves', r.status === 201, r);
        const [row] = await sql('SELECT * FROM company_website_contact_messages WHERE company_id IN (?, ?)', [A, B]);
        ok('company comes from the address, not the body; status and assignee cannot be set', row?.company_id === A && row.status === 'new' && row.assigned_to === null && row.subject === 'QA Weddings' && row.email === 'rahul@example.com', row);
        for (const [label, change, status] of [
            ['no name', { name: ' ' }, 422], ['no message', { message: '' }, 422], ['bad email', { email: 'x@y' }, 422], ['bad phone', { phone: 'call me' }, 422],
            ['name too long', { name: 'a'.repeat(151) }, 422], ['message too long', { message: 'a'.repeat(5001) }, 422], ["another company's subject", { category_id: cat[B] }, 422],
            ['object instead of text', { name: { a: 1 } }, 422], ['bot trap filled', { website: 'http://x' }, 400],
        ]) { r = await post({ ...good, ...change }); ok(`refused: ${label}`, r.status === status, r); }
        r = await post(good, 'http://nobody.eventinvit.test'); ok('refused: unknown website', r.status === 404, r);
        r = await post({ ...good, dev_site: 'qa-contact-a' }, 'http://localhost:3000'); ok('refused: localhost shortcut outside development', r.status === 404, r);
        await sql("UPDATE company_websites SET status = 'draft' WHERE company_id = ?", [B]);
        r = await post({ ...good, category_id: null }, HOST_B); ok('refused: website not published', r.status === 404, r);
        await sql("UPDATE company_websites SET status = 'published' WHERE company_id = ?", [B]);
        await sql('INSERT INTO company_website_contact_settings (company_id, contact_form_enabled, email) VALUES (?, 0, NULL)', [B]);
        r = await post({ ...good, category_id: null }, HOST_B); ok('refused: form switched off', r.status === 403, r);
        ok('refused messages were not saved', (await sql('SELECT COUNT(*) n FROM company_website_contact_messages WHERE company_id IN (?, ?)', [A, B]))[0].n === 1);

        // ---- list, search, filters, paging
        const add = async (name, extra = {}) => (await m.ContactMessage.create({ company_id: A, name, email: `${name.split(' ')[0].toLowerCase()}@example.com`, message: `Message of ${name}`, status: 'new', ...extra })).id;
        const id1 = row.id;
        const id2 = await add('=HYPERLINK("http://x")', { email: 'formula@example.com', status: 'resolved', subject: '100% sure' });
        const id3 = await add('Priya Shah', { status: 'in_progress' });
        const other = (await m.ContactMessage.create({ company_id: B, name: 'Other Company', email: 'o@example.com', message: 'secret' })).id;
        r = await call('GET', '/contact-messages');
        ok('list: own company only, newest first, phone masked', r.data?.length === 3 && r.data[0].id === id3 && r.data.find((x) => x.id === id1).phone === '+91 98765 *****'.replace('98765 *****', '98765 *****'), r.data || r);
        ok('list: code', r.data.find((x) => x.id === id1).code === `CI-${String(id1).padStart(4, '0')}`);
        const count = async (q) => { const x = await call('GET', `/contact-messages?${q}`); return x.status === 200 ? x.data.length : x.status; };
        ok('search by name, email, message, code', (await count('search=rahul')) === 1 && (await count('search=priya@')) === 1 && (await count('search=wedding+planner')) === 1 && (await count(`search=%23CI-${String(id1).padStart(4, '0')}`)) === 1);
        ok('search treats % as a character', (await count('search=100%25')) === 1 && (await count('search=%25')) === 1);
        ok('filter: status / unknown status', (await count('status=in_progress')) === 1 && (await count('status=x')) === 400);
        ok('no assignee anywhere: list, details, options; the old filter does nothing', !('assigned_to' in r.data[0]) && !('assigned_to' in (await call('GET', `/contact-messages/${id1}`)).data) && !('assignees' in (await call('GET', '/contact-messages/options')).data) && (await count('assigned_to=1')) === 3);
        const today = zonedDay(new Date(), TZ);
        ok('filter: dates', (await count(`date_from=${today}&date_to=${today}`)) === 3 && (await count(`date_to=${addDays(today, -1)}`)) === 0 && (await count('date_from=2026-02-31')) === 400);
        r = await call('GET', '/contact-messages?limit=2&page=2&sort_order=asc'); ok('paging and sort', r.data.length === 1 && r.data[0].id === id3 && r.pagination.totalItems === 3, r);

        // ---- borders and permissions
        for (const [me, p, b] of [['GET', ''], ['DELETE', ''], ['PATCH', '/status', { status: 'resolved' }], ['GET', '/notes'], ['POST', '/notes', { note: 'x' }], ['GET', '/reply'], ['GET', '/follow-ups'], ['POST', '/archive', {}]]) {
            r = await call(me, `/contact-messages/${other}${p}`, b); ok(`another company's message: ${me} ${p || '/'} -> 404`, r.status === 404, r);
        }
        r = await call('GET', '/contact-messages', null, { auth: null }); ok('not signed in -> 401', r.status === 401, r);
        const plainToken = generateAccessToken(plain);
        const had = (await sql("SELECT COUNT(*) n FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ? AND p.slug LIKE 'contact.%'", [plain.role_id]))[0].n;
        r = await call('GET', '/contact-messages', null, { auth: plainToken, company: plain.company_id });
        ok('Admin role without the permission -> 403', had ? r.status === 200 : r.status === 403, r);
        r = await call('GET', '/contact-follow-ups/reminders', null, { auth: plainToken, company: plain.company_id });
        ok('follow-ups need the permission too', had ? r.status === 200 : r.status === 403, r);
        r = await call('GET', '/website-builder/contact-messages'); ok('the old unguarded route is gone', r.status === 404, r.status);

        // ---- status, notes, spam, archive
        r = await call('PATCH', `/contact-messages/${id1}/status`, { status: 'in_progress', note: 'Called him', record: true }); ok('status changes', r.status === 200 && r.data.status === 'in_progress', r);
        r = await call('PATCH', `/contact-messages/${id1}/status`, { status: 'in_progress' }); ok('same status refused', r.status === 400, r);
        r = await call('PATCH', `/contact-messages/${id1}/status`, { status: 'read' }); ok('unknown status refused', r.status === 400, r);
        await call('PATCH', `/contact-messages/${id1}/status`, { status: 'new', record: false });
        r = await call('GET', `/contact-messages/${id1}`);
        ok('details: full phone, timeline without the unrecorded change', r.data.phone === '+91 98765 43210' && r.data.timeline.filter((e) => e.type === 'status_changed').length === 1 && r.data.timeline.at(-1).type === 'received', r.data);
        await call('POST', `/contact-messages/${id1}/notes`, { note: 'pinned one', is_pinned: true });
        r = await call('POST', `/contact-messages/${id1}/notes`, { note: 'later one' });
        ok('notes: pinned first, status note kept', r.status === 201 && r.data.length === 3 && r.data[0].note === 'pinned one', r);
        r = await call('POST', `/contact-messages/${id1}/notes`, { note: '  ' }); ok('empty note refused', r.status === 400, r);

        // ---- replies
        const reply = (over = {}, file) => { const f = new FormData(); for (const [k, v] of Object.entries({ from: 'x', subject: 'Re: QA', body: '<p>Hi <strike>you</strike><script>alert(1)</script></p>', set_awaiting: 'true', ...over })) f.append(k, v); if (file) f.append('files', new Blob([file.data]), file.name); return call('POST', `/contact-messages/${id1}/reply`, f); };
        r = await call('GET', `/contact-messages/${id1}/reply`); ok('reply form says email is not set up', r.data.senders.length === 0 && /not set up/.test(r.data.not_set_up), r);
        r = await reply(); ok('sending without a set-up is an honest error', r.status === 503, r);
        const cfg = (port) => sql("INSERT INTO email_configs (company_id, name, driver, host, port, encryption, from_email, from_name, is_active, is_default) VALUES (?, 'QA', 'smtp', '127.0.0.1', ?, 'none', 'qa@eventinvit.test', 'QA', 1, 1)", [A, port]);
        await cfg(1);
        r = await call('GET', `/contact-messages/${id1}/reply`);
        const r0 = r;
        const from = r.data.senders[0]?.id;
        ok('reply form: to, sender, subject', r.data.to === 'rahul@example.com' && from && r.data.subject === 'Re: QA Weddings', r.data);
        r = await reply({ from }); ok('mail server down -> 502, nothing pretended', r.status === 502, r);
        ok('failed reply kept as failed, status untouched', (await sql("SELECT status FROM contact_message_replies WHERE contact_message_id = ?", [id1])).map((x) => x.status).join() === 'failed' && (await call('GET', `/contact-messages/${id1}`)).data.status === 'new');
        await sql('UPDATE email_configs SET port = ? WHERE company_id = ?', [mail.port, A]);
        r = await reply({ from, body: '<p> </p>' }); ok('empty message refused', r.status === 400, r);
        r = await reply({ from }, { name: 'virus.exe', data: 'MZ' }); ok('attachment of another kind refused', r.status === 400, r);
        const r2 = r0.data.senders[0];
        await sql("INSERT INTO company_website_contact_settings (company_id, website_id, contact_form_enabled, email) SELECT ?, id, 1, 'public-page@example.com' FROM company_websites WHERE company_id = ?", [A, A]);
        r = await reply({ from }, { name: 'plan.pdf', data: '%PDF-1.4\n%%EOF' }); ok('reply sent', r.status === 201, r);
        const sent = mail.mails[0];
        await sql('DELETE FROM company_website_contact_settings WHERE company_id = ?', [A]);
        const flat = sent.raw.replace(/=\n/g, '').replace(/=3D/g, '=');
        ok('reply is one-way: no Reply-To, not the website address either', !/^Reply-To:/im.test(sent.raw) && !sent.raw.includes('public-page@example.com'), sent.raw);
        ok('reply ends with: do not reply, use the contact form (link)', (flat.match(/please do not reply/g) || []).length === 1 && flat.includes('<a href="https://qa-contact-a.eventinvit.test/contact">contact form</a>'), flat);
        ok('reply form says the mailbox is a real one', r2.no_reply === false, r2);
        ok('captured email: address, no script, attachment', mail.mails.length === 1 && sent.to.join() === 'rahul@example.com' && !/alert\(1\)/.test(sent.raw) && /plan\.pdf/.test(sent.raw) && /<s>you<\/s>/.test(sent.raw), sent);
        r = await call('GET', `/contact-messages/${id1}`);
        ok('reply in the history, status Awaiting Reply', r.data.status === 'awaiting_reply' && r.data.replies.length === 1 && r.data.replies[0].attachments[0].name === 'plan.pdf' && r.data.timeline.some((e) => e.type === 'reply_sent'), r.data);

        // ---- follow-ups
        ok('time zones: IST, summer and winter time', zonedToUtc('2026-01-29', '10:00', TZ).toISOString() === '2026-01-29T04:30:00.000Z' && zonedToUtc('2026-07-01', '10:00', 'America/New_York').toISOString() === '2026-07-01T14:00:00.000Z' && zonedToUtc('2026-01-01', '10:00', 'America/New_York').toISOString() === '2026-01-01T15:00:00.000Z');
        const plan = { contact_id: id1, title: 'Call about the venue', channel: 'phone', date: addDays(today, 1), time: '10:00', timezone: TZ, reminder_minutes: 30, notes: 'Ask about the date' };
        for (const [label, change] of [['past time', { date: addDays(today, -1) }], ['no title', { title: '' }], ['WhatsApp', { channel: 'whatsapp' }], ['In-App: follow-ups are never sent', { channel: 'in_app' }], ['no timezone', { timezone: 'Mars/One' }], ['bad time', { time: '25:00' }], ['odd reminder', { reminder_minutes: 7 }]]) {
            r = await call('POST', '/contact-follow-ups', { ...plan, ...change }); ok(`schedule refused: ${label}`, r.status === 400, r);
        }
        r = await call('POST', '/contact-follow-ups', { ...plan, contact_id: other }); ok("schedule refused: another company's contact", r.status === 404, r);
        r = await call('POST', '/contact-follow-ups', plan);
        const f1 = r.data?.id;
        ok('scheduled, stored in UTC', r.status === 201 && r.data.status === 'scheduled' && r.data.scheduled_at === zonedToUtc(plan.date, '10:00', TZ).toISOString() && r.data.timeline[0].type === 'follow_up_scheduled', r);
        const range = `from=${addDays(today, -10)}&to=${addDays(today, 20)}`;
        const cal = async (q = '', opt) => (await call('GET', `/contact-follow-ups?${range}${q}`, null, opt)).data;
        ok('on the calendar; not for the other company', (await cal()).length === 1 && (await cal('', { company: B })).length === 0);
        ok('calendar filters', (await cal('&channel=email')).length === 0 && (await cal('&channel=phone&search=rahul')).length === 1 && (await cal('&status=overdue')).length === 0 && (await cal(`&search=CI-${id1}`)).length === 1);
        ok('calendar days are the portal\'s days', (await call('GET', `/contact-follow-ups?from=${plan.date}&to=${plan.date}`)).data.length === 1 && (await call('GET', `/contact-follow-ups?from=${today}&to=${today}`)).data.length === 0);
        r = await call('GET', '/contact-follow-ups?from=2026-01-01&to=2027-01-01'); ok('a year at once refused', r.status === 400, r);
        r = await call('GET', `/contact-messages?search=rahul`); ok('list shows the next follow-up', r.data[0].next_follow_up_at === zonedToUtc(plan.date, '10:00', TZ).toISOString(), r.data);
        r = await call('PUT', `/contact-follow-ups/${f1}`, { ...plan, title: 'New title', channel: 'email' }); ok('edit', r.data?.title === 'New title' && r.data.channel === 'email', r);
        const move = { date: addDays(today, 2), time: '15:30', timezone: TZ, reminder_minutes: 60, reason: 'He asked' };
        r = await call('POST', `/contact-follow-ups/${f1}/reschedule`, move); ok('reschedule', r.data?.scheduled_at === zonedToUtc(move.date, '15:30', TZ).toISOString() && r.data.timeline[0].details.reason === 'He asked', r);
        r = await call('POST', `/contact-follow-ups/${f1}/reschedule`, move); ok('reschedule to the same time refused', r.status === 400, r);
        const setAt = (id, minutes) => sql('UPDATE contact_follow_ups SET scheduled_at = ? WHERE id = ?', [new Date(Date.now() + minutes * 60000).toISOString().slice(0, 19).replace('T', ' '), id]);
        const bell = async () => (await call('GET', '/contact-follow-ups/reminders')).data.count;
        ok('no reminder two days before', (await bell()) === 0);
        await setAt(f1, 59); ok('reminder inside the hour', (await bell()) === 1);
        await setAt(f1, 61); ok('no reminder a minute earlier', (await bell()) === 0);
        ok('an hour ahead is not overdue', (await call('GET', '/contact-follow-ups/overdue')).data.summary.count === 0);
        await setAt(f1, -3 * 1440);
        r = await call('GET', '/contact-follow-ups/overdue');
        ok('overdue is worked out: 3 days', r.data.rows.length === 1 && r.data.rows[0].status === 'overdue' && r.data.rows[0].overdue_by.days === 3 && r.data.summary.count === 1 && r.data.summary.oldest.days === 3, r.data || r);
        ok('stored status is still "scheduled"', (await sql('SELECT status FROM contact_follow_ups WHERE id = ?', [f1]))[0].status === 'scheduled');
        r = await call('GET', `/contact-follow-ups/overdue?date=${addDays(today, -4)}`); ok('overdue up to a day', r.data.rows.length === 0 && r.data.summary.count === 1, r.data);
        await call('POST', `/contact-messages/${id1}/spam`, { reason: 'Nonsense' }).then((x) => ok('spam needs a listed reason', x.status === 400, x));
        r = await call('POST', `/contact-messages/${id1}/spam`, { reason: 'Unsolicited message', notes: 'junk' }); ok('marked as spam', r.status === 200, r);
        ok('spam: out of the list, calendar, overdue and bell', (await count('')) === 2 && (await count('status=spam')) === 1 && (await cal()).length === 0 && (await call('GET', '/contact-follow-ups/overdue')).data.summary.count === 0 && (await bell()) === 0);
        r = await call('POST', '/contact-follow-ups', plan); ok('no follow-up on spam', r.status === 400, r);
        await call('PATCH', `/contact-messages/${id1}/status`, { status: 'in_progress' }); ok('restored with its follow-up', (await cal()).length === 1);
        r = await call('POST', `/contact-follow-ups/${f1}/complete`, { outcome: 'Maybe' }); ok('complete needs an outcome', r.status === 400, r);
        const both = await Promise.all([1, 2].map(() => call('POST', `/contact-follow-ups/${f1}/complete`, { outcome: 'Customer responded', notes: 'Booked' })));
        ok('two people complete at once: one wins', both.map((x) => x.status).sort().join() === '200,409', both);
        r = await call('POST', `/contact-follow-ups/${f1}/cancel`, { reason: 'Other' }); ok('a finished one cannot be cancelled', r.status === 409, r);
        const f2 = (await call('POST', '/contact-follow-ups', plan)).data.id;
        r = await call('POST', `/contact-follow-ups/${f2}/cancel`, { reason: 'Customer no longer requires follow-up', note: 'ok' }); ok('cancel', r.data?.status === 'cancelled', r);
        r = await call('GET', '/contact-follow-ups/history'); ok('history: completed and cancelled', r.data.map((x) => x.status).sort().join() === 'cancelled,completed', r.data);
        r = await call('GET', `/contact-messages/${id1}/follow-ups`); ok('history of one contact', r.data.counts.total === 2 && r.data.counts.completed === 1 && r.data.counts.scheduled === 0 && r.data.timeline.length > 5, r.data);
        r = await call('POST', `/contact-follow-ups/${f2}/notes`, { note: 'about this one' }); ok('note on a follow-up; also in the contact notes', r.data?.length === 1 && (await call('GET', `/contact-messages/${id1}/notes`)).data.some((n) => n.note === 'about this one'), r);

        // ---- export, archive, delete, stats
        r = await call('GET', '/contact-messages/export'); ok('export: formula made harmless, full phone, no assignee', r.status === 200 && !/assigned/i.test(r.raw) && !/(^|,)"?=HYPERLINK/m.test(r.raw) && r.raw.includes('43210') && !r.raw.includes('Other Company'), r.raw);
        r = await call('GET', `/contact-messages/export?ids=${id3},${other}`); ok("export of ticked rows, never another company's", r.raw.trim().split('\n').length === 2 && r.raw.includes('Priya'), r.raw);
        r = await call('GET', `/contact-follow-ups/export?${range}`); ok('follow-up export', r.status === 200 && r.raw.includes('Rahul Mehta'), r.raw);
        r = await call('GET', '/contact-follow-ups/export?list=history'); ok('history export', r.status === 200 && r.raw.trim().split('\n').length === 3, r.raw);
        r = await call('POST', `/contact-messages/${id3}/archive`, { reason: 'done' }); ok('archive', r.status === 200 && (await count('')) === 2 && (await count('status=archived')) === 1, r);
        r = await call('GET', '/contact-messages/stats'); ok('stats', r.data.total === 3 && r.data.in_progress === 1 && r.data.resolved === 1 && r.data.archived_spam === 1, r.data);
        r = await call('DELETE', `/contact-messages/${id2}`); ok('delete', r.status === 200, r);
        ok('deleted: gone from the screens, row kept', (await call('GET', `/contact-messages/${id2}`)).status === 404 && (await sql('SELECT deleted_at FROM company_website_contact_messages WHERE id = ?', [id2]))[0].deleted_at !== null);

        // ---- the bell
        const bellNew = async (opt) => (await call('GET', '/contact-follow-ups/reminders', null, opt)).data;
        await sql("UPDATE company_website_contact_messages SET opened_at = UTC_TIMESTAMP() WHERE company_id = ?", [A]);
        ok('bell: nothing new', (await bellNew()).new_messages.count === 0);
        r = await post({ ...good, name: 'Bell One' }); const bell1 = (await bellNew()).new_messages;
        ok('bell: a new message shows, without email or phone', r.status === 201 && bell1.count === 1 && bell1.items[0].name === 'Bell One' && !/98765|example\.com/i.test(JSON.stringify(bell1)), bell1);
        r = await post({ ...good, website: 'http://bot' }); ok('bell: the bot trap never rings', r.status === 400 && (await bellNew()).new_messages.count === 1);
        ok("bell: another company sees only its own", (await bellNew({ company: B })).new_messages.items.every((x) => x.id === other));
        ok('bell: follow-up reminders still there', (await bellNew()).count === 0 && Array.isArray((await bellNew()).items));
        r = await call('GET', '/contact-follow-ups/reminders', null, { auth: plainToken, company: plain.company_id }); ok('bell: needs contact.view', had ? r.status === 200 : r.status === 403, r);
        const changedAt = async (id) => String((await sql('SELECT updated_at FROM company_website_contact_messages WHERE id = ?', [id]))[0].updated_at);
        await sql("UPDATE company_website_contact_messages SET updated_at = '2026-01-01 00:00:00' WHERE id = ?", [bell1.items[0].id]);
        const before = await changedAt(bell1.items[0].id);
        await call('GET', '/contact-messages'); ok('bell: the list does not clear it', (await bellNew()).new_messages.count === 1);
        await call('GET', `/contact-messages/${bell1.items[0].id}`, null, { company: B }); ok("bell: another company cannot clear it", (await bellNew()).new_messages.count === 1);
        r = await call('GET', `/contact-messages/${bell1.items[0].id}`);
        ok('bell: opening it clears it; still New, not "changed"', r.data.status === 'new' && (await bellNew()).new_messages.count === 0 && (await changedAt(bell1.items[0].id)) === before, r);
        const ring = async (name) => (await m.ContactMessage.create({ company_id: A, name, email: 'x@example.com', message: 'x', status: 'new' })).id;
        const [n1, n2, n3, n4] = [await ring('N1'), await ring('N2'), await ring('N3'), await ring('N4')];
        ok('bell: newest first', (await bellNew()).new_messages.items.map((x) => x.name).join() === 'N4,N3,N2,N1');
        await call('PATCH', `/contact-messages/${n1}/status`, { status: 'in_progress' }); await call('POST', `/contact-messages/${n2}/spam`, { reason: 'Other' }); await call('POST', `/contact-messages/${n3}/archive`, {}); await call('DELETE', `/contact-messages/${n4}`);
        ok('bell: another status, spam, archive and delete clear it', (await bellNew()).new_messages.count === 0);

        // ---- the alert email
        mail.mails.length = 0;
        const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });
        const mails = async (n) => { for (let i = 0; i < 60 && mail.mails.length < n; i += 1) await wait(50); await wait(300); return mail.mails.splice(0); };
        const hits = new MySqlRateLimitStore('contact-alert');
        const decode = (raw) => { const at = raw.indexOf('\n\n'); const body = raw.slice(at); const head = raw.slice(0, at).replace(/\n[ \t]+/g, ' '); return { head, body: /quoted-printable/i.test(head) ? Buffer.from(body.replace(/=\n/g, '').replace(/=([0-9A-F]{2})/g, (x, h) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString() : /base64/i.test(head) ? Buffer.from(body, 'base64').toString() : body }; };
        await sql("INSERT INTO company_website_contact_settings (company_id, website_id, contact_form_enabled, email) SELECT ?, id, 1, 'public-page@example.com' FROM company_websites WHERE company_id = ?", [A, A]);
        r = await call('GET', '/contact-messages/alert-email'); ok('alert address: empty until somebody sets it', r.status === 200 && r.data.email === '', r);
        r = await post(good); ok('no address: saved, no email; the public website address is not used', r.status === 201 && (await mails(0)).length === 0, r);
        for (const bad of ['x', 'a@b', 'a@example.com, b@example.com', 'josé@example.com', 'a@example.com\r\nBcc: b@example.com', `${'a'.repeat(65)}@example.com`]) { r = await call('PUT', '/contact-messages/alert-email', { email: bad }); ok(`alert address refused: ${JSON.stringify(bad).slice(0, 40)}`, r.status === 400, r); }
        const team = 'team-inbox@example.com';
        r = await call('PUT', '/contact-messages/alert-email', { email: ` ${team.toUpperCase()} ` }); ok('alert address saved', r.status === 200 && r.data.email === team && (await call('GET', '/contact-messages/alert-email')).data.email === team, r);
        ok('alert address: own company only', (await call('GET', '/contact-messages/alert-email', null, { company: B })).data.email === '');
        for (const [who, opt, want] of [['not signed in', { auth: null }, 401], ['without the permission', { auth: plainToken, company: plain.company_id }, had ? null : 403]]) {
            for (const [me, b] of [['GET'], ['PUT', { email: 'thief@example.com' }]]) if (want) { r = await call(me, '/contact-messages/alert-email', b, opt); ok(`alert address: ${me} ${who} -> ${want}`, r.status === want, r); }
        }
        const open = await Promise.all([`/website-builder/contact-settings?company_id=${A}`, '/public/site/bundle?slug=qa-contact-a'].map((p) => call('GET', p, null, { auth: null })));
        ok('alert address is not on the public website', open.every((x) => x.status === 200 && x.raw.includes('public-page@example.com') && !x.raw.includes('team-inbox')), open.map((x) => [x.status, x.raw.slice(0, 200)]));

        r = await post({ ...good, name: 'Eve <img src=x onerror=alert(1)> {{app_name}}', message: `<script>alert(2)</script>\n<a href="http://evil.test">click</a>${' long'.repeat(100)} THE-END` });
        let got = await mails(1); const one = got[0] && decode(got[0].raw);
        ok('alert: one email, to the set address only', r.status === 201 && got.length === 1 && got[0].to.join() === team, got);
        ok('alert: answers go to the customer', /^Reply-To: rahul@example\.com$/im.test(one.head) && /Reply to this email to write straight/.test(one.body) && !/do not reply/i.test(one.body), one.head);
        ok('alert: who, subject, link to this message', one.body.includes('rahul@example.com') && one.body.includes('+91 98765 43210') && one.body.includes('QA Weddings') && new RegExp(`/admin/contact\\?message=${(await bellNew()).new_messages.items[0].id}"`).test(one.body), one.body);
        ok('alert: customer text is escaped and never filled in', !/<script>|<img|<a href="http:\/\/evil/i.test(one.body) && one.body.includes('&lt;script&gt;') && one.body.includes('&lt;img') && one.body.includes('{{app_name}}'), one.body);
        ok('alert: only the start of a long message', !one.body.includes('THE-END') && /lo?n?g?…/.test(one.body));
        r = await post({ ...good, website: 'http://bot' }); ok('alert: none for the bot trap', r.status === 400 && (await mails(0)).length === 0);
        r = await post({ ...good, name: '' }); ok('alert: none for a refused message', r.status === 422 && (await mails(0)).length === 0);
        r = await post({ ...good, email: 'josé@example.com' }); got = await mails(1); ok('alert: an address mail servers refuse is not a Reply-To', got.length === 1 && !/^Reply-To:/im.test(decode(got[0].raw).head), got[0] && decode(got[0].raw).head);

        const kept = async () => (await sql('SELECT COUNT(*) n FROM company_website_contact_messages WHERE company_id = ?', [A]))[0].n;
        let had1 = await kept();
        await sql('UPDATE email_configs SET port = 1 WHERE company_id = ?', [A]);
        r = await post(good); ok('mail server down: the form still answers 201 and the message is saved', r.status === 201 && (await kept()) === had1 + 1 && (await mails(0)).length === 0, r);
        const sockets = []; const silent = net.createServer((s) => { sockets.push(s); s.on('error', () => {}); }); // answers nothing, ever
        await new Promise((done) => { silent.listen(0, '127.0.0.1', done); });
        await sql('UPDATE email_configs SET port = ? WHERE company_id = ?', [silent.address().port, A]);
        const t0 = Date.now(); r = await post(good); const took = Date.now() - t0;
        for (let i = 0; i < 40 && !sockets.length; i += 1) await wait(50);
        ok('mail server hangs: the form does not wait for it', r.status === 201 && took < 2000 && sockets.length === 1, { took, sockets: sockets.length });
        sockets.forEach((s) => s.destroy()); silent.close();
        await sql('UPDATE email_configs SET port = ? WHERE company_id = ?', [mail.port, A]);

        await wait(300); mail.mails.length = 0; await hits.resetKey(String(A)); had1 = await kept();
        const flood = []; for (let i = 0; i < PER_HOUR + 3; i += 1) flood.push((await post({ ...good, name: `Flood ${i}` })).status);
        got = (await mails(PER_HOUR)).map((x) => decode(x.raw).body);
        ok(`flood: ${PER_HOUR + 3} messages saved, ${PER_HOUR} emails, one says it is the last`, flood.every((x) => x === 201) && (await kept()) === had1 + PER_HOUR + 3 && got.length === PER_HOUR && got.filter((x) => /show only in the admin portal/.test(x)).length === 1, { flood, n: got.length });
        await sql("UPDATE rate_limit_hits SET reset_at_ms = 1 WHERE rl_key = ?", [`contact-alert:${A}`]);
        await post(good); ok('flood: emails start again in the next hour', (await mails(1)).length === 1);
        r = await call('PUT', '/contact-messages/alert-email', { email: '' }); await post(good); ok('address emptied: emails stop', r.status === 200 && (await mails(0)).length === 0, r);

        // ---- a reply through Amazon SES (caught before it leaves)
        const { SESv2Client } = require('@aws-sdk/client-sesv2');
        const realSend = SESv2Client.prototype.send; const out = []; const domains = process.env.SES_ALLOWED_DOMAINS;
        SESv2Client.prototype.send = async (c) => { out.push(c.input); return { MessageId: 'qa' }; };
        Object.assign(process.env, { SES_REGION: 'ap-south-1', SES_ACCESS_KEY_ID: 'x', SES_SECRET_ACCESS_KEY: 'x', SES_REPLY_TO: 'support@eventinvit.in', SES_FROM_EMAIL: 'no-reply@eventinvit.in', SES_ALLOWED_DOMAINS: 'eventinvit.in' });
        try {
            r = await call('GET', `/contact-messages/${id1}/reply`);
            ok('SES: only the no-reply sender is offered, no real mailbox', r.data.senders.length === 1 && r.data.senders[0].id === 'ses' && r.data.senders[0].no_reply === true, r.data.senders);
            r = await reply({ from }); ok('SES: the real mailbox is refused', r.status === 400 && out.length === 0, r);
            r = await reply({ from: 'ses' }); ok('SES: reply has no Reply-To, not SES_REPLY_TO either', r.status === 201 && out.length === 1 && out[0].ReplyToAddresses === undefined && /please do not reply/.test(out[0].Content.Simple.Body.Html.Data), out);
            await require('../src/services/emailSender.service').sendDirect({ to: 'x@example.com', subject: 'x', body: 'x' });
            ok('SES: other emails keep SES_REPLY_TO', out[1].ReplyToAddresses?.[0] === 'support@eventinvit.in', out[1]);
        } finally {
            SESv2Client.prototype.send = realSend;
            for (const k of ['SES_REGION', 'SES_ACCESS_KEY_ID', 'SES_SECRET_ACCESS_KEY', 'SES_REPLY_TO', 'SES_FROM_EMAIL']) process.env[k] = '';
            process.env.SES_ALLOWED_DOMAINS = domains || '';
        }

        // ---- rate limit
        let last; for (let i = 0; i < 11; i += 1) last = await post({ ...good, name: '' }, HOST_A, '10.8.8.8');
        ok('the 11th message in 15 minutes is refused', last.status === 429, last);
    } finally {
        await cleanup();
        await mail.close();
        server.close();
    }
    ok('nothing left behind', (await sql(`SELECT (SELECT COUNT(*) FROM company_website_contact_messages WHERE company_id IN (${A}, ${B})) + (SELECT COUNT(*) FROM contact_follow_ups WHERE company_id IN (${A}, ${B})) AS n`))[0].n === 0);
    console.info(`\n${passed} passed, ${failed} failed`);
    process.exit();
})().catch((e) => { console.error(e); process.exit(1); });
