const { asyncHandler } = require('../utils/helpers');
const ApiResponse = require('../utils/apiResponse');
const service = require('../services/clientInvitationSend.service');

/**
 * Invitations flow — Share with Guests (step 3) and Track Responses (step 4).
 * See clientInvitationSend.service: a send is RECORDED in invitation_sends
 * (no WhatsApp / email provider is connected yet). The owner always comes from
 * the session (`req.websiteClient`), never the request.
 */

const audience = asyncHandler(async (req, res) => {
    const data = await service.getAudience(req.websiteClient, { eventId: req.query.event_id });
    return ApiResponse.success(res, data, 'Invitation audience retrieved');
});

const send = asyncHandler(async (req, res) => {
    const data = await service.send(req.websiteClient, req.body);
    if (data.duplicate) return ApiResponse.success(res, data, 'This invitation was already sent; it was not sent again.');
    return ApiResponse.created(
        res,
        data,
        data.status === 'scheduled'
            ? `Invitation scheduled for ${data.recipients} guest${data.recipients === 1 ? '' : 's'}`
            : data.channel === 'email'
                ? `Invitation emailed to ${data.delivered} guest${data.delivered === 1 ? '' : 's'}${data.failed ? ` (${data.failed} failed)` : ''}`
                : `Invitation saved for ${data.recipients} guest${data.recipients === 1 ? '' : 's'}`,
    );
});

const list = asyncHandler(async (req, res) => {
    const data = await service.list(req.websiteClient, req.query);
    return ApiResponse.success(res, data, 'Shared invitations retrieved');
});

const resend = asyncHandler(async (req, res) => {
    const data = await service.resend(req.websiteClient, req.params.id);
    return ApiResponse.success(res, data, data.status === 'sent' ? 'Invitation sent again' : data.status === 'failed' ? `Could not send it: ${data.failed_reason || 'unknown reason'}` : 'Invitation saved again');
});

const remove = asyncHandler(async (req, res) => {
    const data = await service.remove(req.websiteClient, req.params.id);
    return ApiResponse.success(res, data, 'Recipient removed');
});

/* ── Invitation History (one row per send) ── */

const campaigns = asyncHandler(async (req, res) => {
    const data = await service.campaigns(req.websiteClient, req.query);
    return ApiResponse.success(res, data, 'Invitation history retrieved');
});

const campaign = asyncHandler(async (req, res) => {
    const data = await service.campaign(req.websiteClient, req.params.key);
    return ApiResponse.success(res, data, 'Invitation retrieved');
});

const resendCampaign = asyncHandler(async (req, res) => {
    const data = await service.resendCampaign(req.websiteClient, req.params.key);
    const s = (n) => `${n} guest${n === 1 ? '' : 's'}`;
    return ApiResponse.success(res, data, data.delivered
        ? `Invitation sent again to ${s(data.delivered)}${data.failed ? ` (${data.failed} could not be reached)` : ''}`
        : `Could not send it again: ${data.reasons[0] || 'no guest could be reached'}`);
});

const removeCampaign = asyncHandler(async (req, res) => {
    const data = await service.removeCampaign(req.websiteClient, req.params.key);
    return ApiResponse.success(res, data, 'Invitation deleted');
});

module.exports = { audience, send, list, resend, remove, campaigns, campaign, resendCampaign, removeCampaign };
