/** Organizer Support (2026-12-30): admin -> Organizer Support, and the organizer's side under /client/support-chat. */
const express = require('express');
const multer = require('../utils/safeMulter');
const controller = require('../controllers/organizerSupport.controller');
const { PHOTO_MIMES, PHOTO_BYTES } = require('../services/organizerSupport.service');
const { isAuthenticated, hasPermission } = require('../middleware/auth');
const { extractCompanyContext, requireCompanyContext } = require('../middleware/company');
const { supportChatLimiter } = require('../middleware/rateLimit');

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: PHOTO_BYTES },
    fileFilter: (req, file, cb) => (PHOTO_MIMES.includes(file.mimetype) ? cb(null, true) : cb(new Error('Please choose a JPG, PNG or WEBP image.'))),
}).single('photo');
/** Optional `photo`; plain JSON passes straight through. */
const photo = (req, res, next) => upload(req, res, (err) => {
    if (!err) return next();
    return res.status(400).json({
        success: false,
        message: err.code === 'LIMIT_FILE_SIZE' ? 'That photo is larger than 5MB.' : err.message || 'That photo could not be uploaded.',
    });
});

const admin = express.Router().use(isAuthenticated, extractCompanyContext, requireCompanyContext, controller.here);
admin.get('/', hasPermission('organizer_support.view'), controller.list);
admin.get('/unread', hasPermission('organizer_support.view'), controller.unread);
admin.get('/:clientId/messages', hasPermission('organizer_support.view'), controller.messages);
admin.post('/:clientId/messages', hasPermission('organizer_support.edit'), photo, controller.send);
admin.post('/:clientId/end', hasPermission('organizer_support.edit'), controller.end);

/** Mounted inside clientPortal.routes, after its sign-in check. */
const client = express.Router();
client.get('/', controller.myMessages);
client.get('/unread', controller.myUnread);
client.post('/messages', supportChatLimiter, photo, controller.mySend);
client.post('/end', supportChatLimiter, controller.myEnd);
client.post('/requests/:id/feedback', supportChatLimiter, controller.myFeedback);

module.exports = { admin, client };
