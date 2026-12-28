/**
 * Lead Management (2026-12-28) — admin -> Lead Management.
 *   /api/v1/leads             the enquiries, notes, status, replies
 *   /api/v1/lead-follow-ups   the follow-up calendar
 * The app's form that creates them is POST /api/v1/client/leads (clientPortal.routes.js).
 */
module.exports = require('./inbox.routes')(require('../controllers/lead.controller'), 'leads');
