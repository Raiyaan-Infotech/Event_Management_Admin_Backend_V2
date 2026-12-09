const {
    Sequelize, Event, EventParticipant, EventPushAudience, EventPushAudienceMember,
} = require('../models');
const ApiError = require('../utils/apiError');

const { Op } = Sequelize;

/**
 * Push Notifications → Audience (client portal, Jamal's mockup 2026-12-04): the guest groups a
 * push notification can be sent to.
 *
 *   Default  "All Guests" — every participant of the event. Not stored; always listed first.
 *   rsvp     guests whose RSVP answer is one of the ticked ones. Follows the RSVP automatically.
 *   custom   guests picked by hand (event_push_audience_members).
 *
 * RSVP words are the portal's own (Jamal, 2026-12-04): Attending / Not Attending / Maybe /
 * Awaiting Reply = response_type yes / no / maybe / none.
 *
 * Host-only: every call resolves the event / audience by the signed-in client.
 */

const RESPONSES = ['yes', 'no', 'maybe', 'none'];
const NAME_MAX = 120;
const DESCRIPTION_MAX = 500;
const PARTICIPANT_ATTRS = ['id', 'name', 'first_name', 'last_name', 'table_number', 'photo', 'response_type', 'participant_client_id'];

const listOf = (raw) => {
    let list = raw;
    if (typeof list === 'string') {
        try { list = JSON.parse(list); } catch { list = []; }
    }
    return Array.isArray(list) ? list : [];
};

const resolveEvent = async (clientId, rawId) => {
    const id = Number(rawId);
    if (!id) throw ApiError.badRequest('Please choose an event.');
    const event = await Event.findOne({
        where: { id, website_client_id: clientId },
        attributes: ['id', 'name', 'company_id', 'website_client_id'],
    });
    if (!event) throw ApiError.notFound('That event is not on your account.');
    return event;
};

const resolveAudience = async (clientId, id) => {
    const row = await EventPushAudience.findOne({ where: { id: Number(id) || 0, website_client_id: clientId } });
    if (!row) throw ApiError.notFound('That audience was not found.');
    return row;
};

const shapeParticipant = (p) => ({
    id: p.id,
    name: p.name,
    photo: p.photo || null,
    rsvp: p.response_type || 'none',
    has_app: Boolean(p.participant_client_id),
});

const shape = (row, membersCount) => ({
    id: row.id,
    event_id: row.event_id,
    name: row.name,
    description: row.description || '',
    type: row.type,
    rsvp_responses: listOf(row.rsvp_responses),
    status: row.status,
    is_default: false,
    members_count: membersCount,
    created_at: row.created_at,
    updated_at: row.updated_at,
});

const eventParticipants = (eventId, where = {}) => EventParticipant.findAll({
    where: { event_id: eventId, ...where },
    attributes: PARTICIPANT_ATTRS,
    order: [['name', 'ASC']],
});

/** The guests an audience reaches right now. */
const membersOf = async (audience) => {
    if (audience.type === 'rsvp') {
        const answers = listOf(audience.rsvp_responses).filter((r) => RESPONSES.includes(r));
        if (!answers.length) return [];
        return eventParticipants(audience.event_id, { response_type: { [Op.in]: answers } });
    }
    const ids = (await EventPushAudienceMember.findAll({
        where: { audience_id: audience.id }, attributes: ['participant_id'],
    })).map((m) => m.participant_id);
    if (!ids.length) return [];
    return eventParticipants(audience.event_id, { id: { [Op.in]: ids } });
};

/** Name, description, type and RSVP rules from a request body. */
const readFields = (body = {}, { creating }) => {
    const name = String(body.name ?? '').trim();
    if (!name) throw ApiError.badRequest('Please enter an audience name.');
    if (name.length > NAME_MAX) throw ApiError.badRequest(`The name can be at most ${NAME_MAX} characters.`);
    const description = String(body.description ?? '').trim();
    if (description.length > DESCRIPTION_MAX) {
        throw ApiError.badRequest(`The description can be at most ${DESCRIPTION_MAX} characters.`);
    }
    const out = { name, description: description || null };
    if (creating) {
        out.type = body.type === 'rsvp' ? 'rsvp' : 'custom';
    }
    if (body.rsvp_responses !== undefined) {
        out.rsvp_responses = [...new Set(listOf(body.rsvp_responses).filter((r) => RESPONSES.includes(r)))];
    }
    return out;
};

/** Only this event's own participants can be members. */
const ownParticipantIds = async (eventId, raw) => {
    const asked = [...new Set(listOf(raw).map(Number).filter(Boolean))];
    if (!asked.length) return [];
    const rows = await EventParticipant.findAll({
        where: { event_id: eventId, id: { [Op.in]: asked } }, attributes: ['id'],
    });
    return rows.map((r) => r.id);
};

const replaceMembers = async (audienceId, participantIds) => {
    await EventPushAudienceMember.destroy({ where: { audience_id: audienceId } });
    if (participantIds.length) {
        await EventPushAudienceMember.bulkCreate(
            participantIds.map((participant_id) => ({ audience_id: audienceId, participant_id })),
            { ignoreDuplicates: true },
        );
    }
};

/* ── Reading ─────────────────────────────────────────────────────────────── */

/** The Audience List: All Guests first, then the event's audiences, newest first. */
const list = async (clientId, eventId) => {
    const event = await resolveEvent(clientId, eventId);
    const [participants, rows] = await Promise.all([
        eventParticipants(event.id),
        EventPushAudience.findAll({
            where: { event_id: event.id, website_client_id: clientId },
            order: [['created_at', 'DESC'], ['id', 'DESC']],
        }),
    ]);
    const members = rows.length
        ? await EventPushAudienceMember.findAll({
            where: { audience_id: { [Op.in]: rows.map((r) => r.id) } },
            attributes: ['audience_id', 'participant_id'],
        })
        : [];

    const byAnswer = new Map();
    const present = new Set();
    for (const p of participants) {
        present.add(p.id);
        const k = p.response_type || 'none';
        byAnswer.set(k, (byAnswer.get(k) || 0) + 1);
    }
    const customCount = new Map();
    for (const m of members) {
        if (!present.has(m.participant_id)) continue; // a guest since removed from the event
        customCount.set(m.audience_id, (customCount.get(m.audience_id) || 0) + 1);
    }
    const countOf = (row) => (row.type === 'rsvp'
        ? listOf(row.rsvp_responses).reduce((n, r) => n + (byAnswer.get(r) || 0), 0)
        : customCount.get(row.id) || 0);

    return {
        audiences: [
            {
                id: 0,
                event_id: event.id,
                name: 'All Guests',
                description: 'Every guest of this event.',
                type: 'default',
                rsvp_responses: [],
                status: 'active',
                is_default: true,
                members_count: participants.length,
                created_at: null,
                updated_at: null,
            },
            ...rows.map((r) => shape(r, countOf(r))),
        ],
    };
};

/** One audience with its members (the Details and Manage Members screens). id 0 = All Guests. */
const getOne = async (clientId, eventId, id) => {
    if (Number(id) === 0) {
        const event = await resolveEvent(clientId, eventId);
        const people = await eventParticipants(event.id);
        return {
            audience: {
                id: 0, event_id: event.id, name: 'All Guests', description: 'Every guest of this event.',
                type: 'default', rsvp_responses: [], status: 'active', is_default: true,
                members_count: people.length, created_at: null, updated_at: null,
            },
            members: people.map(shapeParticipant),
        };
    }
    const row = await resolveAudience(clientId, id);
    const people = await membersOf(row);
    return { audience: shape(row, people.length), members: people.map(shapeParticipant) };
};

/** Every guest of the event, for the Select Guests / Add Guests pickers. */
const options = async (clientId, eventId) => {
    const event = await resolveEvent(clientId, eventId);
    const people = await eventParticipants(event.id);
    return { participants: people.map(shapeParticipant) };
};

/* ── Writing ─────────────────────────────────────────────────────────────── */

const create = async (clientId, eventId, body = {}) => {
    const event = await resolveEvent(clientId, eventId);
    const fields = readFields(body, { creating: true });
    let memberIds = [];
    if (fields.type === 'rsvp') {
        if (!fields.rsvp_responses?.length) throw ApiError.badRequest('Please tick at least one RSVP status.');
    } else {
        fields.rsvp_responses = null;
        memberIds = await ownParticipantIds(event.id, body.participant_ids);
        if (!memberIds.length) throw ApiError.badRequest('Please select at least one guest.');
    }
    const row = await EventPushAudience.create({
        ...fields,
        event_id: event.id,
        website_client_id: clientId,
        company_id: event.company_id ?? null,
        status: 'active',
    });
    if (memberIds.length) await replaceMembers(row.id, memberIds);
    return getOne(clientId, event.id, row.id);
};

/** Edit Audience: name + description (type and status are read-only there). */
const update = async (clientId, id, body = {}) => {
    const row = await resolveAudience(clientId, id);
    const fields = readFields(body, { creating: false });
    if (row.type !== 'rsvp') delete fields.rsvp_responses;
    else if (fields.rsvp_responses && !fields.rsvp_responses.length) {
        throw ApiError.badRequest('Please tick at least one RSVP status.');
    }
    await row.update(fields);
    return getOne(clientId, row.event_id, row.id);
};

/** Manage Members → Save Changes: the custom audience's full member list. */
const setMembers = async (clientId, id, body = {}) => {
    const row = await resolveAudience(clientId, id);
    if (row.type !== 'custom') {
        throw ApiError.badRequest('Members of an RSVP-based audience follow their RSVP and cannot be edited.');
    }
    const ids = await ownParticipantIds(row.event_id, body.participant_ids);
    await replaceMembers(row.id, ids);
    row.changed('updated_at', true);
    await row.save();
    return getOne(clientId, row.event_id, row.id);
};

/** Deactivate / Activate. */
const setStatus = async (clientId, id, body = {}) => {
    const row = await resolveAudience(clientId, id);
    const status = body.status === 'inactive' ? 'inactive' : 'active';
    await row.update({ status });
    return getOne(clientId, row.event_id, row.id);
};

/** Delete Audience: the group goes, its guests stay in the event. */
const remove = async (clientId, id) => {
    const row = await resolveAudience(clientId, id);
    await EventPushAudienceMember.destroy({ where: { audience_id: row.id } });
    await row.destroy();
    return { id: row.id };
};

/**
 * For a send: the guests of an active audience of this event. Throws when the audience is gone,
 * inactive or belongs to another event.
 */
const recipientsFor = async (eventId, audienceId) => {
    const row = await EventPushAudience.findOne({ where: { id: Number(audienceId) || 0, event_id: eventId } });
    if (!row) throw ApiError.badRequest('That audience no longer exists. Please choose another one.');
    if (row.status !== 'active') throw ApiError.badRequest(`The audience "${row.name}" is inactive. Activate it or choose another one.`);
    return membersOf(row);
};

/** id -> name for the notification list. */
const namesFor = async (ids) => {
    const clean = [...new Set(ids.map(Number).filter(Boolean))];
    if (!clean.length) return new Map();
    const rows = await EventPushAudience.findAll({
        where: { id: { [Op.in]: clean } }, attributes: ['id', 'name'], paranoid: false,
    });
    return new Map(rows.map((r) => [r.id, r.name]));
};

module.exports = {
    RESPONSES, list, getOne, options, create, update, setMembers, setStatus, remove, recipientsFor, namesFor,
};
