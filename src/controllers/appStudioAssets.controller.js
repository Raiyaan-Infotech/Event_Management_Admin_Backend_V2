const service = require('../services/appStudioAssets.service');
const crudController = require('./crud.controller');
const ApiResponse = require('../utils/apiResponse');
const logger = require('../utils/logger');
const { asyncHandler } = require('../utils/helpers');

/** App Studio asset library (2026-12-22): common CRUD + the file uploads / downloads. */

/** Create / update that also carry files (multipart). */
const withFiles = (svc, resourceKey, title) => ({
    create: asyncHandler(async (req, res) => {
        const row = await svc.create(req.body || {}, req.files || {}, req.user.id, req.companyId);
        logger.logRequest(req, `Created ${title.toLowerCase()} ${row.id}`);
        return ApiResponse.success(res, { [resourceKey]: row }, `${title} added`, 201);
    }),
    update: asyncHandler(async (req, res) => {
        const row = await svc.update(req.params.id, req.body || {}, req.files || {}, req.user.id, req.companyId);
        logger.logRequest(req, `Updated ${title.toLowerCase()} ${req.params.id}`);
        return ApiResponse.success(res, { [resourceKey]: row }, `${title} saved`);
    }),
});

/**
 * PUBLIC font bytes for the admin's phone preview (@font-face sends no session and needs
 * CORS headers). The address carries ?v=<version>, so it can be cached for good.
 */
const sendFont = (read) => asyncHandler(async (req, res) => {
    const buffer = await read(req);
    res.set({
        'Content-Type': buffer.toString('latin1', 0, 4) === 'OTTO' ? 'font/otf' : 'font/ttf',
        'Access-Control-Allow-Origin': '*',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Cache-Control': 'public, max-age=31536000, immutable',
    });
    return res.end(buffer);
});

const fonts = {
    ...crudController.build({ service: service.fonts, resourceKey: 'font', title: 'Font' }),
    ...withFiles(service.fonts, 'font', 'Font'),
    file: sendFont((req) => service.fonts.readFile(req.params.id, req.params.weight)),
};

const iconSets = {
    ...crudController.build({ service: service.iconSets, resourceKey: 'iconSet', title: 'Icon library' }),
    ...withFiles(service.iconSets, 'iconSet', 'Icon library'),
    file: sendFont((req) => service.iconSets.readFile(req.params.id)),
    glyphs: asyncHandler(async (req, res) => ApiResponse.success(res, { glyphs: await service.iconSets.getGlyphs(req.params.id, req.companyId) })),
};

const palettes = crudController.build({ service: service.palettes, resourceKey: 'palette', title: 'Palette' });

const components = {
    ...crudController.build({ service: service.components, resourceKey: 'component', title: 'Component' }),
    setDart: asyncHandler(async (req, res) => {
        const component = await service.components.setDart(req.params.id, req.file, req.user.id, req.companyId);
        return ApiResponse.success(res, { component }, 'Dart file saved');
    }),
    removeDart: asyncHandler(async (req, res) => {
        const component = await service.components.removeDart(req.params.id, req.user.id, req.companyId);
        return ApiResponse.success(res, { component }, 'Dart file removed');
    }),
    // Always a download as plain text: the file is only for a developer to read.
    getDart: asyncHandler(async (req, res) => {
        const { name, source } = await service.components.getDart(req.params.id, req.companyId);
        res.attachment(name);
        res.set({ 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
        return res.send(source);
    }),
};

module.exports = { fonts, iconSets, palettes, components };
