/**
 * Contact Messages (2026-12-23): messages from the public website's contact form. The work is
 * done by inbox/messages.js, shared with Lead Management; here is what is the form's own.
 * Follow-ups: contactFollowUp.service.js. Email replies: contactReply.service.js.
 */
const { ContactMessage, ContactFollowUp, ContactNote, ContactReply, ContactEvent } = require('../models');

module.exports = require('./inbox/messages').build({
    Message: ContactMessage,
    FollowUp: ContactFollowUp,
    Note: ContactNote,
    Reply: ContactReply,
    Event: ContactEvent,
    fk: 'contact_message_id',
    code: 'CI',
    followUpCode: 'FU',
    noun: 'message',
    notFound: 'This contact message was not found.',
    searchIn: ['name', 'email', 'subject', 'message'],
    fields: (row, full) => ({ subject: row.subject, message: full ? row.message : String(row.message).slice(0, 300) }),
    bellColumns: ['subject', 'message'],
    bellText: (row) => row.subject || String(row.message).slice(0, 80),
    replySubject: (row) => row.subject || 'Your enquiry',
    csv: {
        file: 'contact-messages.csv',
        followUpFile: 'contact-follow-ups.csv',
        id: 'Contact ID',
        head: ['Subject', 'Message'],
        cells: (r) => [r.subject, r.message],
    },
});
