const service = require('../services/guestRegistration.service');
const joinEmail = require('../services/eventJoinEmail.service');
const sessionService = require('../services/clientSession.service');
const twoFactor = require('../services/clientTwoFactor.service');
const ApiResponse = require('../utils/apiResponse');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');
const { asyncHandler } = require('../utils/helpers');

/**
 * Guest self-registration — the mobile app's "New Participant" flow.
 *
 * The first three handlers are UNAUTHENTICATED by necessity: the person has no
 * account yet. Each one is gated by a QR token that has to decrypt, which is
 * what stops this being an open account factory — see the service header.
 */

/** Step 1 — decode the scanned code into an event plus its two dropdowns. */
const resolve = asyncHandler(async (req, res) => {
    const token = req.body?.token ?? req.body?.qr_token ?? req.query?.token;
    const result = await service.resolveInvite(token);
    logger.logRequest(req, `QR resolved to event ${result.event.id}`);
    return ApiResponse.success(res, result, 'Invitation found');
});

/** Step 2a — the "Verify" button beside the mobile field. */
const requestOtp = asyncHandler(async (req, res) => {
    const result = await service.requestOtp(req.body);
    logger.logRequest(req, 'Guest registration OTP requested');
    return ApiResponse.success(res, result, 'Verification code sent.');
});

/**
 * Step 2b — the code is checked and the session is issued HERE, not at join.
 *
 * The app needs to be signed in before the final submit so that `join` runs
 * under a real identity, which is what lets it trust the verified number
 * instead of whatever the form posts.
 */
const verifyOtp = asyncHandler(async (req, res) => {
    const client = await service.verifyOtp(req.body);
    // An existing account with two-step sign-in is not opened by a mobile code alone (2026-12-24).
    if (await twoFactor.isEnabledFor(client.id)) throw ApiError.forbidden(twoFactor.APP_MESSAGE);
    const { accessToken, refreshToken } = await sessionService.issueSession({ client, req });

    logger.logRequest(req, `Guest registration verified: client ${client.id}`);
    return ApiResponse.success(
        res,
        {
            client,
            access_token: accessToken,
            refresh_token: refreshToken,
            token_type: 'Bearer',
            expires_in: 15 * 60,
        },
        'Mobile number verified',
    );
});

/** Public event, by email: send the code. See eventJoinEmail.service. */
const requestEmailCode = asyncHandler(async (req, res) => {
    const result = await joinEmail.requestCode(req.body);
    logger.logRequest(req, 'Event join email code requested');
    return ApiResponse.success(res, result, 'Verification code sent to your email.');
});

/** Public event, by email: check the code. Answers with a join ticket, not a session. */
const verifyEmailCode = asyncHandler(async (req, res) => {
    const result = await joinEmail.verifyCode(req.body);
    logger.logRequest(req, 'Event join email verified');
    return ApiResponse.success(res, result, 'Email verified');
});

/** Public event, by email: Confirm. Account + participant, then the same session as verifyOtp. */
const confirmEmailJoin = asyncHandler(async (req, res) => {
    const { client, joined } = await joinEmail.confirm(req.body);
    const { accessToken, refreshToken } = await sessionService.issueSession({ client, req });
    logger.logRequest(req, `Client ${client.id} joined event ${joined.event.id} by email`);
    return ApiResponse.success(
        res,
        {
            event: joined.event,
            created: joined.created,
            rsvp: joined.rsvp,
            client,
            access_token: accessToken,
            refresh_token: refreshToken,
            token_type: 'Bearer',
            expires_in: 15 * 60,
        },
        joined.created ? 'You have joined the event' : 'Your details have been updated',
        joined.created ? 201 : 200,
    );
});

/** Step 3 — Confirm on the review screen. Authenticated. */
const join = asyncHandler(async (req, res) => {
    const client = req.websiteClient;
    if (!client) throw ApiError.unauthorized('Please verify your mobile number first.');

    const result = await service.join(client, req.body);
    if (result.waiting) {
        // Guest limit full: on the waiting list, not joined (see participantWaitlist).
        logger.logRequest(req, `Client ${client.id} waiting (#${result.position}) for event ${result.event.id}`);
        return ApiResponse.success(
            res,
            result,
            'You are on the waiting list. You will be added as soon as there is room.',
            202,
        );
    }
    logger.logRequest(
        req,
        `Client ${client.id} ${result.created ? 'joined' : 'updated their entry for'} event ${result.event.id}`,
    );
    return ApiResponse.success(
        res,
        result,
        result.created ? 'You have joined the event' : 'Your details have been updated',
        result.created ? 201 : 200,
    );
});

/** The app's My Events for somebody who is a guest rather than a host. */
/** Private event (2026-12-17): may this verified person join? Body: { token }. */
const access = asyncHandler(async (req, res) => {
    const client = req.websiteClient;
    if (!client) throw ApiError.unauthorized('Please verify your mobile number first.');
    const result = await service.joinAccess(client, req.body);
    return ApiResponse.success(res, result);
});

/** Private event (2026-12-17): save a Request to join. Approval comes later (organizer app). */
const requestToJoin = asyncHandler(async (req, res) => {
    const client = req.websiteClient;
    if (!client) throw ApiError.unauthorized('Please verify your mobile number first.');
    const result = await service.requestToJoin(client, req.body);
    logger.logRequest(req, `Client ${client.id} requested to join private event ${result.event.id}`);
    return ApiResponse.success(res, result, 'Request sent. The host will review it.', result.updated ? 200 : 201);
});

const myEvents = asyncHandler(async (req, res) => {
    const events = await service.myEvents(req.websiteClient.id, req.websiteClient);
    logger.logRequest(req, `Listed ${events.length} joined events`);
    return ApiResponse.success(res, { events });
});

/** The signed-in guest's own RSVP for one event, plus whether they may still answer. */
const myRsvp = asyncHandler(async (req, res) => {
    const result = await service.getMyRsvp(req.websiteClient.id, req.params.id, req.websiteClient);
    return ApiResponse.success(res, result, 'RSVP retrieved');
});

/** Submit it — once per event; the service refuses a second answer. */
const submitMyRsvp = asyncHandler(async (req, res) => {
    const result = await service.submitMyRsvp(req.websiteClient.id, req.params.id, req.body);
    logger.logRequest(req, `Client ${req.websiteClient.id} answered the RSVP for event ${req.params.id}`);
    return ApiResponse.success(res, result, 'Your RSVP has been submitted');
});

/**
 * The event's participants directory — name, photo, relationship, RSVP
 * status. Open to the host and to any guest who joined; see the service.
 */
const participantsDirectory = asyncHandler(async (req, res) => {
    const members = await service.participantsDirectory(req.websiteClient.id, req.params.id, req.websiteClient);
    return ApiResponse.success(res, members, 'Participants retrieved');
});

module.exports = {
    access,
    requestToJoin,
    requestEmailCode, verifyEmailCode, confirmEmailJoin,
    resolve, requestOtp, verifyOtp, join, myEvents, myRsvp, submitMyRsvp,
    participantsDirectory,
};
