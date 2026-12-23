const path = require('path');
const express = require('express');
const multer = require('../utils/safeMulter');
const controller = require('../controllers/appStudioLibrary.controller');
const { isAuthenticated, hasPermission } = require('../middleware/auth');
const { extractCompanyContext } = require('../middleware/company');

/**
 * Admin → App Studio → Project library (2026-12-23), under the Home Screen Themes permissions.
 * An upload adds and changes library rows, so it needs both create and edit.
 *   GET  /        the library in use, or null
 *   POST /check   multipart file: what the ZIP would change; saves nothing
 *   POST /import  multipart file + token (from the check), license_confirmed, accept
 */

// The admin portal's own server (Vercel) passes on at most 4.5 MB.
const MAX_MB = 4;
const single = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_MB * 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) => (path.extname(file.originalname || '').toLowerCase() === '.zip'
        ? cb(null, true)
        : cb(new Error(`"${String(file.originalname).slice(0, 80)}" is not a .zip file.`), false)),
}).single('file');
const upload = (req, res, next) => single(req, res, (err) => {
    if (err && err.code === 'LIMIT_FILE_SIZE') err.message = `The ZIP is too large (at most ${MAX_MB} MB).`;
    next(err);
});

const router = express.Router();
const can = (action) => hasPermission(`home_screen_templates.${action}`);
router.use(isAuthenticated, extractCompanyContext, (req, res, next) => { req.companyId = req.companyId || 1; next(); });
router.get('/', can('view'), controller.get);
router.post('/check', can('create'), can('edit'), upload, controller.check);
router.post('/import', can('create'), can('edit'), upload, controller.importZip);

module.exports = router;
