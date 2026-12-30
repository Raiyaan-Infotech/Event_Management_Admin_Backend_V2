const service = require('../services/organizerSupport.service');
const ApiResponse = require('../utils/apiResponse');
const { asyncHandler } = require('../utils/helpers');

/** The signed-in person, also where a contact person's request continues as the event's owner. */
const caller = (req) => req.organizerClient || req.websiteClient;

module.exports = {
    // Event Studio
    myUnread: asyncHandler(async (req, res) => ApiResponse.success(res, await service.organizerUnread(caller(req)), 'Loaded')),
    myMessages: asyncHandler(async (req, res) => ApiResponse.success(res, await service.organizerMessages(caller(req), req.query), 'Loaded')),
    mySend: asyncHandler(async (req, res) => ApiResponse.created(res, await service.organizerSend(caller(req), req.body || {}, req.file), 'Message sent')),

    // Admin portal
    unread: asyncHandler(async (req, res) => ApiResponse.success(res, await service.teamUnread(req.companyId), 'Loaded')),
    list: asyncHandler(async (req, res) => ApiResponse.success(res, await service.list(req.companyId, req.query), 'Loaded')),
    messages: asyncHandler(async (req, res) => ApiResponse.success(res, await service.teamMessages(req.companyId, req.params.clientId, req.query), 'Loaded')),
    send: asyncHandler(async (req, res) => ApiResponse.created(
        res, await service.teamSend(req.companyId, req.params.clientId, req.body || {}, req.file, req.user), 'Message sent',
    )),
};
