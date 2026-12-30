const { DataTypes } = require('sequelize');
const bcrypt = require('bcryptjs');

const normalizeEmail = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : value);

/**
 * A person who signed themselves up on the public tenant website.
 *
 * Deliberately separate from `vendor_clients`, which holds clients a VENDOR
 * creates and then grants login access to (`login_access` + the handoff flow).
 * These rows are self-registered from the website's signup form.
 *
 * > Known trade-off, chosen explicitly: the same person can therefore exist in
 * > both tables with no link between them, and a website signup does NOT get a
 * > Client Portal login (that portal reads `vendor_clients`). If those two need
 * > to converge later, matching on (vendor_id, email) is the join to build.
 *
 * `vendor_id` is INT UNSIGNED to match `vendors.id` exactly — a signed INT here
 * would make the foreign key impossible, which has bitten this codebase four
 * times already.
 */
module.exports = (sequelize) => {
    const WebsiteClient = sequelize.define(
        'WebsiteClient',
        {
            id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },

            // Which tenant's website they signed up on. 1 = our own company.
            vendor_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 },
            // Mirrors the scoping every other admin module uses.
            company_id: { type: DataTypes.INTEGER, allowNull: true },

            name: { type: DataTypes.STRING(200), allowNull: false },

            /** Free text from the client's own Settings page. Optional. */

            company_name: { type: DataTypes.STRING(150), allowNull: true },

            bio: { type: DataTypes.TEXT, allowNull: true },
            // Participant Edit Profile (2026-10-29) — personal + address on the
            // account. migrations/sql/20261029-client-personal-address.sql.
            date_of_birth: { type: DataTypes.DATEONLY, allowNull: true },
            gender: { type: DataTypes.ENUM('male', 'female', 'other'), allowNull: true },
            profession: { type: DataTypes.STRING(100), allowNull: true },
            country: { type: DataTypes.STRING(100), allowNull: true },
            state: { type: DataTypes.STRING(100), allowNull: true },
            city: { type: DataTypes.STRING(100), allowNull: true },
            postal_code: { type: DataTypes.STRING(20), allowNull: true },
            address: { type: DataTypes.STRING(500), allowNull: true },
            // Public Visibility (2026-10-29) - see utils/profileVisibility.js.
            profile_visibility: {
                type: DataTypes.ENUM('everyone', 'private'),
                allowNull: false,
                defaultValue: 'everyone',
            },
            visible_fields: { type: DataTypes.JSON, allowNull: true },
            // Additional Details (2026-10-29): {whatsapp, instagram, facebook, x}.
            social_links: { type: DataTypes.JSON, allowNull: true },
            cover_image_url: { type: DataTypes.STRING(500), allowNull: true },
            /**
             * Optional, because a guest who registers by scanning the invitation
             * QR proves a MOBILE NUMBER and may have no email at all — the app's
             * form marks it "(Optional)".
             *
             * The website signup and the admin create still require one; they
             * validate it in their own services. Only the QR path inserts NULL,
             * and `uniq_website_client_email` is unaffected because MySQL allows
             * many NULLs in a unique index.
             */
            email: { type: DataTypes.STRING(255), allowNull: true },
            dial_code: { type: DataTypes.STRING(8), allowNull: true, defaultValue: '+91' },
            mobile: { type: DataTypes.STRING(20), allowNull: true },
            password: { type: DataTypes.STRING(255), allowNull: true },

            // How the row was created. 'website' = the public signup form;
            // 'google'/'facebook' are reserved for when the provider flow is
            // wired to a real OAuth round trip.
            source: {
                type: DataTypes.ENUM('website', 'google', 'facebook', 'admin'),
                allowNull: false,
                defaultValue: 'website',
            },
            /**
             * Clients (organizers) and participants share this table, because one person can be
             * both with one login. 1 = a client: signed up as an organizer, was added by an admin,
             * or made an event or a booking (hooks in models/index.js). 0 = only takes part in
             * events. Admin -> Clients lists and counts the 1s. Never taken from a request body,
             * and never set back to 0.
             */
            is_client: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
            /**
             * The plan the admin assigned this client.
             *
             * Drives what the client may create in the portal: the plan is
             * scoped to an event category and grants a specific
             * set of menus via subscription_plan_menus. NULL = no plan yet.
             */
            subscription_plan_id: {
                type: DataTypes.INTEGER.UNSIGNED,
                allowNull: true,
            },

            /**
             * Template slugs the client hearted on the Templates screen.
             *
             * JSON rather than a join table: template ids are frontend slugs,
             * not rows, so there is nothing to foreign-key against, and the
             * whole list is read and written in one go. Was localStorage, which
             * did not survive a different browser or private mode.
             */
            favourite_templates: { type: DataTypes.JSON, allowNull: true },

            /**
             * The client's event wishlist — an array of event ids, hearted from
             * the mobile app's Home and My Events lists. Same shape and same
             * reasoning as favourite_templates above: a short per-client list
             * that is always read and written whole.
             *
             * ⚠ NOT a permission. These are ids the client picked, so every
             * read re-checks that each event is still visible to them (they own
             * it, or they have a guest row on it). See clientEvent.service's
             * getWishlist / toggleWishlist.
             */
            favourite_events: { type: DataTypes.JSON, allowNull: true },

            /**
             * Home → Quick Actions, as the organizer arranged them: an ordered
             * list of menu BASE slugs (`gallery`, not `gallery-2`) taken from
             * the menus their plan grants. NULL = the default set. Edit Event
             * is the app's own fixed first tile and is never in here. Read and
             * re-checked against the plan by clientQuickActions.service.
             */
            quick_actions: { type: DataTypes.JSON, allowNull: true },

            // The provider's own user id (Google `sub`, Facebook id). This, not
            // the email, is what identifies a social account: Facebook does not
            // always share an email, and a Google email can change.
            provider_id: { type: DataTypes.STRING(64), allowNull: true },
            avatar_url: { type: DataTypes.STRING(500), allowNull: true },
            /** The account's personal QR (utils/personQr.js), set on create. */
            qr_code: { type: DataTypes.CHAR(32), allowNull: true },
            qr_token: { type: DataTypes.STRING(255), allowNull: true },

            // Verification is tracked but NOT enforced: there is no SMS provider
            // configured in this backend, so the signup form's OTP is still a
            // local-only UI. Kept so wiring a provider later is a flag flip.
            email_verified: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
            mobile_verified: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },

            // Mobile verification for the step that follows a social sign-in.
            // The code is stored hashed and never returned; `otp_attempts` caps
            // guessing, since six digits is only strong if you get few tries.
            otp_hash: { type: DataTypes.STRING(255), allowNull: true },
            otp_expires_at: { type: DataTypes.DATE, allowNull: true },
            otp_attempts: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
            /** See services/mobileProof.service.js (2026-12-24). */
            otp_sent_to: { type: DataTypes.STRING(60), allowNull: true },
            mobile_proved: { type: DataTypes.STRING(20), allowNull: true },
            mobile_proved_at: { type: DataTypes.DATE, allowNull: true },

            // 0=inactive, 1=active, 2=blocked — same convention as User/VendorClient.
            is_active: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 1 },

            last_login_at: { type: DataTypes.DATE, allowNull: true },

            // Null for a self-signup; set when an admin creates or edits the row.
            created_by: { type: DataTypes.INTEGER, allowNull: true },
            updated_by: { type: DataTypes.INTEGER, allowNull: true },
        },
        {
            tableName: 'website_clients',
            timestamps: true,
            paranoid: true,
            // Explicit snake_case attribute names, matching every other model
            // here. `underscored: true` maps the COLUMN but leaves the JS
            // attribute as `createdAt`, so the API would answer `createdAt`
            // while the rest of the app reads `created_at`.
            createdAt: 'created_at',
            updatedAt: 'updated_at',
            deletedAt: 'deleted_at',
            defaultScope: {
                // A password hash must never leave the service by accident.
                attributes: { exclude: ['password', 'otp_hash', 'otp_sent_to'] },
            },
            scopes: {
                withPassword: { attributes: { include: ['password'] } },
            },
            hooks: {
                beforeValidate: (client) => {
                    if (client.email) client.email = normalizeEmail(client.email);
                },
                beforeCreate: async (client) => {
                    if (client.password) client.password = await bcrypt.hash(client.password, 12);
                },
                beforeUpdate: async (client) => {
                    if (client.changed('password') && client.password) {
                        client.password = await bcrypt.hash(client.password, 12);
                    }
                },
            },
        }
    );

    return WebsiteClient;
};
