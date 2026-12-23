const { DataTypes } = require('sequelize');

/**
 * An event created by a signed-in website client in the client portal.
 *
 * The columns are exactly what the six-step Create Event wizard collects, plus
 * the ownership triple the QR payload encrypts and the three QR columns.
 *
 * > `status` holds only the three values the form offers. **"Past" is derived,
 * > never stored** — an event whose `end_date` has gone by is past on its own,
 * > with no cron job flipping rows and no window where the DB disagrees with
 * > the calendar. `deriveStatus()` in clientEvent.service.js is the one place
 * > that decision is made.
 *
 * > `menu_ids` is a JSON array of `event_menus` ids rather than a join table:
 * > the wizard toggles each menu on or off and hangs nothing else off it.
 * > `subscription_plan_menus` needed a real table because it carries
 * > per-platform flags and per-menu limits; this does not.
 */
module.exports = (sequelize) => {
    const Event = sequelize.define(
        'Event',
        {
            id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },

            // ── Ownership. These three go into the QR payload. ──────────────
            website_client_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
            // INT UNSIGNED to match vendors.id exactly, as on WebsiteClient.
            vendor_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 },
            company_id: { type: DataTypes.INTEGER, allowNull: true },

            /**
             * The plan in force at creation, copied from the client rather than
             * read through them. Moving a client to another plan later must not
             * rewrite what an existing event was created under.
             */
            subscription_plan_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },

            // ── Step 1 — category, already plan-narrowed by the API ─────────
            event_category_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },

            // ── Step 2 — details and schedule ───────────────────────────────
            name: { type: DataTypes.STRING(200), allowNull: false },
            tagline: { type: DataTypes.STRING(150), allowNull: true },
            description: { type: DataTypes.TEXT, allowNull: true },
            // DATEONLY, not DATE: a wedding is on a day, and a DATETIME would
            // drag the server's timezone into a value the form never gave one for.
            start_date: { type: DataTypes.DATEONLY, allowNull: true },
            end_date: { type: DataTypes.DATEONLY, allowNull: true },
            start_time: { type: DataTypes.TIME, allowNull: true },
            end_time: { type: DataTypes.TIME, allowNull: true },
            timezone: { type: DataTypes.STRING(80), allowNull: true },

            venue_name: { type: DataTypes.STRING(255), allowNull: true },
            venue_address: { type: DataTypes.STRING(500), allowNull: true },
            // Added by add-event-venue-details.js.
            venue_landmark: { type: DataTypes.STRING(255), allowNull: true },
            venue_map_link: { type: DataTypes.STRING(500), allowNull: true },
            venue_image: { type: DataTypes.STRING(500), allowNull: true },
            venue_lat: { type: DataTypes.DECIMAL(10, 7), allowNull: true },
            venue_lng: { type: DataTypes.DECIMAL(10, 7), allowNull: true },
            /** The event's ONE ceremony; its date/time are the event's own. */
            ceremony_title: { type: DataTypes.STRING(150), allowNull: true },
            ceremony_venue: { type: DataTypes.STRING(255), allowNull: true },
            ceremony_description: { type: DataTypes.TEXT, allowNull: true },

            /**
             * ── The invitation's own detail fields ──────────────────────────
             *
             * Each one backs a component the admin's template catalogue offers.
             * Before these existed the preview drew placeholders for them —
             * "Hosted by the family", "+91 00000 00000" — that no client could
             * change, so five of the twelve components were decorative.
             *
             * `host_one` / `host_two` are separate columns rather than one
             * string because the invitation sets them on their own lines either
             * side of an ampersand. Splitting "A & B" back apart would guess at
             * a separator that a single name might legitimately contain.
             */
            host_one: { type: DataTypes.STRING(120), allowNull: true },
            host_two: { type: DataTypes.STRING(120), allowNull: true },
            organizer: { type: DataTypes.STRING(200), allowNull: true },
            contact_phone: { type: DataTypes.STRING(30), allowNull: true },
            contact_email: { type: DataTypes.STRING(150), allowNull: true },
            footer_note: { type: DataTypes.STRING(300), allowNull: true },

            // Public by default (Jamal, 2026-10-28); every existing event was
            // set public by tools/apply-events-public.js.
            privacy: {
                type: DataTypes.ENUM('private', 'public', 'unlisted'),
                allowNull: false,
                defaultValue: 'public',
            },
            status: {
                type: DataTypes.ENUM('draft', 'upcoming', 'cancelled'),
                allowNull: false,
                defaultValue: 'upcoming',
            },

            // ── Step 3 — the menus toggled on ───────────────────────────────
            menu_ids: { type: DataTypes.JSON, allowNull: true },
            /** Menu ids in the host's order; NULL = admin sort_order. */
            menu_order: { type: DataTypes.JSON, allowNull: true },
            /**
             * The plan's mobile APP features (Chat, Wishes, …) the client switched
             * OFF for this event. Stored as the OFF list, not the ON list: NULL /
             * [] = every app feature the plan grants shows, so existing events
             * are unchanged and a feature later added to the plan appears on
             * every event unless a client turned it off.
             */
            disabled_app_menu_ids: { type: DataTypes.JSON, allowNull: true },

            // ── Step 4 — design ─────────────────────────────────────────────
            theme_id: { type: DataTypes.STRING(64), allowNull: true },
            // Mobile app home screen design (home_screen_templates), picked in
            // the portal wizard's Step 1. NULL = none picked.
            home_screen_template_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
            /**
             * Multi Day themes (2026-12-12): which of the theme's 7 day designs each
             * event day uses, in event-day order — [2, 5, 7] = Day 1 shows design 2,
             * Day 2 design 5, Day 3 design 7. NULL = designs 1, 2, 3… in order.
             */
            home_day_order: { type: DataTypes.JSON, allowNull: true },
            // App Studio theme (app_studio_themes, 2026-12-22): the app draws its PUBLISHED
            // design as the event's home page. Only a fallback since
            // 2026-12-23: the design of the home screen theme above comes first.
            app_studio_theme_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
            primary_color: { type: DataTypes.STRING(9), allowNull: true },
            secondary_color: { type: DataTypes.STRING(9), allowNull: true },

            /**
             * The event's own photo, uploaded in the wizard. Shown on the mobile
             * app's event card and at the top of the event screen. NULL falls
             * back to the template artwork. NOT part of the invitation design.
             * Added by apply-event-cover-image.js.
             */
            cover_image: { type: DataTypes.STRING(500), allowNull: true },
            // Added by apply-event-organizer-image.js.
            organizer_image: { type: DataTypes.STRING(500), allowNull: true },
            /**
             * The login account of the event's ONE organizer — the holder of
             * `contact_phone`. Kept by eventOrganizer.service, never typed.
             * NULL = the owner only. Added by apply-event-organizer-client.js.
             */
            organizer_client_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
            /**
             * The host's own picture for a CUSTOM-type template — it replaces
             * the template's picture inside the template's shape, for this
             * event only. Null = the template's own.
             * Added by apply-event-custom-image.js.
             */
            custom_image: { type: DataTypes.STRING(500), allowNull: true },

            /**
             * The finished invitation as an IMAGE — the portal's own card
             * rendered to PNG and uploaded when the wizard saves (step 6).
             * The app's View Invitation shows exactly this, so the phone and
             * the portal cannot disagree about what the invitation looks like.
             * NULL until the event is saved once by a portal that uploads it.
             * Added by add-event-invitation-image.js.
             */
            invitation_image: { type: DataTypes.STRING(500), allowNull: true },

            /**
             * The host's own event logo / monogram (Jamal, 2026-11-17). Drawn
             * where the template's `logo_position` says, in place of the
             * template's sample logo; the splash screen shows it too.
             * NULL = use the template's sample. Added by apply-template-logo.js.
             */
            logo_image: { type: DataTypes.STRING(500), allowNull: true },

            /**
             * The client's per-event OVERRIDE of the template's component set
             * and order. NULL on both means "inherit from the template".
             *
             * ⚠ NULL is the only correct default, and copying the template's
             * maps at create time would be wrong: it freezes the design, so an
             * admin who later enables a component would never reach events
             * already created. Inheritance has to stay live until the client
             * actually overrides it.
             */
            components: { type: DataTypes.JSON, allowNull: true },
            component_order: { type: DataTypes.JSON, allowNull: true },

            /**
             * The encrypted QR payload — see utils/eventQr.js.
             *
             * This IS what the QR image encodes, character for character. It is
             * stored rather than recomputed on read so that a code already
             * printed keeps resolving: re-encrypting would produce a different
             * ciphertext every time (fresh IV) and re-issue on every page load.
             */
            qr_token: { type: DataTypes.TEXT, allowNull: true },
            qr_version: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 1 },
            qr_issued_at: { type: DataTypes.DATE, allowNull: true },
            /** How the invitation draws the QR: 0 classic, 1 rounded, 2 heart. */
            qr_style: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 0 },

            /**
             * The organizer's RSVP form settings (the app's Edit Event →
             * RSVP screen). NULL = never configured = the defaults — read it
             * through clientRsvpSettings.service `settingsOf`, never raw.
             * Added by apply-rsvp-settings.js.
             */
            rsvp_settings: { type: DataTypes.JSON, allowNull: true },

            /**
             * The organizer's participant settings (the app's Edit Event →
             * Participants screen). NULL = never configured = the defaults (all on).
             * Added by apply-participant-settings.js.
             */
            participant_settings: { type: DataTypes.JSON, allowNull: true },

            /**
             * The organizer's family-list settings (the app's Family list → settings
             * icon): profile_screen, profile_photo, name, relationship. NULL = the
             * defaults (all on). Added by apply-event-family-members.js.
             */
            family_settings: { type: DataTypes.JSON, allowNull: true },
            /**
             * The organizer's Wed Wishes settings (the Wishes list → settings
             * icon): allow_new, allow_photo, details_screen, profile_photo, name,
             * wish_photo, time. NULL = the defaults (all on). See
             * migrations/sql/20261016-event-wish-settings.sql.
             */
            wish_settings: { type: DataTypes.JSON, allowNull: true },
            /**
             * Near By (the app's Near By Settings): { categories, radius_km,
             * sort }. NULL = not set up. The Google Places result lives in
             * event_nearby_cache (clientNearby.service). See
             * migrations/sql/20261024-event-nearby-settings.sql.
             */
            nearby_settings: { type: DataTypes.JSON, allowNull: true },
            /**
             * Contact Person Profile (2026-10-26) — the contact person's own
             * details; name / photo / mobile / email are organizer,
             * organizer_image, contact_phone, contact_email. Times are 'HH:MM'
             * (24h); languages is a JSON string array. Responsibilities are fixed in
             * the app, not stored.
             * See migrations/sql/20261026-event-contact-person.sql.
             */
            contact_designation: { type: DataTypes.STRING(100), allowNull: true },
            contact_whatsapp: { type: DataTypes.STRING(30), allowNull: true },
            contact_address: { type: DataTypes.STRING(500), allowNull: true },
            contact_time_from: { type: DataTypes.STRING(5), allowNull: true },
            contact_time_to: { type: DataTypes.STRING(5), allowNull: true },
            contact_languages: { type: DataTypes.JSON, allowNull: true },
            contact_about: { type: DataTypes.STRING(300), allowNull: true },
            /**
             * Contact person boundaries (2026-10-26): the ADDITIONAL menu ids
             * the contact person (organizer login) may use. NULL = all.
             * Default menus are always allowed; participants unaffected. See
             * migrations/sql/20261026-event-contact-menus.sql.
             */
            contact_menu_ids: { type: DataTypes.JSON, allowNull: true },
            /**
             * Add Responsibility flow (2026-10-27): the event_responsibilities
             * ids the contact person handles. NULL = all of the category's.
             * See migrations/sql/20261027-event-contact-responsibilities.sql.
             */
            contact_responsibility_ids: { type: DataTypes.JSON, allowNull: true },
        },
        {
            tableName: 'events',
            timestamps: true,
            paranoid: true,
            // Explicit snake_case attribute names — `underscored: true` maps the
            // COLUMN but leaves the JS attribute as `createdAt`, so the API
            // would answer `createdAt` while the rest of the app reads
            // `created_at`. Same reasoning as every other model here.
            createdAt: 'created_at',
            updatedAt: 'updated_at',
            deletedAt: 'deleted_at',
        }
    );

    return Event;
};
