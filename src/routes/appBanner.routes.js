const controller = require('../controllers/appBanner.controller');
const crudRouter = require('./crud.router');

module.exports = crudRouter.build({
    controller,
    permission: 'app_banners',
    approval: { module: 'app_banners', resource: 'app_banner' },
    routes: (router, can) => { router.patch('/reorder', can('edit'), controller.reorder); },
});
