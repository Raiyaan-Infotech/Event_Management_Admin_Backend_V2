/**
 * Names and other typed values in emails, messages and previews are text, never markup
 * (2026-12-24): escaped once in HTML, untouched in subjects, WhatsApp and push. No server and no
 * mail; reads and writes nothing except one event with a guest for the previews, which it deletes.
 *
 *   node tests/message-escaping.test.js
 */
const { proveOff, blocked } = require('./helpers/offline');
const m = require('../src/models');
const sender = require('../src/services/emailSender.service');
const invites = require('../src/services/clientInvitationSend.service');
const messages = require('../src/services/clientMessage.service');
const templates = require('../src/services/notificationTemplate.service');
const { escapeHtml } = require('../src/utils/escapeHtml');

const TAG = `qa-escape-${Date.now()}`;
const EVIL = `Tom & "Ann" O'Neil <img src=x onerror=alert(1)>`;
const SAFE = 'Tom &amp; &quot;Ann&quot; O&#39;Neil &lt;img src=x onerror=alert(1)&gt;';
let passed = 0, failed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else { failed += 1; process.exitCode = 1; }
    console.info(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 600)}`);
};
const clean = (html) => !/<img src=x|onerror=alert\(1\)>/.test(html) && !/&amp;(amp|lt|gt|quot|#39);/.test(html);

(async () => {
    proveOff();
    ok('the shared escape covers & < > " and \'', escapeHtml(EVIL) === SAFE && escapeHtml(null) === '' && escapeHtml(0) === '0');

    /* Admin and vendor emails (welcome, password code, account on / off) */
    const vars = { user_name: EVIL, otp_code: '123456', x: '{{otp_code}}' };
    ok('system email body: escaped once', sender.replaceVariables('<p>Hi {{user_name}}</p>', vars, { html: true }) === `<p>Hi ${SAFE}</p>`);
    ok('system email subject: plain', sender.replaceVariables('Hi {{user_name}}', vars) === `Hi ${EVIL}`);
    ok('a value that looks like a placeholder is not filled in', sender.replaceVariables('{{x}}', vars, { html: true }) === '{{otp_code}}');
    ok('"$&" in a name stays as typed; an unknown placeholder stays', sender.replaceVariables('{{user_name}} {{nope}}', { user_name: 'A$&B' }) === 'A$&B {{nope}}');

    /* Invitations */
    const event = { id: 1, name: EVIL, host_one: EVIL, host_two: '', start_date: '2027-02-01', venue_map_link: 'https://maps.example.test/?q=a&z=1', qr_token: 'abc', contact_email: 'host@example.test' };
    const guest = { name: EVIL };
    for (const [kind, message] of [['HTML', '<p>Dear {guest_name} of {event_name}</p>'], ['plain', 'Dear {guest_name} of {event_name}']]) {
        const mail = invites.buildInviteEmail(event, guest, 'For {guest_name}', message);
        ok(`invitation email, ${kind} message: escaped once`, clean(mail.html) && mail.html.includes(`Dear ${SAFE}`), mail.html.slice(mail.html.indexOf('Dear'), mail.html.indexOf('Dear') + 200));
        ok(`...${kind}: the subject stays plain`, mail.subject === `For ${EVIL}`, mail.subject);
        const t = invites.buildTemplateEmail({ email_subject: 'x', email_heading: 'Hi {{guest_name}}', email_body: '<p>{{guest_name}} {{personal_message}}</p>', email_footer: '{{event_name}}' }, event, guest, message);
        ok(`...${kind}: the same from an admin template`, clean(t.html) && t.html.includes(SAFE), t.html.slice(-1500));
    }
    const link = invites.buildInviteEmail(event, guest, 'x', '<p><a href="{map_link}">Map</a> <a href="https://a.example.test/?b=1&amp;c=2">Site</a></p>').html;
    ok('a link in the message is escaped once and still works', link.includes('href="https://maps.example.test/?q=a&amp;z=1"') && link.includes('href="https://a.example.test/?b=1&amp;c=2"'), link.match(/href="[^"]*"/g));
    const typed = invites.buildInviteEmail(event, guest, 'x', '<p>https://a.example.test/"onmouseover="alert(1)</p>').html;
    ok('a typed address cannot add an attribute', !/<a [^>]*onmouseover/.test(typed), typed.match(/<a [^>]*>/g));
    ok('in-app, push and WhatsApp text stays plain', invites.renderInvite('Dear {guest_name}', { guest_name: EVIL }) === `Dear ${EVIL}`);

    /* Notification templates */
    const n = templates.buildEmailHtml({ email_heading: '{{a}}', email_body: '<b>{{a}}</b>', email_footer: '{{a}}', email_button_label: '{{a}}', email_button_url: 'https://x.example.test/?a=1&b=2' }, { a: EVIL }, { blank: true });
    ok('notification email: escaped once everywhere', clean(n) && n.includes(`<b>${SAFE}</b>`) && n.includes('href="https://x.example.test/?a=1&amp;b=2"'));

    /* Messages: the previews the portal shows as HTML */
    const client = await m.WebsiteClient.create({ name: EVIL, email: `${TAG}@example.test`, vendor_id: 1, company_id: 1, source: 'website', is_active: 1 });
    let ev;
    try {
        ev = await m.Event.create({ website_client_id: client.id, company_id: 1, name: TAG, status: 'upcoming', privacy: 'public', start_date: '2027-02-01', end_date: '2027-02-02' });
        await m.EventParticipant.create({ event_id: ev.id, website_client_id: client.id, name: EVIL, email: `${TAG}-g@example.test`, mobile: '6200000001' });
        const body = { event_id: ev.id, channel: 'email', audience: 'all', subject: 'Hi {full_name}', body: '<p>Dear {{full_name}} from {host_name}</p>' };
        const preview = (await messages.previewAudience(client, body)).preview;
        ok('message preview, email: name escaped, own markup kept', preview.rendered_for && preview.body === `<p>Dear ${SAFE} from ${SAFE}</p>` && preview.subject === `Hi ${EVIL}`, preview);
        const chat = (await messages.previewAudience(client, { ...body, channel: 'whatsapp', body: 'Dear {full_name}' })).preview;
        ok('message preview, WhatsApp: plain text', chat.body === `Dear ${EVIL}`, chat);
        const test = (await messages.sendTest(client, body)).preview;
        ok('test message preview: escaped', test.body.includes(`from ${SAFE}`), test);
    } finally {
        if (ev) {
            await m.sequelize.query('DELETE FROM event_participants WHERE event_id = ?', { replacements: [ev.id] });
            await m.sequelize.query('DELETE FROM events WHERE id = ?', { replacements: [ev.id] });
        }
        await m.sequelize.query('DELETE FROM website_clients WHERE id = ?', { replacements: [client.id] });
    }
    ok('nothing tried to leave this computer', blocked.length === 0, blocked);
})().catch((e) => { console.error('ERROR', e); process.exitCode = 1; }).finally(async () => {
    console.info(`\n${passed} passed, ${failed} failed`);
    await m.sequelize.close();
    process.exit();
});
