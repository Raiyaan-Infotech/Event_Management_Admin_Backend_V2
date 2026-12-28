/**
 * Lead Management (2026-12-28): the enquiries of app participants who want an event of their own.
 * Staff work on them exactly as on Contact Messages: the same code (inbox/), other tables.
 * The app's form that creates them: leadEnquiry.service.js.
 */
const { Lead, LeadFollowUp, LeadNote, LeadReply, LeadEvent } = require('../models');

const eventDay = (day) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' })
    .format(new Date(`${day}T00:00:00Z`));

module.exports = require('./inbox/messages').build({
    Message: Lead,
    FollowUp: LeadFollowUp,
    Note: LeadNote,
    Reply: LeadReply,
    Event: LeadEvent,
    fk: 'lead_id',
    code: 'LD',
    followUpCode: 'LF',
    noun: 'lead',
    notFound: 'This lead was not found.',
    searchIn: ['name', 'email', 'event_category', 'event_location'],
    fields: (row) => ({ event_category: row.event_category, event_date: row.event_date, event_location: row.event_location }),
    bellColumns: ['event_category', 'event_date'],
    bellText: (row) => `${row.event_category}, ${eventDay(row.event_date)}`,
    replySubject: (row) => `Your ${row.event_category} enquiry`,
    csv: {
        file: 'leads.csv',
        followUpFile: 'lead-follow-ups.csv',
        id: 'Lead ID',
        head: ['Event Category', 'Event Date', 'Event Location'],
        cells: (r) => [r.event_category, eventDay(r.event_date), r.event_location],
    },
});
