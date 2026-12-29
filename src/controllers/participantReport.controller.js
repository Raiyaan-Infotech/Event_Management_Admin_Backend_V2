const service = require('../services/participantReport.service');
const ApiResponse = require('../utils/apiResponse');
const { asyncHandler } = require('../utils/helpers');
const { logActivity } = require('../middleware/activityLogger');

module.exports = {
    /** POST /client/events/:id/participants/:participantId/report: the mobile app. */
    report: asyncHandler(async (req, res) => {
        // A contact person's request continues as the host's (eventOrganizerAccess); the report is their own.
        await service.report(
            { reporter: req.organizerClient || req.websiteClient, host: !!req.organizerClient },
            req.params.id, req.params.participantId, req.body || {},
        );
        return ApiResponse.created(res, null, 'Your report was sent.');
    }),

    options: asyncHandler(async (req, res) => ApiResponse.success(res, await service.options(req.companyId), 'Loaded')),
    list: asyncHandler(async (req, res) => ApiResponse.success(res, await service.list(req.companyId, req.query), 'Loaded')),
    setStatus: asyncHandler(async (req, res) => {
        const data = await service.setStatus(req.companyId, req.params.id, req.body?.status, req.user.id);
        const message = data.status === 'closed' ? 'Report closed' : 'Report opened again';
        await logActivity(req.user.id, 'update', 'participant_reports', `${message} (${data.code})`, null, null, req);
        return ApiResponse.success(res, data, message);
    }),
};
