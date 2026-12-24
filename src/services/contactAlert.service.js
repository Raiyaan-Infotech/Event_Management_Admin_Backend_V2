/**
 * Email alert for a new contact form message (2026-12-24). The bell is separate: it reads the
 * messages themselves (contactMessage.newest).
 *
 * The address is set by staff (Website Builder -> Contact Us -> New message alerts) and is empty
 * until then. Empty = no email. It never falls back to another address: this email carries a
 * customer's name, contact details and message.
 */
const { ContactAlertSetting } = require('../models');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');
const { MySqlRateLimitStore } = require('../middleware/rateLimitStore');
const contacts = require('./contactMessage.service');

const TRIGGER = 'contact_message_received';
const PER_HOUR = 10;
const EXCERPT = 300;
/** What Amazon SES takes: plain ASCII. A stranger's odd address must not make the whole alert fail. */
const EMAIL_RE = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;
const isEmail = (v) => v.length <= 190 && v.indexOf('@') <= 64 && EMAIL_RE.test(v);

/** Alerts per company per hour, counted in MySQL so both PM2 copies share it. */
const sentThisHour = new MySqlRateLimitStore('contact-alert');
sentThisHour.init({ windowMs: 60 * 60 * 1000 });

const adminUrl = () => String(process.env.ADMIN_PORTAL_URL
    || (process.env.NODE_ENV === 'development' ? 'http://localhost:3002' : 'https://admin.eventinvit.in')).trim().replace(/\/+$/, '');

const getEmail = async (companyId) => {
    const row = await ContactAlertSetting.findByPk(companyId, { attributes: ['email'] });
    return { email: row?.email || '' };
};

const saveEmail = async (companyId, value, userId) => {
    const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (email && !isEmail(email)) throw ApiError.badRequest('Please enter one valid email address, or leave it empty to send no emails.');
    const before = await getEmail(companyId);
    await ContactAlertSetting.upsert({ company_id: companyId, email: email || null, updated_by: userId });
    return { before, after: { email } };
};

const shorten = (text) => {
    const chars = [...String(text)];
    return chars.length > EXCERPT ? `${chars.slice(0, EXCERPT).join('').trimEnd()}…` : text;
};

const send = async (message) => {
    const { email: to } = await getEmail(message.company_id);
    if (!to) return;
    const code = contacts.code(message.id);
    const { totalHits, resetTime } = await sentThisHour.increment(String(message.company_id));
    if (totalHits > PER_HOUR) {
        logger.warn(`[contact alert] ${code}: no email, ${PER_HOUR} alerts were already sent this hour (company ${message.company_id})`);
        return;
    }
    const tz = await contacts.portalTimeZone(message.company_id);
    const replyTo = isEmail(message.email) ? message.email : undefined;
    const result = await require('./notificationEmail.service').sendTriggerEmail(TRIGGER, {
        to,
        companyId: message.company_id,
        replyTo,
        replyNote: replyTo && 'Reply to this email to write straight to the person who sent the message.',
        values: {
            contact_code: code,
            contact_name: message.name,
            contact_email: message.email,
            contact_phone: message.phone || 'Not given',
            contact_subject: message.subject || 'Not given',
            contact_message: shorten(message.message),
            received_on: contacts.csvDate(message.created_at, tz),
            message_link: `${adminUrl()}/admin/contact?message=${message.id}`,
            limit_note: totalHits === PER_HOUR
                ? `This is alert number ${PER_HOUR} this hour. More messages before ${contacts.csvDate(resetTime, tz)} show only in the admin portal.` : '',
        },
    });
    if (result.status !== 'sent') logger.error(`[contact alert] ${code}: email ${result.status}: ${result.reason}`);
};

/** Starts after the caller is done: the visitor never waits for it and never sees it fail. */
const notifyNew = (message) => {
    setImmediate(() => send(message).catch((err) => logger.error(`[contact alert] ${contacts.code(message.id)}: ${err.message}`)));
};

module.exports = { getEmail, saveEmail, notifyNew, PER_HOUR };
