const multer = require('../utils/safeMulter');
const controller = require('../controllers/appStudioTheme.controller');
const crudRouter = require('./crud.router');
const { hasPermission } = require('../middleware/auth');

/**
 * Admin → App Studio (2026-12-18): mobile app screens built in the admin portal.
 * Uses the Home Screen Themes permissions (home_screen_templates.*), no approval step.
 *   GET  /catalog       components, fonts, icon libraries, palettes for the builder
 *   GET  /format        the design format for other tools (?heading_font_id= &body_font_id= &icon_set_id= &palette_id=)
 *   POST /validate      checks a pasted design, saves nothing { schema, forNew, paletteId }; for who creates or edits
 *   GET  /:id/design    the builder's design (draft + published)
 *   PUT  /:id/design    Save draft  { schema, revision }
 *   POST /:id/publish   the draft goes live (version +1)
 *   POST /:id/picture   multipart file + version: the published design as a picture (its home theme's preview)
 *   POST /              refused: themes are created in Home Screen Themes, from a JSON
 */
// The admin portal's own server (Vercel) passes on at most 4.5 MB; a picture is about 150 KB.
const picture = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3 * 1024 * 1024, files: 1 } }).single('file');

module.exports = crudRouter.build({
    controller,
    permission: 'home_screen_templates',
    approval: false,
    routes: (router, can) => {
        router.get('/catalog', can('view'), controller.getCatalog);
        router.get('/format', can('view'), controller.getFormat);
        router.post('/validate', hasPermission('home_screen_templates.create', 'home_screen_templates.edit'), controller.validate);
        router.get('/:id/design', can('view'), controller.getDesign);
        router.put('/:id/design', can('edit'), controller.saveDraft);
        router.post('/:id/publish', can('edit'), controller.publish);
        router.post('/:id/picture', can('edit'), picture, controller.savePicture);
    },
});
