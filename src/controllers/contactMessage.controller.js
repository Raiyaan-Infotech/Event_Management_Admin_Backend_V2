const messages = require('../services/contactMessage.service');
const followUps = require('../services/contactFollowUp.service');
const replies = require('../services/contactReply.service');
const alerts = require('../services/contactAlert.service');
const publicForm = require('../services/publicContactForm.service');
const ApiResponse = require('../utils/apiResponse');
const { logActivity } = require('../middleware/activityLogger');

const wrap = (fn) => async (req, res, next) => {
    try { await fn(req, res); } catch (err) { next(err); }
};

const read = (load, message = 'Loaded') => wrap(async (req, res) => ApiResponse.success(res, await load(req), message));

/** A write: does it, notes it in the admin activity log, answers. */
const write = (action, message, run, created = false) => wrap(async (req, res) => {
    const data = await run(req);
    await logActivity(req.user.id, action, 'contact', `${message} (${data?.code || `#${req.params.id || data?.id}`})`, null, null, req);
    return ApiResponse.success(res, data, message, created ? 201 : 200);
});

const paged = (load) => wrap(async (req, res) => {
    const { rows, pagination, ...extra } = await load(req);
    return ApiResponse.paginated(res, extra.summary ? { rows, ...extra } : rows, pagination);
});

const csv = (load) => wrap(async (req, res) => {
    const { filename, content } = await load(req);
    await logActivity(req.user.id, 'export', 'contact', `Exported ${filename}`, null, null, req);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename}"` });
    return res.send(content);
});

const me = (req) => req.user.id;
const co = (req) => req.companyId;

module.exports = {
    publicSubmit: wrap(async (req, res) => {
        await publicForm.submit(req.body || {}, { origin: req.get('origin') });
        return ApiResponse.created(res, null, 'Message sent successfully!');
    }),

    messages: {
        list: paged((r) => messages.list(co(r), r.query)),
        stats: read((r) => messages.stats(co(r))),
        options: read(async (r) => ({ ...(await messages.options(co(r))), ...followUps.options })),
        alertEmail: read((r) => alerts.getEmail(co(r))),
        saveAlertEmail: wrap(async (req, res) => {
            const { before, after } = await alerts.saveEmail(co(req), req.body?.email, me(req));
            await logActivity(me(req), 'update', 'contact', 'Contact message alert email changed', before, after, req);
            return ApiResponse.success(res, after, after.email ? 'Alert email saved' : 'Alert emails are off');
        }),
        exportCsv: csv((r) => messages.exportCsv(co(r), r.query)),
        details: read((r) => messages.details(co(r), r.params.id)),
        history: read((r) => followUps.contactHistory(co(r), r.params.id)),
        notes: read((r) => messages.notes(co(r), r.params.id)),
        addNote: write('create', 'Note saved', (r) => messages.addNote(co(r), r.params.id, r.body, me(r)), true),
        setStatus: write('update', 'Status updated', (r) => messages.setStatus(co(r), r.params.id, {
            status: r.body.status, note: r.body.note, record: r.body.record !== false,
        }, me(r))),
        archive: write('update', 'Contact archived', (r) => messages.archive(co(r), r.params.id, r.body, me(r))),
        spam: write('update', 'Marked as spam', (r) => messages.markSpam(co(r), r.params.id, r.body, me(r))),
        replyOptions: read((r) => replies.options(co(r), r.params.id)),
        reply: write('update', 'Email sent', (r) => replies.send(co(r), r.params.id, r.body, r.files || [], me(r)), true),
        remove: write('delete', 'Contact message deleted', (r) => messages.remove(co(r), r.params.id)),
    },

    followUps: {
        calendar: read((r) => followUps.calendar(co(r), r.query)),
        overdue: paged((r) => followUps.overdue(co(r), r.query)),
        history: paged((r) => followUps.history(co(r), r.query)),
        /** Everything the admin bell shows of this module, in one request. */
        reminders: read(async (r) => {
            const [due, fresh] = await Promise.all([followUps.reminders(co(r)), messages.newest(co(r))]);
            return { ...due, new_messages: fresh };
        }),
        exportCsv: csv((r) => followUps.exportCsv(co(r), r.query)),
        details: read((r) => followUps.details(co(r), r.params.id)),
        notes: read((r) => followUps.notes(co(r), r.params.id)),
        addNote: write('create', 'Note saved', (r) => followUps.addNote(co(r), r.params.id, r.body, me(r)), true),
        schedule: write('create', 'Follow-up scheduled', (r) => followUps.schedule(co(r), r.body, me(r)), true),
        update: write('update', 'Follow-up saved', (r) => followUps.update(co(r), r.params.id, r.body, me(r))),
        reschedule: write('update', 'Follow-up rescheduled', (r) => followUps.reschedule(co(r), r.params.id, r.body, me(r))),
        complete: write('update', 'Follow-up completed', (r) => followUps.complete(co(r), r.params.id, r.body, me(r))),
        cancel: write('update', 'Follow-up cancelled', (r) => followUps.cancel(co(r), r.params.id, r.body, me(r))),
    },
};
