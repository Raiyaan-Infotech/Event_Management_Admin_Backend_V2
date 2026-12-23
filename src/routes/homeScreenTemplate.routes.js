const express = require('express');
const router = express.Router();
const controller = require('../controllers/homeScreenTemplate.controller');
const { isAuthenticated, hasPermission } = require('../middleware/auth');
const { extractCompanyContext } = require('../middleware/company');
const { checkApprovalRequired } = require('../middleware/approval');

// Admin → Template → Home Screen Templates (mobile app home screen designs).
router.use(isAuthenticated);
router.use(extractCompanyContext);

// Admin → Mobile App → Home Screen Themes (2026-12-11).
// Filters: ?search= (name, description, Theme ID) &event_category_id= &status=active|inactive &page= &limit=

// Before `/:id`, or Express reads "stats" as an id.
router.get('/stats', hasPermission('home_screen_templates.view'), controller.getStats);
router.get('/next-code', hasPermission('home_screen_templates.create'), controller.nextCode);

router.get('/', hasPermission('home_screen_templates.view'), controller.getAll);
router.get('/:id', hasPermission('home_screen_templates.view'), controller.getById);
router.get('/:id/events', hasPermission('home_screen_templates.view'), controller.assignedEvents);

router.post('/',
    hasPermission('home_screen_templates.create'),
    checkApprovalRequired('home_screen_templates', 'create', 'home_screen_template'),
    controller.create
);
router.put('/:id',
    hasPermission('home_screen_templates.edit'),
    checkApprovalRequired('home_screen_templates', 'update', 'home_screen_template'),
    controller.update
);
router.patch('/:id/status', hasPermission('home_screen_templates.edit'), controller.updateStatus);
router.patch('/:id/default', hasPermission('home_screen_templates.edit'), controller.setDefault);
// Edit Theme: the App Studio design (null = none yet); with { schema } makes the first one from a
// theme JSON. No approval, as everywhere in App Studio: a draft changes nothing for guests.
router.post('/:id/design', hasPermission('home_screen_templates.edit'), controller.openDesign);
router.delete('/:id',
    hasPermission('home_screen_templates.delete'),
    controller.assertDeletable,
    checkApprovalRequired('home_screen_templates', 'delete', 'home_screen_template'),
    controller.deleteById
);

module.exports = router;
