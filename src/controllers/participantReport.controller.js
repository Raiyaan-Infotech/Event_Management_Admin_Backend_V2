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
    /** Block / unblock in the report's event. The log is where the staff member is kept. */
    setBlocked: asyncHandler(async (req, res) => {
        const data = await service.setBlocked(req.companyId, req.params.id, req.body || {});
        const message = data.participant.is_blocked ? 'Person blocked in this event' : 'Person unblocked in this event';
        await logActivity(req.user.id, 'update', 'participant_reports', `${message} (${data.code})`, null, null, req);
        return ApiResponse.success(res, data, message);
    }),

    /** The organizer, for one event of their own: /client/events/:id/participant-reports. */
    listForOrganizer: asyncHandler(async (req, res) => ApiResponse.success(
        res, await service.listForOrganizer(req.websiteClient.id, req.params.id, req.query), 'Loaded',
    )),
    setStatusForOrganizer: asyncHandler(async (req, res) => {
        const data = await service.setStatusForOrganizer(req.websiteClient.id, req.params.id, req.params.reportId, req.body?.status);
        return ApiResponse.success(res, data, data.status === 'closed' ? 'Report closed' : 'Report opened again');
    }),
};
