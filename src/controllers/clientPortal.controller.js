const { asyncHandler } = require('../utils/helpers');
const ApiResponse = require('../utils/apiResponse');
const ApiError = require('../utils/apiError');
const clientPortalService = require('../services/clientPortal.service');
const clientMobileChange = require('../services/clientMobileChange.service');
const accountDeletion = require('../services/accountDeletion.service');
const quickActionsService = require('../services/clientQuickActions.service');
const mediaService = require('../services/media.service');
const logger = require('../utils/logger');
const { clearWebsiteClientCookies } = require('../middleware/websiteClientAuth');
const sessionService = require('../services/clientSession.service');

const vendorOf = (req) => req.body.vendor_id || req.query.vendor_id || req.companyId || undefined;
const sessionOf = (req) => ({ unprovedSession: req.websiteClient.unprovedSession });

/**
 * The signed-in client's own profile plus the plan assigned to them.
 * Reads req.websiteClient, set by isWebsiteClientAuthenticated.
 */
const me = asyncHandler(async (req, res) => {
    // An event contact person has no account: who they are comes from the event.
    if (req.contactPerson) {
        const client = await require('../services/eventOrganizer.service')
            .contactPersonProfile(req.contactPerson);
        return ApiResponse.success(res, { client }, 'Client profile retrieved');
    }
    const client = await clientPortalService.getMe(req.websiteClient.id, sessionOf(req));
    if (!client) throw ApiError.notFound('Account not found.');
    return ApiResponse.success(res, { client }, 'Client profile retrieved');
});

/**
 * Everything the Create Event wizard may offer, narrowed to the client's plan.
 * One request rather than four — all of it derives from the same plan lookup.
 */
const eventOptions = asyncHandler(async (req, res) => {
    // The app gets the plan's MOBILE menus, the portal its WEBSITE menus.
    const options = await clientPortalService.getEventOptions(req.websiteClient.id, {
        platform: clientPortalService.platformFromHeader(req.get('x-client')),
        // Create Event from a booked date: that booking's plan decides the options.
        bookingId: req.query.booking_id || null,
        // Inside an event: THAT event's plan decides its sections (per-event plans, 2026-12-03).
        eventId: req.query.event_id || null,
    });
    return ApiResponse.success(res, options, 'Event options retrieved');
});

/**
 * Replace the client's favourite templates. PUT, not PATCH: the body is the
 * complete new list, not a delta.
 */
const setFavouriteTemplates = asyncHandler(async (req, res) => {
    const ids = await clientPortalService.setFavouriteTemplates(
        req.websiteClient.id,
        req.body?.template_ids
    );
    if (ids === null) throw ApiError.notFound('Account not found.');
    return ApiResponse.success(res, { favourite_templates: ids }, 'Favourites updated');
});

/**
 * Home → Quick Actions: the menus the account's plan grants (`available`) and
 * the ones the organizer put on Home, in order (`selected`).
 */
const getQuickActions = asyncHandler(async (req, res) => {
    const data = await quickActionsService.get(req.websiteClient);
    return ApiResponse.success(res, data, 'Quick actions retrieved');
});

/** PUT `{ slugs: [...] }` — the complete new order; `null` = back to default. */
const saveQuickActions = asyncHandler(async (req, res) => {
    const slugs = req.body && Object.prototype.hasOwnProperty.call(req.body, 'slugs')
        ? req.body.slugs
        : undefined;
    const data = await quickActionsService.save(req.websiteClient, slugs);
    return ApiResponse.success(res, data, 'Quick actions saved');
});

/**
 * Inline one of OUR uploaded files as a data URI, for the invitation download.
 *
 * ── WHY THE CLIENT PORTAL NEEDS ITS OWN ──────────────────────────────────────
 * `GET /media/proxy` does exactly this, but sits behind `isAuthenticated` — the
 * ADMIN token. A website client has a different session entirely, so it is 401
 * to them. This is the same service call under the client's own guard.
 *
 * ── WHY A PROXY IS NEEDED AT ALL ─────────────────────────────────────────────
 * The storage bucket sends no `Access-Control-Allow-Origin`, so a `<canvas>`
 * that has drawn the frame or a decoration straight from its CDN URL is
 * "tainted" and refuses `toDataURL()`. The browser cannot fetch the image
 * itself to work around it either. The server has no such restriction.
 *
 * `readAsDataUri` is SSRF-guarded: it accepts only the configured storage base
 * or a URL already sitting on one of our own decoration / frame / template
 * rows, and refuses internal hosts outright. It grants a client nothing that a
 * plain fetch of the file's own URL would not already give them.
 */
const proxyImage = asyncHandler(async (req, res) => {
    const result = await mediaService.readAsDataUri(
        req.query.url,
        req.websiteClient.company_id ?? 1
    );
    return ApiResponse.success(res, result);
});


// ── Self-service account management ──────────────────────────────────────────
//
// The client id comes from `req.websiteClient` — the session — in every one of
// these. None of them accepts an id, which is what makes them impossible to
// aim at another account.

/** Update the signed-in client's own profile. */
const updateMe = asyncHandler(async (req, res) => {
    if (req.contactPerson) {
        throw ApiError.forbidden('Your details are kept on the event. Please ask the event owner to change them.');
    }
    const client = await clientPortalService.updateMe(req.websiteClient.id, req.body, sessionOf(req));
    logger.logRequest(req, `Client profile updated: ${req.websiteClient.id}`);
    return ApiResponse.success(res, { client }, 'Profile updated');
});

/** Change or confirm the mobile number (2026-12-24): step 1 sends the code, step 2 saves the number. */
const ownMobileOnly = (req) => {
    if (req.contactPerson) {
        throw ApiError.forbidden('Your number is kept on the event. Please ask the event owner to change it.')
            .with({ code: 'mobile_not_yours' });
    }
};

const requestMobileCode = asyncHandler(async (req, res) => {
    ownMobileOnly(req);
    const data = await clientMobileChange.requestCode(req.websiteClient, req.body);
    return ApiResponse.success(res, data, 'We sent a code to this number.');
});

const verifyMobileCode = asyncHandler(async (req, res) => {
    ownMobileOnly(req);
    await clientMobileChange.verifyCode(req.websiteClient, req.body, req.sessionJti);
    logger.logRequest(req, `Client mobile confirmed: ${req.websiteClient.id}`);
    // This session has just proved the number.
    const client = await clientPortalService.getMe(req.websiteClient.id, { unprovedSession: !req.sessionJti });
    return ApiResponse.success(res, { client }, 'Your mobile number is confirmed.');
});

/**
 * Change the signed-in client's password.
 *
 * ⚠ EVERY OTHER SESSION IS SIGNED OUT. Changing a password is what somebody
 * does when they think another person has it, and until sessions were stored
 * this could not be honoured at all — the other device kept its stateless token
 * and stayed signed in for up to seven more days. `website_clients` still has no
 * `password_changed_at` column (unlike every other portal's table), so this is
 * done by revoking the rows rather than by comparing token timestamps.
 *
 * The caller's own session is spared: signing yourself out of the form you just
 * submitted reads as the change having failed.
 */
const changeMyPassword = asyncHandler(async (req, res) => {
    await clientPortalService.changeMyPassword(req.websiteClient.id, req.body);
    const revoked = await sessionService.revokeAllOthers(
        req.websiteClient.id,
        req.sessionJti,
        'password_change',
    );
    const mail = require('../services/notificationEmail.service');
    mail.notifyClient('password_changed', req.websiteClient.id, { values: mail.requestValues(req) });
    logger.logRequest(req, `Client password changed: ${req.websiteClient.id} (${revoked} sessions revoked)`);
    return ApiResponse.success(res, { signed_out_sessions: revoked }, revoked
        ? `Password updated. You have been signed out on ${revoked} other ${revoked === 1 ? 'device' : 'devices'}.`
        : 'Password updated');
});

/**
 * Close the signed-in client's own account.
 *
 * The session cookies are cleared on the way out. Without that the browser
 * keeps a token for a row that no longer resolves, and the next request reads
 * as a mysterious 401 rather than as "you closed your account".
 */
const deleteMyAccount = asyncHandler(async (req, res) => {
    if (req.contactPerson) {
        throw ApiError.forbidden('There is no account to delete — you are signed in as an event contact person.');
    }
    // The body carries the proof: { password } or { code } — see accountDeletion.service.js.
    await accountDeletion.confirm(req.websiteClient.id, req.body);
    clearWebsiteClientCookies(res);
    logger.logRequest(req, `Client deleted their account: ${req.websiteClient.id}`);
    return ApiResponse.success(res, null, 'Your account has been deleted.');
});

/** What the delete screen shows: ways to confirm, live events, unused booked dates. */
const deletionSummary = asyncHandler(async (req, res) => {
    if (req.contactPerson) {
        throw ApiError.forbidden('There is no account to delete — you are signed in as an event contact person.');
    }
    return ApiResponse.success(res, await accountDeletion.summary(req.websiteClient.id), 'Account deletion');
});

/** Body: { method: 'mobile' | 'email' }. The address is always the account's own. */
const requestDeletionCode = asyncHandler(async (req, res) => {
    if (req.contactPerson) {
        throw ApiError.forbidden('There is no account to delete — you are signed in as an event contact person.');
    }
    const result = await accountDeletion.requestCode(req.websiteClient.id, req.body.method);
    logger.logRequest(req, `Account deletion code requested: ${req.websiteClient.id}`);
    return ApiResponse.success(res, result, 'Code sent.');
});

/** The public page (no session). Same answer whether or not the account exists. */
const publicDeletionCode = asyncHandler(async (req, res) => {
    const result = await accountDeletion.publicRequest(req.body, vendorOf(req));
    return ApiResponse.success(res, result, 'If an EventInvit account uses this, a 6-digit code is on its way.');
});

const publicDeletionConfirm = asyncHandler(async (req, res) => {
    await accountDeletion.publicConfirm(req.body, vendorOf(req));
    return ApiResponse.success(res, null, 'Your account has been deleted.');
});


/** Replace the signed-in client's avatar. Multer puts the file on req.file. */
const updateMyAvatar = asyncHandler(async (req, res) => {
    const client = await clientPortalService.updateMyAvatar(req.websiteClient.id, req.file, sessionOf(req));
    logger.logRequest(req, `Client avatar updated: ${req.websiteClient.id}`);
    return ApiResponse.success(res, { client }, 'Photo updated');
});

/** Clear it. The stored file is left alone — see the service. */
const removeMyAvatar = asyncHandler(async (req, res) => {
    const client = await clientPortalService.removeMyAvatar(req.websiteClient.id, sessionOf(req));
    return ApiResponse.success(res, { client }, 'Photo removed');
});

/** Additional Details (2026-10-29): the profile cover image. */
const updateMyCover = asyncHandler(async (req, res) => {
    if (req.contactPerson) {
        throw ApiError.forbidden('Your details are kept on the event. Please ask the event owner to change them.');
    }
    const client = await clientPortalService.updateMyCover(req.websiteClient.id, req.file, sessionOf(req));
    logger.logRequest(req, `Client cover updated: ${req.websiteClient.id}`);
    return ApiResponse.success(res, { client }, 'Cover image updated');
});

const removeMyCover = asyncHandler(async (req, res) => {
    if (req.contactPerson) {
        throw ApiError.forbidden('Your details are kept on the event. Please ask the event owner to change them.');
    }
    const client = await clientPortalService.removeMyCover(req.websiteClient.id, sessionOf(req));
    return ApiResponse.success(res, { client }, 'Cover image removed');
});

/**
 * Set Password (Jamal, 2026-12-15): for an account with no password (Google sign-up).
 * Step 1 emails a code to the account's own address; step 2 checks it and sets the password.
 * Other sessions are signed out, as after Change Password; this one stays signed in.
 */
const requestSetPasswordCode = asyncHandler(async (req, res) => {
    const result = await require('../services/websiteClient.service').requestSetPasswordCode(req.websiteClient.id);
    logger.logRequest(req, `Set-password code requested: ${req.websiteClient.id}`);
    return ApiResponse.success(res, result, `We have sent a 6-digit code to ${result.email}.`);
});

const setMyPassword = asyncHandler(async (req, res) => {
    await require('../services/websiteClient.service').setPasswordWithCode(req.websiteClient.id, req.body);
    const revoked = await sessionService.revokeAllOthers(req.websiteClient.id, req.sessionJti, 'password_set');
    const mail = require('../services/notificationEmail.service');
    mail.notifyClient('password_changed', req.websiteClient.id, { values: mail.requestValues(req) });
    logger.logRequest(req, `Client password set: ${req.websiteClient.id} (${revoked} sessions revoked)`);
    return ApiResponse.success(res, null, 'Your password is set. You can now also log in with your email and password.');
});

module.exports = {
    requestSetPasswordCode,
    setMyPassword,
    updateMyAvatar,
    removeMyAvatar,
    updateMyCover,
    removeMyCover,
    updateMe,
    requestMobileCode,
    verifyMobileCode,
    changeMyPassword,
    deleteMyAccount, deletionSummary, requestDeletionCode, publicDeletionCode, publicDeletionConfirm, me, eventOptions, setFavouriteTemplates, proxyImage,
    getQuickActions, saveQuickActions };
