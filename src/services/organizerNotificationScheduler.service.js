const cron = require('node-cron');
const { Op, fn, col, literal } = require('sequelize');
const logger = require('../utils/logger');

/**
 * Message Templates that fire on a DATE, not on a click (admin Notification section).
 *
 * Each job runs once a day (India time) and picks the rows whose date matches today's
 * window exactly, so one row is sent once without a "sent" table:
 *
 *   07:00  event_day_reminder        event starts today, to the event's guests
 *   09:00  event_approaching         event starts in 7 days
 *          event_reminder_organizer  event starts tomorrow
 *          event_reminder            same, to the event's guests (in-app / push)
 *          event_started             event starts today
 *          event_summary             event ended yesterday
 *          booking_unused_reminder   booked date in 7 or 2 days, no event created on it
 *          plan_expiring             plan term ends in 7 days
 *          plan_expired              plan term ended yesterday
 *   20:00  event_ended               event ends today
 *          rsvp_daily_summary        RSVP answers came in today
 *          guest_added_digest        guests were added today
 *   hourly guest_reminder_due        an organizer's guest reminder fell due in the last hour
 *
 * Each send still obeys the template rules (active, channels ticked, per-event switch).
 * Started from server.js only — two schedulers would send everything twice.
 */

const TZ = 'Asia/Kolkata';
let tasks = [];

/** YYYY-MM-DD in India time, `offset` days from today. */
const istDate = (offset = 0) => {
    const d = new Date(Date.now() + offset * 86400000);
    return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
};

const mail = () => require('./notificationEmail.service');
const eventLink = (id) => `${mail().portalUrl()}/dashboard/events/${id}`;
const eventName = (e) => e.title || e.name || 'your event';
const dateText = (e) => (e.end_date && e.end_date !== e.start_date ? `${e.start_date} to ${e.end_date}` : e.start_date);

/** Live (not draft / cancelled) events matching `where`. */
const liveEvents = (where) => {
    const { Event } = require('../models');
    return Event.findAll({
        where: { status: 'upcoming', ...where },
        attributes: ['id', 'name', 'start_date', 'end_date', 'website_client_id', 'event_category_id'],
        raw: true,
    });
};

/** Guest numbers per event, one grouped query. */
const guestStats = async (eventIds) => {
    if (!eventIds.length) return new Map();
    const { EventParticipant } = require('../models');
    const rows = await EventParticipant.findAll({
        where: { event_id: { [Op.in]: eventIds } },
        attributes: [
            'event_id',
            [fn('COUNT', col('id')), 'total'],
            [fn('SUM', literal("CASE WHEN response_type = 'yes' THEN 1 ELSE 0 END")), 'yes'],
            [fn('SUM', literal("CASE WHEN response_type = 'no' THEN 1 ELSE 0 END")), 'no'],
            [fn('SUM', literal('CASE WHEN checked_in_at IS NOT NULL THEN 1 ELSE 0 END')), 'checked_in'],
        ],
        group: ['event_id'],
        raw: true,
    });
    return new Map(rows.map((r) => [Number(r.event_id), {
        total_guests: String(Number(r.total) || 0),
        confirmed: String(Number(r.yes) || 0),
        declined: String(Number(r.no) || 0),
        pending: String((Number(r.total) || 0) - (Number(r.yes) || 0) - (Number(r.no) || 0)),
        checked_in: String(Number(r.checked_in) || 0),
    }]));
};

const EMPTY_STATS = { total_guests: '0', confirmed: '0', declined: '0', pending: '0', checked_in: '0' };

/** Sends `key` for each event, with its guest numbers and `extra` values. */
const sendForEvents = async (key, events, extra = {}) => {
    const stats = await guestStats(events.map((e) => e.id));
    for (const e of events) {
        mail().notifyClient(key, e.website_client_id, {
            eventId: e.id,
            eventCategoryId: e.event_category_id,
            values: {
                event_name: eventName(e),
                event_date: dateText(e),
                event_link: eventLink(e.id),
                ...(stats.get(e.id) || EMPTY_STATS),
                ...(typeof extra === 'function' ? extra(e) : extra),
            },
        });
    }
    return events.length;
};

/**
 * "The event ends on day d" as a plain column test (end_date = d, or no end date and
 * start_date = d), so MySQL can use the date indexes. COALESCE(end_date, start_date) = d
 * meant the same but forced a scan of every event (performance, 2026-12-04).
 */
const endsOn = (d) => ({ [Op.or]: [{ end_date: d }, { end_date: null, start_date: d }] });

/* ── 07:00 ─────────────────────────────────────────────────────────────── */

/** "Today is the big day" to the guests of every live event starting today (Jamal, 2026-12-14). */
const earlyMorning = async () => {
    const guestTrigger = require('./notificationTrigger.service');
    const today = await liveEvents({ start_date: istDate(0) });
    for (const e of today) await guestTrigger.sendGuestTemplate('event_day_reminder', { eventId: e.id }).catch(() => null);
    return { event_day_reminder: today.length };
};

/* ── 09:00 ─────────────────────────────────────────────────────────────── */

const morning = async () => {
    const { EventBooking, ClientSubscription, SubscriptionPlan } = require('../models');
    const today = istDate(0);
    const out = {};

    out.event_approaching = await sendForEvents('event_approaching', await liveEvents({ start_date: istDate(7) }), { days_remaining: '7' });
    const tomorrow = await liveEvents({ start_date: istDate(1) });
    out.event_reminder_organizer = await sendForEvents('event_reminder_organizer', tomorrow);
    // Guests: "Reminder: <event> is Tomorrow!" on the template's ticked channels (in-app / push).
    const guestTrigger = require('./notificationTrigger.service');
    for (const e of tomorrow) await guestTrigger.sendGuestTemplate('event_reminder', { eventId: e.id }).catch(() => null);
    out.event_reminder = tomorrow.length;
    out.event_started = await sendForEvents('event_started', await liveEvents({ start_date: today }));
    out.event_summary = await sendForEvents('event_summary', await liveEvents(endsOn(istDate(-1))));

    // Booked a date, but no event is on it yet.
    const unused = await EventBooking.findAll({
        where: { status: 'reserved', event_id: null, start_date: { [Op.in]: [istDate(7), istDate(2)] } },
        attributes: ['id', 'website_client_id', 'start_date', 'end_date'],
        raw: true,
    });
    for (const b of unused) {
        mail().notifyClient('booking_unused_reminder', b.website_client_id, {
            values: { event_date: dateText(b), booking_id: `BK-${b.id}` },
        });
    }
    out.booking_unused_reminder = unused.length;

    // Plan term ending in 7 days / ended yesterday: the IST day as a time RANGE, so the
    // current_period_end index is used (DATE(CONVERT_TZ(...)) = day scanned every row).
    const subsOn = (day) => ClientSubscription.findAll({
        where: {
            current_period_end: {
                [Op.gte]: new Date(`${day}T00:00:00+05:30`),
                [Op.lt]: new Date(new Date(`${day}T00:00:00+05:30`).getTime() + 86400000),
            },
        },
        attributes: ['id', 'website_client_id', 'subscription_plan_id', 'current_period_end', 'status', 'cancel_at_period_end'],
        raw: true,
    });
    const planName = async (id) => (await SubscriptionPlan.findByPk(id, { attributes: ['name'] }).catch(() => null))?.name || 'your plan';
    const expiring = await subsOn(istDate(7));
    for (const s of expiring) {
        const name = await planName(s.subscription_plan_id);
        mail().notifyClient('plan_expiring', s.website_client_id, {
            values: { old_plan: name, plan_name: name, end_date: istDate(7) },
        });
    }
    out.plan_expiring = expiring.length;
    const expired = await subsOn(istDate(-1));
    for (const s of expired) {
        const name = await planName(s.subscription_plan_id);
        mail().notifyClient('plan_expired', s.website_client_id, {
            values: { plan_name: name, old_plan: name, end_date: istDate(-1) },
        });
    }
    out.plan_expired = expired.length;
    return out;
};

/* ── 20:00 ─────────────────────────────────────────────────────────────── */

const evening = async () => {
    const { EventParticipant, Guest } = require('../models');
    const { sequelize } = require('../models');
    const today = istDate(0);
    const out = {};
    // "Today" in India = [today 00:00 IST, tomorrow 00:00 IST).
    const from = new Date(`${today}T00:00:00+05:30`);
    const to = new Date(from.getTime() + 86400000);

    out.event_ended = await sendForEvents('event_ended', await liveEvents(endsOn(today)));

    // RSVP answers set today, per event (QA 2026-12-03: the digest said "RSVPs received: 0").
    // The response LOG is written only by the guest's own answer; the organizer's RSVP screen
    // (rsvp-board) sets responded_at on the participant, or rsvp_responded_at on a guest with
    // no participant row - exactly one of the two, so counting both never counts a person twice.
    const today_ = { [Op.gte]: from, [Op.lt]: to };
    const countBy = (Model, where) => Model.findAll({
        where, attributes: ['event_id', [fn('COUNT', col('id')), 'n']], group: ['event_id'], raw: true,
    }).catch(() => []);
    const [answeredP, answeredG] = await Promise.all([
        countBy(EventParticipant, { responded_at: today_, response_type: { [Op.in]: ['yes', 'no', 'maybe'] } }),
        countBy(Guest, { rsvp_responded_at: today_, event_id: { [Op.ne]: null } }),
    ]);
    const answeredMap = new Map();
    for (const r of [...answeredP, ...answeredG]) {
        const id = Number(r.event_id);
        if (id) answeredMap.set(id, (answeredMap.get(id) || 0) + (Number(r.n) || 0));
    }
    const rsvpEvents = answeredMap.size ? await liveEvents({ id: { [Op.in]: [...answeredMap.keys()] } }) : [];
    out.rsvp_daily_summary = await sendForEvents('rsvp_daily_summary', rsvpEvents);

    // Guests added today, per event: the event's GUEST LIST (guests table), not participants
    // (QA 2026-12-03: 10 guests added showed "New guests: 1" - the one participant).
    const added = await countBy(Guest, { created_at: today_, event_id: { [Op.ne]: null } });
    const addedMap = new Map(added.map((r) => [Number(r.event_id), Number(r.n) || 0]));
    const addedEvents = addedMap.size ? await liveEvents({ id: { [Op.in]: [...addedMap.keys()] } }) : [];
    out.guest_added_digest = await sendForEvents('guest_added_digest', addedEvents, (e) => ({
        guest_count: String(addedMap.get(e.id) || 0),
        responses_today: String(answeredMap.get(e.id) || 0),
        chat_link: `${mail().portalUrl()}/dashboard/guests`,
    }));
    return out;
};

/* ── hourly ────────────────────────────────────────────────────────────── */

const hourly = async () => {
    const { GuestReminder, EventParticipant, Event } = require('../models');
    // The hour that just ended, on whole hours, so a reminder falls in exactly one run.
    const to = new Date();
    to.setMinutes(0, 0, 0);
    const from = new Date(to.getTime() - 3600000);
    const due = await GuestReminder.findAll({
        where: { status: 'pending', due_at: { [Op.gte]: from, [Op.lt]: to } },
        attributes: ['id', 'website_client_id', 'participant_id', 'title'],
        raw: true,
    });
    for (const r of due) {
        const guest = r.participant_id
            ? await EventParticipant.findByPk(r.participant_id, { attributes: ['id', 'name', 'event_id'], raw: true })
            : null;
        const ev = guest ? await Event.findByPk(guest.event_id, { attributes: ['id', 'name', 'event_category_id'], raw: true }) : null;
        mail().notifyClient('guest_reminder_due', r.website_client_id, {
            eventId: ev?.id || null,
            eventCategoryId: ev?.event_category_id,
            link: guest ? `/dashboard/guests/${guest.id}` : '/dashboard/guests',
            values: {
                guest_name: guest?.name || 'your guest',
                event_name: ev ? eventName(ev) : '',
                reminder_note: r.title,
                chat_link: `${mail().portalUrl()}${guest ? `/dashboard/guests/${guest.id}` : '/dashboard/guests'}`,
            },
        });
    }
    return { guest_reminder_due: due.length };
};

const run = (label, job) => async () => {
    try {
        const out = await job();
        logger.info?.(`[organizer-notifications] ${label}: ${JSON.stringify(out)}`);
    } catch (err) {
        logger.warn?.(`[organizer-notifications] ${label} failed: ${err.message}`);
    }
};

const start = () => {
    if (tasks.length || process.env.ORGANIZER_NOTIFICATIONS_SCHEDULER === 'off') return;
    tasks = [
        cron.schedule('0 7 * * *', run('07:00', earlyMorning), { timezone: TZ }),
        cron.schedule('0 9 * * *', run('09:00', morning), { timezone: TZ }),
        cron.schedule('0 20 * * *', run('20:00', evening), { timezone: TZ }),
        cron.schedule('0 * * * *', run('hourly', hourly), { timezone: TZ }),
    ];
    console.log('Organizer notification scheduler started (07:00 / 09:00 / 20:00 IST + hourly)');
};

const stop = () => {
    tasks.forEach((t) => t.stop());
    tasks = [];
};

module.exports = { start, stop, earlyMorning, morning, evening, hourly, istDate };
