/**
 * Reply via Email to a row of an inbox (2026-12-23). Uses the project's own sender
 * (emailSender.sendDirect: Amazon SES when set in env, else a saved Email Configuration) and
 * keeps every reply. One-way (2026-12-24): no Reply-To, and with Amazon SES only its no-reply
 * sender, so a customer's answer reaches nobody.
 */
const { EmailConfig, EmailTemplate, sequelize, Sequelize } = require('../../models');
const ApiError = require('../../utils/apiError');
const { cleanHtml } = require('../../utils/sanitizeHtml');
const emailSender = require('../emailSender.service');
const sesMailer = require('../sesMailer.service');
const logger = require('../../utils/logger');

const NOT_SET_UP = 'Email sending is not set up yet. Add an Email Configuration (or the Amazon SES settings) first.';
const BODY_MAX = 200000;

const { escapeHtml } = require('../../utils/escapeHtml');
const fill = (tpl, values) => String(tpl || '').replace(/{{\s*(\w+)\s*}}/g, (all, key) => (key in values ? values[key] : ''));

const asSender = (id, email) => ({ id: String(id), email, no_reply: /^(no|do-?not)-?reply/i.test(email) });

/**
 * Addresses a reply can really be sent from. Empty = email is not set up. A saved Email
 * Configuration is somebody's real mailbox, which would get the answers: only without SES.
 */
const senders = async (companyId) => {
    if (sesMailer.isConfigured()) return [asSender('ses', sesMailer.fromEmail())];
    const configs = await EmailConfig.findAll({
        where: { company_id: companyId, is_active: 1 }, attributes: ['id', 'from_email', 'is_default'], order: [['is_default', 'DESC'], ['id', 'ASC']],
    });
    return configs.filter((c) => c.from_email).map((c) => asSender(c.id, c.from_email));
};

/** The contact page of the company's own website; null when the site has no address of its own. */
const contactPage = async (companyId) => {
    const [site] = await sequelize.query(
        "SELECT slug, custom_domain FROM company_websites WHERE company_id = :companyId AND status = 'published' AND is_active = 1 ORDER BY id ASC LIMIT 1",
        { replacements: { companyId }, type: Sequelize.QueryTypes.SELECT },
    );
    const root = String(process.env.PUBLIC_SITE_ROOT_DOMAINS || '').split(',').map((d) => d.trim()).find((d) => d.includes('.'));
    const host = site?.custom_domain || (site?.slug && root ? `${site.slug}.${root}` : '');
    return /^[a-z0-9.-]+$/i.test(host) ? `https://${host}/contact` : null;
};

/** Last line of every reply: it is one-way (Jamal, 2026-12-24). */
const oneWayLine = async (companyId) => {
    const url = await contactPage(companyId);
    const form = url ? `<a href="${url}">contact form</a>` : 'contact form';
    return `<p style="margin-top:24px;font-size:13px;color:#6b7280">This mailbox is not monitored, so please do not reply to this email. To contact us again, use the ${form} on our website.</p>`;
};

/** @param contacts what ./messages.js built. */
const build = (contacts) => {
    const { kind } = contacts;
    const { Reply, fk } = kind;

    /** An app account may have no email address. */
    const withEmail = async (companyId, id) => {
        const contact = await contacts.find(companyId, id);
        if (!contact.email) throw ApiError.badRequest('This person gave no email address. Please call them instead.');
        return contact;
    };

    /** What the Reply via Email popup needs: To, From choices, templates already filled for this person. */
    const options = async (companyId, id) => {
        const contact = await withEmail(companyId, id);
        const [from, templates] = await Promise.all([
            senders(companyId),
            EmailTemplate.findAll({
                where: { company_id: companyId, type: 'template', is_active: 1 }, attributes: ['id', 'name', 'slug', 'subject', 'body'], order: [['name', 'ASC']], limit: 100,
            }),
        ]);
        const subject = kind.replySubject(contact);
        const values = { name: contact.name, first_name: contact.name.split(/\s+/)[0], email: contact.email, subject };
        const safe = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, escapeHtml(v)]));
        return {
            to: contact.email,
            subject: `Re: ${subject}`.slice(0, 200),
            senders: from,
            not_set_up: from.length ? null : NOT_SET_UP,
            templates: templates.map((t) => ({
                id: t.id, name: t.name, is_default: t.slug.startsWith('contact_enquiry_response'), subject: fill(t.subject, values).slice(0, 200), body: cleanHtml(fill(t.body, safe)),
            })),
        };
    };

    const send = async (companyId, id, body, files, userId) => {
        const contact = await withEmail(companyId, id);
        const subject = contacts.text(body.subject, 'Subject', { max: 200, required: true }).replace(/[\r\n]+/g, ' ');
        // The editor writes <strike>, which the cleaner does not know; <s> is the same thing.
        const html = cleanHtml(String(body.body || '').replace(/<(\/?)strike>/gi, '<$1s>'));
        if (html.length > BODY_MAX) throw ApiError.badRequest('This message is too long.');
        if (!sesMailer.htmlToText(html).trim() && !/<img/i.test(html)) throw ApiError.badRequest('Please write a message.');
        const from = await senders(companyId);
        if (!from.length) throw ApiError.serviceUnavailable(NOT_SET_UP);
        const sender = from.find((s) => s.id === String(body.from));
        if (!sender) throw ApiError.badRequest('Please choose who the email is from.');

        // Saved first: an email that went out is never missing from the history.
        const reply = await Reply.create({
            [fk]: contact.id, to_email: contact.email, from_email: sender.email, subject, body: html,
            attachments: files.map((f) => ({ name: f.originalname, size: f.size })), created_by: userId,
        });
        let result;
        try {
            result = await emailSender.sendDirect({
                to: contact.email,
                subject,
                body: html + await oneWayLine(companyId),
                companyId,
                configId: sender.id === 'ses' ? undefined : Number(sender.id),
                noReplyTo: true,
                attachments: files.map((f) => ({ filename: f.originalname, content: f.buffer, contentType: f.mimetype })),
            });
        } catch (err) {
            await reply.update({ status: 'failed', error: String(err.message).slice(0, 500) });
            // The provider's own words can name accounts and hosts: kept in the row and the log only.
            logger.logError(err);
            throw new ApiError('The email could not be sent, so nothing was sent to this person. Please check the email settings and try again.', 502);
        }
        await reply.update({ status: 'sent', provider_message_id: result.messageId || null });
        if (!contact.opened_at) await contacts.markOpened(contact.id);
        await contacts.addEvent(contact.id, 'reply_sent', { reply_id: reply.id, subject, to: contact.email }, userId);
        if (String(body.set_awaiting) === 'true' && contact.status !== 'awaiting_reply') {
            await contacts.setStatus(companyId, contact.id, { status: 'awaiting_reply' }, userId);
        }
        return { id: reply.id, to: contact.email };
    };

    return { options, send };
};

module.exports = { build };
