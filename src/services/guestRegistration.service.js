const bcrypt = require('bcryptjs');
const profileVisibility = require('../utils/profileVisibility');
const crypto = require('crypto');
const {
    Sequelize,
    sequelize,
    Event,
    EventParticipant,
    EventParticipantResponseLog,
    EventMenu,
    WebsiteClient,
    EventCategory,
    Guest,
    EventJoinRequest,
} = require('../models');
const { Op } = Sequelize;
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');
const eventQr = require('../utils/eventQr');
const relationshipOptions = require('./guestRelationshipOption.service');
const foodOptions = require('./guestFoodPreferenceOption.service');
const { OTP_TTL_SECONDS, OTP_MAX_ATTEMPTS } = require('./websiteClientOAuth.service');
const mobileCode = require('./mobileCode.service');
const { acceptAnyCode } = require('../utils/env');
const mobileProof = require('./mobileProof.service');
const { sendTarget } = require('../utils/phone');
// One definition of past/live/upcoming for the whole codebase. Imported rather
// than re-implemented: two copies of this rule drift, and the guest's card and
// the host's would then disagree about the same event on the same day.
const { deriveStatus } = require('./clientEvent.service');
const notificationTrigger = require('./notificationTrigger.service');
// Participants (event_participants) and the host's phone book (guests) — §581.
const participantService = require('./clientParticipant.service');
const guestService = require('./clientGuest.service');
const waitlist = require('./participantWaitlist.service');
const rsvpSettings = require('./clientRsvpSettings.service');
const participantSettings = require('./clientParticipantSettings.service');
const rsvpService = require('./clientRsvp.service');
const notifications = require('./clientNotification.service');
const clientPortalService = require('./clientPortal.service');

/**
 * Whether an event is collecting RSVPs right now.
 *
 * ON only when BOTH hold:
 *   - the event itself carries the `rsvp` menu (`events.menu_ids`), and
 *   - the host's plan grants `rsvp` on MOBILE today — the same gate the app's
 *     Explore grid and the portal sidebar use (`ownerGrantedMenuIds`).
 *
 * When OFF, the QR registration form does not ask for attendance, `join`
 * ignores any answer it is sent, and the RSVP tab refuses — so a host whose
 * plan has no RSVP never collects answers they have no screen to read.
 */
const rsvpEnabledFor = async (event) => {
    if (!event) return false;

    let menuIds = event.menu_ids;
    if (typeof menuIds === 'string') {
        try { menuIds = JSON.parse(menuIds); } catch { menuIds = []; }
    }
    if (!Array.isArray(menuIds) || !menuIds.length) return false;

    // Slugs are unique per company, so the same menu in another event category
    // gets a numeric suffix: RSVP is `rsvp`, `rsvp-2`… — any of them on the
    // event counts (the app's Explore grid strips the same suffix).
    // The event's menus and the owner's plan grants are independent reads —
    // fetched together (the grants are usually cached anyway).
    const [onEvent, granted] = await Promise.all([
        EventMenu.findAll({
            where: { id: { [Op.in]: menuIds.map(Number) }, is_active: 1 },
            attributes: ['id', 'slug'],
            raw: true,
        }),
        clientPortalService.eventGrantedMenuIds(event),
    ]);
    const rsvpIds = onEvent.filter((m) => /^rsvp(-\d+)?$/.test(m.slug)).map((m) => Number(m.id));
    if (!rsvpIds.length) return false;

    return rsvpIds.some((id) => granted.includes(id));
};

/**
 * Self-registration: a guest scans the invitation QR and joins the event.
 *
 * ── THE FLOW THIS BACKS ─────────────────────────────────────────────────────
 *   resolve  -> the app shows the event card and the two dropdowns
 *   otp      -> the "Verify" button beside the mobile field
 *   join     -> Confirm on the review step
 *
 * ── PARTICIPANTS ARE GUESTS ─────────────────────────────────────────────────
 * There is no separate membership table. The mobile app's own model says the
 * "Participants module (also reused by the Guests module)" — they are one
 * concept under two names, and `event_participants` already holds every field the
 * form collects. `participant_client_id` is what makes a guest row also an
 * account.
 *
 * ── THE QR TOKEN IS THE CAPABILITY, AND IT GATES EVERYTHING ─────────────────
 * All three steps are unauthenticated at the start — the whole point is that
 * the person has no account yet. What stops this being an open account factory
 * is that every step requires a QR token that decrypts: you cannot ask for an
 * OTP, and therefore cannot create an account, without holding a real
 * invitation. `resolveInvite` is also why the payload is NARROWED — see below.
 */

const DEFAULT_VENDOR_ID = 1;
const DEFAULT_COMPANY_ID = 1;

const digitsOnly = (value) => String(value ?? '').replace(/\D/g, '');

/**
 * The event as an UNAUTHENTICATED scanner may see it.
 *
 * ⚠ Deliberately narrow. `clientEvent.controller.js` decodeQr is behind a
 * session precisely because its payload carries `website_client_id` and
 * `subscription_plan_id`, and it says in as many words that a public scanner
 * "wants its own endpoint returning a narrowed payload, not this one made
 * public." This is that endpoint. Anything added here is readable by anyone who
 * photographs an invitation.
 */
const publicEvent = (event) => ({
    id: event.id,
    name: event.name,
    tagline: event.tagline,
    description: event.description,
    start_date: event.start_date,
    end_date: event.end_date,
    start_time: event.start_time,
    end_time: event.end_time,
    timezone: event.timezone,
    venue_name: event.venue_name,
    venue_address: event.venue_address,
    host_one: event.host_one,
    host_two: event.host_two,
    organizer: event.organizer,
    event_category_id: event.event_category_id,
    category_name: event.category?.name ?? null,
    // The event's own photo, for the guest's event card in the app.
    cover_image: event.cover_image ?? null,
    /*
      past / live / upcoming, computed from the dates.

      The stored `status` column is deliberately NOT sent: it only ever holds
      draft/upcoming/cancelled, so a guest reading it would file every event —
      including one that finished last month — under "upcoming". Sending
      nothing at all had the same effect, because the app falls back to
      upcoming for anything it cannot parse.
    */
    derived_status: deriveStatus(event),
    /*
      The row's last-modified stamp, for the app's offline sync.

      This allowlist is what a GUEST may see, and a timestamp is the one thing
      the app cannot work out for itself: it compares this against the
      `updated_at` on its own cached copy of the event to decide whether the
      saved copy is stale. Without it the app can only tell "cached / not
      cached" and would never know the host had changed the venue.

      Safe to expose: it says WHEN the row changed, never what changed or who
      changed it.
    */
    updated_at: event.updated_at ?? null,
});

/** Decode a QR token to a live event, or explain why not. */
const eventFromToken = async (token) => {
    if (!token) throw ApiError.badRequest('No QR token supplied.');

    const payload = eventQr.decrypt(String(token));
    // A wrong key, a truncated scan and a hand-edited code are indistinguishable
    // here and all mean the same thing to the caller.
    if (!payload) throw ApiError.badRequest('This QR code is not valid.');

    const expanded = eventQr.expandPayload(payload);
    if (!expanded.event_id) throw ApiError.badRequest('This QR code is not valid.');

    const event = await Event.findByPk(expanded.event_id, {
        include: [{ model: EventCategory, as: 'category', attributes: ['id', 'name'], required: false }],
    });
    if (!event) throw ApiError.notFound('That event no longer exists.');

    return event;
};

/*
  The RSVP form opens on "No Preference" (Jamal, 2026-10-14); its id travels as
  the default. The list itself is the admin's, unfiltered.
*/
const RSVP_DEFAULT_FOOD = 'no preference';
const foodKey = (name) => String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');

const rsvpDefaultFoodId = (options) => {
    const option = options.find((o) => foodKey(o.name) === RSVP_DEFAULT_FOOD);
    return option ? option.id : null;
};

/**
 * Step 1 — what the app needs to draw the form.
 *
 * The dropdowns come back WITH the event rather than from their own endpoint:
 * they depend on the event's category, so a second round trip would only be
 * able to ask for them by category id, which would mean handing the category
 * out first anyway.
 */
const resolveInvite = async (token) => {
    const event = await eventFromToken(token);
    const categoryId = event.event_category_id;

    const [relationships, foods, rsvpEnabled, capacity] = await Promise.all([
        relationshipOptions.listForCategory(categoryId, DEFAULT_COMPANY_ID),
        foodOptions.listForCategory(categoryId, DEFAULT_COMPANY_ID),
        rsvpEnabledFor(event),
        participantService.getParticipantStatus(event.id),
    ]);

    return {
        event: publicEvent(event),
        /*
          "Contact the organizer" on the invitation page (Jamal, 2026-12-31). Anybody holding the
          invitation link can read it. Kept out of `publicEvent`: every other reader of the event
          still gets no number or email.
        */
        organizer_contact: event.contact_phone || event.contact_email
            ? { phone: event.contact_phone || null, email: event.contact_email || null }
            : null,
        relationship_options: relationships.map((r) => ({ id: r.id, name: r.name })),
        food_preference_options: foods.map((r) => ({ id: r.id, name: r.name })),
        /** Whether the form should ask "Will you be attending?" — see rsvpEnabledFor. */
        rsvp_enabled: rsvpEnabled,
        /** What the join form's RSVP step asks (2026-12-30); null = no RSVP step. */
        rsvp_form: rsvpEnabled ? rsvpSettings.joinFormOf(event) : null,
        /*
          Whether the event has reached its participant limit (§578). A flag,
          not a refusal: the scanner is anonymous here, and somebody who already
          joined must still be able to re-scan. requestOtp refuses a NEW person.
        */
        participants_full: capacity.full,
        /*
          Private event (2026-12-17): only the host's guest list may join. A flag
          only — the scanner is anonymous here. After the mobile is verified the
          app asks /events/join/access whether THIS person is on the list.
        */
        is_private: event.privacy === 'private',
    };
};

/**
 * Find the account for a number, matching the way the login flow does.
 *
 * Stored numbers are the bare national form with `dial_code` held separately,
 * but people type "+91 98846 99435". The last-10 candidate is why an account
 * created here is later found by the login flow, and vice versa — the two must
 * agree or a guest would end up with two accounts for one phone.
 */
const findClientByMobile = async (mobile) => {
    const digits = digitsOnly(mobile);
    if (digits.length < 7 || digits.length > 15) {
        throw ApiError.badRequest('Please enter a valid mobile number.');
    }
    const candidates = [...new Set([digits, digits.slice(-10)])];

    return WebsiteClient.unscoped().findOne({
        where: { vendor_id: DEFAULT_VENDOR_ID, mobile: { [Op.in]: candidates } },
        attributes: { exclude: ['password'] },
    });
};

/**
 * Step 2a — issue a code, creating the account if this number is new.
 *
 * ⚠ This is the ONE route in the system that creates a website_client without
 * an admin or a signup form, so the guard matters: the QR token is verified
 * FIRST, and a token that does not decrypt never reaches the create. Without
 * that this would be an open endpoint that manufactures accounts.
 *
 * An existing account is reused untouched — no rename, no reactivation. Someone
 * else's phone number must not become a way to edit their profile.
 */
const requestOtp = async ({ token, mobile, dial_code, name } = {}) => {
    const event = await eventFromToken(token); // capability check — throws if not a real invite

    /*
      Participant limit (§578), checked HERE — the first step that knows who is
      scanning — so a person who cannot join is told before an account is made
      or an OTP is sent. Someone already on the event is let through: a re-scan
      must never be refused for a place they already hold.
    */
    {
        const status = await participantService.getParticipantStatus(event.id);
        if (status.full) {
            const d = digitsOnly(mobile);
            const already = d.length >= 7
                ? await EventParticipant.count({ where: { event_id: event.id, mobile: { [Op.in]: [...new Set([d, d.slice(-10)])] } } })
                : 0;
            if (!already) throw ApiError.badRequest('Sorry, this event is full and cannot take more participants. Please contact the host.');
        }
    }

    const digits = digitsOnly(mobile);
    let client = await findClientByMobile(mobile);
    let created = false;

    if (!client) {
        /*
          A SOFT-DELETED account may still hold this number.

          `findClientByMobile` deliberately sees only live rows — a removed
          account must not be silently handed to whoever types its number, which
          is the same rule `assertEmailFree` follows for addresses. But the
          number is still occupied as far as the database is concerned:
          `uniq_website_client_mobile` covers the whole table, not the paranoid
          view. Creating here would therefore fail with a raw
          SequelizeUniqueConstraintError, which reaches the guest as a 500 and
          tells them nothing.

          Checked explicitly so the answer is a sentence instead, matching the
          wording the signup and admin paths already use.
        */
        const removed = await WebsiteClient.findOne({
            where: {
                vendor_id: DEFAULT_VENDOR_ID,
                mobile: { [Op.in]: [...new Set([digits, digits.slice(-10)])] },
            },
            attributes: ['id'],
            paranoid: false,
        });
        if (removed) {
            throw ApiError.badRequest(
                'An account with this mobile number was removed previously. '
                + 'Please contact us to restore it.',
            );
        }

        client = await WebsiteClient.create({
            vendor_id: DEFAULT_VENDOR_ID,
            company_id: DEFAULT_COMPANY_ID,
            // `name` is NOT NULL. The form collects it in the same step, but the
            // Verify button can be pressed before it is typed, so the number
            // stands in and `join` fills the real name once it has one.
            name: String(name || '').trim() || digits,
            email: null,
            dial_code: dial_code || '+91',
            mobile: digits.length > 10 ? digits.slice(-10) : digits,
            source: 'website',
            is_active: 1,
        });
        created = true;
    } else if (Number(client.is_active) !== 1) {
        // Blocked or deactivated stays that way; an invitation does not lift it.
        throw ApiError.forbidden('Your account is not active. Please contact us.');
    }

    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const otpHash = await bcrypt.hash(code, 10);

    // `hooks: false` so the model's beforeUpdate password hook cannot fire on a
    // row loaded without its password.
    await client.update(
        {
            otp_hash: otpHash,
            ...mobileProof.sentPatch(mobileProof.fullOf(client), otpHash),
            otp_expires_at: new Date(Date.now() + OTP_TTL_SECONDS * 1000),
            otp_attempts: 0,
        },
        { hooks: false },
    );

    // To the number on the account, not the typed one: see requestLoginOtp (websiteClient.service).
    const delivery = await mobileCode.sendSignInCode({
        ...sendTarget(mobileProof.fullOf(client)),
        code,
        purpose: 'registration',
        forget: () => client.update({ otp_hash: null, otp_sent_to: null, otp_expires_at: null }, { hooks: false }),
    });

    return { expires_in: OTP_TTL_SECONDS, ...delivery, account_created: created };
};

/**
 * Step 2b — check the code.
 *
 * ⚠ OTP_ACCEPT_ANY makes the code decorative: with it on, ANY value passes.
 * Only the right code sets `mobile_verified`; let in by the switch, the number
 * stays as it was (2026-12-24: it used to be marked verified either way).
 */
const verifyOtp = async ({ mobile, otp } = {}) => {
    const client = await findClientByMobile(mobile);
    if (!client) throw ApiError.badRequest('Please request a code first.');

    const code = digitsOnly(otp);

    if (!client.otp_hash || !client.otp_expires_at) {
        throw ApiError.badRequest('Please request a code first.');
    }
    if (new Date(client.otp_expires_at).getTime() < Date.now()) {
        throw ApiError.badRequest('That code has expired. Please request a new one.');
    }
    if (client.otp_attempts >= OTP_MAX_ATTEMPTS) {
        throw ApiError.badRequest('Too many incorrect attempts. Please request a new code.');
    }

    const proves = await mobileProof.codeProves(client, code);
    const matches = acceptAnyCode() || proves || (code.length === 6 && (await bcrypt.compare(code, client.otp_hash)));

    if (!matches) {
        // Counted BEFORE the throw, or the cap is decorative.
        await client.update({ otp_attempts: client.otp_attempts + 1 }, { hooks: false });
        throw ApiError.badRequest('That code is not correct.');
    }

    if (acceptAnyCode() && !proves) {
        logger.warn?.(
            `[OTP] OTP_ACCEPT_ANY is on — accepted an unchecked registration code for website_client ${client.id}`,
        );
    }

    await client.update(
        {
            otp_hash: null,
            otp_sent_to: null,
            otp_expires_at: null,
            otp_attempts: 0,
            // Untouched under the bypass: a 1 written there would outlive the switch.
            ...(proves ? { mobile_verified: 1 } : {}),
            last_login_at: new Date(),
        },
        { hooks: false },
    );
    if (proves) await mobileProof.recordProof(client);

    const signedIn = await WebsiteClient.findByPk(client.id);
    signedIn.unprovedSession = !proves; // kept on the session row, see mobileProof.service
    return signedIn;
};

// ── PRIVATE EVENTS (Jamal, 2026-12-17) ─────────────────────────────────────
//
// A private event is joined only by people the host put on its guest list.
// Someone else who gets hold of the QR (forwarded, leaked) verifies their
// mobile, is told "This is a private event", and may send a Request to join:
// the portal's Add Guest fields plus why they want to attend. The request is
// SAVED ONLY — the organizer app (not built yet) will approve it, which makes
// them a guest, after which they join as a participant like any invited guest.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * May this signed-in person join this event? Public events: always. Private:
 * the host themself, someone already a participant (a re-scan, or a row the
 * host added) or a guest on this event's list, matched by mobile.
 */
const privateAccess = async (event, client) => {
    if (event.privacy !== 'private') return { allowed: true };
    if (Number(client.id) === Number(event.website_client_id)) return { allowed: true };
    const d = digitsOnly(client.mobile);
    const candidates = [...new Set([d, d.slice(-10)])].filter(Boolean);
    // All three at once (one round trip of waiting, not two). The request row is
    // only needed when the person is not let in, but asking for it alongside
    // costs nothing extra and saves a whole round trip when they are not.
    const [participant, guest, request] = await Promise.all([
        EventParticipant.findOne({
            where: {
                event_id: event.id,
                [Op.or]: [
                    { participant_client_id: client.id },
                    ...(candidates.length ? [{ mobile: { [Op.in]: candidates } }] : []),
                ],
            },
            attributes: ['id'],
        }),
        d ? guestService.eventGuestFor(event.website_client_id, d, event.id) : null,
        EventJoinRequest.findOne({
            where: { event_id: event.id, requester_client_id: client.id },
            attributes: ['status', 'created_at'],
        }),
    ]);
    if (participant || guest) return { allowed: true };
    return { allowed: false, request_status: request?.status ?? null, requested_at: request?.created_at ?? null };
};

/** POST /client/events/join/access — the app asks this right after the mobile is verified. */
const joinAccess = async (client, { token } = {}) => {
    const event = await eventFromToken(token);
    const access = await privateAccess(event, client);
    return {
        event: publicEvent(event),
        is_private: event.privacy === 'private',
        allowed: access.allowed,
        request_status: access.request_status ?? null,
        requested_at: access.requested_at ?? null,
    };
};

/**
 * POST /client/events/join/request — save a Request to join a private event.
 * Same fields as the portal's Add Guest form (Full Name, Mobile, Email; the
 * Group is the host's choice) plus why they want to attend. The mobile is the
 * VERIFIED one on the session, never the form's. A second request while one is
 * pending updates it rather than adding another row.
 */
const requestToJoin = async (client, payload = {}) => {
    const event = await eventFromToken(payload.token);
    if (event.privacy !== 'private') {
        throw ApiError.badRequest('This event is open to everyone. You can join it directly.');
    }
    const access = await privateAccess(event, client);
    if (access.allowed) {
        throw ApiError.badRequest('You are already on the guest list. You can join this event directly.');
    }
    if (access.request_status === 'declined') {
        throw ApiError.forbidden('The host has declined your request to join this event.');
    }

    const name = String(payload.name || '').trim().replace(/\s+/g, ' ');
    const email = String(payload.email || '').trim().toLowerCase();
    const reason = String(payload.reason || '').trim();
    const errors = {};
    if (!name) errors.name = 'Full name is required.';
    else if (name.length > 200) errors.name = 'Full name is too long.';
    if (!email) errors.email = 'Email is required.';
    else if (!EMAIL_RE.test(email) || email.length > 255) errors.email = 'Enter a valid email address.';
    if (!reason) errors.reason = 'Please tell the host why you would like to attend.';
    else if (reason.length > 500) errors.reason = 'Please keep it under 500 characters.';
    if (Object.keys(errors).length) {
        throw ApiError.badRequest(Object.values(errors)[0], errors);
    }

    const d = digitsOnly(client.mobile);
    const fields = {
        name,
        email,
        reason,
        dial_code: client.dial_code || '+91',
        mobile: d.length > 10 ? d.slice(-10) : d,
        status: 'pending',
    };
    const key = { event_id: event.id, requester_client_id: client.id };
    let existing = await EventJoinRequest.findOne({ where: key });
    let row;
    if (existing) {
        row = await existing.update(fields);
    } else {
        try {
            row = await EventJoinRequest.create({ ...fields, ...key, website_client_id: event.website_client_id });
        } catch (e) {
            // A double tap: the other request created the row between our look-up
            // and this insert (uq_join_request_event_person). Update that row instead
            // of answering "already exists" to someone who did nothing wrong.
            if (e.name !== 'SequelizeUniqueConstraintError') throw e;
            existing = await EventJoinRequest.findOne({ where: key });
            row = await existing.update(fields);
        }
    }

    // A placeholder account name (the number) becomes the real one.
    const accountName = String(client.name || '').trim();
    if (!accountName || accountName === d) {
        await WebsiteClient.update({ name }, { where: { id: client.id }, hooks: false })
            .catch((e) => logger.error?.('[guestRegistration.requestToJoin] name update failed:', e.message));
    }

    return {
        event: publicEvent(event),
        request_status: row.status,
        requested_at: row.created_at,
        updated: Boolean(existing),
    };
};

/** What the guest said maps onto BOTH enums, which track different things. */
const RESPONSE_TO_STATUS = {
    yes: 'accepted',
    no: 'declined',
    maybe: 'pending',
};

/**
 * Step 3 — write the guest row.
 *
 * ── THE MOBILE COMES FROM THE ACCOUNT, NEVER THE BODY ───────────────────────
 * The number that was OTP-verified is the one on `client`. Reading it from the
 * form instead would let someone verify their own number and then register
 * under somebody else's.
 *
 * ── AN EXISTING ROW IS UPDATED, NOT DUPLICATED ──────────────────────────────
 * Hosts import guest lists, so the person scanning is usually already on it.
 * Matching is by mobile within THIS event, so the Participant List shows one
 * Mohammed Ali, with the answers he gave attached to the row the host made.
 *
 * `invite_source` is NOT overwritten on that path: the model defines it as how
 * this person FIRST came in, so a guest the host added by WhatsApp stays
 * 'whatsapp' even though they completed the form by QR.
 *
 * ── ⚠ ON AN EXISTING ROW, ONLY WHAT WAS SENT IS WRITTEN ──────────────────────
 * The returning-participant path (a re-scan) posts the token and nothing else.
 * This used to write every field regardless, so a re-scan set the RSVP back to
 * "none", party size to 1, and blanked food, relationship and notes — wiping
 * the guest's answer in the portal. Now a field absent from the body is left
 * as it is.
 *
 * ── ONE RSVP PER EVENT ──────────────────────────────────────────────────────
 * An answer already on the row is never replaced here — the same rule as
 * `submitMyRsvp`. Only the host can clear it (portal: RSVP -> reset), after
 * which the guest may answer again.
 *
 * ── THE ANSWER CAN COME WITH THE JOIN (2026-12-30) ──────────────────────────
 * The app's form asks "Will you be attending?" again. The organizer's RSVP
 * Settings decide here as on the RSVP screen, but an answer they do not allow
 * (switched off, deadline gone by, not on offer) is left out instead of
 * refusing the join. `rsvp` in the result says what is really stored. App
 * versions that send no answer are asked when they open the event, as before.
 *
 * ── JOINED BY EMAIL (2026-12-24, eventJoinEmail.service) ────────────────────
 * `account` is null for a brand-new person: `opts.createClient(transaction)`
 * makes the account in the same transaction as the participant row. An account
 * without a mobile is matched by its id, and the number typed on the form goes
 * to `unverified_mobile`, never to `mobile` (utils/participantMobile.js).
 */
const join = async (account, payload = {}, opts = {}) => {
    let client = account || { id: null, name: payload.name, mobile: null };
    const givenEvent = opts.event || null;
    // `givenEvent`: the waiting list replaying a join (its QR may have been
    // reissued since, so it is stored by id, not by token).
    const event = givenEvent ?? await eventFromToken(payload.token);

    // Private event: only the host's guest list gets in (Jamal, 2026-12-17).
    // Anyone else is sent to Request to join — see requestToJoin.
    if (event.privacy === 'private' && !(await privateAccess(event, client)).allowed) {
        throw ApiError.forbidden('This is a private event. Only guests invited by the host can join.');
    }

    const clientDigits = digitsOnly(client.mobile);
    const candidates = [...new Set([clientDigits, clientDigits.slice(-10)])].filter(Boolean);

    /** This person's row on the event: by their proven mobile, else by their account. */
    const ownRow = async (transaction) => (candidates.length
        ? await EventParticipant.findOne({
            where: { event_id: event.id, mobile: { [Op.in]: candidates } }, transaction,
        })
        : null) ?? (client.id
        ? await EventParticipant.findOne({
            where: { event_id: event.id, participant_client_id: client.id }, order: [['id', 'DESC']], transaction,
        })
        : null);
    const existing = await ownRow();
    // Blocked by the organizer (2026-11-04): no way back in by scanning again.
    if (existing && existing.is_blocked) {
        throw ApiError.forbidden('You cannot join this event. Please contact the organizer.');
    }
    // Read BEFORE the row is updated below (which links it to this account):
    // true only when this account had already joined — a re-scan.
    const alreadyJoined = Boolean(existing)
        && Number(existing.participant_client_id) === Number(client.id);


    // An event that is not collecting RSVPs stores NO answer, whatever the body
    // says — an older app build, or a hand-made request, must not write an RSVP
    // the host's plan has no screen for. See rsvpEnabledFor.
    const rsvpOn = await rsvpEnabledFor(event);
    const form = rsvpOn ? rsvpSettings.joinFormOf(event) : null;

    const response = form?.response_options.includes(payload.response_type)
        ? payload.response_type
        : 'none';

    // "No. of Guests with you" counts people BROUGHT — so the party is them
    // plus that many. Storing it as party_size directly would undercount every
    // booking by one head. It is part of the RSVP answer, so it is ignored too
    // when RSVP is off, when the organizer does not ask for it, and for a "no"
    // (nobody comes, so a head count would inflate every total).
    const extra = form?.allow_guest_count && response !== 'no' ? Math.max(0, Math.min(255, Number(payload.guest_count) || 0)) : 0;

    // A new row takes every field (with its defaults); an existing one only
    // what the body actually carries — see the header.
    const sent = (k) => payload[k] !== undefined && payload[k] !== null && String(payload[k]).trim() !== '';
    const take = (k) => !existing || sent(k);

    const alreadyAnswered = Boolean(existing) && existing.response_type !== 'none';
    // The party size belongs to the answer, so it moves only with it: the
    // re-scan path always posts `guest_count: 0`.
    const writeAnswer = !existing || (response !== 'none' && !alreadyAnswered);

    const before = snapshotAnswer(existing);

    const fields = { participant_client_id: client.id };
    if (take('name')) fields.name = String(payload.name || '').trim() || existing?.name || client.name;
    if (take('title')) fields.title = payload.title ? String(payload.title).slice(0, 30) : (existing?.title ?? null);
    if (take('gender')) fields.gender = ['male', 'female', 'other'].includes(payload.gender) ? payload.gender : null;
    if (take('relationship')) {
        fields.relationship = payload.relationship ? String(payload.relationship).slice(0, 60) : null;
        fields.relationship_option_id = payload.relationship_option_id || null;
    }
    if (take('email')) {
        fields.email = payload.email ? String(payload.email).trim().toLowerCase() : existing?.email ?? null;
    }
    if (take('food_preference')) {
        fields.dietary_preference = payload.food_preference
            ? String(payload.food_preference).slice(0, 255)
            : null;
        fields.food_preference_option_id = payload.food_preference_option_id || null;
    }
    if (take('special_request')) {
        fields.special_requirements = payload.special_request
            ? String(payload.special_request).slice(0, 500)
            : null;
    }
    if (take('photo')) {
        fields.photo = payload.photo ? String(payload.photo).slice(0, 500) : existing?.photo ?? null;
    }
    // An account with no proven mobile: what they typed is for the organizer to read only.
    const typedMobile = digitsOnly(payload.mobile);
    if (!clientDigits && !existing?.mobile && typedMobile.length >= 7 && typedMobile.length <= 15) {
        fields.unverified_mobile = typedMobile.length > 10 ? typedMobile.slice(-10) : typedMobile;
        fields.dial_code = /^\+\d{1,4}$/.test(String(payload.dial_code || '')) ? payload.dial_code : '+91';
    }
    // The message goes with the answer, so one already given keeps its own.
    if (take('message') && !alreadyAnswered) fields.notes = payload.message ? String(payload.message).slice(0, 500) : null;
    if (writeAnswer) {
        Object.assign(fields, {
            plus_one: extra > 0 ? 1 : 0,
            plus_one_count: extra,
            party_size: extra + 1,
            response_type: response,
            // With RSVP off nobody is being asked, so "invited" — not "pending",
            // which would read as an answer still to come.
            rsvp_status: RESPONSE_TO_STATUS[response] ?? (rsvpOn ? 'pending' : 'invited'),
            responded_at: response === 'none' ? null : new Date(),
        });
        if (response !== 'none' && form.allow_relationship && rsvpSettings.SIDES.includes(payload.rsvp_side)) {
            fields.rsvp_side = payload.rsvp_side;
        }
    }

    // Two ways in (Jamal, 2026-12-17 — replaces the 2026-11-03 rule that made
    // every joiner a guest too):
    //  - INVITED: the host added them as a guest and sent the invitation; they
    //    scan it and register. The guest with this mobile is LINKED, so that
    //    guest's status turns Confirmed / Declined.
    //  - DIRECT: anyone else who scans the event QR (on the day, a forwarded
    //    card, a leak). They are a PARTICIPANT ONLY — no guest is created, they
    //    never appear in the Guests list and Max Guests does not apply.
    const provenEmail = opts.provenEmail || (Number(client.email_verified) === 1 ? client.email : null);
    const invitedGuest = (existing?.guest_id || alreadyJoined)
        ? null
        : (await guestService.eventGuestFor(event.website_client_id, clientDigits, event.id)
            // Invited by email and joined by email: the same person, so the same line on the
            // guest list. Only a PROVEN address counts, never one typed on the form.
            ?? await guestService.eventGuestForEmail(event.website_client_id, provenEmail, event.id));

    let guest;
    let sameTap = false;
    if (existing) {
        guest = await sequelize.transaction(async (transaction) => {
            if (invitedGuest) fields.guest_id = invitedGuest.id;
            await existing.update(fields, { transaction }); // invite_source untouched — see the header
            return existing;
        });
    } else {
        // A scanner is a PARTICIPANT, not a phone-book guest (§572), so Max
        // Guests does not apply. Max RSVP per event = max participants (§578) —
        // checked with the event row locked so two people scanning at once
        // cannot both take the last place.
        guest = await sequelize.transaction(async (transaction) => {
            // Confirm tapped twice: the event row makes the second wait here, then it finds the first's row.
            await Event.findByPk(event.id, { attributes: ['id'], transaction, lock: transaction.LOCK.UPDATE });
            const twin = await ownRow(transaction);
            if (twin) {
                sameTap = true;
                return twin;
            }
            await participantService.assertParticipantCapacity(event.id, 1, {
                transaction,
                message: 'Sorry, this event is full and cannot take more participants. Please contact the host.',
            });
            if (opts.createClient) {
                client = await opts.createClient(transaction);
                fields.participant_client_id = client.id;
            }
            return EventParticipant.create({
                ...fields,
                event_id: event.id,
                // The HOST, denormalised from the event — not the participant.
                website_client_id: event.website_client_id,
                // The invited guest with this mobile; null for a direct joiner.
                guest_id: invitedGuest?.id ?? null,
                company_id: event.company_id ?? DEFAULT_COMPANY_ID,
                dial_code: fields.dial_code || client.dial_code || '+91',
                // NULL, not '': "no mobile" must never equal another row's "no mobile".
                mobile: (clientDigits.length > 10 ? clientDigits.slice(-10) : clientDigits) || null,
                invite_source: opts.source || 'qr',
                invited_at: new Date(),
            }, { transaction });
        });
    }

    // Fill a placeholder account name once a real one exists, but never rename
    // an account that already has one — a guest form is not a profile editor.
    const accountName = String(client.name || '').trim();
    const clientUpdates = {};
    if (fields.name && (!accountName || accountName === clientDigits)) {
        clientUpdates.name = fields.name;
    }
    if (fields.photo && !client.avatar_url) {
        clientUpdates.avatar_url = fields.photo;
    }
    // Email and gender given on a join become the account's when it has none,
    // so the NEXT event's form is prefilled (Jamal's live run, 2026-12-16: the
    // second QR join came up with no email and no gender). Never overwritten.
    if (fields.email && !String(client.email || '').trim()) {
        // Emails are unique per vendor: skip it when another account has it.
        const taken = await WebsiteClient.count({
            where: { vendor_id: client.vendor_id, email: fields.email, id: { [Op.ne]: client.id } },
            paranoid: false,
        });
        if (!taken) clientUpdates.email = fields.email;
    }
    if (fields.gender && !client.gender) {
        clientUpdates.gender = fields.gender;
    }
    if (Object.keys(clientUpdates).length > 0) {
        // The join is already saved; a profile top-up must not turn it into an error.
        await WebsiteClient.update(clientUpdates, { where: { id: client.id }, hooks: false })
            .catch((e) => logger.error?.('[guestRegistration.join] account update skipped:', e.message));
    }

    if (!sameTap && writeAnswer && fields.response_type !== 'none') {
        await recordGuestAnswer(guest, before, fields, client.id);
        tellGuestOfAnswer(guest, event.id, client.id);
    }

    // Trigger Welcome Invitation (checks client portal on/off pref) — on a
    // FIRST join only. Scanning the QR of an event this account already joined
    // just reopens it; no push again (Jamal, 2026-10-28). A row the host added
    // and this account claims for the first time still counts as a first join.
    if (!alreadyJoined && !sameTap) {
        notificationTrigger.triggerWelcomeInvitation({
            event,
            guest,
            client,
            companyId: event.company_id,
        }).catch((err) => {
            logger.error?.('[guestRegistration.join] Welcome invitation trigger error:', err.message);
        });
    }

    // In — no longer waiting (a no-op when they never were).
    await waitlist.dequeue(event.id, client.id);

    return {
        event: publicEvent(event),
        guest,
        created: !existing && !sameTap,
        rsvp: { response_type: guest.response_type, party_size: Number(guest.party_size) || 1, notes: guest.notes ?? null },
    };
};

/** Is there a place for this account (null = a new person)? Someone already on the event keeps theirs. */
const assertRoomFor = async (event, client) => {
    const status = await participantService.getParticipantStatus(event.id);
    if (!status.full) return;
    const d = digitsOnly(client?.mobile);
    const already = client && await EventParticipant.count({
        where: {
            event_id: event.id,
            [Op.or]: [
                { participant_client_id: client.id },
                ...(d.length >= 7 ? [{ mobile: { [Op.in]: [...new Set([d, d.slice(-10)])] } }] : []),
            ],
        },
    });
    if (!already) throw ApiError.badRequest('Sorry, this event is full and cannot take more participants. Please contact the host.');
};

/** Helper to match participant by participant_client_id OR mobile number */
const participantWhereForClient = async (clientId, eventId = null, viewer = null) => {
    // `viewer`: the client row the auth middleware already read — reused when
    // it is this client, which saves a round trip.
    const client = viewer && Number(viewer.id) === Number(clientId)
        ? viewer
        : await WebsiteClient.findByPk(clientId, { attributes: ['id', 'mobile'] });
    const clientDigits = digitsOnly(client?.mobile);
    const candidates = clientDigits ? [...new Set([clientDigits, clientDigits.slice(-10)])].filter((d) => d.length >= 7) : [];
    const condition = candidates.length > 0
        ? {
            [Op.or]: [
                { participant_client_id: clientId },
                { mobile: { [Op.in]: candidates } },
            ],
        }
        : { participant_client_id: clientId };
    // A blocked participant (2026-11-04) is no longer a member anywhere.
    return eventId ? { event_id: eventId, is_blocked: false, ...condition } : { is_blocked: false, ...condition };
};

/**
 * The events this person is a participant of — the app's My Events for a guest.
 *
 * Distinct from the events they OWN, which is `events.website_client_id`. A
 * host who also scanned somebody else's invitation legitimately appears in both.
 */
/**
 * Invited by the organizer = in My Events without scanning (Jamal, 2026-12-09).
 * The organizer put this mobile on an event's Guests list and sent the
 * invitation, but this account never scanned the QR, so there is no
 * participant row and the event was missing from the app. Such a guest is
 * joined here through the same `join` as a scan (block, capacity and Welcome
 * rules all apply), with no RSVP answer — they answer it in the app.
 * Drafts and cancelled events are left out. Never fails My Events.
 */
const joinInvitedEvents = async (clientId, viewer) => {
    try {
        const client = viewer && Number(viewer.id) === Number(clientId) && viewer.mobile
            ? viewer
            : await WebsiteClient.findByPk(clientId);
        const digits = digitsOnly(client?.mobile).slice(-10);
        if (!client || digits.length < 7) return 0;
        // guests.mobile_key (indexed, ensureGuestMobileKey.js): this used to read the whole guests table.
        const invited = await Guest.findAll({
            where: { event_id: { [Op.ne]: null }, invited_at: { [Op.ne]: null }, mobile_key: digits },
            attributes: ['id', 'event_id', 'invite_channels'],
        });
        if (!invited.length) return 0;
        const eventIds = [...new Set(invited.map((g) => g.event_id))];
        const [have, events] = await Promise.all([
            EventParticipant.findAll({
                where: { event_id: { [Op.in]: eventIds }, [Op.or]: [{ participant_client_id: clientId }, { mobile: { [Op.in]: [digits, digitsOnly(client.mobile)] } }] },
                attributes: ['event_id'],
                paranoid: false,
            }),
            Event.findAll({ where: { id: { [Op.in]: eventIds }, status: 'upcoming' } }),
        ]);
        const skip = new Set(have.map((r) => r.event_id));
        let joined = 0;
        for (const event of events) {
            if (skip.has(event.id)) continue;
            const g = invited.find((x) => x.event_id === event.id);
            const ch = Array.isArray(g?.invite_channels) ? g.invite_channels[0] : null;
            try {
                const r = await join(client, {}, { event, source: ['whatsapp', 'email', 'sms'].includes(ch) ? ch : 'manual' });
                if (!r.waiting) joined += 1;
            } catch (err) {
                // Full / blocked: they can still scan the QR and see the reason.
                logger.info?.(`[guestRegistration.myEvents] invited guest ${clientId} not auto-joined to event ${event.id}: ${err.message}`);
            }
        }
        return joined;
    } catch (err) {
        logger.error?.('[guestRegistration.myEvents] invited-guest check failed:', err.message);
        return 0;
    }
};

const myEvents = async (clientId, viewer = null) => {
    await joinInvitedEvents(clientId, viewer);
    const where = await participantWhereForClient(clientId, null, viewer);
    const rows = await EventParticipant.findAll({
        where,
        attributes: ['id', 'event_id', 'response_type', 'rsvp_status', 'party_size'],
        include: [{
            model: Event,
            as: 'event',
            include: [{ model: EventCategory, as: 'category', attributes: ['id', 'name'], required: false }],
        }],
        order: [['created_at', 'DESC']],
    });

    return rows
        .filter((r) => r.event)
        .map((r) => ({
            ...publicEvent(r.event),
            guest_id: r.id,
            response_type: r.response_type,
            rsvp_status: r.rsvp_status,
            party_size: r.party_size,
        }));
};

/* ── The guest's own RSVP ─────────────────────────────────────────────────── */

/**
 * The answer as it stood before a write, for the RSVP history. A row that does
 * not exist yet had no answer.
 */
function snapshotAnswer(guest) {
    return {
        response_type: guest?.response_type ?? 'none',
        party_size: guest?.party_size ?? 1,
        dietary_preference: guest?.dietary_preference ?? null,
        accommodation: guest?.accommodation ?? 'unknown',
        notes: guest?.notes ?? null,
    };
}

const RESPONSE_WORD = { yes: 'accepted', no: 'declined', maybe: 'replied maybe to' };

/**
 * What the portal sees when a GUEST answers: an RSVP History entry marked
 * `guest`, and a notification to the host.
 *
 * Neither may fail the answer itself — the guest row is already written, and
 * turning a failed log or notification into an error would tell the guest
 * their RSVP did not go through when it did.
 */
async function recordGuestAnswer(guest, before, data, participantClientId) {
    try {
        const prior = await EventParticipantResponseLog.count({ where: { participant_id: guest.id } });
        await rsvpService.logResponseChange(guest.website_client_id, guest, before, data, {
            first: prior === 0,
            source: 'guest',
            changedBy: participantClientId,
        });

        const after = data.response_type;
        if (['yes', 'no', 'maybe'].includes(after) && after !== before.response_type) {
            rsvpService.notifyRsvpReceived(guest.website_client_id, guest, after, () => notifications.notify(guest.website_client_id, {
                type: after === 'yes' ? 'rsvp_accepted' : after === 'no' ? 'rsvp_declined' : 'rsvp_maybe',
                title: 'New RSVP',
                body: `${guest.name} ${RESPONSE_WORD[after]} your invitation.`,
                eventId: guest.event_id,
                guestId: guest.id,
                link: `/dashboard/rsvps/${guest.id}`,
                meta: { response: after, source: 'guest' },
            }));
        }
    } catch (err) {
        logger.error?.('[guestRegistration.rsvp] history/notification not written:', err.message);
    }
}

/**
 * The guest's own copy of their answer, on the template's ticked channels (in-app / push):
 * "RSVP Confirmed" for yes and maybe, "RSVP Declined" for no (Jamal, 2026-12-14).
 */
function tellGuestOfAnswer(guest, eventId, clientId) {
    const response = String(guest.response_type);
    const guests = [{ id: guest.id, name: guest.name, participant_client_id: guest.participant_client_id || clientId }];
    if (['yes', 'maybe'].includes(response)) {
        notificationTrigger.notifyGuests('rsvp_confirmation', {
            eventId,
            guests,
            values: {
                rsvp_status: response === 'yes' ? 'Attending' : 'Maybe',
                guest_count: String(Number(guest.party_size) || 1),
            },
        });
    } else if (response === 'no') {
        notificationTrigger.notifyGuests('rsvp_declined', { eventId, guests, values: { rsvp_status: 'Not Attending' } });
    }
}

const presentMyRsvp = (guest) => ({
    guest_id: guest.id,
    name: guest.name,
    dial_code: guest.dial_code,
    mobile: guest.mobile,
    email: guest.email,
    response_type: guest.response_type,
    rsvp_status: guest.rsvp_status,
    party_size: Number(guest.party_size) || 1,
    special_requirements: guest.special_requirements,
    dietary_preference: guest.dietary_preference,
    food_preference_option_id: guest.food_preference_option_id || null,
    rsvp_side: guest.rsvp_side || null,
    relationship: guest.relationship || null,
    relationship_option_id: guest.relationship_option_id || null,
    notes: guest.notes,
    responded_at: guest.responded_at,
});

const eventIdOf = (raw) => {
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0) throw ApiError.notFound('Event not found.');
    return id;
};

/**
 * The signed-in person's RSVP for one event — the app's RSVP screen.
 *
 * Found by `participant_client_id`, never `website_client_id` (that is the
 * host). The host of the event has no guest row of their own, and is told so
 * rather than shown a 404: they can open their own event's RSVP tab.
 *
 * `can_respond` is the one-time rule stated once, here, so the app never has
 * to re-derive it: true only while no answer is on the row.
 */
const RSVP_EVENT_ATTRS = ['id', 'website_client_id', 'subscription_plan_id', 'menu_ids', 'event_category_id', 'end_date', 'rsvp_settings'];

const getMyRsvp = async (clientId, rawEventId, viewer = null) => {
    const eventId = eventIdOf(rawEventId);
    // The event does not depend on who is asking, so it is read beside the
    // client lookup — the guest and host paths both use this one row.
    const [where, event] = await Promise.all([
        participantWhereForClient(clientId, eventId, viewer),
        Event.findByPk(eventId, { attributes: RSVP_EVENT_ATTRS }),
    ]);

    const guest = await EventParticipant.findOne({ where });
    if (!guest) {
        const owned = event && Number(event.website_client_id) === Number(clientId) ? event : null;
        if (!owned) throw ApiError.notFound('You are not a guest of this event.');
        /*
          The HOST gets the guest's form as configured (Jamal, 2026-10-21) —
          the app's Quick View previews it. Still `is_host` and never
          `can_respond`: the host has no guest row, so there is nothing to
          answer (submitMyRsvp refuses them as before).
        */
        return { ...(await rsvpFormFor(owned)), is_host: true, can_respond: false, rsvp: null };
    }

    const form = await rsvpFormFor(event);
    return {
        ...form,
        is_host: false,
        can_respond: form.rsvp_enabled && !form.deadline_passed && guest.response_type === 'none',
        rsvp: presentMyRsvp(guest),
    };
};

/** The RSVP form an event asks its guests — switches, settings and options. */
const rsvpFormFor = async (event) => {
    /*
      Two switches, both must be on: the plan + the event's RSVP menu
      (`rsvpEnabledFor`), and the organizer's own Enable RSVP. `settings` is
      the form the organizer configured — which answers, whether to ask for a
      head count, special requests, and the groom / bride side + relationship.
    */
    const settings = rsvpSettings.settingsOf(event);
    const closed = rsvpSettings.deadlinePassed(settings);

    // The options are only fetched when the form will ask for them — and all
    // three reads go together, the RSVP switch check included.
    const [enabled, relationships, foods] = await Promise.all([
        rsvpEnabledFor(event),
        settings.allow_relationship
            ? relationshipOptions.listForCategory(event.event_category_id, DEFAULT_COMPANY_ID)
            : [],
        settings.allow_food_preference
            ? foodOptions.listForCategory(event.event_category_id, DEFAULT_COMPANY_ID)
            : [],
    ]);
    const rsvpOn = enabled && settings.enabled;

    return {
        rsvp_enabled: rsvpOn,
        deadline_passed: closed,
        settings,
        relationship_options: relationships.map((r) => ({ id: r.id, name: r.name })),
        food_preference_options: foods.map((r) => ({ id: r.id, name: r.name })),
        /** "No Preference" — the form starts on it when nothing is saved yet. */
        default_food_preference_option_id: rsvpDefaultFoodId(foods),
    };
};

/**
 * The event's PARTICIPANTS — guests who actually joined through the app
 * (`participant_client_id` set) — as a DIRECTORY, for anyone who is one
 * themselves.
 *
 * ── WHY THIS EXISTS ──────────────────────────────────────────────────────────
 * Jamal: "participant can view other participants list, and also family can
 * view also". Participants was host-only (§532), same reasoning as Guests: the
 * screen read `GET /client/guests`, the host's full register. But unlike
 * Guests — which is the host's private invite list, mobiles and emails
 * included — Participants only ever lists people who joined the event
 * themselves, and reaching this endpoint AT ALL already proves the caller is
 * one of them (`getEventForViewer` refuses a non-owner with no guest row
 * before `presentOne` is ever called — see its own comment). So any guest who
 * joined qualifies. (The Family list is a separate, organizer-typed table —
 * clientFamily.service — not derived from these rows.)
 *
 * ── FIELDS ────────────────────────────────────────────────────────────────
 * Name, photo, relationship, side and `rsvp_status`. The Participants screen is built around it (filter pills, the
 * status badge on every row); leaving it out would make every row read
 * "Pending" regardless of the real answer. Still no mobile, email or notes.
 */
const participantsDirectory = async (clientId, rawEventId, viewer = null) => {
    const eventId = eventIdOf(rawEventId);
    const where = await participantWhereForClient(clientId, eventId, viewer);

    // The list is read beside the access check and simply discarded when the
    // check refuses — a read, so nothing leaks, and the guest waits one round
    // trip instead of two.
    const [event, membership, guests] = await Promise.all([
        Event.findOne({ where: { id: eventId }, attributes: ['id', 'website_client_id', 'participant_settings'] }),
        EventParticipant.findOne({
            where,
            attributes: ['id'],
        }),
        EventParticipant.findAll({
            where: { event_id: eventId, participant_client_id: { [Op.ne]: null } },
            attributes: ['id', 'name', 'title', 'photo', 'relationship', 'mobile', 'email', 'participant_client_id', 'guest_id', 'is_blocked', 'is_hidden'],
            order: [['name', 'ASC']],
        }),
    ]);
    if (!event) throw ApiError.notFound('Event not found.');

    const isOwner = Number(event.website_client_id) === Number(clientId);

    // The host's guest flags (Guests web design, 2026-11-04): a guest the host
    // hid is left out for other participants; a VIP with "Mobile app participant
    // directory" ticked carries its badge. One read for the whole list.
    const guestIds = [...new Set(guests.map((g) => Number(g.guest_id)).filter(Boolean))];
    const flags = new Map((guestIds.length
        ? await Guest.findAll({
            where: { id: { [Op.in]: guestIds } },
            attributes: ['id', 'is_visible', 'is_vip', 'vip_label', 'vip_highlight'],
        })
        : []).map((g) => [Number(g.id), g]));
    if (!isOwner && !membership) {
        throw ApiError.notFound('You are not a guest of this event.');
    }

    // Mobile / email only when the host switched them on in Participant
    // Settings; RSVP status never (Jamal, 2026-10-24).
    const shown = participantSettings.settingsOf(event);

    // Each person's own Public Visibility (2026-10-29), for another PARTICIPANT
    // only: the host (and the contact person, who reaches this as the host)
    // sees everyone, and your own row is always shown as it is.
    let privacy = new Map();
    if (!isOwner) {
        const ids = [...new Set(guests.map((g) => Number(g.participant_client_id)).filter(Boolean))];
        const owners = ids.length
            ? await WebsiteClient.findAll({
                where: { id: { [Op.in]: ids } },
                attributes: ['id', 'profile_visibility', 'visible_fields'],
            })
            : [];
        privacy = new Map(owners.map((c) => [Number(c.id), profileVisibility.settingsOf(c)]));
    }
    const rows = [];
    for (const g of guests) {
        const self = Number(g.participant_client_id) === Number(clientId);
        const v = isOwner || self
            ? profileVisibility.ALL_SHOWN
            : (privacy.get(Number(g.participant_client_id)) || profileVisibility.ALL_SHOWN);
        if (v.visibility === 'private') continue;
        const gf = flags.get(Number(g.guest_id));
        if (gf && !gf.is_visible && !isOwner && !self) continue;
        // Blocked / hidden by the organizer: only the host still sees them here.
        if ((g.is_blocked || g.is_hidden) && !isOwner && !self) continue;
        const vip = !!gf?.is_vip && (Array.isArray(gf.vip_highlight) ? gf.vip_highlight : []).includes('app_directory');
        rows.push({
            ...(vip ? { is_vip: true, vip_label: gf.vip_label || 'VIP' } : {}),
            id: g.id,
            full_name: v.fields.name ? g.name : 'Participant',
            title: v.fields.name ? g.title : null,
            photo: v.fields.photo ? g.photo : null,
            relationship: g.relationship,
            ...(shown.mobile && v.fields.contact ? { mobile: g.mobile } : {}),
            ...(shown.email && v.fields.contact ? { email: g.email } : {}),
            has_joined: true,
            // The app offers Report on everybody but yourself.
            ...(self ? { is_me: true } : {}),
        });
    }
    return rows;
};

/**
 * Submit the RSVP — ONCE per event.
 *
 * Writes the same `event_participants` columns the portal's RSVPs, Guests and
 * analytics read, so the host sees it the moment their screen refetches; there
 * is no separate RSVP table to sync.
 *
 * ── THE ONE-TIME RULE IS ENFORCED IN THE UPDATE ITSELF ──────────────────────
 * `WHERE response_type = 'none'` on the UPDATE, not a read-then-write: two taps
 * on Confirm (or two devices) cannot both land, because the second finds no row
 * left to match. Only the host clearing the response in the portal re-opens it.
 *
 * `party_size` counts the guest too (1 = just them). A decline stores 1 — a
 * head count for somebody not coming would inflate every total.
 */
const submitMyRsvp = async (clientId, rawEventId, body = {}) => {
    const eventId = eventIdOf(rawEventId);
    const where = await participantWhereForClient(clientId, eventId);

    const guest = await EventParticipant.findOne({ where });
    if (!guest) {
        const owned = await Event.findOne({
            where: { id: eventId, website_client_id: clientId },
            attributes: ['id'],
        });
        if (owned) throw ApiError.badRequest('You are hosting this event — RSVPs are for your guests.');
        throw ApiError.notFound('You are not a guest of this event.');
    }

    const event = await Event.findByPk(eventId, {
        attributes: ['id', 'website_client_id', 'subscription_plan_id', 'menu_ids', 'event_category_id', 'end_date', 'rsvp_settings'],
    });
    const settings = rsvpSettings.settingsOf(event);
    if (!(await rsvpEnabledFor(event)) || !settings.enabled) {
        throw ApiError.badRequest('RSVP is not enabled for this event.');
    }
    if (rsvpSettings.deadlinePassed(settings)) {
        throw ApiError.badRequest('The last date to respond to this event has passed.');
    }

    const response = String(body.response_type || '').toLowerCase();
    if (!['yes', 'no', 'maybe'].includes(response)) {
        throw ApiError.badRequest('Please choose a response.');
    }
    if (!settings.response_options.includes(response)) {
        throw ApiError.badRequest('That response is not available for this event.');
    }

    let partySize = 1;
    // A head count is taken only when the organizer asks for one.
    if (response !== 'no' && settings.allow_guest_count) {
        partySize = Number(body.party_size ?? 1);
        if (!Number.isInteger(partySize) || partySize < 1 || partySize > 50) {
            throw ApiError.badRequest('Number of guests must be between 1 and 50.');
        }
    }


    const before = snapshotAnswer(guest);
    const data = {
        participant_client_id: clientId,
        response_type: response,
        rsvp_status: RESPONSE_TO_STATUS[response],
        responded_at: new Date(),
        party_size: partySize,
        plus_one: partySize > 1 ? 1 : 0,
        plus_one_count: partySize - 1,
    };
    if (body.special_requirements !== undefined && settings.allow_special_requests) {
        data.special_requirements = body.special_requirements
            ? String(body.special_requirements).slice(0, 500) : null;
    }
    if (body.notes !== undefined) {
        data.notes = body.notes ? String(body.notes).slice(0, 500) : null;
    }

    /*
      Food preference — asked only when the organizer switched "Allow Food
      Preference" on, and optional even then. It lands in the same two columns
      the registration form and the host's guest form write (the option's id,
      and its name as `dietary_preference`), so every screen that shows a
      guest's food preference keeps working.
    */
    if (settings.allow_food_preference
        && body.food_preference_option_id !== undefined
        && body.food_preference_option_id !== null
        && body.food_preference_option_id !== '') {
        const options = await foodOptions.listForCategory(event.event_category_id, DEFAULT_COMPANY_ID);
        const option = options.find((o) => Number(o.id) === Number(body.food_preference_option_id));
        if (!option) throw ApiError.badRequest('That food preference is not available for this event.');
        data.food_preference_option_id = option.id;
        data.dietary_preference = String(option.name).slice(0, 255);
    }

    /*
      Groom's side / Bride's side, and the relationship with that side — asked
      only when the organizer switched "Allow to Specify the Relationship" on.
      Optional even then: an answer without them is still an answer. The
      relationship lands in the same two columns the registration form and the
      host's guest form write, so every screen that shows it keeps working.
    */
    if (settings.allow_relationship) {
        if (body.rsvp_side !== undefined && body.rsvp_side !== null && body.rsvp_side !== '') {
            const side = String(body.rsvp_side).toLowerCase();
            if (!rsvpSettings.SIDES.includes(side)) throw ApiError.badRequest('Please choose Groom or Bride.');
            data.rsvp_side = side;
        }
        if (body.relationship_option_id !== undefined && body.relationship_option_id !== null && body.relationship_option_id !== '') {
            const options = await relationshipOptions.listForCategory(event.event_category_id, DEFAULT_COMPANY_ID);
            const option = options.find((o) => Number(o.id) === Number(body.relationship_option_id));
            if (!option) throw ApiError.badRequest('That relationship is not available for this event.');
            data.relationship_option_id = option.id;
            data.relationship = String(option.name).slice(0, 60);
        }
    }

    const [affected] = await EventParticipant.update(data, {
        where: { id: guest.id, response_type: 'none' },
    });
    if (!affected) {
        throw ApiError.badRequest(
            'You have already responded to this event. To change your answer, please contact the host.',
        );
    }

    await guest.reload();
    await recordGuestAnswer(guest, before, data, clientId);

    tellGuestOfAnswer(guest, event.id, clientId);

    return getMyRsvp(clientId, eventId);
};

module.exports = {
    rsvpEnabledFor,
    joinAccess,
    requestToJoin,
    resolveInvite,
    requestOtp,
    verifyOtp,
    join,
    assertRoomFor,
    myEvents,
    getMyRsvp,
    submitMyRsvp,
    participantsDirectory,
    participantWhereForClient,
    // exported for tests
    publicEvent,
    eventFromToken,
};
