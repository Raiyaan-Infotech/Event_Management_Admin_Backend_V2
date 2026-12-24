const service = require('../services/appStudioTheme.service');
const crudController = require('./crud.controller');
const ApiResponse = require('../utils/apiResponse');
const logger = require('../utils/logger');
const ApiError = require('../utils/apiError');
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

/** The picture of the published design, made in the admin's browser: its home theme's preview. */
const savePicture = asyncHandler(async (req, res) => {
    const picture = await service.savePicture(req.params.id, req.body.version, req.file, req.user.id, req.companyId, req.body.day);
    logger.logRequest(req, `Saved the picture of App Studio theme ${req.params.id} v${req.body.version}`);
    return ApiResponse.success(res, picture, 'Picture saved');
});

/** Checks a pasted design without saving it. Problems are the answer (200), not an error. */
const validate = asyncHandler(async (req, res) => ApiResponse.success(res, await service.validate(req.body.schema, req.companyId, { forNew: req.body.forNew === true, paletteId: req.body.paletteId })));

/** App Studio only edits (Jamal, 2026-12-23): a theme and its design are made together, from a JSON. */
const create = asyncHandler(async () => {
    throw ApiError.badRequest('App Studio only edits themes. Create one in Home Screen Themes → Create Theme, with its theme JSON.');
});

const getCatalog = asyncHandler(async (req, res) => ApiResponse.success(res, { catalog: await service.getCatalog(req.companyId) }));

const getFormat = asyncHandler(async (req, res) => ApiResponse.success(res, { format: await service.getFormat(req.query, req.companyId) }));

module.exports = { ...base, create, getDesign, saveDraft, publish, savePicture, validate, getCatalog, getFormat };
