/**
 * Per-event plans (Jamal, 2026-11-19 — Create Event updated v4 designs).
 *
 * Every event is booked with ITS OWN plan: Check Availability → choose a plan (Free is offered
 * too) → the date is booked → Create Event. A booked date with no event yet is what the
 * dashboard's "Event Date Allotted — Create Your Event Now" card shows.
 *
 * A paid plan saves ONE successful payment row (clientBilling.savePayment) and the booking is
 * 'paid' at once (Jamal 2026-11-19: no pending). No gateway yet, so nothing is actually charged.
 * The client's account plan is NOT changed here.
 *
 * Plan limits per event are configured later ("plan config we do later").
 */
const { sequelize, Sequelize, EventBooking, Event } = require('../models');
const { Op } = Sequelize;
const ApiError = require('../utils/apiError');
const billing = require('./clientBilling.service');
const eventAvailability = require('./eventAvailability.service');

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const todayStr = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const present = (b) => ({
    id: b.id,
    start_date: b.start_date,
    end_date: b.end_date,
    plan: { id: b.subscription_plan_id, name: b.plan_name },
    amount: Number(b.amount),
    currency_code: b.currency_code,
    payment_status: b.payment_status,
    status: b.status,
    event_id: b.event_id,
    booking_type: b.end_date && b.end_date > b.start_date ? 'Multi Date Event' : 'Single Date Event',
    booked_at: b.created_at,
    used_at: b.used_at,
});

/** The client's bookings, newest first. ?status=reserved for the ones with no event yet. */
const listBookings = async (clientId, query = {}) => {
    const where = { website_client_id: clientId };
    if (['reserved', 'used', 'cancelled'].includes(query.status)) where.status = query.status;
    const rows = await EventBooking.findAll({ where, order: [['created_at', 'DESC']], limit: 100 });
    return rows.map(present);
};

/** One reserved booking of this client, or a 400 the portal can show. */
const getReservedBooking = async (clientId, bookingId, { transaction } = {}) => {
    const id = Number(bookingId);
    if (!Number.isInteger(id) || id <= 0) throw ApiError.badRequest('Booking not found.');
    const b = await EventBooking.findOne({ where: { id, website_client_id: clientId }, transaction, lock: transaction ? transaction.LOCK.UPDATE : undefined });
    if (!b) throw ApiError.badRequest('Booking not found.');
    if (b.status === 'used') throw ApiError.badRequest('An event has already been created for this booked date.');
    if (b.status !== 'reserved') throw ApiError.badRequest('This booking is no longer active.');
    return b;
};

const getBooking = async (clientId, bookingId) => {
    const b = await EventBooking.findOne({ where: { id: Number(bookingId) || 0, website_client_id: clientId } });
    if (!b) throw ApiError.notFound('Booking not found.');
    return present(b);
};

/**
 * Book a date with a plan.  body: { start_date, end_date?, plan_id, ...payment fields for a paid plan }
 * Free plan → reserved at once, no payment.  Paid plan → payment saved (successful) + reserved.
 */
/**
 * Has this client already booked a date with a Free plan? Counted on every booking that is
 * not cancelled (reserved or used), so the Free plan is one event per client (Jamal, 2026-12-16).
 */
const freePlanUsed = async (clientId, { transaction } = {}) => !!(await EventBooking.findOne({
    where: { website_client_id: clientId, payment_status: 'free', status: { [Op.ne]: 'cancelled' } },
    attributes: ['id'],
    transaction,
}));

const createBooking = async (clientId, body = {}) => {
    const start = String(body.start_date || '');
    if (!DATE_ONLY.test(start)) throw ApiError.badRequest('Please choose the event date.');
    const endRaw = String(body.end_date || '');
    const end = DATE_ONLY.test(endRaw) && endRaw > start ? endRaw : null;
    if (start < todayStr()) throw ApiError.badRequest('The event date cannot be in the past.');
    // Every event runs 1 to 7 days (Jamal, 2026-12-12) — the booking is that event's dates.
    const homeThemes = require('./homeScreenTemplate.service');
    if (end && homeThemes.eventDays(start, end) > homeThemes.MAX_EVENT_DAYS) {
        throw ApiError.badRequest(`An event can run for at most ${homeThemes.MAX_EVENT_DAYS} days. Please choose an end date within ${homeThemes.MAX_EVENT_DAYS} days of the start date.`);
    }

    const { client, subscription } = await billing.getCurrentSubscription(clientId);
    const plan = await billing.findPickablePlan(client, body.plan_id);
    const paid = Number(plan.price) > 0;
    // The Free plan once per client (Jamal, 2026-12-16): the plan list hides it after that,
    // and a direct call is refused here too.
    if (!paid && await freePlanUsed(clientId)) {
        throw ApiError.badRequest('You have already used the Free plan. Please choose another plan for this event.');
    }

    // The date must be open (configured, not full) — bookings and events share the slots.
    await eventAvailability.assertEventDatesBookable({ startDate: start, endDate: end, clientId });

    const booking = await sequelize.transaction(async (transaction) => {
        let payment = null;
        if (!paid) {
            // Checked again INSIDE the transaction, with this client's row locked: two taps on
            // "Book" at the same moment both passed the check above, and both would have saved a
            // Free booking. The lock makes the second wait until the first has committed, and then
            // it sees that booking and is refused.
            await sequelize.query('SELECT id FROM website_clients WHERE id = ? FOR UPDATE', {
                replacements: [clientId], transaction,
            });
            if (await freePlanUsed(clientId, { transaction })) {
                throw ApiError.badRequest('You have already used the Free plan. Please choose another plan for this event.');
            }
        }
        if (paid) {
            payment = await billing.savePayment({ clientId, client, subscription, plan, body, date: start, transaction });
        }
        const row = await EventBooking.create({
            website_client_id: clientId,
            company_id: client.company_id ?? null,
            start_date: start,
            end_date: end,
            subscription_plan_id: plan.id,
            plan_name: String(plan.name).slice(0, 120),
            amount: payment ? payment.amount.total : 0,
            currency_code: plan.currency_code || 'INR',
            payment_status: paid ? 'paid' : 'free',
            client_transaction_id: payment?.id ?? null,
            status: 'reserved',
        }, { transaction });
        return { row, payment };
    });

    const { notifyEmail, money } = require('./notificationEmail.service');
    const b = booking.row;
    const values = {
        client_name: client.name,
        plan_name: b.plan_name,
        event_date: b.end_date ? `${b.start_date} to ${b.end_date}` : b.start_date,
        booking_id: `BK-${b.id}`,
        amount: paid ? money(b.amount, b.currency_code) : 'Free',
        txn_id: booking.payment?.reference,
        card_last4: booking.payment?.method_label || booking.payment?.method_last4, // "UPI · x" / "Visa ending in 4242"
    };
    notifyEmail('booking_confirmed', { to: client.email, clientId: client.id, values });
    if (paid) notifyEmail('payment_success', { to: client.email, clientId: client.id, values });

    return { booking: present(booking.row), transaction: booking.payment };
};

/** clientEvent.createEvent, inside its transaction: the booking is spent by the new event. */
const markUsed = (booking, eventId, transaction) => booking.update({ status: 'used', event_id: eventId, used_at: new Date() }, { transaction });

/** Dashboard numbers: booked dates = reserved bookings + the client's events that hold a date. */
const summary = async (clientId) => {
    const [reserved, events] = await Promise.all([
        EventBooking.count({ where: { website_client_id: clientId, status: 'reserved' } }),
        Event.count({ where: { website_client_id: clientId } }),
    ]);
    return { reserved_bookings: reserved, total_booked_dates: reserved + events };
};

/*
 * Subscription page (Jamal, 2026-12-16): plans are per event, so the page lists every booked
 * date / event with ITS plan — no account plan. One row per live booking (reserved = no event
 * yet, used = its event) plus any older event made without a booking (plan read off the event).
 */
const PLAN_DETAIL_ATTRS = [
    'id', 'name', 'short_description', 'billing_cycle', 'currency_code', 'price', 'is_active',
    'max_guests_per_event', 'max_rsvp_per_event', 'max_photos', 'max_videos', 'storage_limit', 'storage_unit',
];
const limitOrNull = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

const eventStage = (e) => {
    if (!e) return null;
    if (e.status === 'draft' || e.status === 'cancelled') return e.status;
    const today = todayStr();
    const end = e.end_date || e.start_date;
    if (end && end < today) return 'completed';
    if (e.start_date && e.start_date <= today) return 'live';
    return 'upcoming';
};
const dateOnly = (v) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);

const eventPlans = async (clientId) => {
    const { SubscriptionPlan } = require('../models');
    const [bookings, events] = await Promise.all([
        EventBooking.findAll({ where: { website_client_id: clientId }, order: [['start_date', 'ASC'], ['id', 'ASC']] }),
        Event.findAll({
            where: { website_client_id: clientId },
            attributes: ['id', 'name', 'status', 'start_date', 'end_date', 'subscription_plan_id', 'created_at'],
            order: [['start_date', 'ASC']],
        }),
    ]);
    const live = bookings.filter((b) => b.status !== 'cancelled');
    const byId = new Map(events.map((e) => [e.id, e]));
    const shapeEvent = (e) => (e ? {
        id: e.id, name: e.name, status: e.status, stage: eventStage({ ...e.get(), start_date: dateOnly(e.start_date), end_date: dateOnly(e.end_date) }),
        start_date: dateOnly(e.start_date), end_date: dateOnly(e.end_date),
    } : null);

    const rows = live.map((b) => {
        const p = present(b);
        return {
            key: `b${b.id}`,
            booking: p,
            event: b.event_id ? shapeEvent(byId.get(b.event_id)) : null,
            // reserved = no event yet; event = made into an event; removed = its event was deleted.
            state: b.status === 'reserved' ? 'reserved' : (byId.has(b.event_id) ? 'event' : 'removed'),
            plan_id: p.plan.id, plan_name: p.plan.name,
            amount: p.amount, currency_code: p.currency_code, payment_status: p.payment_status,
            start_date: p.start_date, end_date: p.end_date, booked_at: p.booked_at,
        };
    });
    const linked = new Set(live.map((b) => b.event_id).filter(Boolean));
    for (const e of events) {
        if (linked.has(e.id)) continue;
        rows.push({
            key: `e${e.id}`, booking: null, event: shapeEvent(e), state: 'event',
            plan_id: e.subscription_plan_id ?? null, plan_name: null,
            amount: null, currency_code: null, payment_status: null,
            start_date: dateOnly(e.start_date), end_date: dateOnly(e.end_date), booked_at: e.created_at,
        });
    }
    rows.sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)));

    const planIds = [...new Set(rows.map((r) => r.plan_id).filter(Boolean))];
    const plans = planIds.length
        ? await SubscriptionPlan.findAll({ where: { id: planIds }, attributes: PLAN_DETAIL_ATTRS, paranoid: false })
        : [];
    const features = await Promise.all(plans.map((p) => billing.featuresForPlan(p.id)));
    const planMap = {};
    plans.forEach((p, i) => {
        planMap[p.id] = {
            id: p.id, name: p.name, short_description: p.short_description, billing_cycle: p.billing_cycle,
            currency_code: p.currency_code, price: Number(p.price) || 0, is_active: Number(p.is_active) === 1,
            limits: {
                guests: limitOrNull(p.max_guests_per_event), rsvps: limitOrNull(p.max_rsvp_per_event),
                photos: limitOrNull(p.max_photos), videos: limitOrNull(p.max_videos),
                storage: limitOrNull(p.storage_limit) ? `${p.storage_limit} ${p.storage_unit || 'GB'}` : null,
            },
            features: features[i],
        };
    });
    for (const r of rows) if (!r.plan_name && r.plan_id) r.plan_name = planMap[r.plan_id]?.name ?? null;

    const paid = live.filter((b) => b.payment_status === 'paid');
    return {
        summary: {
            booked_dates: live.length + rows.filter((r) => !r.booking).length,
            events_created: events.length,
            waiting: live.filter((b) => b.status === 'reserved').length,
            paid_plans: paid.length,
            paid_total: Number(paid.reduce((s, b) => s + Number(b.amount || 0), 0).toFixed(2)),
            currency_code: live[0]?.currency_code || 'INR',
        },
        rows,
        plans: planMap,
    };
};

module.exports = { freePlanUsed, listBookings, getBooking, createBooking, getReservedBooking, markUsed, summary, eventPlans };
