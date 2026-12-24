const { DataTypes } = require('sequelize');

/**
 * A PARTICIPANT of one event (§581) — somebody who joined it, usually by
 * scanning its QR. The client's phone book is `guests`; `guest_id`
 * links a participant to the guest they are, when there is one. A stranger
 * who scanned the QR has none, and is no less a participant for it.
 *
 * RSVP, party size and table number live here because they are answers about
 * THIS event.
 *
 * `rsvp_status` carries `no_response` as a real value rather than NULL: a guest
 * who was invited and has not replied is a KNOWN state — it is a slice of the
 * RSVP donut — and NULL would drop them out of every GROUP BY.
 *
 * `invite_source` is how this person first came in. It is NOT the same as
 * `EventMessage.channel`, which is how one specific message went out; a guest
 * invited by WhatsApp can later be emailed a reminder.
 */
module.exports = (sequelize) => {
    const EventParticipant = sequelize.define('EventParticipant', {
        id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
        // Always set: a participant belongs to an event (§581). The phone book
        // moved to client_contacts.
        event_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        // Denormalised from the event so guest queries scope by owner without a
        // join. The event stays the source of truth.
        website_client_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        /** The phone-book guest this participant is, when they are one (§581). */
        guest_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        company_id: { type: DataTypes.INTEGER, allowNull: true },

        /**
         * Display name, kept alongside the split pair.
         *
         * The CSV has First/Last as separate columns and the composer needs
         * `{first_name}`, `{last_name}` AND `{full_name}` — one column cannot
         * serve all three without guessing where to split a name like
         * "Ravi Kumar Menon".
         */
        name: { type: DataTypes.STRING(200), allowNull: false },
        first_name: { type: DataTypes.STRING(100), allowNull: true },
        last_name: { type: DataTypes.STRING(100), allowNull: true },
        /**
         * Asked on the app's self-registration form. NULL for every guest a host
         * typed in — that form does not collect it, and defaulting would invent
         * a fact about a real person.
         */
        gender: { type: DataTypes.ENUM('male', 'female', 'other'), allowNull: true },
        title: { type: DataTypes.STRING(30), allowNull: true },
        /**
         * Asked on the Add Guest forms (portal, app, Add Family Member). DATE,
         * not DATETIME: a birthday has no time zone. NULL = not given — never
         * defaulted, that would invent a fact about a real person.
         * `apply-guest-date-of-birth.js`.
         */
        date_of_birth: { type: DataTypes.DATEONLY, allowNull: true },
        // No `group_id`: a participant is placed by Groom / Bride side
        // (`rsvp_side`) and `relationship`, not by a guest group. The column was
        // dropped (Jamal, 2026-10-12) — only the phone-book Guest has a group.
        email: { type: DataTypes.STRING(255), allowNull: true },
        dial_code: { type: DataTypes.STRING(8), allowNull: true, defaultValue: '+91' },
        mobile: { type: DataTypes.STRING(20), allowNull: true },
        /** Typed on the join form, never proven: shown to the organizer, never matched on (utils/participantMobile.js). */
        unverified_mobile: { type: DataTypes.STRING(20), allowNull: true },
        /** Its own column — the CSV carries Phone and WhatsApp separately, and
         *  for plenty of people they genuinely differ. */
        whatsapp: { type: DataTypes.STRING(20), allowNull: true },
        company: { type: DataTypes.STRING(200), allowNull: true },
        /** Merge field {table_number}. Free text — "12", "Head Table", "A3". */
        table_number: { type: DataTypes.STRING(30), allowNull: true },

        address_line1: { type: DataTypes.STRING(255), allowNull: true },
        address_line2: { type: DataTypes.STRING(255), allowNull: true },
        city: { type: DataTypes.STRING(120), allowNull: true },
        state: { type: DataTypes.STRING(120), allowNull: true },
        postal_code: { type: DataTypes.STRING(20), allowNull: true },
        country: { type: DataTypes.STRING(100), allowNull: true, defaultValue: 'India' },

        dietary_preference: { type: DataTypes.STRING(255), allowNull: true },
        /** The picked option row. Same rules as `relationship_option_id`. */
        food_preference_option_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        special_requirements: { type: DataTypes.STRING(500), allowNull: true },
        /** Allowed vs. count are separate, as in the CSV: "allowed but nobody
         *  named yet" is not the same as "not allowed". */
        plus_one: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
        plus_one_count: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 0 },
        custom_answers: { type: DataTypes.JSON, allowNull: true },
        /** One invitation often covers a couple or a family. */
        party_size: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 1 },

        /**
         * Where the INVITATION has got to. Distinct from `response_type`, which
         * is what the guest actually said — the import CSV proves they are two
         * things: a row can be `Invited` with a blank Response.
         *
         *   not_responded -> invited -> pending -> accepted | declined
         */
        rsvp_status: {
            type: DataTypes.ENUM('not_responded', 'invited', 'pending', 'accepted', 'declined'),
            allowNull: false,
            defaultValue: 'not_responded',
        },
        /** What the guest said. 'none' is a real value, not NULL — see the model note. */
        response_type: {
            type: DataTypes.ENUM('none', 'yes', 'no', 'maybe'),
            allowNull: false,
            defaultValue: 'none',
        },
        invite_source: {
            // 'qr' = they scanned the invitation code and registered themselves.
            type: DataTypes.ENUM('whatsapp', 'email', 'sms', 'manual', 'import', 'qr'),
            allowNull: false,
            defaultValue: 'manual',
        },

        /** NULL = added to the list but not yet invited. */
        invited_at: { type: DataTypes.DATE, allowNull: true },
        responded_at: { type: DataTypes.DATE, allowNull: true },
        /**
         * What the GUEST said with their response.
         *
         * ⚠ Not the host's notes about them — those are rows in
         * `guest_notes`. Two authors, two lifetimes; merging them would
         * lose which of the two a sentence came from.
         */
        notes: { type: DataTypes.STRING(500), allowNull: true },

        photo: { type: DataTypes.STRING(500), allowNull: true },
        /**
         * Three states, not a boolean.
         *
         * The profile prints "—" for a guest nobody has asked, and a tinyint
         * cannot tell "not required" from "never answered" — the difference
         * between a guest who declined a room and one still to be chased.
         */
        accommodation: {
            type: DataTypes.ENUM('unknown', 'required', 'not_required'),
            allowNull: false,
            defaultValue: 'unknown',
        },
        /** Free text. A fixed list would exclude the relationship somebody
         *  actually has; pairs with `rsvp_side` (groom | bride). */
        relationship: { type: DataTypes.STRING(60), allowNull: true },
        /**
         * Which dropdown row they picked, when they picked one.
         *
         * Sits ALONGSIDE `relationship`, never instead of it: the text is what
         * they said and must survive an admin renaming or deleting the option
         * (hence ON DELETE SET NULL). This id is for grouping and reporting.
         * NULL when a host typed the relationship in free text.
         */
        relationship_option_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        /**
         * RSVP answer: the groom's side or the bride's side. NULL = not
         * asked (the event's RSVP settings have the question off) or not
         * answered. Added by apply-rsvp-settings.js.
         */
        rsvp_side: { type: DataTypes.ENUM('groom', 'bride'), allowNull: true },
        /**
         * "Invited By". NULL forever on rows added before this existed —
         * backfilling them with the account owner would be inventing a fact,
         * so they read "—", which is correct.
         */
        added_by_client_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        /**
         * The guest's OWN app account, set when they register themselves by
         * scanning the QR.
         *
         * ⚠ Not to be confused with `website_client_id` above, which is the
         * HOST. Both are website_clients ids and they mean opposite things;
         * reusing the host column would have made every guest look like their
         * own host and widened what `/client/guests` returns.
         *
         * NULL forever for guests a host typed in and who never installed the
         * app — which is most of them.
         */
        participant_client_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        /** Mark Attendance (private events, 2026-10-28). UTC. */
        checked_in_at: { type: DataTypes.DATE, allowNull: true },

        // ── Participants web design (2026-11-04) ──
        /** Blocked: no event features in the app, cannot re-join; the history is kept. */
        is_blocked: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        block_reason: { type: DataTypes.STRING(60), allowNull: true },
        block_note: { type: DataTypes.STRING(500), allowNull: true },
        blocked_at: { type: DataTypes.DATE, allowNull: true },
        /** Hidden: out of the organizer's main list and the app's participant directory; records kept. */
        is_hidden: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        hide_reason: { type: DataTypes.STRING(60), allowNull: true },
        hide_note: { type: DataTypes.STRING(500), allowNull: true },
        checked_in_by_client_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        checked_in_by_name: { type: DataTypes.STRING(200), allowNull: true },

        // ── Event Attendance (client portal QR Code, 2026-11-16) ──
        /** How the check-in happened: 'event_qr' (scanned) | 'manual' (Mark Attendance in the portal) | 'self_link'. */
        check_in_source: { type: DataTypes.STRING(20), allowNull: true },
        check_in_note: { type: DataTypes.STRING(500), allowNull: true },
        /** Verify Participant now saves a status (before: view only). NULL = Pending. */
        verified_at: { type: DataTypes.DATE, allowNull: true },
        verified_by_client_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        verified_by_name: { type: DataTypes.STRING(200), allowNull: true },
        /** 'qr' (QR code verification) | 'manual' (ID / document checked by hand). */
        verify_method: { type: DataTypes.STRING(20), allowNull: true },
        verify_note: { type: DataTypes.STRING(500), allowNull: true },
    }, {
        tableName: 'event_participants',
        timestamps: true,
        paranoid: true,
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        deletedAt: 'deleted_at',
    });

    return EventParticipant;
};
