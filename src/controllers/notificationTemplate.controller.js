const notificationTemplateService = require('../services/notificationTemplate.service');
const ApiResponse = require('../utils/apiResponse');
const logger = require('../utils/logger');
const { asyncHandler } = require('../utils/helpers');

const getAll = asyncHandler(async (req, res) => {
    const result = await notificationTemplateService.getAll(req.query, req.companyId);
    logger.logRequest(req, `Fetched ${result.data.length} notification templates`);
    return ApiResponse.paginated(res, result.data, result.pagination);
});

const getVariables = asyncHandler(async (req, res) => {
    return ApiResponse.success(res, { variables: notificationTemplateService.getAvailableVariables() });
});

const getSystemTriggers = asyncHandler(async (req, res) => {
    // ?summary=1 (list + detail pages): without the suggested email/WhatsApp/in-app text,
    // which only the create wizard needs - 109 KB -> a few KB (performance, 2026-12-04).
    const all = notificationTemplateService.getSystemTriggers();
    const summary = ['1', 'true'].includes(String(req.query.summary || ''));
    return ApiResponse.success(res, {
        triggers: summary ? all.map(({ suggested, ...rest }) => rest) : all,
        sections: notificationTemplateService.getSections(),
        // Sender Email must be on one of these (SES verified domains).
        email_sender_domains: require('../services/sesMailer.service').allowedDomains(),
        default_sender_email: require('../services/sesMailer.service').fromEmail(),
    });
});

const getCounts = asyncHandler(async (req, res) => {
    const counts = await notificationTemplateService.getCounts(req.companyId);
    return ApiResponse.success(res, { counts });
});

const testSend = asyncHandler(async (req, res) => {
    const result = await notificationTemplateService.testSend(req.params.id, req.body, req.companyId);
    logger.logRequest(req, `Test send for notification template ${req.params.id}`);
    return ApiResponse.success(res, result, 'Test message processed');
});

const getById = asyncHandler(async (req, res) => {
    const template = await notificationTemplateService.getById(req.params.id, req.companyId);
    logger.logRequest(req, `Fetched notification template ${req.params.id}`);
    return ApiResponse.success(res, { template });
});

const create = asyncHandler(async (req, res) => {
    const template = await notificationTemplateService.create(req.body, req.user.id, req.companyId);
    logger.logRequest(req, `Created notification template: ${template.name}`);
    return ApiResponse.success(res, { template }, 'Notification template created successfully', 201);
});

const update = asyncHandler(async (req, res) => {
    const template = await notificationTemplateService.update(
        req.params.id,
        req.body,
        req.user.id,
        req.companyId
    );
    logger.logRequest(req, `Updated notification template ${req.params.id}`);
    return ApiResponse.success(res, { template }, 'Notification template updated successfully');
});

const updateStatus = asyncHandler(async (req, res) => {
    const template = await notificationTemplateService.updateStatus(
        req.params.id,
        req.body.is_active,
        req.user.id,
        req.companyId
    );
    logger.logRequest(req, `Updated status for notification template ${req.params.id}`);
    return ApiResponse.success(res, { template }, 'Notification template status updated successfully');
});

const duplicate = asyncHandler(async (req, res) => {
    const template = await notificationTemplateService.duplicate(req.params.id, req.user.id, req.companyId);
    logger.logRequest(req, `Duplicated notification template ${req.params.id}`);
    return ApiResponse.success(res, { template }, 'Notification template duplicated successfully', 201);
});

const deleteById = asyncHandler(async (req, res) => {
    await notificationTemplateService.deleteById(req.params.id, req.user.id, req.companyId);
    logger.logRequest(req, `Deleted notification template ${req.params.id}`);
    return ApiResponse.success(res, null, 'Notification template deleted successfully');
});

module.exports = {
    getAll,
    getVariables,
    getSystemTriggers,
    getCounts,
    testSend,
    getById,
    create,
    update,
    updateStatus,
    duplicate,
    deleteById,
};
