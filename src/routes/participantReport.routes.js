/** Admin -> Participant Reports (2026-12-29). The app sends them: POST /client/events/:id/participants/:participantId/report. */
const express = require('express');
const controller = require('../controllers/participantReport.controller');
const { isAuthenticated, hasPermission } = require('../middleware/auth');
const { extractCompanyContext, requireCompanyContext } = require('../middleware/company');

const router = express.Router().use(isAuthenticated, extractCompanyContext, requireCompanyContext);
router.get('/', hasPermission('participant_reports.view'), controller.list);
router.get('/options', hasPermission('participant_reports.view'), controller.options);
router.patch('/:id/status', hasPermission('participant_reports.edit'), controller.setStatus);
router.patch('/:id/block', hasPermission('participant_reports.edit'), controller.setBlocked);

module.exports = router;
