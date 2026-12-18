const service = require('../services/appStudioTheme.service');
const crudController = require('./crud.controller');
const ApiResponse = require('../utils/apiResponse');
const logger = require('../utils/logger');
const { asyncHandler } = require('../utils/helpers');

/** App Studio themes (2026-12-18): common CRUD + the design (get / save draft / publish). */
const base = crudController.build({ service, resourceKey: 'theme', title: 'App Studio theme' });

const getDesign = asyncHandler(async (req, res) => {
    const design = await service.getDesign(req.params.id, req.companyId);
    return ApiResponse.success(res, { design });
});

const saveDraft = asyncHandler(async (req, res) => {
    const design = await service.saveDraft(req.params.id, { schema: req.body.schema, revision: req.body.revision }, req.user.id, req.companyId);
    logger.logRequest(req, `Saved App Studio theme ${req.params.id} draft (rev ${design.draft_revision})`);
    return ApiResponse.success(res, { design }, 'Draft saved');
});

const publish = asyncHandler(async (req, res) => {
    const design = await service.publish(req.params.id, req.user.id, req.companyId);
    logger.logRequest(req, `Published App Studio theme ${req.params.id} v${design.version}`);
    return ApiResponse.success(res, { design }, `Version ${design.version} published`);
});

module.exports = { ...base, getDesign, saveDraft, publish };
