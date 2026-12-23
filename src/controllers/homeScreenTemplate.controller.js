const service = require('../services/homeScreenTemplate.service');
const ApiResponse = require('../utils/apiResponse');
const logger = require('../utils/logger');
const { asyncHandler } = require('../utils/helpers');

const getAll = asyncHandler(async (req, res) => {
    const result = await service.getAll(req.query, req.companyId);
    logger.logRequest(req, `Fetched ${result.data.length} home screen templates`);
    return ApiResponse.paginated(res, result.data, result.pagination);
});

const getStats = asyncHandler(async (req, res) => {
    const stats = await service.getStats(req.companyId);
    return ApiResponse.success(res, { stats });
});

const nextCode = asyncHandler(async (req, res) => {
    const theme_code = await service.nextThemeCode();
    return ApiResponse.success(res, { theme_code });
});

const getById = asyncHandler(async (req, res) => {
    const homeScreenTemplate = await service.getById(req.params.id, req.companyId);
    return ApiResponse.success(res, { homeScreenTemplate });
});

const create = asyncHandler(async (req, res) => {
    const homeScreenTemplate = await service.create(req.body, req.user.id, req.companyId);
    logger.logRequest(req, `Created home screen template: ${homeScreenTemplate.name}`);
    return ApiResponse.success(res, { homeScreenTemplate }, 'Template created successfully', 201);
});

const update = asyncHandler(async (req, res) => {
    const homeScreenTemplate = await service.update(req.params.id, req.body, req.user.id, req.companyId);
    logger.logRequest(req, `Updated home screen template ${req.params.id}`);
    return ApiResponse.success(res, { homeScreenTemplate }, 'Template updated successfully');
});

const updateStatus = asyncHandler(async (req, res) => {
    const homeScreenTemplate = await service.updateStatus(req.params.id, req.body.is_active, req.user.id, req.companyId);
    return ApiResponse.success(res, { homeScreenTemplate }, 'Template status updated successfully');
});

const deleteById = asyncHandler(async (req, res) => {
    await service.deleteById(req.params.id, req.user.id, req.companyId);
    logger.logRequest(req, `Deleted home screen template ${req.params.id}`);
    return ApiResponse.success(res, null, 'Template deleted successfully');
});

const setDefault = asyncHandler(async (req, res) => {
    const homeScreenTemplate = await service.setDefault(req.params.id, req.user.id, req.companyId);
    logger.logRequest(req, `Set home screen theme ${req.params.id} as default`);
    return ApiResponse.success(res, { homeScreenTemplate }, 'Default theme updated successfully');
});

const openDesign = asyncHandler(async (req, res) => {
    const result = await service.openDesign(req.params.id, { schema: req.body?.schema, palette_id: req.body?.palette_id }, req.user.id, req.companyId);
    if (result.created) logger.logRequest(req, `Created App Studio design ${result.app_studio_theme_id} for home screen theme ${req.params.id}`);
    return ApiResponse.success(res, result);
});

const assignedEvents = asyncHandler(async (req, res) => {
    const result = await service.assignedEvents(req.params.id, req.query, req.companyId);
    return ApiResponse.success(res, result);
});

/** Runs before the approval step, so a theme in use is refused at once (not queued for approval). */
const assertDeletable = asyncHandler(async (req, res, next) => {
    await service.assertNotInUse(req.params.id);
    next();
});

module.exports = { getAll, getStats, nextCode, getById, create, update, updateStatus, deleteById, setDefault, openDesign, assignedEvents, assertDeletable };
