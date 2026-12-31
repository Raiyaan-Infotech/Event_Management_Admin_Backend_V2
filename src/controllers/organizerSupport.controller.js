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

    myEnd: asyncHandler(async (req, res) => ApiResponse.success(res, await service.organizerEnd(caller(req)), 'Chat ended')),
    myFeedback: asyncHandler(async (req, res) => ApiResponse.success(res, await service.organizerFeedback(caller(req), req.params.id, req.body || {}), 'Thank you')),

    // Admin portal
    /** Somebody who can answer has the admin portal open: the organizers see "Online". */
    here: (req, res, next) => {
        const role = req.user.role;
        const canReply = ['developer', 'super_admin'].includes(role?.slug) || role?.permissions?.some((p) => p.slug === 'organizer_support.edit');
        if (canReply) service.touchTeam(req.companyId);
        next();
    },
    unread: asyncHandler(async (req, res) => ApiResponse.success(res, await service.teamUnread(req.companyId), 'Loaded')),
    list: asyncHandler(async (req, res) => ApiResponse.success(res, await service.list(req.companyId, req.query), 'Loaded')),
    messages: asyncHandler(async (req, res) => ApiResponse.success(res, await service.teamMessages(req.companyId, req.params.clientId, req.query), 'Loaded')),
    send: asyncHandler(async (req, res) => ApiResponse.created(
        res, await service.teamSend(req.companyId, req.params.clientId, req.body || {}, req.file, req.user), 'Message sent',
    )),
    end: asyncHandler(async (req, res) => ApiResponse.success(res, await service.teamEnd(req.companyId, req.params.clientId, req.user), 'Chat ended')),
};
