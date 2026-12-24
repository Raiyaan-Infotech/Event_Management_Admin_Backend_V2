const { Sequelize, Event, WebsiteClient } = require('../models');
const { fullNumber, splitFull } = require('../utils/phone');

const { Op, fn, col, where: sqlWhere } = Sequelize;

/**
 * An event's ORGANIZER as a person who can sign in (decided by Jamal,
 * 2026-10-13).
 *
 * The client who owns an event (`events.website_client_id`) names ONE
 * organizer for it: the name, photo and phone on the Organizer page
 * (`events.organizer`, `organizer_image`, `contact_phone`). The holder of that
 * phone number is to manage the event — everything except deleting it or
 * creating new ones, and never the owner's billing.
 *
 * `events.organizer_client_id` is the link: the `website_clients` account that
 * number belongs to. It is kept by this file, never typed by anybody:
 *
 *   - when the organizer's number is saved on an event  → [syncEvent]
 *   - when that number signs in                         → [claimForClient]
 *   - when it signs in for the first time and has no account yet
 *                                                       → [createFromEvent]
 *
 * NULL = nobody but the owner. An event whose organizer number is the owner's
 * own stays NULL: the owner already has every right.
 *
 * This file only MAKES the link. What the linked account may then do is
 * `middleware/eventOrganizerAccess.js`: requests about an event they organise
 * run as its owner.
 */

/** The access middleware caches who organises what for a minute. */
const forgetAccess = () => require('../middleware/eventOrganizerAccess').forget();

/** The national number (last 10 digits) of whatever was typed; null if none. */
const nationalOf = (raw) => {
    const digits = String(raw || '').replace(/\D/g, '');
    return digits.length >= 7 ? digits.slice(-10) : null;
};

/** "+91" from "+91 98846 99435"; India when no country code was typed. */
const dialOf = (raw) => {
    const digits = String(raw || '').replace(/\D/g, '');
    return digits.length > 10 ? `+${digits.slice(0, -10)}` : '+91';
};

/** `contact_phone` without the marks people type in a number. */
const PLAIN_PHONE = ['-', '(', ')'].reduce((e, c) => fn('REPLACE', e, c, ''), fn('REPLACE', col('contact_phone'), ' ', ''));

/**
 * Events of one tenant whose contact number ends with [digits], each with its full number:
 * [{ event, full }], newest first. A contact number typed without a country code is read in the
 * OWNER's country. The owner is joined for the tenant: an account of one vendor must never be
 * handed an event of another because two people share a number.
 */
const eventsEndingWith = async (digits, vendorId) => {
    if (!digits || digits.length < 7) return [];
    const rows = await Event.findAll({
        where: sqlWhere(PLAIN_PHONE, { [Op.like]: `%${digits}` }),
        attributes: [
            'id', 'website_client_id', 'company_id', 'organizer', 'organizer_image',
            'contact_phone', 'organizer_client_id', 'subscription_plan_id',
        ],
        order: [['id', 'DESC']],
    });
    if (!rows.length) return [];

    const owners = await WebsiteClient.unscoped().findAll({
        where: { id: [...new Set(rows.map((e) => e.website_client_id))] },
        attributes: ['id', 'vendor_id', 'dial_code'],
        raw: true,
    });
    const ownerOf = new Map(owners.map((o) => [Number(o.id), o]));
    return rows
        .filter((e) => Number(ownerOf.get(Number(e.website_client_id))?.vendor_id) === Number(vendorId))
        .map((event) => ({ event, full: fullNumber(ownerOf.get(Number(event.website_client_id)).dial_code, event.contact_phone) }));
};

/**
 * Events whose contact number is exactly [number], country code included (2026-12-24: the last ten
 * digits were enough before, so a foreign number with the same ending got in). A number without a
 * country code is read as +91.
 */
const eventsForNumber = async (number, vendorId) => {
    const full = fullNumber(null, number);
    if (!full) return [];
    const found = await eventsEndingWith(splitFull(full).national.slice(-7), vendorId);
    return found.filter((f) => f.full === full).map((f) => f.event);
};

/**
 * The key of a contact person's row in contact_person_logins: the bare number for India (as those
 * rows always were), the full number for any other country, so two countries never share a code.
 */
const loginKeyOf = (full) => (/^\+91\d{10}$/.test(full) ? full.slice(3) : full);

/**
 * ── CONTACT PERSON = THE EVENT'S CONTACT (Jamal, 2026-10-26) ─────────────
 * One event has one contact person, kept ON THE EVENT (organizer,
 * contact_phone, contact_*). They are not clients: no website_clients row is
 * made for them (the accounts the 2026-10-13 version created were removed by
 * tools/apply-contact-person-logins.js). Who runs which event is read from the
 * event's contact mobile each time — `events.organizer_client_id` is no longer
 * written or read. A number that IS a client (or a participant) signs in as
 * itself and also gets the events it is the contact of.
 */

/* ── Presence: "Online" in the chat = active in the app lately ───────────── */

const ONLINE_MS = 3 * 60 * 1000;
const TOUCH_EVERY_MS = 60 * 1000;
const touched = new Map();

/**
 * Remember that [mobile] used the app just now (one write a minute at most).
 * Kept per number in contact_person_logins — a contact person has no client
 * row. Never throws: presence must not break a request.
 */
const touchPresence = (mobile, vendorId) => {
    const national = nationalOf(mobile);
    if (!national || !vendorId) return;
    const key = `${vendorId}:${national}`;
    const last = touched.get(key) || 0;
    if (Date.now() - last < TOUCH_EVERY_MS) return;
    touched.set(key, Date.now());
    const { ContactPersonLogin } = require('../models');
    ContactPersonLogin.findOrCreate({
        where: { vendor_id: vendorId, mobile: national },
        defaults: { vendor_id: vendorId, mobile: national },
    })
        .then(([row]) => row.update({ last_seen_at: new Date() }))
        .catch(() => null);
};

/** Whether [mobile] used the app in the last few minutes. */
const isOnline = async (mobile, vendorId) => {
    const national = nationalOf(mobile);
    if (!national || !vendorId) return false;
    const { ContactPersonLogin } = require('../models');
    const row = await ContactPersonLogin.findOne({
        where: { vendor_id: vendorId, mobile: national },
        attributes: ['last_seen_at'],
        raw: true,
    });
    return Boolean(row?.last_seen_at && Date.now() - new Date(row.last_seen_at).getTime() < ONLINE_MS);
};

/** An event's contact number changed: drop the cached "who runs what". */
const syncEvent = async (event) => {
    if (event) forgetAccess();
    return null;
};

/** How many events [client]'s number is the contact person of (not their own). */
const claimForClient = async (client) => {
    if (!client) return 0;
    const events = await eventsForNumber(fullNumber(client.dial_code, client.mobile), client.vendor_id);
    return events.filter((e) => Number(e.website_client_id) !== Number(client.id)).length;
};

/**
 * The contact person behind a number with NO account: who they are, taken
 * from the newest event that names them. Null when no event has the number.
 *
 * `full` is the EVENT's number. The login code is sent there and the session is tied to it, so a
 * number typed without a country code may be matched by its ending: it only picks whom to ask.
 */
const contactPersonFor = async (mobile, vendorId) => {
    const typed = String(mobile || '').trim();
    let full = fullNumber(null, typed);
    let events = await eventsForNumber(full, vendorId);
    if (!events.length && !typed.startsWith('+')) {
        const found = await eventsEndingWith(typed.replace(/\D/g, '').replace(/^0+/, ''), vendorId);
        const numbers = new Set(found.map((f) => f.full));
        if (numbers.size !== 1) return null;
        [full] = numbers;
        events = found.map((f) => f.event);
    }
    if (!full || !events.length) return null;
    const newest = events[0];
    const { dialCode, national } = splitFull(full);
    return {
        full,
        mobile: national,
        dialCode,
        vendorId: Number(vendorId),
        companyId: newest.company_id ?? null,
        name: String(newest.organizer || '').trim() || 'Contact Person',
        photo: newest.organizer_image || null,
        events: events.length,
        ownerId: Number(newest.website_client_id) || null,
        planId: Number(newest.subscription_plan_id) || null,
    };
};

/**
 * The plan of the account that owns the contact person's (newest) event —
 * shown on their Home (Jamal, 2026-10-28: "he belongs to that plan"). Display
 * only: the caller's `subscription_plan_id` stays null, so nothing is unlocked.
 */
const ownerPlanOf = async (cp) => {
    if (!cp?.ownerId) return null;
    const { SubscriptionPlan } = require('../models');
    const owner = await WebsiteClient.unscoped().findByPk(cp.ownerId, {
        attributes: ['id', 'subscription_plan_id'],
        raw: true,
    });
    // Plans are per event (2026-12-16): an owner with no account plan shows the event's own plan.
    const planId = owner?.subscription_plan_id || cp.planId;
    if (!planId) return null;
    return SubscriptionPlan.findByPk(planId, {
        attributes: ['id', 'name', 'plan_code'],
        raw: true,
    });
};

/** contactPersonCaller(cp).toJSON() with the owner's plan joined. */
const contactPersonProfile = async (cp) => ({
    ...contactPersonCaller(cp).toJSON(),
    plan: await ownerPlanOf(cp).catch(() => null),
});

/**
 * The stand-in for `req.websiteClient` when a contact person (no account) is
 * signed in: id 0, so everything that is the CALLER's own (billing, phone
 * book, their own events) is empty, and their events come through
 * eventOrganizerAccess by the number. `toJSON()` is what /me returns.
 */
const contactPersonCaller = (cp) => {
    const plain = {
        id: 0,
        name: cp.name,
        email: null,
        dial_code: cp.dialCode || '+91',
        mobile: cp.mobile,
        avatar_url: cp.photo || null,
        vendor_id: cp.vendorId,
        company_id: cp.companyId ?? null,
        subscription_plan_id: null,
        plan: null,
        is_active: 1,
        is_contact_person: true,
        mobile_confirmed: true,
        mobile_confirm_needed: false,
    };
    return { ...plain, mobile_full: cp.full, toJSON: () => ({ ...plain }), get: () => ({ ...plain }) };
};

module.exports = {
    syncEvent,
    claimForClient,
    contactPersonFor,
    contactPersonCaller,
    contactPersonProfile,
    touchPresence,
    isOnline,
    // Exported for the tests.
    nationalOf,
    dialOf,
    eventsForNumber,
    loginKeyOf,
};
