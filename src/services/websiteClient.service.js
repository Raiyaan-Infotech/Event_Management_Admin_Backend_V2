const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { Sequelize, WebsiteClient, Vendor, Event, EventParticipant, ContactPersonLogin } = require('../models');
const { Op } = Sequelize;
const baseService = require('./base.service');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');
const { OTP_TTL_SECONDS, OTP_MAX_ATTEMPTS } = require('./websiteClientOAuth.service');
const msg91 = require('./msg91Whatsapp.service');
const msg91Sms = require('./msg91Sms.service');
const eventOrganizer = require('./eventOrganizer.service');

const MODEL_NAME = 'WebsiteClient';
const MODULE_SLUG = 'website_clients';

/** The tenant a public signup belongs to when the request cannot name one. */
const DEFAULT_VENDOR_ID = Number(process.env.WEBSITE_CLIENT_DEFAULT_VENDOR_ID || 1);

// Whitelist, so a stray body key can never write company_id, an id, or flip
// `source` / `email_verified` from an admin form.
// `subscription_plan_id` is here and deliberately NOT in REGISTRABLE_FIELDS:
// the plan is a commercial fact the admin decides, never something a
// visitor can grant themselves by putting it in a signup body.
const WRITABLE_FIELDS = ['name', 'email', 'dial_code', 'mobile', 'is_active', 'vendor_id', 'subscription_plan_id'];

// What a PUBLIC signup is allowed to set. Narrower than the admin whitelist on
// purpose: `is_active` and `vendor_id` are decided by the server, never by the
// visitor's request body.
const REGISTRABLE_FIELDS = ['name', 'email', 'dial_code', 'mobile', 'password'];

const pick = (fields, data = {}) =>
    fields.reduce((acc, key) => {
        if (data[key] !== undefined) acc[key] = data[key];
        return acc;
    }, {});

const VENDOR_INCLUDE = [
    { model: Vendor, as: 'vendor', attributes: ['id', 'company_name'], required: false },
];

/**
 * Every read carries `has_password` — whether this client can sign in at all.
 *
 * A row with no password is locked out permanently (see `create`), and until
 * this existed the admin list showed it as a perfectly normal active client.
 * The hash itself is NEVER returned: the literal reports only whether one is
 * set, and `exclude` is restated here rather than left to `defaultScope`,
 * because passing query-level `attributes` is exactly the case where relying on
 * a scope to still apply is a bet rather than a guarantee.
 *
 * QUALIFIED with the model alias on purpose. `VENDOR_INCLUDE` joins `vendors`,
 * which has its own `password` column, so a bare `password IS NOT NULL` is
 * ambiguous SQL and fails at runtime rather than at review.
 *
 * MySQL returns 1/0 for the comparison, not a boolean, so read it for
 * truthiness on the client rather than comparing against `false`.
 */
const CLIENT_ATTRIBUTES = {
    exclude: ['password', 'otp_hash'],
    include: [
        [Sequelize.literal('`WebsiteClient`.`password` IS NOT NULL'), 'has_password'],
    ],
};

const normalizeEmail = (value) => String(value || '').trim().toLowerCase();
const digitsOnly = (value) => String(value ?? '').replace(/\D/g, '');

// Mirrors the signup form's own rules. Kept here too because the frontend is
// not a trust boundary — a direct POST bypasses it entirely.
const assertPasswordValid = (password) => {
    const value = String(password || '');
    if (value.length < 8) throw ApiError.badRequest('Password must be at least 8 characters.');
    if (!/\d/.test(value)) throw ApiError.badRequest('Password must include a number.');
    if (!/[A-Z]/.test(value)) throw ApiError.badRequest('Password must include an uppercase letter.');
};

/**
 * `paranoid: false` because `uniq_website_client_email (vendor_id, email)` is a
 * plain unique index — it counts soft-deleted rows, while a normal lookup does
 * not. Without this the insert collides and Sequelize reports only
 * "Validation error", which says nothing about what went wrong.
 *
 * A deleted row is NOT silently reused here, unlike the social path. There a
 * provider has proven the person controls the address; a password signup proves
 * nothing, so handing over a previous occupant's record would be a takeover.
 */
const assertEmailFree = async (email, vendorId, excludeId = null) => {
    const where = { email, vendor_id: vendorId };
    if (excludeId) where.id = { [Op.ne]: excludeId };
    const existing = await WebsiteClient.findOne({
        where,
        attributes: ['id', 'deleted_at'],
        paranoid: false,
    });
    if (!existing) return;

    if (existing.deleted_at) {
        // Deleted before deletes stamped the email: free it now (same as the OAuth
        // signup does) so the person can sign up again instead of being blocked.
        await WebsiteClient.update(
            { email: `${email}-d${Date.now().toString().slice(-13)}`.slice(0, 255) },
            { where: { id: existing.id }, hooks: false, paranoid: false }
        );
        return;
    }
    throw ApiError.badRequest('An account with this email already exists.');
};

/**
 * The same guarantee for the mobile number, which had none.
 *
 * ── WHY THIS WAS MISSING AND WHY IT MATTERS ─────────────────────────────────
 * Email has been unique per vendor since the beginning, in the database and in
 * `assertEmailFree`. Mobile had NEITHER, so the signup form, the admin create
 * and the admin edit would all happily put the same number on a second account.
 *
 * That is not a cosmetic duplicate. `findClientByMobile` — the whole of mobile
 * OTP login — does `findOne` on the number, so with two matching rows it signs
 * somebody into whichever the database happens to return FIRST. The person sees
 * an account that is not theirs, and which one they get can change between
 * queries. A number that identifies two accounts identifies neither.
 *
 * ── MATCHED THE SAME WAY THE LOGIN MATCHES ──────────────────────────────────
 * Both stored forms are checked (`digits` and its last 10), because that is
 * exactly what `findClientByMobile` accepts. Guarding only the typed form would
 * let `+919884699435` create a second account that the login then confuses with
 * the first — the collision this exists to prevent.
 *
 * NULL is free: mobile is optional, and an account without one collides with
 * nothing. This mirrors MySQL, which permits many NULLs in a unique index.
 */
const assertMobileFree = async (mobile, vendorId, excludeId = null) => {
    const digits = digitsOnly(mobile);
    if (!digits) return;

    const where = {
        vendor_id: vendorId,
        mobile: { [Op.in]: [...new Set([digits, digits.slice(-10)])] },
    };
    if (excludeId) where.id = { [Op.ne]: excludeId };

    const rows = await WebsiteClient.findAll({ where, attributes: ['id', 'mobile', 'deleted_at'], paranoid: false });
    if (rows.some((r) => !r.deleted_at)) {
        throw ApiError.badRequest('An account with this mobile number already exists.');
    }
    // Only removed accounts hold it. Deleting frees the email (stamped) so the person
    // can sign up again; free the number the same way, or uniq_website_client_mobile
    // blocks re-signup forever (Jamal, 2026-12-03). "d<id>:" keeps it unique in 20
    // chars; mobile login reads live rows only, so nothing confuses the two.
    for (const r of rows) {
        await WebsiteClient.update(
            { mobile: `d${r.id}:${r.mobile}`.slice(0, 20) },
            { where: { id: r.id }, hooks: false, paranoid: false }
        );
    }
};

// ── Public: self-signup from the website ─────────────────────────────────────

/**
 * Creates a client from the public signup form.
 *
 * Returns the row WITHOUT its password (the model's defaultScope drops it).
 * No session is issued: these accounts have no portal to log into yet, so
 * handing back a token would imply a login that does not exist.
 */
const register = async (data = {}, vendorId = DEFAULT_VENDOR_ID, companyId = null) => {
    const payload = pick(REGISTRABLE_FIELDS, data);

    if (!payload.name || !String(payload.name).trim()) {
        throw ApiError.badRequest('Full name is required.');
    }
    payload.name = String(payload.name).trim();

    payload.email = normalizeEmail(payload.email);
    if (!payload.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) {
        throw ApiError.badRequest('A valid email address is required.');
    }

    assertPasswordValid(payload.password);

    payload.mobile = digitsOnly(payload.mobile) || null;
    payload.dial_code = String(payload.dial_code || '+91').trim();

    const resolvedVendorId = Number(vendorId) || DEFAULT_VENDOR_ID;
    await assertEmailFree(payload.email, resolvedVendorId);
    await assertMobileFree(payload.mobile, resolvedVendorId);

    // Signup OTP on WhatsApp (Jamal, 2026-12-03): a number is accepted only with the code
    // sent to it by POST /public/website-clients/signup/otp. Checked last, so a wrong code
    // is counted only when the rest of the form is fine.
    let useSignupCode = null;
    if (payload.mobile) {
        useSignupCode = await require('./signupOtp.service').checkSignupOtp(
            { dial_code: payload.dial_code, mobile: payload.mobile, otp: data.otp },
            resolvedVendorId,
        );
    }

    // A public signup carries no company context, so this used to store NULL —
    // and every admin read scopes by `company_id` (base.service adds
    // `WHERE company_id = ?`), which NULL can never match. The rows existed but
    // were invisible in the one module that exists to show them. The vendor is
    // known, and it already belongs to a company, so derive it from there.
    let resolvedCompanyId = companyId ?? null;
    if (resolvedCompanyId == null) {
        const vendor = await Vendor.findByPk(resolvedVendorId, { attributes: ['id', 'company_id'] });
        resolvedCompanyId = vendor?.company_id ?? null;
    }

    // The mobile is verified by the WhatsApp signup OTP above; the email is not (yet).
    const created = await WebsiteClient.create({
        ...payload,
        vendor_id: resolvedVendorId,
        company_id: resolvedCompanyId,
        // No account plan (Jamal, 2026-12-16): every event is booked with its own plan, so a new
        // host starts with none (was the free plan, 2026-11-18). Never taken from the signup body.
        subscription_plan_id: null,
        source: 'website',
        email_verified: 0,
        mobile_verified: useSignupCode ? 1 : 0,
        is_active: 1,
        created_by: null,
    });
    if (useSignupCode) useSignupCode();

    require('./notificationEmail.service').notifyEmail('account_registered', {
        to: created.email,
        clientId: created.id,
        values: { client_name: created.name, email: created.email, account_status: 'Active' },
    });

    // Re-read through the default scope so the hash cannot ride along.
    return WebsiteClient.findByPk(created.id);
};

// ── Public: login from the website ───────────────────────────────────────────

/**
 * Verifies a website client's credentials.
 *
 * Deliberately issues NO token and NO cookie. These accounts still have no
 * portal to land in, so the screen only confirms the credentials were right —
 * handing back a session would imply access that does not exist. When a client
 * area is built, this is where the token gets minted.
 *
 * The same "Invalid email or password" is returned for an unknown email and a
 * wrong password, so the response cannot be used to enumerate registered
 * addresses. An inactive account is told apart, because that is a state the
 * person cannot fix by guessing again.
 */
const login = async (data = {}, vendorId = DEFAULT_VENDOR_ID) => {
    const email = normalizeEmail(data.email);
    const password = String(data.password || '');

    if (!email || !password) {
        throw ApiError.badRequest('Email and password are required.');
    }

    const resolvedVendorId = Number(vendorId) || DEFAULT_VENDOR_ID;

    // `defaultScope` drops the hash, so it has to be asked for explicitly. The
    // model declares a `withPassword` scope for exactly this — an explicit scope
    // replaces the default one, so the hash comes back.
    const client = await WebsiteClient.scope('withPassword').findOne({
        where: { email, vendor_id: resolvedVendorId },
    });

    if (!client) throw ApiError.unauthorized('Invalid email or password.');
    // A Google sign-up has no password. Saying so (Jamal, 2026-12-15, the way big apps do)
    // beats a bare "Invalid" that sends them guessing. It reveals only that the email has
    // an account, which Forgot Password already tells anyone who asks.
    if (!client.password) {
        throw ApiError.unauthorized(
            'This account was created with Google. Please use Login with Google, or set a password with Forgot password.'
        );
    }

    const isValid = await bcrypt.compare(password, client.password);
    if (!isValid) throw ApiError.unauthorized('Invalid email or password.');

    // The login form offers a mobile field, and it used to be ignored outright:
    // any number at all — including one belonging to nobody — was accepted so
    // long as the email and password matched. A field that looks like it is
    // being checked and is not is worse than no field.
    //
    // Checked only when one is supplied, because mobile is optional at signup
    // and a blank field means "not offered", not "must be empty". Compared on
    // digits alone so +91 98765 43210 and 9876543210 are the same number.
    //
    // Deliberately AFTER the password check: reversing them would let anyone
    // test whether a mobile number belongs to a given account without knowing
    // the password.
    // Compared on the LAST 10 DIGITS: the stored number is the national number
    // (7010051951) and people type it with the country code too (+91 70100 51951,
    // 917010051951). Whole-string equality refused those with 'does not match'
    // although it was their own number. Numbers shorter than 10 digits are
    // compared whole.
    const nationalDigits = (value) => digitsOnly(value).slice(-10);
    const suppliedMobile = digitsOnly(data.mobile);
    if (suppliedMobile) {
        const storedMobile = nationalDigits(client.mobile);
        if (!storedMobile) {
            throw ApiError.unauthorized('This account has no mobile number on file.');
        }
        if (storedMobile !== nationalDigits(suppliedMobile)) {
            throw ApiError.unauthorized('That mobile number does not match this account.');
        }
    }

    if (client.is_active !== 1) {
        throw ApiError.forbidden('Your account is not active. Please contact us.');
    }

    // Re-read through the default scope. This instance does not carry the
    // password column at all, which is what makes the stamp below safe.
    const safeClient = await WebsiteClient.findByPk(client.id);

    // Gives the admin Clients list something real in its Last Login column.
    //
    // Stamped on the default-scoped instance deliberately, NOT on `client`.
    // `client` was loaded through `withPassword`, so it carries the hash, and
    // the model's beforeUpdate hook hashes the password whenever a row is
    // saved. Only that hook's own `changed('password')` check holds it off —
    // and a hash fed back through bcrypt yields a hash OF the hash, which
    // matches nothing. The account is then unrecoverable, and it fails
    // silently: the login that breaks it still succeeds, and the NEXT one
    // reads as a mistyped password. On `safeClient` the column is not loaded,
    // so there is nothing there to re-hash.
    //
    // Note this DOES move updated_at, and Sequelize's `silent` option cannot
    // stop it: the column is declared `ON UPDATE CURRENT_TIMESTAMP`, so MySQL
    // rewrites it on any change to the row no matter what the ORM sends. So a
    // sign-in reads as a modification in the admin Clients list. Left as is —
    // the alternative is either writing the old value back by hand on every
    // login, or dropping the DB default that every other table here relies on.
    await safeClient.update({ last_login_at: new Date() });

    return safeClient;
};

// ── Admin CRUD ───────────────────────────────────────────────────────────────

const getAll = async (query = {}, companyId = undefined) => {
    const listQuery = { sort_by: 'created_at', sort_order: 'DESC', ...query };

    const where = {};
    if (query.source && query.source !== 'all') where.source = query.source;
    if (query.vendor_id && query.vendor_id !== 'all') where.vendor_id = Number(query.vendor_id);

    // Clients = organizers only (Jamal, 2026-12-16). A guest's first app login makes an
    // account in this same table (clientOrNull) with no password; signup, admin-create
    // and Google always leave one. Such a guest-only account is hidden unless it owns
    // an event or a booking (then it is an organizer too).
    where[Op.and] = [Sequelize.literal(`NOT (\`WebsiteClient\`.\`source\` = 'website'
        AND \`WebsiteClient\`.\`password\` IS NULL
        AND NOT EXISTS (SELECT 1 FROM events e WHERE e.website_client_id = \`WebsiteClient\`.\`id\`)
        AND NOT EXISTS (SELECT 1 FROM event_bookings b WHERE b.website_client_id = \`WebsiteClient\`.\`id\`))`)];

    return baseService.getAll(WebsiteClient, MODEL_NAME, listQuery, {
        searchFields: ['name', 'email', 'mobile'],
        sortableFields: ['created_at', 'name', 'email', 'last_login_at'],
        companyId,
        moduleSlug: MODULE_SLUG,
        include: VENDOR_INCLUDE,
        attributes: CLIENT_ATTRIBUTES,
        where,
    });
};

const getById = async (id, companyId = undefined) =>
    baseService.getById(WebsiteClient, MODEL_NAME, id, {
        companyId,
        include: VENDOR_INCLUDE,
        attributes: CLIENT_ATTRIBUTES,
    });

const create = async (data, userId = null, companyId = undefined) => {
    const payload = pick(WRITABLE_FIELDS, data);

    if (!payload.name || !String(payload.name).trim()) {
        throw ApiError.badRequest('Full name is required.');
    }
    payload.name = String(payload.name).trim();

    payload.email = normalizeEmail(payload.email);
    if (!payload.email) throw ApiError.badRequest('Email is required.');

    payload.vendor_id = Number(payload.vendor_id) || DEFAULT_VENDOR_ID;
    payload.mobile = digitsOnly(payload.mobile) || null;

    await assertEmailFree(payload.email, payload.vendor_id);
    await assertMobileFree(payload.mobile, payload.vendor_id);

    // REQUIRED, and deliberately so. This table began as a record of who signed
    // up, when an admin-created row was never expected to sign in. Since the
    // client portal shipped it IS an account someone signs into, and there is no
    // forgot-password, set-password or invite endpoint anywhere in the system —
    // so a row created without one can never obtain a password by any route.
    // Optional here meant locked out forever, reported as "Invalid email or
    // password" with nothing on the admin screen to explain it.
    //
    // Checked here and not only in the form: a direct POST bypasses the frontend
    // entirely, which is the same reason assertPasswordValid exists at all.
    if (!data.password) {
        throw ApiError.badRequest(
            'A password is required so the client can sign in to the portal.'
        );
    }
    assertPasswordValid(data.password);
    payload.password = data.password;

    payload.source = 'admin';

    const created = await baseService.create(WebsiteClient, MODEL_NAME, payload, userId, companyId);
    // Admin-made account: the client has never seen the password, so the email carries it.
    require('./notificationEmail.service').notifyEmail('account_created_by_admin', {
        to: payload.email,
        clientId: created.id,
        values: { client_name: payload.name, email: payload.email, temp_password: data.password, account_status: 'Active' },
    });
    return WebsiteClient.findByPk(created.id, { include: VENDOR_INCLUDE });
};

const update = async (id, data, userId = null, companyId = undefined) => {
    const client = await WebsiteClient.findByPk(id);
    if (!client) throw ApiError.notFound('Client not found');

    const payload = pick(WRITABLE_FIELDS, data);

    if (payload.name !== undefined) {
        if (!String(payload.name).trim()) throw ApiError.badRequest('Full name is required.');
        payload.name = String(payload.name).trim();
    }

    if (payload.email !== undefined) {
        payload.email = normalizeEmail(payload.email);
        if (!payload.email) throw ApiError.badRequest('Email is required.');
        await assertEmailFree(payload.email, payload.vendor_id ?? client.vendor_id, id);
    }

    if (payload.mobile !== undefined) {
        payload.mobile = digitsOnly(payload.mobile) || null;
        // `id` excluded, or saving a client without changing its number would
        // report the client's own row as a conflict.
        await assertMobileFree(payload.mobile, payload.vendor_id ?? client.vendor_id, id);
    }

    // Changing a password is an explicit act, never a side effect of an edit
    // that happened to carry the field.
    if (data.password) {
        assertPasswordValid(data.password);
        payload.password = data.password;
    }

    await baseService.update(WebsiteClient, MODEL_NAME, id, payload, userId, companyId);
    return WebsiteClient.findByPk(id, { include: VENDOR_INCLUDE });
};

const STATUS_TEXT = { 0: 'Inactive', 1: 'Active', 2: 'Blocked' };

const updateStatus = async (id, is_active, userId = null, companyId = undefined) => {
    const before = await WebsiteClient.findByPk(id, { attributes: ['id', 'name', 'email', 'is_active'] });
    const result = await baseService.update(
        WebsiteClient,
        MODEL_NAME,
        id,
        // 0/1/2 all meaningful (inactive / active / blocked), so the raw value
        // is kept rather than coerced to a boolean.
        { is_active: Number(is_active) },
        userId,
        companyId
    );
    if (before && Number(before.is_active) !== Number(is_active)) {
        require('./notificationEmail.service').notifyClient('account_status_changed', before, {
            values: { account_status: STATUS_TEXT[Number(is_active)] || String(is_active) },
        });
    }
    return result;
};

/**
 * `uniqueFields: ['email']` is the important part.
 *
 * These are self-signup accounts, so a deleted person coming back and signing
 * up again is ordinary user behaviour, not an edge case. The row is only soft
 * deleted, but `uniq_website_client_email (vendor_id, email)` is a plain unique
 * index that still counts it — so without this the address stays occupied
 * forever and the next signup dies on a duplicate key that Sequelize reports
 * only as "Validation error".
 *
 * base.service already solves this: it stamps the listed unique fields on the
 * way out so the value can be reused. It just defaults to ['slug', 'key'], and
 * nobody told it this table's unique field is the email.
 *
 * With this, deleting frees the address immediately and a returning visitor
 * simply signs up again and gets a working account — no restore, no admin
 * having to switch anything back on.
 */
const deleteById = async (id, userId = null, companyId = undefined) => {
    // Read first: removal stamps the email, and the goodbye mail needs the real one.
    const before = await WebsiteClient.findByPk(id, { attributes: ['id', 'name', 'email'] });
    const result = await baseService.remove(WebsiteClient, MODEL_NAME, id, userId, companyId, {
        uniqueFields: ['email'],
    });
    if (before) require('./notificationEmail.service').notifyClient('account_deleted', before.get({ plain: true }));
    return result;
};

/** Counts for the list header. One grouped query, not four. */
const getStats = async (companyId = undefined) => {
    const where = {};
    if (companyId !== undefined && companyId !== null) where.company_id = companyId;

    const rows = await WebsiteClient.findAll({
        where,
        attributes: ['is_active', [Sequelize.fn('COUNT', Sequelize.col('id')), 'count']],
        group: ['is_active'],
        raw: true,
    });

    const byStatus = rows.reduce((acc, row) => {
        acc[Number(row.is_active)] = Number(row.count);
        return acc;
    }, {});

    // Accounts that cannot sign in at all, because no password was ever set.
    //
    // Scoped to the password sources on purpose: a client who signed up through
    // Google or Facebook has no password by design and signs in through the
    // provider, so counting them here would report a problem that does not
    // exist and bury the rows that are genuinely broken.
    const cannotSignIn = await WebsiteClient.count({
        where: {
            ...where,
            password: null,
            source: { [Op.in]: ['website', 'admin'] },
        },
    });

    return {
        total: Object.values(byStatus).reduce((sum, n) => sum + n, 0),
        active: byStatus[1] || 0,
        inactive: byStatus[0] || 0,
        blocked: byStatus[2] || 0,
        cannot_sign_in: cannotSignIn,
    };
};


// ── Mobile OTP login (the mobile app's sign-in) ─────────────────────────────
//
// A SECOND way in, alongside email + password. The app signs a client in with
// the mobile number already on their record — nothing is created here, so a
// number that is not on an account cannot become one.
//
// ⚠ NOT the same as `sendMobileOtp` / `verifyMobileOtp` in
// websiteClientOAuth.service.js. Those ATTACH a number to an account that is
// already authenticated after a social sign-in, and are authorised by a
// short-lived link token. These two AUTHENTICATE, and are reached with no
// session at all — which is why they are here in the login service rather than
// beside their similarly-named cousins.
//
// ⚠ THERE IS STILL NO SMS PROVIDER. The code is generated, hashed and checked
// for real, but nothing delivers it; with OTP_ACCEPT_ANY on, any value passes.
// See the note on `verifyLoginOtp`.

/** Finds the ONE active client a number belongs to, within a tenant. */
/** The organizer's Guests-list row for this mobile on an upcoming event, invitation sent; or null. */
const invitedGuestFor = async (digits) => {
    const last10 = String(digits || '').slice(-10);
    if (last10.length < 7) return null;
    const { Guest } = require('../models');
    const rows = await Guest.findAll({
        where: {
            event_id: { [Op.ne]: null },
            invited_at: { [Op.ne]: null },
            [Op.and]: [Sequelize.literal(`RIGHT(REGEXP_REPLACE(IFNULL(\`Guest\`.\`mobile\`, ''), '[^0-9]', ''), 10) = ${WebsiteClient.sequelize.escape(last10)}`)],
        },
        attributes: ['id', 'name', 'dial_code', 'event_id'],
        order: [['id', 'DESC']],
        limit: 20,
    });
    if (!rows.length) return null;
    const live = await Event.count({ where: { id: { [Op.in]: rows.map((r) => r.event_id) }, status: 'upcoming' } });
    return live ? { name: rows[0].name, dial_code: rows[0].dial_code, photo: null } : null;
};

const findClientByMobile = async (mobile, vendorId, { allowParticipant = true } = {}) => {
    const digits = digitsOnly(mobile);
    if (digits.length < 7 || digits.length > 15) {
        throw ApiError.badRequest('Please enter a valid mobile number.');
    }

    const resolvedVendorId = Number(vendorId) || DEFAULT_VENDOR_ID;

    /**
     * `unscoped`, because the OTP hash is the whole point of this lookup.
     *
     * The model's defaultScope excludes `otp_hash` — correct everywhere else,
     * and it silently broke this flow: `verifyLoginOtp` read `client.otp_hash`
     * as `undefined` and answered "please request a code first" for every code,
     * including a correct one just issued.
     *
     * `password` stays excluded rather than using the `withPassword` scope the
     * OAuth flow reaches for. Nothing here needs it, and an instance that does
     * not carry the hash cannot re-hash it on save — the trap that silently
     * bricks an account.
     */
    /**
     * Match on what was TYPED, and on the same number without a country code.
     *
     * Every stored `mobile` here is the bare national number (10 digits), with
     * the country code held separately in `dial_code`. But the login form shows
     * a `+91` prefix, so people reasonably type `+91 98846 99435` — which
     * `digitsOnly` turns into 12 digits and an exact match rejects, reporting
     * "no account is registered with that number" about an account that plainly
     * exists. That is a wrong answer, not a strict one.
     *
     * So the last 10 digits are tried as well. Kept to a small explicit
     * candidate list rather than a `LIKE '%…'` suffix match: a wildcard prefix
     * cannot use the index, and it would also match a DIFFERENT subscriber
     * whose number merely ends the same way.
     */
    const candidates = [...new Set([digits, digits.slice(-10)])];

    let client = await WebsiteClient.unscoped().findOne({
        where: { vendor_id: resolvedVendorId, mobile: { [Op.in]: candidates } },
        attributes: { exclude: ['password'] },
    });

    if (!client && allowParticipant) {
        // If not found in website_clients, check if the person was registered as a participant under an event
        let participant = await EventParticipant.findOne({
            where: { mobile: { [Op.in]: candidates } },
            order: [['id', 'DESC']],
        });

        // Invited by an organizer but never scanned (Jamal, 2026-12-09): a
        // mobile on an upcoming event's Guests list with the invitation sent
        // may sign in too; My Events then joins them to that event.
        if (!participant) participant = await invitedGuestFor(digits);

        if (participant) {
            const nationalMobile = digits.length > 10 ? digits.slice(-10) : digits;
            // company_id from the vendor, like register(): without it the account was
            // invisible in Admin -> Clients (every admin read filters by company) but
            // still held the number, so signup said "already exists" (Jamal, 2026-12-03).
            const vendor = await Vendor.findByPk(resolvedVendorId, { attributes: ['id', 'company_id'] });
            // A DELETED account may still hold this number: free it first, or the create hits
            // uniq_website_client_mobile and the app shows a raw "Duplicate entry" (Jamal, 2026-12-16).
            await assertMobileFree(nationalMobile, resolvedVendorId);
            client = await WebsiteClient.create({
                name: participant.name || 'Participant',
                dial_code: participant.dial_code || '+91',
                mobile: nationalMobile,
                vendor_id: resolvedVendorId,
                company_id: vendor?.company_id ?? null,
                source: 'website',
                is_active: 1,
                avatar_url: participant.photo || null,
            });

            // Link existing participant records for this mobile to the new client account
            await EventParticipant.update(
                { participant_client_id: client.id },
                { where: { mobile: { [Op.in]: candidates }, participant_client_id: null } }
            );

            client = await WebsiteClient.unscoped().findByPk(client.id, {
                attributes: { exclude: ['password'] },
            });
        }
    }

    /*
      A number that is only an EVENT'S CONTACT PERSON gets no account here
      (Jamal, 2026-10-26) — the contact person lives on the event. The login
      steps below sign them in from the event instead (contactPersonFor).
    */

    /**
     * ⚠ THIS ANSWER REVEALS WHETHER A NUMBER IS REGISTERED.
     *
     * The email login deliberately says "Invalid email or password" for both an
     * unknown address and a wrong password, so it cannot be used to enumerate
     * accounts. This one does not, and that is a considered trade, not an
     * oversight: these accounts are created BY AN ADMIN, so someone typing
     * their own number and being told nothing is wrong — then waiting for a
     * code that can never arrive — has no way to discover that they were never
     * added. Say so instead.
     *
     * If account enumeration matters more than that, return the same generic
     * "code sent" here and fail at verify.
     */
    if (!client) {
        throw ApiError.unauthorized('No account is registered with that mobile number.');
    }
    if (Number(client.is_active) !== 1) {
        throw ApiError.forbidden('Your account is not active. Please contact us.');
    }
    return client;
};

/**
 * Step 1 — issue a code to a registered number.
 *
 * No password is involved, so a client created by social sign-in (which has no
 * password at all) can use the app. That is a feature of this route, not a hole:
 * possession of the number is what is being tested, in place of the password.
 */
/**
 * The client behind a number, or null when there is none — only "not
 * registered" is swallowed, so a contact person can be tried next.
 */
const clientOrNull = async (mobile, vendorId, opts) => {
    try {
        return await findClientByMobile(mobile, vendorId, opts);
    } catch (e) {
        if (e.statusCode === 401) return null;
        throw e;
    }
};

/**
 * A number with no account that is an event's CONTACT PERSON (2026-10-26):
 * the code is kept in contact_person_logins, never on a client row.
 */
const contactPersonOtp = async (cp, data) => {
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const otpHash = await bcrypt.hash(code, 10);
    const [row] = await ContactPersonLogin.findOrCreate({
        where: { vendor_id: cp.vendorId, mobile: cp.mobile },
        defaults: { vendor_id: cp.vendorId, mobile: cp.mobile },
    });
    await row.update({
        otp_hash: otpHash,
        otp_expires_at: new Date(Date.now() + OTP_TTL_SECONDS * 1000),
        otp_attempts: 0,
    });
    const mobileDigits = digitsOnly(data.mobile);
    const [delivery, smsDelivery] = await Promise.all([
        msg91.sendOtp({ dialCode: cp.dialCode, mobile: mobileDigits, code, purpose: 'login' }),
        msg91Sms.sendOtp({ dialCode: cp.dialCode, mobile: mobileDigits, code, purpose: 'login' }),
    ]);
    delivery.delivered = delivery.delivered || smsDelivery.delivered;
    if (!delivery.delivered) {
        logger.info?.(`[OTP] login code for contact person ${cp.dialCode}${cp.mobile}: ${code} (NOT SENT — ${delivery.reason})`);
    }
    const echo = process.env.NODE_ENV !== 'production'
        && (process.env.OTP_DEV_ECHO === 'true'
            || delivery.reason === 'disabled'
            || delivery.reason === 'not_configured');
    return {
        expires_in: OTP_TTL_SECONDS,
        delivered: delivery.delivered,
        ...(delivery.delivered || process.env.NODE_ENV === 'production'
            ? {}
            : { delivery_error: delivery.reason }),
        ...(echo ? { dev_code: code } : {}),
    };
};

const requestLoginOtp = async (data = {}, vendorId = DEFAULT_VENDOR_ID) => {
    const isOrganizer = data.login_as === 'organizer';
    const client = await clientOrNull(data.mobile, vendorId, { allowParticipant: !isOrganizer });
    if (!client) {
        // Not a client: an event's contact person signs in from the event.
        const cp = await eventOrganizer.contactPersonFor(data.mobile, Number(vendorId) || DEFAULT_VENDOR_ID);
        if (!cp) throw ApiError.unauthorized('No account is registered with that mobile number.');
        if (!isOrganizer) {
            throw ApiError.forbidden('This number is an event contact person. Please sign in as Event Organizer.');
        }
        return contactPersonOtp(cp, data);
    }

    // The app's "Event Organizer" button sends `login_as: 'organizer'`. There is
    // no organizer flag on the account, so owning a live event is the test —
    // the same rows `GET /client/events` returns. Refused BEFORE a code is
    // issued, so nobody types an OTP only to be turned away afterwards.
    if (data.login_as === 'organizer') {
        // A client (super admin) holds a plan and may sign in before creating
        // their first event; anyone else must own a live event.
        // ...or be the organizer the owner named on one: link those events
        // to this account now, so the count below is true.
        const organised = await eventOrganizer.claimForClient(client);
        // Plans are per event (2026-12-16): new hosts hold no account plan, so a booked date
        // counts as being a client too.
        const owned = client.subscription_plan_id
            ? 1
            : organised
                || await Event.count({ where: { website_client_id: client.id } })
                || await require('../models').EventBooking.count({ where: { website_client_id: client.id } });
        if (!owned) {
            throw ApiError.forbidden('This mobile number is not registered as an event organizer.');
        }
    }

    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const otpHash = await bcrypt.hash(code, 10);

    // `hooks: false` so the model's beforeUpdate password hook cannot fire on a
    // row we did not load the password for.
    await client.update(
        {
            otp_hash: otpHash,
            otp_expires_at: new Date(Date.now() + OTP_TTL_SECONDS * 1000),
            otp_attempts: 0,
        },
        { hooks: false }
    );

    // Delivery. The hash is already stored above, so a send that fails costs a
    // retry rather than an unverifiable code — see msg91Whatsapp.service.
    //
    // Both channels are tried when both are enabled — MSG91_SMS_OTP_ENABLED
    // defaults to false, so this is a no-op (WhatsApp-only, today's behaviour)
    // until it is explicitly turned on. SMS is what makes the code box
    // autofill-able on Android; WhatsApp cannot be autofilled by the OS at all.
    const mobileDigits = digitsOnly(data.mobile);
    const [delivery, smsDelivery] = await Promise.all([
        msg91.sendOtp({ dialCode: client.dial_code, mobile: mobileDigits, code, purpose: 'login' }),
        msg91Sms.sendOtp({ dialCode: client.dial_code, mobile: mobileDigits, code, purpose: 'login' }),
    ]);
    delivery.delivered = delivery.delivered || smsDelivery.delivered;
    // No email copy: a mobile login sends the code to the mobile only (WhatsApp / SMS).
    // Jamal, 2026-12-03 - the login_otp email copy was removed.

    if (!delivery.delivered) {
        // Only when nothing was sent, and never in production: without this the
        // code is unrecoverable on a machine with no MSG91 credentials.
        logger.info?.(
            `[OTP] login code for website_client ${client.id} -> ${client.dial_code || ''}${digitsOnly(data.mobile)}: ` +
            `${code} (NOT SENT — ${delivery.reason})`
        );
    }

    /*
      The code is returned to the caller when it could not be delivered for a
      reason we chose — WhatsApp switched off with MSG91_OTP_ENABLED=false, or
      no credentials on this machine — as well as when OTP_DEV_ECHO asks for it.

      Without this, turning delivery off would lock every account out: the code
      is generated, hashed, stored and still CHECKED, but nothing would ever
      show it. Verification is not weakened; only the delivery channel changes.

      NEVER in production, whatever the flags say — that guard is the reason
      this is safe to leave on locally.
    */
    const echo =
        process.env.NODE_ENV !== 'production'
        && (process.env.OTP_DEV_ECHO === 'true'
            || delivery.reason === 'disabled'
            || delivery.reason === 'not_configured');

    return {
        expires_in: OTP_TTL_SECONDS,
        delivered: delivery.delivered,
        // Withheld in production: the reason describes our own configuration
        // and is of no use to the person holding the phone.
        ...(delivery.delivered || process.env.NODE_ENV === 'production'
            ? {}
            : { delivery_error: delivery.reason }),
        ...(echo ? { dev_code: code } : {}),
    };
};

/**
 * Step 2 — check the code and return the client to sign in.
 *
 * ⚠ OTP_ACCEPT_ANY makes the code decorative: with it on, ANY value passes,
 * so this endpoint proves only that the caller knows a registered number. That
 * is the agreed state until SMS exists. Turn it off the moment it does; nothing
 * else in this flow has to change.
 *
 * `mobile_verified` is deliberately NOT set by this route. Under the bypass it
 * would be a lie, and outside it the number was already verified when it was
 * put on the account.
 */
const verifyLoginOtp = async (data = {}, vendorId = DEFAULT_VENDOR_ID) => {
    const code = digitsOnly(data.otp);
    const client = await clientOrNull(data.mobile, vendorId, {
        allowParticipant: data.login_as !== 'organizer',
    });
    if (!client) {
        // An event's contact person (no account): checked against their code.
        const cp = await eventOrganizer.contactPersonFor(data.mobile, Number(vendorId) || DEFAULT_VENDOR_ID);
        if (!cp) throw ApiError.unauthorized('No account is registered with that mobile number.');
        const row = await ContactPersonLogin.findOne({ where: { vendor_id: cp.vendorId, mobile: cp.mobile } });
        if (!row || !row.otp_hash || !row.otp_expires_at) {
            throw ApiError.badRequest('Please request a code first.');
        }
        if (new Date(row.otp_expires_at).getTime() < Date.now()) {
            throw ApiError.badRequest('That code has expired. Please request a new one.');
        }
        if (row.otp_attempts >= OTP_MAX_ATTEMPTS) {
            throw ApiError.badRequest('Too many incorrect attempts. Please request a new code.');
        }
        const ok = process.env.OTP_ACCEPT_ANY === 'true'
            || (code.length === 6 && (await bcrypt.compare(code, row.otp_hash)));
        if (!ok) {
            await row.update({ otp_attempts: row.otp_attempts + 1 });
            throw ApiError.badRequest('That code is not correct.');
        }
        await row.update({ otp_hash: null, otp_expires_at: null, otp_attempts: 0, last_login_at: new Date() });
        return { contactPerson: cp };
    }

    if (!client.otp_hash || !client.otp_expires_at) {
        throw ApiError.badRequest('Please request a code first.');
    }
    if (new Date(client.otp_expires_at).getTime() < Date.now()) {
        throw ApiError.badRequest('That code has expired. Please request a new one.');
    }
    if (client.otp_attempts >= OTP_MAX_ATTEMPTS) {
        throw ApiError.badRequest('Too many incorrect attempts. Please request a new code.');
    }

    const acceptAny = process.env.OTP_ACCEPT_ANY === 'true';
    const matches =
        acceptAny || (code.length === 6 && (await bcrypt.compare(code, client.otp_hash)));

    if (!matches) {
        // Counted BEFORE the throw, or the cap is decorative.
        await client.update({ otp_attempts: client.otp_attempts + 1 }, { hooks: false });
        throw ApiError.badRequest('That code is not correct.');
    }

    if (acceptAny) {
        logger.warn?.(
            `[OTP] OTP_ACCEPT_ANY is on — accepted an unchecked login code for website_client ${client.id}`
        );
    }

    // Cleared so a used code can never be replayed.
    await client.update(
        { otp_hash: null, otp_expires_at: null, otp_attempts: 0, last_login_at: new Date() },
        { hooks: false }
    );

    // Link any unlinked participant rows for this mobile to this client
    const mobileDigits = digitsOnly(client.mobile);
    const candidates = [...new Set([mobileDigits, mobileDigits.slice(-10)])].filter((d) => d.length >= 7);
    if (candidates.length > 0) {
        await EventParticipant.update(
            { participant_client_id: client.id },
            { where: { mobile: { [Op.in]: candidates }, participant_client_id: null } }
        );

        // Synchronize avatar and name from participant if client is missing them
        const latestParticipant = await EventParticipant.findOne({
            where: { mobile: { [Op.in]: candidates } },
            order: [['id', 'DESC']],
        });
        if (latestParticipant) {
            const clientUpdates = {};
            if (latestParticipant.photo && !client.avatar_url) {
                clientUpdates.avatar_url = latestParticipant.photo;
            }
            if (latestParticipant.name && (!client.name || client.name === 'Participant' || client.name === client.mobile)) {
                clientUpdates.name = latestParticipant.name;
            }
            if (Object.keys(clientUpdates).length > 0) {
                await client.update(clientUpdates, { hooks: false });
            }
        }
    }

    // Re-read through the default scope so the caller never holds otp_hash.
    // The events this number is the contact person of are found by number on
    // every request (eventOrganizerAccess) — nothing to link here.
    return WebsiteClient.findByPk(client.id);
};

// ── Public: forgot password (6-digit code to the registered email) ──────────
// Jamal, 2026-12-03. Three steps on the public site: email -> code -> new password.
// The code uses the same otp_* columns as the mobile login code (one live code per
// account). OTP_ACCEPT_ANY is deliberately NOT honoured here: a reset code that
// accepts anything would let anyone take over any account.
const RESET_RESEND_SECONDS = 60;

const findResetClient = async (data, vendorId) => {
    const email = normalizeEmail(data.email);
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw ApiError.badRequest('Please enter a valid email address.');
    }
    // withPassword: only to know SET (Google account, no password yet) from RESET.
    const client = await WebsiteClient.scope('withPassword').findOne({
        where: { email, vendor_id: Number(vendorId) || DEFAULT_VENDOR_ID },
        attributes: ['id', 'name', 'email', 'is_active', 'password', 'otp_hash', 'otp_expires_at', 'otp_attempts'],
    });
    if (!client) throw ApiError.notFound('No account is registered with this email address.');
    if (Number(client.is_active) !== 1) {
        throw ApiError.forbidden('This account is not active. Please contact support.');
    }
    return client;
};

/** 'set' = the account has no password yet (signed up with Google); 'reset' otherwise. */
const passwordMode = (client) => (client.password ? 'reset' : 'set');

/**
 * Emails a 6-digit code to the client's own address (one live code per account, in otp_*).
 * Shared by Forgot password (public) and Set Password (portal, signed in).
 * mode 'set' uses its own template, password_set_code: "Set your password", not "reset".
 */
const sendPasswordCode = async (client, mode) => {
    // One code a minute, so the button cannot be used to flood someone's inbox.
    if (client.otp_expires_at) {
        const issuedAt = new Date(client.otp_expires_at).getTime() - OTP_TTL_SECONDS * 1000;
        const wait = Math.ceil((issuedAt + RESET_RESEND_SECONDS * 1000 - Date.now()) / 1000);
        if (wait > 0) throw ApiError.badRequest(`Please wait ${wait} seconds before asking for a new code.`);
    }

    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    await client.update(
        {
            otp_hash: await bcrypt.hash(code, 10),
            otp_expires_at: new Date(Date.now() + OTP_TTL_SECONDS * 1000),
            otp_attempts: 0,
        },
        { hooks: false }
    );

    const minutes = String(Math.round(OTP_TTL_SECONDS / 60));
    const setting = mode === 'set';
    const mail = require('./notificationEmail.service');
    let sent = false;
    try {
        const r = await mail.sendTriggerEmail(setting ? 'password_set_code' : 'password_reset_code', {
            to: client.email,
            values: { client_name: client.name, email: client.email, reset_code: code, otp: code, otp_minutes: minutes },
        });
        sent = (r.sent || []).length > 0;
    } catch (err) {
        logger.warn?.(`[password-reset] template send failed for client ${client.id}: ${err.message}`);
    }
    if (!sent) {
        // Template missing / switched off: the person still needs the code.
        try {
            await require('./emailSender.service').sendDirect({
                to: client.email,
                subject: setting ? 'Set Your Password' : 'Reset Your Password',
                body: require('../utils/baseEmailTemplate').wrapWithBaseTemplate(
                    `<p>Dear ${String(client.name || '').replace(/</g, '&lt;')},</p>` +
                    (setting
                        ? `<p>Your account signs in with Google. Use this code to set a password, so you can also log in with your email:</p>`
                        : `<p>Use this code to reset your EventInvit password:</p>`) +
                    `<p style="font-size:28px;font-weight:700;letter-spacing:6px">${code}</p>` +
                    `<p>It expires in ${minutes} minutes. If you did not ask for this, ignore this email.</p>`,
                    { appName: 'EventInvit', appUrl: process.env.CLIENT_URL || '' }
                ),
            });
            sent = true;
        } catch (err) {
            logger.warn?.(`[password-reset] direct send failed for client ${client.id}: ${err.message}`);
        }
    }
    if (!sent) {
        await client.update({ otp_hash: null, otp_expires_at: null, otp_attempts: 0 }, { hooks: false });
        throw new ApiError('We could not send the code right now. Please try again in a few minutes.', 503);
    }
    return { email: client.email, mode, expires_in: OTP_TTL_SECONDS, resend_in: RESET_RESEND_SECONDS };
};

const requestPasswordReset = async (data = {}, vendorId = DEFAULT_VENDOR_ID) => {
    const client = await findResetClient(data, vendorId);
    return sendPasswordCode(client, passwordMode(client));
};

/** Checks the code; counts a wrong one. Does not use it up (the reset step re-checks). */
const checkResetCode = async (client, otp) => {
    const code = digitsOnly(otp);
    if (code.length !== 6) throw ApiError.badRequest('Please enter the 6-digit code.');
    if (!client.otp_hash || !client.otp_expires_at) {
        throw ApiError.badRequest('Please request a code first.');
    }
    if (new Date(client.otp_expires_at).getTime() < Date.now()) {
        throw ApiError.badRequest('That code has expired. Please request a new one.');
    }
    if (client.otp_attempts >= OTP_MAX_ATTEMPTS) {
        throw ApiError.badRequest('Too many incorrect attempts. Please request a new code.');
    }
    if (!(await bcrypt.compare(code, client.otp_hash))) {
        const attempts = client.otp_attempts + 1;
        await client.update({ otp_attempts: attempts }, { hooks: false });
        const left = OTP_MAX_ATTEMPTS - attempts;
        throw ApiError.badRequest(left > 0
            ? `That code is not correct. ${left} ${left === 1 ? 'attempt' : 'attempts'} left.`
            : 'Too many incorrect attempts. Please request a new code.');
    }
};

const verifyPasswordResetCode = async (data = {}, vendorId = DEFAULT_VENDOR_ID) => {
    const client = await findResetClient(data, vendorId);
    await checkResetCode(client, data.otp);
    return { verified: true, mode: passwordMode(client) };
};

const resetPassword = async (data = {}, vendorId = DEFAULT_VENDOR_ID) => {
    const client = await findResetClient(data, vendorId);
    await checkResetCode(client, data.otp);
    assertPasswordValid(data.password);
    if (data.confirm_password !== undefined && data.confirm_password !== data.password) {
        throw ApiError.badRequest('The two passwords do not match.');
    }
    // Hooks ON so beforeUpdate hashes the new password; the code is cleared so it cannot be replayed.
    await client.update({ password: String(data.password), otp_hash: null, otp_expires_at: null, otp_attempts: 0 });
    // Signed out everywhere: whoever had the old password must not stay signed in.
    await require('./clientSession.service').revokeAllOthers(client.id, null, 'password_reset');
    return client;
};

// ── Portal (signed in): Set Password for an account with none (Google sign-up) ──
// Jamal, 2026-12-15, the Notion pattern: Settings -> Security shows "Set Password", proved
// by a code to the account's own email (the session alone is not enough: a borrowed laptop
// must not be able to add a password). Once set, the card is the normal Change Password.
const loadForSet = async (clientId) => {
    const client = await WebsiteClient.scope('withPassword').findByPk(clientId, {
        attributes: ['id', 'name', 'email', 'is_active', 'password', 'otp_hash', 'otp_expires_at', 'otp_attempts'],
    });
    if (!client) throw ApiError.notFound('Account not found.');
    if (client.password) {
        throw ApiError.badRequest('This account already has a password. Use Change Password instead.');
    }
    if (!client.email) throw ApiError.badRequest('Add an email address to your account first.');
    return client;
};

const requestSetPasswordCode = async (clientId) => sendPasswordCode(await loadForSet(clientId), 'set');

const setPasswordWithCode = async (clientId, data = {}) => {
    const client = await loadForSet(clientId);
    await checkResetCode(client, data.otp);
    assertPasswordValid(data.password);
    if (data.confirm_password !== undefined && data.confirm_password !== data.password) {
        throw ApiError.badRequest('The two passwords do not match.');
    }
    // Hooks ON so beforeUpdate hashes it; the code is cleared so it cannot be replayed.
    await client.update({ password: String(data.password), otp_hash: null, otp_expires_at: null, otp_attempts: 0 });
    return client;
};

/**
 * One-time repair (2026-12-03), safe to run again: accounts created without a company
 * (old mobile-login participant accounts) get their vendor's company, so Admin -> Clients
 * shows them and they can be edited / deleted there. Returns the number of rows fixed.
 */
const backfillMissingCompany = async () => {
    const [, meta] = await WebsiteClient.sequelize.query(
        `UPDATE website_clients wc
           JOIN vendors v ON v.id = wc.vendor_id
            SET wc.company_id = v.company_id
          WHERE wc.company_id IS NULL AND v.company_id IS NOT NULL`
    );
    const fixed = Number(meta?.affectedRows ?? meta ?? 0) || 0;
    if (fixed) logger.info?.(`[website_clients] gave a company to ${fixed} account(s) that had none`);
    return fixed;
};

module.exports = {
    backfillMissingCompany,
    requestPasswordReset,
    verifyPasswordResetCode,
    resetPassword,
    requestSetPasswordCode,
    setPasswordWithCode,
    assertMobileFree,
    register,
    login,
    requestLoginOtp,
    verifyLoginOtp,
    getAll,
    getById,
    getStats,
    create,
    update,
    updateStatus,
    deleteById,
    // Alias used by approval.service.js executeApprovedAction
    remove: deleteById,
};
