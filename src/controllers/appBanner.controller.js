const service = require('../services/appBanner.service');
const crudController = require('./crud.controller');
const ApiResponse = require('../utils/apiResponse');
const { asyncHandler } = require('../utils/helpers');

module.exports = {
    ...crudController.build({ service, resourceKey: 'appBanner', title: 'Ad' }),

    reorder: asyncHandler(async (req, res) => {
        const result = await service.reorder(req.body.items, req.user.id, req.companyId);
        return ApiResponse.success(res, result, 'Ad order saved');
    }),

    /** GET /client/app-banners: the mobile app. */
    forApp: asyncHandler(async (req, res) => ApiResponse.success(res, { banners: await service.forApp() }, 'Ads retrieved')),
};
