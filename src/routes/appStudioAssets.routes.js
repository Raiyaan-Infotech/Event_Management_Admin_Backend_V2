const path = require('path');
const multer = require('../utils/safeMulter');
const crudRouter = require('./crud.router');
const controller = require('../controllers/appStudioAssets.controller');
const { WEIGHTS } = require('../services/appStudioAssets.service');

/**
 * App Studio asset library (2026-12-22), under the Home Screen Themes permissions like the
 * themes themselves, no approval step:
 *   /app-studio-fonts       multipart file_400 / file_500 / file_700 + name, license_confirmed
 *   /app-studio-icon-sets   multipart font + config + name
 *   /app-studio-palettes    JSON { name, light, dark }
 *   /app-studio-components  JSON definition; PUT|GET|DELETE /:id/dart = the developer's file
 */

const MB = 1024 * 1024;

/** Chosen by file name: browsers report fonts and .dart files under any type. */
const uploader = (exts, size, limitText) => {
    const up = multer({
        storage: multer.memoryStorage(),
        limits: { fileSize: size, files: 3 },
        fileFilter: (req, file, cb) => {
            const allowed = typeof exts === 'function' ? exts(file.fieldname) : exts;
            if (allowed.includes(path.extname(file.originalname || '').toLowerCase())) return cb(null, true);
            return cb(new Error(`"${String(file.originalname).slice(0, 80)}" is not a ${allowed.join(' or ')} file.`), false);
        },
    });
    const readable = (mw) => (req, res, next) => mw(req, res, (err) => {
        if (err && err.code === 'LIMIT_FILE_SIZE') err.message = `The file is too large (at most ${limitText}).`;
        next(err);
    });
    return { fields: (f) => readable(up.fields(f)), single: (f) => readable(up.single(f)) };
};

// Every row belongs to a company; a developer with none picked works on the first one,
// as the media storage does.
const needCompany = (req, res, next) => { req.companyId = req.companyId || 1; next(); };

const build = (ctrl, routes, publicRoutes) => crudRouter.build({
    controller: ctrl,
    permission: 'home_screen_templates',
    approval: false,
    publicRoutes,
    routes: (router, can) => { router.use(needCompany); if (routes) routes(router, can); },
});

const fontUpload = uploader(['.ttf', '.otf'], 5 * MB, '5 MB').fields(WEIGHTS.map((w) => ({ name: `file_${w}`, maxCount: 1 })));
const fonts = build(controller.fonts, (router, can) => {
    router.post('/', can('create'), fontUpload); // then the kit's own POST / and PUT /:id
    router.put('/:id', can('edit'), fontUpload);
}, (router) => router.get('/:id/file/:weight', controller.fonts.file));

const iconUpload = uploader((field) => (field === 'config' ? ['.json'] : ['.ttf', '.otf']), 5 * MB, '5 MB')
    .fields([{ name: 'font', maxCount: 1 }, { name: 'config', maxCount: 1 }]);
const iconSets = build(controller.iconSets, (router, can) => {
    router.get('/:id/glyphs', can('view'), controller.iconSets.glyphs);
    router.post('/', can('create'), iconUpload);
    router.put('/:id', can('edit'), iconUpload);
}, (router) => router.get('/:id/file', controller.iconSets.file));

const palettes = build(controller.palettes);

const dartUpload = uploader(['.dart'], 200 * 1024, '200 KB').single('file');
const components = build(controller.components, (router, can) => {
    router.get('/:id/dart', can('view'), controller.components.getDart);
    router.put('/:id/dart', can('edit'), dartUpload, controller.components.setDart);
    router.delete('/:id/dart', can('edit'), controller.components.removeDart);
});

module.exports = { fonts, iconSets, palettes, components };
