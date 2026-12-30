/**
 * Google / Facebook sign-in for `website_clients`.
 *
 * ── Why the authorization-code flow, server side ────────────────────────────
 * The client secret never reaches the browser. The browser is only ever sent to
 * the provider and back; the code-for-token exchange and the profile read both
 * happen from this process, over TLS, straight to the provider.
 *
 * ── Why ONE fixed callback URL ──────────────────────────────────────────────
 * Google and Facebook only redirect to URIs registered in their console. Tenant
 * sites live on arbitrary subdomains and custom domains (§120), so registering
 * each one is impossible. Instead every provider redirects back to THIS server,
 * and the tenant URL the visitor came from rides along inside `state`. One URI
 * per provider is registered, forever, no matter how many tenants exist.
 *
 * ── Why `state` is signed ───────────────────────────────────────────────────
 * `state` carries the URL we will redirect the browser to at the end. If that
 * were attacker-controlled this endpoint would be an open redirect wearing the
 * backend's domain — a ready-made phishing hop. So it is a short-lived JWT
 * signed with ACCESS_TOKEN_SECRET, AND the URL inside is re-checked against the
 * allowlist when it comes back. Signing alone is not enough: it only proves we
 * minted it, and we mint whatever the start request asks for.
 */
const crypto = require('crypto');
const axios = require('axios');
const jwt = require('jsonwebtoken');
const {
    sequelize, Sequelize, WebsiteClient, Vendor,
    ClientSession, ClientTwoFactor, ClientBackupCode, ClientDeviceToken,
    ClientMobileCode, ClientEmailLoginCode,
} = require('../models');
const { QueryTypes } = Sequelize;
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');
const { acceptAnyCode } = require('../utils/env');
const { fullNumber } = require('../utils/phone');
const { toWhatsAppNumber } = require('./msg91Whatsapp.service');

const DEFAULT_VENDOR_ID = Number(process.env.WEBSITE_CLIENT_DEFAULT_VENDOR_ID || 1);

/** State is only in flight for the length of a consent screen. */
const STATE_TTL_SECONDS = 600;

const normalizeEmail = (value) => String(value || '').trim().toLowerCase();

// ── Provider definitions ─────────────────────────────────────────────────────

/**
 * Google's profile is read from the OIDC userinfo endpoint rather than by
 * decoding `id_token`. Same data, and it sidesteps the question of verifying a
 * JWT signature against Google's rotating JWKS — we already trust this response
 * because we fetched it ourselves over TLS with our own client secret.
 */
const PROVIDERS = {
    google: {
        label: 'Google',
        authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
        tokenUrl: 'https://oauth2.googleapis.com/token',
        userInfoUrl: 'https://openidconnect.googleapis.com/v1/userinfo',
        scope: 'openid email profile',
        clientId: () => process.env.GOOGLE_CLIENT_ID,
        clientSecret: () => process.env.GOOGLE_CLIENT_SECRET,
        // `prompt=select_account` so a shared machine does not silently reuse
        // whoever signed in last — the account chooser in the mockup.
        extraAuthParams: { access_type: 'online', prompt: 'select_account' },
        normalizeProfile: (data) => ({
            provider_id: data.sub,
            name: data.name || data.given_name || '',
            email: normalizeEmail(data.email),
            // Google states explicitly whether it has verified the address.
            email_verified: data.email_verified === true || data.email_verified === 'true',
            avatar_url: data.picture || null,
        }),
    },

    facebook: {
        label: 'Facebook',
        authorizeUrl: 'https://www.facebook.com/v21.0/dialog/oauth',
        tokenUrl: 'https://graph.facebook.com/v21.0/oauth/access_token',
        userInfoUrl: 'https://graph.facebook.com/v21.0/me',
        scope: 'email,public_profile',
        clientId: () => process.env.FACEBOOK_APP_ID,
        clientSecret: () => process.env.FACEBOOK_APP_SECRET,
        // `auth_type: 'rerequest'` matters more than it looks. Facebook lets a
        // person untick "email address" on the consent screen, and once they
        // have declined it, authorising again NEVER asks a second time - the
        // dialog just flashes past and the profile comes back without an email
        // forever. This is the documented way to ask again. Costs nothing when
        // the permission was already granted.
        extraAuthParams: { auth_type: 'rerequest' },
        userInfoParams: { fields: 'id,name,email,picture.type(large)' },
        normalizeProfile: (data) => ({
            provider_id: data.id,
            name: data.name || '',
            // Facebook may hand back NO email: an account registered by phone,
            // or the user declining the email permission on the consent screen.
            // That case is handled by the caller, not papered over here.
            email: normalizeEmail(data.email),
            // Facebook does not expose a per-address verification flag. An
            // account's email is confirmed at registration, so it is treated as
            // verified — the same assumption every Facebook Login integration
            // makes, and the reason linking is scoped per vendor.
            email_verified: Boolean(data.email),
            avatar_url: data.picture?.data?.url || null,
        }),
    },
};

const getProvider = (name) => {
    const provider = PROVIDERS[String(name || '').toLowerCase()];
    if (!provider) throw ApiError.badRequest('Unknown sign-in provider.');
    return provider;
};

/** Configured = both halves present. A half-configured provider is not offered. */
const isProviderConfigured = (name) => {
    const provider = PROVIDERS[String(name || '').toLowerCase()];
    return Boolean(provider && provider.clientId() && provider.clientSecret());
};

const listConfiguredProviders = () =>
    Object.keys(PROVIDERS).filter(isProviderConfigured);

// ── Callback URL ─────────────────────────────────────────────────────────────

/**
 * Must match what is registered in the provider console EXACTLY — scheme, host,
 * port, path, trailing slash. A mismatch is the single most common cause of
 * `redirect_uri_mismatch`, and the provider reports it before our code runs.
 */
const callbackUrl = (providerName) => {
    const base = String(process.env.OAUTH_CALLBACK_BASE_URL || '').replace(/\/$/, '');
    if (!base) {
        throw ApiError.badRequest(
            'OAUTH_CALLBACK_BASE_URL is not set, so the sign-in redirect cannot be built.'
        );
    }
    return `${base}/api/v1/public/website-clients/oauth/${providerName}/callback`;
};

// ── Return-URL allowlist ─────────────────────────────────────────────────────

const normalizeHost = (host) =>
    String(host || '').trim().toLowerCase().replace(/:\d+$/, '').replace(/^www\./, '');

const allowedOrigins = () =>
    String(process.env.FRONTEND_URL || '')
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean);

const rootDomains = () =>
    String(process.env.PUBLIC_SITE_ROOT_DOMAINS || '')
        .split(',')
        .map((d) => normalizeHost(d))
        .filter(Boolean);

/**
 * Decides whether we are willing to send a browser to `rawUrl` at the end of a
 * sign-in. Three ways to qualify, cheapest first:
 *
 *   1. the exact origin is in FRONTEND_URL (the admin panel, local dev ports)
 *   2. the host sits under a configured public-site root domain
 *   3. the host resolves to a real tenant in `company_websites`
 *
 * Anything else is refused. This is the open-redirect guard, so it fails
 * closed: any parse error, any unknown host, and the answer is no.
 */
const isAllowedReturnTo = async (rawUrl) => {
    let url;
    try {
        url = new URL(String(rawUrl));
    } catch {
        return false;
    }

    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;

    if (allowedOrigins().includes(url.origin)) return true;

    const host = normalizeHost(url.hostname);
    if (!host) return false;

    if (rootDomains().some((root) => host === root || host.endsWith(`.${root}`))) return true;

    // Last resort — one indexed lookup against the tenant table.
    try {
        const rows = await sequelize.query(
            `SELECT id FROM company_websites
             WHERE slug = :host OR custom_domain = :host
                OR custom_domain = :withWww
             LIMIT 1`,
            { replacements: { host, withWww: `www.${host}` }, type: QueryTypes.SELECT }
        );
        return rows.length > 0;
    } catch (err) {
        logger.error?.(`OAuth return-to lookup failed: ${err.message}`);
        return false;
    }
};

// ── State ────────────────────────────────────────────────────────────────────

const stateSecret = () => {
    const secret = process.env.ACCESS_TOKEN_SECRET;
    if (!secret) throw ApiError.badRequest('ACCESS_TOKEN_SECRET is not set.');
    return secret;
};

const signState = (payload) =>
    jwt.sign({ ...payload, nonce: crypto.randomBytes(8).toString('hex') }, stateSecret(), {
        expiresIn: STATE_TTL_SECONDS,
    });

const verifyState = (state) => {
    try {
        return jwt.verify(String(state || ''), stateSecret());
    } catch {
        // Covers a tampered state, a foreign state, and simply taking too long
        // on the consent screen. All three mean the same thing to the visitor.
        return null;
    }
};

// ── Step 1: where to send the browser ────────────────────────────────────────

const buildAuthorizeUrl = async ({ provider: providerName, returnTo, vendorId, companyId }) => {
    const provider = getProvider(providerName);

    if (!isProviderConfigured(providerName)) {
        throw ApiError.badRequest(`${provider.label} sign-in is not configured on this server.`);
    }

    if (!(await isAllowedReturnTo(returnTo))) {
        throw ApiError.badRequest('That return address is not an allowed site.');
    }

    const state = signState({
        p: providerName,
        r: returnTo,
        v: Number(vendorId) || DEFAULT_VENDOR_ID,
        c: companyId ?? null,
    });

    const params = new URLSearchParams({
        client_id: provider.clientId(),
        redirect_uri: callbackUrl(providerName),
        response_type: 'code',
        scope: provider.scope,
        state,
        ...provider.extraAuthParams,
    });

    return `${provider.authorizeUrl}?${params.toString()}`;
};

// ── Step 2: code -> tokens -> profile ────────────────────────────────────────

const exchangeCodeForProfile = async (rawProviderName, code) => {
    const providerName = String(rawProviderName || '').toLowerCase();
    const provider = getProvider(providerName);

    let tokenResponse;
    try {
        tokenResponse = await axios.post(
            provider.tokenUrl,
            new URLSearchParams({
                client_id: provider.clientId(),
                client_secret: provider.clientSecret(),
                code,
                redirect_uri: callbackUrl(providerName),
                grant_type: 'authorization_code',
            }).toString(),
            {
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                    Accept: 'application/json',
                },
                timeout: 15000,
            }
        );
    } catch (err) {
        // An authorization code is single-use. Browsers re-issue the callback
        // (prefetch, a refresh, a double navigation), so the losing requests
        // report a SPENT code while the winning one is still working. Reported
        // as-is, that reads like the cause of the failure when it is a
        // side-effect of it - which is exactly how this one hid.
        const detail = err?.response?.data?.error;
        if (detail?.error_subcode === 36009 || /already been used|has been used/i.test(detail?.message || '')) {
            throw ApiError.badRequest('This sign-in link was already used. Please try signing in again.');
        }
        throw err;
    }

    // Graph API sometimes answers 200 with an error body rather than a 4xx, so
    // axios does not throw and the missing token is the only symptom.
    if (tokenResponse.data?.error) {
        const detail = tokenResponse.data.error?.message || 'unknown error';
        throw ApiError.badRequest(`${provider.label} rejected the sign-in: ${detail}`);
    }

    const accessToken = tokenResponse.data?.access_token;
    if (!accessToken) throw ApiError.badRequest('The sign-in provider did not return an access token.');


    // `appsecret_proof` is required when the app has "Require app secret for
    // API calls" switched on (Advanced > Security). It is off by default, and
    // when it is off Facebook simply ignores this - so sending it always costs
    // nothing and removes one silent 400 from the list of possible failures.
    const extraParams = {};
    if (providerName === 'facebook') {
        extraParams.appsecret_proof = crypto
            .createHmac('sha256', provider.clientSecret())
            .update(accessToken)
            .digest('hex');
    }

    const userInfo = await axios.get(provider.userInfoUrl, {
        params: { ...(provider.userInfoParams || {}), ...extraParams },
        headers: { Authorization: `Bearer ${accessToken}` },
        timeout: 15000,
    });

    const profile = provider.normalizeProfile(userInfo.data || {});
    if (!profile.provider_id) {
        throw ApiError.badRequest('The sign-in provider did not identify the account.');
    }
    return profile;
};

// ── Step 3: find or create the client ────────────────────────────────────────

/**
 * Joins a provider's identity to an existing account with the same email.
 *
 * ── AN ADDRESS NOBODY PROVED (2026-12-24) ───────────────────────────────────
 * Anyone can sign up with somebody else's email. The provider has now proved who owns the
 * address, so whoever made the account must not keep a way in: every session ends, and the
 * password, the mobile (it signs in too), a half-done two-step setup and the push devices go, in
 * the same transaction. Events, bookings and guests stay. The owner of the address adds a mobile
 * in the phone step, and a password in Settings if they want one.
 *
 * `samePerson`: the right two-step code was just given, so this IS the person who made the
 * account; it is joined as it is. An account with a proved email always is.
 */
const linkAccount = (clientId, { email, provider_id, avatar_url }, { samePerson = false } = {}) =>
    sequelize.transaction(async (transaction) => {
        const client = await WebsiteClient.findOne({
            where: { id: clientId, email }, transaction, lock: transaction.LOCK.UPDATE,
        });
        if (!client) throw ApiError.badRequest('This account has changed. Please sign in again.');

        const patch = { provider_id, avatar_url: client.avatar_url || avatar_url || null, email_verified: 1 };
        if (Number(client.email_verified) !== 1 && !samePerson) {
            Object.assign(patch, {
                password: null, mobile: null, mobile_verified: 0, mobile_proved: null, mobile_proved_at: null,
                otp_hash: null, otp_sent_to: null, otp_expires_at: null, otp_attempts: 0,
            });
            const where = { website_client_id: client.id };
            await ClientSession.update(
                { revoked_at: new Date(), revoked_reason: 'email_proved' },
                { where: { ...where, revoked_at: null }, transaction },
            );
            await ClientTwoFactor.destroy({ where, transaction });
            await ClientBackupCode.destroy({ where, transaction });
            await ClientMobileCode.destroy({ where, transaction });
            await ClientEmailLoginCode.destroy({ where, transaction });
            await ClientDeviceToken.update({ is_active: false }, { where, transaction });
            logger.warn?.(`[oauth] website_client ${client.id}: unproved email now proved; old password, mobile and sessions removed`);
        }
        // `source` is not rewritten: it records how the row was first created, and the admin list
        // filters on it. No hooks: there is no new password to hash.
        await client.update(patch, { transaction, hooks: false });
    });

/**
 * Resolution order, and why:
 *
 *   1. (vendor, source, provider_id) — the account we already linked. Survives
 *      the person changing the email on their Google account.
 *   2. (vendor, email) — an existing account, linked on first social sign-in.
 *      ONLY when the provider says the address is verified. Without that check
 *      anyone could register `you@example.com` at a provider that never checks
 *      it and take over your account here.
 *   3. otherwise create a new row.
 *
 * Scoped by vendor throughout: two tenants may legitimately have the same
 * person as separate clients, exactly as the email-uniqueness rule already assumes.
 */
const findOrCreateFromProfile = async ({ providerName, profile, vendorId, companyId }) => {
    const resolvedVendorId = Number(vendorId) || DEFAULT_VENDOR_ID;

    let resolvedCompanyId = companyId ?? null;
    if (resolvedCompanyId == null) {
        const vendor = await Vendor.findByPk(resolvedVendorId, { attributes: ['id', 'company_id'] });
        resolvedCompanyId = vendor?.company_id ?? null;
    }

    // 1 — already linked.
    //
    // Deleted rows are deliberately NOT matched here. A deleted account is gone,
    // so someone signing in afterwards is a NEW client and starts the flow from
    // scratch - including the mobile step, which a reclaimed row would skip by
    // carrying its old number back with it. It also keeps this identical to the
    // password signup path, which has always produced a fresh row.
    //
    // Safe only because deleting stamps the email (`uniqueFields: ['email']` in
    // websiteClient.service), so the old row no longer occupies the unique
    // index. Remove that and the insert below starts colliding again.
    let client = await WebsiteClient.findOne({
        where: {
            vendor_id: resolvedVendorId,
            source: providerName,
            provider_id: String(profile.provider_id),
        },
    });

    let created = false;
    let link = null; // still to be joined, after the two-step code

    // 2 — same verified email, different sign-in method.
    if (!client && profile.email && profile.email_verified) {
        client = await WebsiteClient.findOne({
            where: { vendor_id: resolvedVendorId, email: profile.email },
        });
        if (client && client.is_active === 1) {
            link = {
                email: profile.email,
                provider_id: String(profile.provider_id),
                avatar_url: profile.avatar_url,
            };
            // Two-step sign-in is on: nothing on the account changes until its code is given.
            const waits = await require('./clientTwoFactor.service').isEnabledFor(client.id);
            if (!waits) {
                await linkAccount(client.id, link);
                link = null;
            }
        }
    }

    // 3 — new client.
    if (!client) {
        if (!profile.email) {
            // Facebook can withhold it. Better a clear message than a row with
            // a fabricated address that can never sign in with a password.
            throw ApiError.badRequest(
                'We need your email address to create an account. Please try again and ' +
                    'leave the email permission ticked on the provider\'s consent screen.'
            );
        }

        // An unverified provider email may not claim an existing local account,
        // and there is a UNIQUE-ish expectation on (vendor, email) enforced in
        // the service — so a collision here is a real conflict, not a link.
        const clash = await WebsiteClient.findOne({
            where: { vendor_id: resolvedVendorId, email: profile.email },
            attributes: ['id', 'email', 'deleted_at'],
            paranoid: false,
        });

        if (clash && clash.deleted_at) {
            // Deleted BEFORE `uniqueFields: ['email']` shipped, so it still
            // holds the address and would break the insert below with an opaque
            // "Validation error". Free it the same way a delete does now, then
            // carry on and create the new account. Self-healing beats asking
            // someone to go and fix a row they cannot even see.
            await clash.update(
                { email: `${clash.email}-d${Date.now().toString().slice(-13)}`.slice(0, 255) },
                { hooks: false, paranoid: false }
            );
            logger.warn(
                `Freed the email held by soft-deleted website_client ${clash.id} ` +
                    `so its owner could sign up again`
            );
        } else if (clash) {
            throw ApiError.badRequest(
                'An account with this email already exists. Please sign in with your password.'
            );
        }

        client = await WebsiteClient.create({
            vendor_id: resolvedVendorId,
            company_id: resolvedCompanyId,
            // No account plan, same as the email signup (Jamal, 2026-12-16: plans are per event).
            subscription_plan_id: null,
            name: profile.name || profile.email.split('@')[0],
            email: profile.email,
            // No password at all. The column is nullable, and the login service
            // rejects a row without one, so a social account cannot be signed
            // into with a guessed password.
            password: null,
            source: providerName,
            is_client: true,
            provider_id: String(profile.provider_id),
            avatar_url: profile.avatar_url,
            email_verified: profile.email_verified ? 1 : 0,
            mobile_verified: 0,
            is_active: 1,
            created_by: null,
        });
        created = true;
    }

    if (client.is_active !== 1) {
        throw ApiError.forbidden('Your account is not active. Please contact us.');
    }

    // Re-read through the default scope, then stamp — the same reasoning as the
    // password login: the instance that is saved must not be carrying a hash.
    const safeClient = await WebsiteClient.findByPk(client.id);
    await safeClient.update({ last_login_at: new Date() });

    return { client: safeClient, created, link };
};


// ── Mobile verification after a social sign-in ───────────────────────────────
//
// A provider tells us who someone is, never their phone number, so the mobile
// step happens after the round trip rather than inside it.
//
// Authorising that step is the awkward part: these accounts have no session, so
// there is no cookie to trust. Instead the callback mints a short-lived token
// bound to that one client id and that one purpose. It cannot read anything,
// cannot be replayed as a login, and expires in minutes.

const MOBILE_TOKEN_TTL_SECONDS = 900;   // 15 min: enough to type a number
const OTP_TTL_SECONDS = 600;            // 10 min
const OTP_MAX_ATTEMPTS = 5;

const signMobileToken = (clientId) =>
    jwt.sign({ sub: Number(clientId), purpose: 'mobile_link' }, stateSecret(), {
        expiresIn: MOBILE_TOKEN_TTL_SECONDS,
    });

const verifyMobileToken = (token) => {
    try {
        const decoded = jwt.verify(String(token || ''), stateSecret());
        // The purpose check is what stops a token minted elsewhere with the
        // same secret from being spent here.
        if (decoded.purpose !== 'mobile_link') return null;
        return decoded;
    } catch {
        return null;
    }
};

const loadClientFromMobileToken = async (token) => {
    const decoded = verifyMobileToken(token);
    if (!decoded) throw ApiError.unauthorized('This verification link has expired. Please sign in again.');

    const client = await WebsiteClient.scope('withPassword').findByPk(decoded.sub);
    if (!client) throw ApiError.notFound('Account not found.');
    if (client.is_active !== 1) throw ApiError.forbidden('Your account is not active.');
    return client;
};

/** The typed number, in the form the code table and the account keep it. */
const linkNumber = (dialCode, mobile, client) => {
    const num = require('./signupOtp.service').parseNumber({ dial_code: dialCode || client.dial_code, mobile });
    if (num.mobile.length < 7) throw ApiError.badRequest('Please enter a valid mobile number.');
    return num;
};

/**
 * Sends a code to `mobile`, through the same service as the sign-up form (2026-12-24; before, this
 * step only wrote the code to the log). Throws when it cannot be sent, so the page can say so.
 * No email copy: emailing the code would let anyone "verify" a number they do not
 * own (Jamal, 2026-12-03 - mobile_verify_otp email copy removed).
 */
const sendMobileOtp = async ({ token, dialCode, mobile }) => {
    const client = await loadClientFromMobileToken(token);
    const num = linkNumber(dialCode, mobile, client);

    // Same number, another account, same tenant: the signup form's own check (Jamal,
    // 2026-12-15). It also frees a number still held by a DELETED account; the old
    // findOne here skipped deleted rows, so saving hit uniq_website_client_mobile and
    // the popup showed a raw "Duplicate entry".
    await require('./websiteClient.service').assertMobileFree(num.mobile, client.vendor_id, client.id);

    return require('./signupOtp.service').issueCode(client.vendor_id, num, 'phone step', client.id);
};

/** Checks the code and, only then, writes the number onto the account. */
const verifyMobileOtp = async ({ token, dialCode, mobile, otp }) => {
    const client = await loadClientFromMobileToken(token);
    const num = linkNumber(dialCode, mobile, client);

    // Code, full number and account belong together: looked up by the number it was sent to, and
    // checked together with the account that asked for it.
    const { proved, use } = await require('./signupOtp.service')
        .checkCode(client.vendor_id, num, otp, { acceptAny: acceptAnyCode(), account: client.id });
    if (!proved) {
        logger.warn?.(`[OTP] OTP_ACCEPT_ANY is on — accepted an unchecked code for website_client ${client.id}`);
    }

    // Checked again: another account may have taken the number since the code was sent.
    await require('./websiteClient.service').assertMobileFree(num.mobile, client.vendor_id, client.id);

    // Proved (organizer access) only when the code went to exactly the number being stored.
    const full = fullNumber(num.dialCode, num.mobile);
    const sentToFull = full && toWhatsAppNumber(num.dialCode, num.mobile) === full.replace(/\D/g, '');
    await client.update(
        {
            dial_code: num.dialCode,
            mobile: num.mobile,
            // Only the right code proves the person holds this number. Let in by the testing
            // switch, the number is stored but NOT marked verified: a `1` written here would
            // outlive the switch and mislead whatever later trusts it.
            mobile_verified: proved ? 1 : 0,
            ...(proved && sentToFull ? require('./mobileProof.service').provedPatch(full) : {}),
        },
        { hooks: false }
    );
    await use();

    return WebsiteClient.findByPk(client.id);
};

module.exports = {
    // Exported so the mobile OTP LOGIN in websiteClient.service.js uses the same
    // TTL and attempt cap as this flow. Two copies would drift, and an OTP whose
    // lifetime depends on which endpoint issued it is a support ticket nobody
    // can reproduce.
    OTP_TTL_SECONDS,
    OTP_MAX_ATTEMPTS,
    PROVIDERS,
    signMobileToken,
    sendMobileOtp,
    verifyMobileOtp,
    getProvider,
    isProviderConfigured,
    listConfiguredProviders,
    callbackUrl,
    isAllowedReturnTo,
    signState,
    verifyState,
    buildAuthorizeUrl,
    exchangeCodeForProfile,
    findOrCreateFromProfile,
    linkAccount,
};
