const controller = require('../controllers/appStudioTheme.controller');
const crudRouter = require('./crud.router');

/**
 * Admin → App Studio (2026-12-18): mobile app screens built in the admin portal.
 * Uses the Home Screen Themes permissions (home_screen_templates.*), no approval step.
 *   GET  /catalog       components, fonts, icon libraries, palettes for the builder
 *   GET  /format        the design format for other tools (?heading_font_id= &body_font_id= &icon_set_id= &palette_id=)
 *   POST /validate      checks a design, saves nothing { schema }
 *   GET  /:id/design    the builder's design (draft + published)
 *   PUT  /:id/design    Save draft  { schema, revision }
 *   POST /:id/publish   the draft goes live (version +1)
 */
module.exports = crudRouter.build({
    controller,
    permission: 'home_screen_templates',
    approval: false,
    routes: (router, can) => {
        router.get('/catalog', can('view'), controller.getCatalog);
        router.get('/format', can('view'), controller.getFormat);
        router.post('/validate', can('edit'), controller.validate);
        router.get('/:id/design', can('view'), controller.getDesign);
        router.put('/:id/design', can('edit'), controller.saveDraft);
        router.post('/:id/publish', can('edit'), controller.publish);
    },
});
