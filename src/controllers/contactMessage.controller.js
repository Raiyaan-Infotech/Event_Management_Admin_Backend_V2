const alerts = require('../services/contactAlert.service');
const publicForm = require('../services/publicContactForm.service');
const ApiResponse = require('../utils/apiResponse');
const { logActivity } = require('../middleware/activityLogger');
const { build, wrap } = require('./inbox.controller');

const inbox = build({
    messages: require('../services/contactMessage.service'),
    followUps: require('../services/contactFollowUp.service'),
    replies: require('../services/contactReply.service'),
    activity: 'contact',
    words: { archived: 'Contact archived', deleted: 'Contact message deleted' },
});

module.exports = {
    publicSubmit: wrap(async (req, res) => {
        await publicForm.submit(req.body || {}, { origin: req.get('origin') });
        return ApiResponse.created(res, null, 'Message sent successfully!');
    }),

    messages: {
        ...inbox.messages,
        alertEmail: wrap(async (req, res) => ApiResponse.success(res, await alerts.getEmail(req.companyId), 'Loaded')),
        saveAlertEmail: wrap(async (req, res) => {
            const { before, after } = await alerts.saveEmail(req.companyId, req.body?.email, req.user.id);
            await logActivity(req.user.id, 'update', 'contact', 'Contact message alert email changed', before, after, req);
            return ApiResponse.success(res, after, after.email ? 'Alert email saved' : 'Alert emails are off');
        }),
    },

    followUps: inbox.followUps,
};
