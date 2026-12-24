/**
 * The public website's contact form (2026-12-23). No login, so nothing the sender claims is
 * trusted: the company comes from the page's own address (the browser's Origin header), the
 * category must be that company's, and only the fields below are read.
 */
const { sequelize, Sequelize, ContactMessage } = require('../models');
const ApiError = require('../utils/apiError');
const { resolveSite } = require('./companyPublicSite.service');
const alerts = require('./contactAlert.service');

const EMAIL_RE = /^[^\s@<>"',;:\\]+@[^\s@<>"',;:\\]+\.[^\s@<>"',;:\\]{2,}$/;
const LIMITS = { name: 150, email: 190, phone: 25, message: 5000 };
const LOCAL = new Set(['localhost', '127.0.0.1']);

// Control characters out (a line break in a name could reach an email header).
const oneLine = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : '');

const siteOf = async ({ origin, devSite }) => {
    let host = '';
    try { host = new URL(origin).hostname; } catch { /* no usable Origin */ }
    // On a developer's machine every site is "localhost", so only there the page may name its site.
    const local = LOCAL.has(host) && process.env.NODE_ENV === 'development' && oneLine(devSite);
    const site = local ? await resolveSite({ slug: local }) : host && await resolveSite({ host });
    if (!site || site.status !== 'published' || Number(site.is_active) !== 1) {
        throw ApiError.notFound('This website is not available, so the message was not sent.');
    }
    return site;
};

const read = (body) => {
    const v = { name: oneLine(body.name), email: oneLine(body.email).toLowerCase(), phone: oneLine(body.phone) };
    v.message = typeof body.message === 'string' ? body.message.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim() : '';
    const wrong = (m) => { throw ApiError.validationError(m); };
    if (!v.name) wrong('Please enter your full name.');
    if (!v.email) wrong('Please enter your email address.');
    if (!v.message) wrong('Please type your message.');
    for (const [key, max] of Object.entries(LIMITS)) if (v[key].length > max) wrong(`Your ${key === 'phone' ? 'phone number' : key} is too long (at most ${max} characters).`);
    if (!EMAIL_RE.test(v.email)) wrong('Please enter a valid email address.');
    const digits = v.phone.replace(/\D/g, '');
    if (v.phone && (!/^[+\d\s().-]+$/.test(v.phone) || digits.length < 7 || digits.length > 15)) wrong('Please enter a valid phone number.');
    return v;
};

const submit = async (body, { origin }) => {
    // Bot trap: people never see this field. A plain refusal, never a pretended success.
    if (body.website) throw ApiError.badRequest('Your message could not be sent. Please try again.');
    const values = read(body);
    const site = await siteOf({ origin, devSite: body.dev_site });
    const scope = { companyId: site.company_id };
    const [[settings], [category]] = await Promise.all([
        sequelize.query('SELECT contact_form_enabled FROM company_website_contact_settings WHERE company_id = :companyId ORDER BY id ASC LIMIT 1',
            { replacements: scope, type: Sequelize.QueryTypes.SELECT }),
        body.category_id ? sequelize.query('SELECT id, name FROM company_website_contact_categories WHERE id = :id AND company_id = :companyId AND is_active = 1',
            { replacements: { ...scope, id: Number(body.category_id) || 0 }, type: Sequelize.QueryTypes.SELECT }) : [],
    ]);
    if (settings && Number(settings.contact_form_enabled) === 0) throw ApiError.forbidden('This website is not taking messages right now.');
    if (body.category_id && !category) throw ApiError.validationError('Please choose a subject from the list.');
    const message = await ContactMessage.create({
        ...values, phone: values.phone || null, company_id: site.company_id, website_id: site.id, category_id: category?.id || null, subject: category?.name || null, status: 'new',
    });
    alerts.notifyNew(message);
};

module.exports = { submit };
