/**
 * The enquiry form of the mobile app (2026-12-28), opened from an ad on Home. Who is asking comes
 * from the signed-in account, never from the form. The lead goes to the company whose ads the app
 * shows, whatever company the participant's events are in.
 */
const { sequelize, Sequelize, Lead, EventCategory, WebsiteClient } = require('../models');
const ApiError = require('../utils/apiError');
const { zonedToUtc, zonedDay, addDays } = require('../utils/zonedTime');
const { fullNumber } = require('../utils/phone');
const leads = require('./lead.service');
const { APP_COMPANY_ID } = require('./appBanner.service');

const LOCATION_MAX = 255;
const MAX_DAYS_AHEAD = 3660;
/** The same enquiry again within this time is a second tap or a retry after a lost answer. */
const REPEAT_MINUTES = 10;

const categories = (where = {}) => EventCategory.findAll({
    where: { company_id: APP_COMPANY_ID, is_active: 1, ...where },
    attributes: ['id', 'name'],
    order: [['sort_order', 'ASC'], ['id', 'ASC']],
});

const formOptions = async () => ({ categories: await categories() });

const submit = async (clientId, body) => {
    const wrong = (message) => { throw ApiError.validationError(message); };
    const id = Number(body.event_category_id);
    const [category] = Number.isInteger(id) && id > 0 ? await categories({ id }) : [];
    if (!category) wrong('Please choose an event category from the list.');

    const day = typeof body.event_date === 'string' ? body.event_date : '';
    const tz = await leads.portalTimeZone(APP_COMPANY_ID);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !zonedToUtc(day, '00:00', tz)) wrong('Please choose the event date.');
    // A day of grace: it is already tomorrow, or still yesterday, where some phones are.
    const today = zonedDay(new Date(), tz);
    if (day < addDays(today, -1)) wrong('This date has already passed. Please choose a later date.');
    if (day > addDays(today, MAX_DAYS_AHEAD)) wrong('This date is too far away. Please choose an earlier date.');

    // Control characters out: the place is shown in lists, emails and the export.
    const place = typeof body.event_location === 'string' ? body.event_location.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : '';
    if (!place) wrong('Please enter the event location.');
    if (place.length > LOCATION_MAX) wrong(`The event location can have at most ${LOCATION_MAX} characters.`);

    await sequelize.transaction(async (transaction) => {
        // The lock makes two taps at once wait for each other, so the second finds the first.
        const client = clientId ? await WebsiteClient.findByPk(clientId, { transaction, lock: transaction.LOCK.UPDATE }) : null;
        if (!client) throw ApiError.forbidden('Please sign in with your own account to send an enquiry.');
        const enquiry = { company_id: APP_COMPANY_ID, website_client_id: client.id, event_category_id: category.id, event_date: day, event_location: place };
        const repeated = await Lead.findOne({
            where: { ...enquiry, created_at: { [Sequelize.Op.gte]: new Date(Date.now() - REPEAT_MINUTES * 60000) } },
            attributes: ['id'], transaction, paranoid: false,
        });
        if (repeated) return;
        const phone = fullNumber(client.dial_code, client.mobile);
        await Lead.create({
            ...enquiry, event_category: category.name, name: (client.name || '').trim().slice(0, 150) || phone || client.email || 'App participant', email: client.email || null, phone, status: 'new',
        }, { transaction });
    });
};

module.exports = { formOptions, submit };
