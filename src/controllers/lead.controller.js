const enquiry = require('../services/leadEnquiry.service');
const messages = require('../services/lead.service');
const ApiResponse = require('../utils/apiResponse');
const { build, wrap } = require('./inbox.controller');

module.exports = {
    ...build({
        messages,
        followUps: require('../services/inbox/followUps').build(messages),
        replies: require('../services/inbox/replies').build(messages),
        activity: 'leads',
        words: { archived: 'Lead archived', deleted: 'Lead deleted' },
    }),

    /** GET /client/lead-options, POST /client/leads: the mobile app. */
    formOptions: wrap(async (req, res) => ApiResponse.success(res, await enquiry.formOptions(), 'Loaded')),
    submit: wrap(async (req, res) => {
        await enquiry.submit(req.websiteClient.id, req.body || {});
        return ApiResponse.created(res, null, 'Your enquiry was sent.');
    }),
};
