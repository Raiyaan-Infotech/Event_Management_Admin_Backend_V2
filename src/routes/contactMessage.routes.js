/**
 * Contact Messages (2026-12-23) — admin -> Communication -> Contact Messages.
 *   /api/v1/contact-messages     the messages, notes, status, replies
 *   /api/v1/contact-follow-ups   the follow-up calendar
 * The public form that creates them is POST /api/v1/public/contact (public.routes.js).
 */
const controller = require('../controllers/contactMessage.controller');

module.exports = require('./inbox.routes')(controller, 'contact', (messages, { view, edit }) => {
    messages.get('/alert-email', view, controller.messages.alertEmail);
    messages.put('/alert-email', edit, controller.messages.saveAlertEmail);
});
