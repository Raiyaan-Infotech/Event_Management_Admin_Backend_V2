/**
 * Contact Messages (2026-12-23) — admin -> Communication -> Contact Messages.
 *   /api/v1/contact-messages     the messages, notes, status, replies
 *   /api/v1/contact-follow-ups   the follow-up calendar
 * The public form that creates them is POST /api/v1/public/contact (public.routes.js).
 */
const express = require('express');
const multer = require('../utils/safeMulter');
const ApiError = require('../utils/apiError');
const { messages: m, followUps: f } = require('../controllers/contactMessage.controller');
const { isAuthenticated, hasPermission } = require('../middleware/auth');
const { extractCompanyContext, requireCompanyContext } = require('../middleware/company');

const view = hasPermission('contact.view');
const edit = hasPermission('contact.edit');
const guarded = () => express.Router().use(isAuthenticated, extractCompanyContext, requireCompanyContext);

// Files go out with the email and are not stored. SES takes 10 MB after encoding (about 7 MB of files).
const MAX_TOTAL = 7 * 1024 * 1024;
const files = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_TOTAL, files: 5 },
    fileFilter: (req, file, cb) => (/\.(pdf|jpe?g|png|webp|docx?|xlsx?|pptx?)$/i.test(file.originalname)
        ? cb(null, true)
        : cb(ApiError.badRequest('Attach a PDF, picture, Word, Excel or PowerPoint file.'))),
}).array('files', 5);
const totalSize = (req, res, next) => next(
    (req.files || []).reduce((n, x) => n + x.size, 0) > MAX_TOTAL ? ApiError.badRequest('The files are too large together (at most 7 MB).') : undefined,
);

const messages = guarded();
messages.get('/', view, m.list);
messages.get('/stats', view, m.stats);
messages.get('/options', view, m.options);
messages.get('/export', view, m.exportCsv);
messages.get('/alert-email', view, m.alertEmail);
messages.put('/alert-email', edit, m.saveAlertEmail);
messages.get('/:id', view, m.details);
messages.get('/:id/follow-ups', view, m.history);
messages.get('/:id/notes', view, m.notes);
messages.post('/:id/notes', edit, m.addNote);
messages.patch('/:id/status', edit, m.setStatus);
messages.post('/:id/archive', edit, m.archive);
messages.post('/:id/spam', edit, m.spam);
messages.get('/:id/reply', edit, m.replyOptions);
messages.post('/:id/reply', edit, files, totalSize, m.reply);
messages.delete('/:id', hasPermission('contact.delete'), m.remove);

const followUps = guarded();
followUps.get('/', view, f.calendar);
followUps.get('/overdue', view, f.overdue);
followUps.get('/history', view, f.history);
followUps.get('/reminders', view, f.reminders);
followUps.get('/export', view, f.exportCsv);
followUps.get('/:id', view, f.details);
followUps.get('/:id/notes', view, f.notes);
followUps.post('/:id/notes', edit, f.addNote);
followUps.post('/', edit, f.schedule);
followUps.put('/:id', edit, f.update);
followUps.post('/:id/reschedule', edit, f.reschedule);
followUps.post('/:id/complete', edit, f.complete);
followUps.post('/:id/cancel', edit, f.cancel);

module.exports = { messages, followUps };
