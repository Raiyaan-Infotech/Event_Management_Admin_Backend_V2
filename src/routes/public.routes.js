const express = require('express');
const router = express.Router();
const {
    registerPublicVendorClient,
    loginPublicVendorClient,
} = require('../controllers/publicWebsite.controller');
const {
    resolvePublicSite,
    getPublicSiteBundle,
} = require('../controllers/companyPublicSite.controller');
const websiteClientController = require('../controllers/websiteClient.controller');
const { authLimiter, codeLimiter, refreshLimiter, contactLimiter, emailCodeLimiter, joinEmailCodeLimiter, deletionCodeLimiter } = require('../middleware/rateLimit');
const guestRegistrationController = require('../controllers/guestRegistration.controller');

// ── Company website builder: host-addressed public read model ───────────────
// Consumed by the standalone public site app, which knows the visitor's Host
// but has no company id to send.
// Invitation History tracking (2026-12-15): email open picture, email link clicks, app open / tap.
const inviteTrack = require('../controllers/invitationTracking.controller');
router.get('/invite-track/o/:token', inviteTrack.open);
router.get('/invite-track/c/:token', inviteTrack.click);
router.post('/invite-track', inviteTrack.report);

router.get('/site/resolve', resolvePublicSite);
router.get('/site/bundle', getPublicSiteBundle);
// The website's contact form. The company comes from the page's own address (Origin header).
router.post('/contact', contactLimiter, require('../controllers/contactMessage.controller').publicSubmit);

// Delete an account without the app or a login (Google Play asks for this page).
const accountController = require('../controllers/clientPortal.controller');
router.post('/account-deletion/code', authLimiter, deletionCodeLimiter, accountController.publicDeletionCode);
router.post('/account-deletion/confirm', codeLimiter, accountController.publicDeletionConfirm);

router.post('/vendors/:slug/register-client', registerPublicVendorClient);
router.post('/vendors/:slug/login-client', loginPublicVendorClient);

// ── Website signup ──────────────────────────────────────────────────────────
// The public site's signup form. Creates a `website_clients` row, which the
// admin panel's Clients module lists. No session is issued — these accounts
// have no portal to log into yet.
router.post('/website-clients/register', authLimiter, websiteClientController.register);
// "Send OTP" on the signup form: a 6-digit code on WhatsApp, which register then checks.
router.post('/website-clients/signup/otp', authLimiter, websiteClientController.requestSignupOtp);
// Verifies credentials, then opens a session row — see the controller. Rate
// limited because this is the endpoint somebody points a password list at, and
// until now nothing in this codebase was throttled at all.
router.post('/website-clients/login', authLimiter, websiteClientController.login);
// Step 2 when `login` answers `requires_2fa: true`. A six-digit code, so it
// gets the tight limiter — same reasoning as the OTP verify route below.
router.post('/website-clients/login/2fa/verify', codeLimiter, websiteClientController.verifyLogin2fa);
router.post('/website-clients/logout', websiteClientController.logout);
// Forgot password: 6-digit code to the registered email, then a new password.
// verify / reset take the code, so they get the tight limiter.
router.post('/website-clients/password/forgot', authLimiter, websiteClientController.requestPasswordReset);
router.post('/website-clients/password/verify', codeLimiter, websiteClientController.verifyPasswordResetCode);
router.post('/website-clients/password/reset', codeLimiter, websiteClientController.resetPassword);

// ── Mobile app sign-in: OTP to the number already on the account ────────────
// Distinct from /website-clients/mobile/* below, which ATTACHES a number to an
// account already authenticated by a social sign-in. These AUTHENTICATE.
//
// ⚠ `verify` takes a SIX DIGIT code, so it gets the tight limiter: without one,
// the whole keyspace is reachable in minutes. (Note that with OTP_ACCEPT_ANY
// set, it accepts anything at all — that is an env setting, not something a
// rate limit can compensate for.)
router.post('/website-clients/login/otp/request', authLimiter, websiteClientController.requestLoginOtp);
router.post('/website-clients/login/otp/verify', codeLimiter, websiteClientController.verifyLoginOtp);
// The same sign-in with the account's email instead. Its code is always really checked.
router.post('/website-clients/login/email/request', authLimiter, emailCodeLimiter, websiteClientController.requestEmailLogin);
router.post('/website-clients/login/email/verify', codeLimiter, websiteClientController.verifyEmailLogin);
// Bearer callers refresh explicitly; cookie callers are refreshed in the middleware.
router.post('/website-clients/token/refresh', refreshLimiter, websiteClientController.refreshSession);

// ── Social sign-in ──────────────────────────────────────────────────────────
// `start` and `callback` are top-level browser navigations that answer with a
// 302, not JSON — the browser has to physically leave for the provider and come
// back. Only ONE callback URL is registered per provider (this server's own);
// the tenant site to return to travels inside the signed `state`, because
// tenant domains are open-ended and cannot all be registered up front.
router.get('/website-clients/oauth/providers', websiteClientController.oauthProviders);
router.get('/website-clients/oauth/:provider/start', websiteClientController.oauthStart);
router.get('/website-clients/oauth/:provider/callback', websiteClientController.oauthCallback);

// Mobile step that follows a social sign-in. Authorised by the short-lived
// `link_token` the callback handed over, not by a session — these accounts do
// not have one.
router.post('/website-clients/mobile/send-otp', authLimiter, websiteClientController.sendMobileOtp);
router.post('/website-clients/mobile/verify', codeLimiter, websiteClientController.verifyMobileOtp);

/**
 * Guest self-registration — the mobile app's "New Participant" flow.
 *
 * Unauthenticated by necessity: the person scanning has no account yet. What
 * gates them is the QR token, which every step re-verifies — an invitation you
 * physically hold is the capability, and a token that does not decrypt gets no
 * further. `/events/qr/resolve` returns a NARROWED event payload for exactly
 * this reason; the session-protected decode in clientPortal.routes.js carries
 * the host's client id and plan id and must stay behind a login.
 *
 * `join` is NOT here — it is authenticated, under /client, because by then the
 * number has been verified and the row must be written under a real identity.
 */
router.post('/events/qr/resolve', guestRegistrationController.resolve);
router.post('/events/join/otp/request', authLimiter, guestRegistrationController.requestOtp);
router.post('/events/join/otp/verify', codeLimiter, guestRegistrationController.verifyOtp);
// Public events (2026-12-24): the code goes to the email, and `confirm` makes the account and the
// participant together. The two above stay for installed app versions and for private events.
router.post('/events/join/email/request', authLimiter, joinEmailCodeLimiter, guestRegistrationController.requestEmailCode);
router.post('/events/join/email/verify', codeLimiter, guestRegistrationController.verifyEmailCode);
// No limiter: the ticket is 256 random bits, given only for a right code.
router.post('/events/join/email/confirm', guestRegistrationController.confirmEmailJoin);

module.exports = router;
