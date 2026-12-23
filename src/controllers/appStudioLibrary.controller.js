const service = require('../services/appStudioLibrary.service');
const ApiResponse = require('../utils/apiResponse');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');
const { asyncHandler } = require('../utils/helpers');

const theFile = (req) => {
    if (!req.file) throw ApiError.badRequest('Choose the library ZIP file.');
    return req.file;
};
const yes = (v) => ['1', 'true'].includes(String(v));

module.exports = {
    get: asyncHandler(async (req, res) => ApiResponse.success(res, { library: await service.get(req.companyId) })),
    check: asyncHandler(async (req, res) => ApiResponse.success(res, { check: await service.check(theFile(req), req.companyId) })),
    importZip: asyncHandler(async (req, res) => {
        const { token, accept, license_confirmed: licence } = req.body || {};
        const library = await service.importZip(theFile(req), { token, accept: yes(accept), licence: yes(licence) }, req.user.id, req.companyId);
        logger.logRequest(req, `Uploaded project library ${library.version}`);
        return ApiResponse.success(res, { library }, 'Project library saved');
    }),
};
