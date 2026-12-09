const service = require('../services/clientPushAudience.service');
const { PUSH_FIELDS } = require('../services/clientEventNotification.service');
const { asyncHandler } = require('../utils/helpers');
const ApiResponse = require('../utils/apiResponse');

/** Push Notifications → Audience (client portal). Host-only — resolved by `req.websiteClient`. */
const cid = (req) => req.websiteClient.id;

/* Variables the Create Notification page offers — the push renderer's own list. */
const list = asyncHandler(async (req, res) => ApiResponse.success(
    res, { ...(await service.list(cid(req), req.params.id)), merge_fields: PUSH_FIELDS }, 'Audiences loaded.'));
const options = asyncHandler(async (req, res) => ApiResponse.success(res, await service.options(cid(req), req.params.id), 'Guests loaded.'));
const getOne = asyncHandler(async (req, res) => ApiResponse.success(res, await service.getOne(cid(req), req.params.id, req.params.audienceId), 'Audience loaded.'));
const create = asyncHandler(async (req, res) => ApiResponse.created(res, await service.create(cid(req), req.params.id, req.body), 'Audience created.'));
const update = asyncHandler(async (req, res) => ApiResponse.success(res, await service.update(cid(req), req.params.audienceId, req.body), 'Audience updated.'));
const setMembers = asyncHandler(async (req, res) => ApiResponse.success(res, await service.setMembers(cid(req), req.params.audienceId, req.body), 'Members saved.'));
const setStatus = asyncHandler(async (req, res) => {
    const result = await service.setStatus(cid(req), req.params.audienceId, req.body);
    return ApiResponse.success(res, result, result.audience.status === 'active' ? 'Audience activated.' : 'Audience deactivated.');
});
const remove = asyncHandler(async (req, res) => ApiResponse.success(res, await service.remove(cid(req), req.params.audienceId), 'Audience deleted.'));

module.exports = { list, options, getOne, create, update, setMembers, setStatus, remove };
