const { sequelize, Guest, InvitationSend, WhatsappMessage } = require('../models');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');
const { checkMobile } = require('../utils/phone');
const msg91 = require('./msg91Whatsapp.service');
const tracking = require('./invitationTracking.service');

/**
 * The WhatsApp channel of Send Invitation (2026-12-30): fills the template Meta approved and hands
 * it to msg91Whatsapp.sendInvitation. Who gets it, the send-once check, schedule, resend and history
 * stay in clientInvitationSend.service.
 *
 * The wording below is a copy of the approved template, for the preview and the history only: a
 * change here changes nothing on WhatsApp. New wording = a new template, approved by Meta first.
 *
 * SENT = MSG91 accepted it. Nobody tells us yet whether the phone got it (that needs MSG91's
 * webhook), so a WhatsApp row is never shown as delivered.
 * CLICKED (and so opened) = the guest tapped View Invitation: their link ends in their own code.
 */
const PROVIDER = 'msg91';
const TEMPLATE = {
    name: 'event_invitation_v1',
    language: 'en',
    body: [
        'Dear {guest_name},', '',
        'You are warmly invited to *{event_name}*, hosted by {hosted_by}.', '',
        'Date: {event_date}', 'Time: {event_time}', 'Venue: {venue}', '',
        'Your presence will make this occasion even more special. Please tap the button below to view your invitation and let us know if you can join.', '',
        'We look forward to celebrating with you!',
    ].join('\n'),
    footer: 'Sent via EventInvit',
    // Its address is https://client.eventinvit.in/e/{{1}}: the event's token, then `~` and the guest's own code
    // (invitationTracking.tokenFor), which the page reports as a click. `~` is never in either.
    button: 'View Invitation',
};
/** {{1}} … {{6}} of the body, in Meta's order. */
const BODY_ORDER = ['guest_name', 'event_name', 'hosted_by', 'event_date', 'event_time', 'venue'];
/** Meta allows 1,024 characters with the values filled in; the wording itself takes about 330. */
const LIMITS = { guest_name: 60, event_name: 120, hosted_by: 120, event_date: 40, event_time: 20, venue: 250 };
const NOT_SET = 'To be announced';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const NOT_AVAILABLE = 'WhatsApp invitations are not available yet.';
const REASONS = {
    disabled: 'WhatsApp invitations are switched off.',
    timeout: 'WhatsApp did not answer in time. The message may still arrive, so check with the guest before sending it again.',
    network: 'The WhatsApp service could not be reached.',
};

/** One line (Meta refuses line breaks and tabs in a value), never empty, never too long. `*` would break the bold name. */
const oneLine = (value, key, fallback) => {
    const text = String(value ?? '').replace(/\*/g, '').replace(/\s+/g, ' ').trim() || fallback;
    const chars = Array.from(text);
    return chars.length > LIMITS[key] ? `${chars.slice(0, LIMITS[key] - 1).join('').trim()}…` : text;
};
const longDate = (d) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ''));
    return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '';
};
const clock = (t) => {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
    return m ? `${Number(m[1]) % 12 || 12}:${m[2]} ${Number(m[1]) < 12 ? 'AM' : 'PM'}` : '';
};

/** The six values. A date, time or venue the event does not have yet reads "To be announced". */
const valuesFor = (event, client, guestName) => ({
    guest_name: oneLine(guestName, 'guest_name', 'Guest'),
    event_name: oneLine(event.name, 'event_name', 'our event'),
    hosted_by: oneLine([event.host_one, event.host_two].filter(Boolean).join(' & ') || event.organizer || client?.name, 'hosted_by', 'the host'),
    event_date: oneLine(longDate(event.start_date), 'event_date', NOT_SET),
    event_time: oneLine(clock(event.start_time), 'event_time', NOT_SET),
    venue: oneLine([event.venue_name, event.venue_address].filter(Boolean).join(', '), 'venue', NOT_SET),
});

/**
 * The guest's WhatsApp number as WhatsApp wants it (country code + number, digits only), or null.
 * Their WhatsApp number when they have one, else their mobile. A wrong number is not repaired and
 * not replaced by the other one.
 */
const numberOf = (guest) => {
    const m = checkMobile(guest.dial_code, guest.whatsapp || guest.mobile);
    return m.ok ? { to: `${m.dialCode}${m.national}`.replace(/\D/g, ''), countryCode: m.dialCode.replace(/\D/g, '') } : null;
};

/** A stored file as an absolute link (an /uploads path gets the API host). */
const publicUrl = (stored) => {
    const raw = String(stored || '').trim();
    if (!raw || /^https?:\/\//i.test(raw)) return raw;
    return `${(process.env.APP_URL || 'https://api.eventinvit.in').replace(/\/+$/, '')}/${raw.replace(/^\/+/, '')}`;
};

const MAX_PICTURE = 5 * 1024 * 1024;
/**
 * The header picture: the invitation card, else the cover photo. WhatsApp takes JPEG and PNG up to
 * 5 MB; covers may be WebP, so anything else is stored once more as a JPEG. `known` = what an
 * earlier step already worked out for the same file.
 */
const headerPicture = async (event, known = null) => {
    const source = String(event.invitation_image || event.cover_image || '').trim();
    if (!source) throw ApiError.badRequest('WhatsApp needs a picture. Save your invitation card or add a cover photo to the event first.');
    if (known?.image && known.image_source === source) return { image: known.image, image_source: source };

    const media = require('./media.service');
    const sharp = require('sharp');
    let url = publicUrl(source);
    try {
        const { dataUri } = await media.readAsDataUri(source, event.company_id || 1);
        const buffer = Buffer.from(dataUri.slice(dataUri.indexOf(',') + 1), 'base64');
        const { format } = await sharp(buffer).metadata();
        if (!['jpeg', 'png'].includes(format) || buffer.length > MAX_PICTURE) {
            const jpeg = await sharp(buffer).rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
                .flatten({ background: '#ffffff' }).jpeg({ quality: 85 }).toBuffer();
            const saved = await media.upload(
                { buffer: jpeg, size: jpeg.length, mimetype: 'image/jpeg', originalname: `whatsapp-${event.id}.jpg` },
                { folder: 'event-invitations' }, event.company_id || 1,
            );
            url = publicUrl(saved.url);
        }
    } catch (err) {
        logger.logError(err);
        throw ApiError.badRequest(`The event's picture could not be opened for WhatsApp. Save the invitation card again, or change the cover photo.`);
    }
    if (!/^https:\/\//i.test(url)) throw ApiError.badRequest('The event\'s picture has no public https link, so WhatsApp cannot show it.');
    return { image: new URL(url).href, image_source: source };
};

/** Everything that must be right before one message goes out. Throws a clear 400; returns the picture. */
const prepare = async (event, known = null) => {
    if (!(await msg91.invitationsReady())) throw ApiError.badRequest(NOT_AVAILABLE);
    if (!event.qr_token) throw ApiError.badRequest('This event has no invitation link yet. Open the event\'s QR code once, then send again.');
    return headerPicture(event, known);
};

const componentsFor = (event, client, guestName, picture, sendId) => {
    const values = valuesFor(event, client, guestName);
    return {
        header_1: { type: 'image', value: picture },
        ...Object.fromEntries(BODY_ORDER.map((key, i) => [`body_${i + 1}`, { type: 'text', value: values[key] }])),
        button_1: { subtype: 'url', type: 'text', value: `${event.qr_token}~${tracking.tokenFor(sendId)}` },
    };
};

/** What the wizard needs: is it on, and the real message of this event ({guest_name} stays open). */
const forPortal = async (event, client) => ({
    available: await msg91.invitationsReady(),
    text: storedText(event, client),
    footer: TEMPLATE.footer,
    button: TEMPLATE.button,
});

/** The message kept in the history: this event's values, {guest_name} open. */
const storedText = (event, client) => {
    const values = valuesFor(event, client, '');
    return TEMPLATE.body.replace(/\{(\w+)\}/g, (all, key) => (key === 'guest_name' ? all : values[key]));
};

/**
 * Sends the given invitation_sends rows (made with provider = msg91) and marks each one at once, so
 * a crash halfway never leaves a sent message looking unsent for long. Returns the counts.
 */
const deliver = async (client, event, rows) => {
    const mine = rows.filter((r) => r.provider === PROVIDER);
    if (!mine.length) return { sent: 0, failed: 0, reasons: [] };
    const reasons = new Set();
    let sent = 0;
    const fail = async (ids, reason) => {
        reasons.add(reason);
        await InvitationSend.update({ status: 'failed', failed_reason: reason.slice(0, 250) }, { where: { id: ids } });
    };

    let picture;
    try {
        picture = (await prepare(event, mine[0].payload)).image;
    } catch (err) {
        const reason = err instanceof ApiError ? err.message : 'The invitation could not be prepared.';
        await fail(mine.map((r) => r.id), reason);
        return { sent: 0, failed: mine.length, reasons: [reason] };
    }
    const guests = new Map((await Guest.findAll({
        where: { id: mine.map((r) => r.guest_id) }, attributes: ['id', 'name', 'dial_code', 'mobile', 'whatsapp'],
    })).map((g) => [g.id, g]));

    const queue = [...mine];
    const worker = async () => {
        for (let r = queue.shift(); r; r = queue.shift()) {
            const guest = guests.get(r.guest_id);
            const number = guest && numberOf(guest);
            if (!number) { await fail([r.id], guest ? 'This guest has no valid WhatsApp number.' : 'That guest has been removed.'); continue; }
            const out = await msg91.sendInvitation({
                to: number.to, name: TEMPLATE.name, language: TEMPLATE.language,
                components: componentsFor(event, client, guest.name, picture, r.id),
            });
            if (!out.delivered) { await fail([r.id], REASONS[out.reason] || `WhatsApp did not accept the message: ${out.reason}`); continue; }
            sent += 1;
            await sequelize.transaction(async (transaction) => {
                await InvitationSend.update({ status: 'sent', sent_at: new Date(), failed_reason: null }, { where: { id: r.id }, transaction });
                await WhatsappMessage.create({
                    website_client_id: r.website_client_id, event_id: r.event_id, invitation_send_id: r.id,
                    template_name: TEMPLATE.name, country_code: number.countryCode, request_id: out.requestId,
                }, { transaction });
            }).catch((err) => logger.logError(err)); // it did go out; the other guests still get theirs
        }
    };
    await Promise.all(Array.from({ length: Math.min(5, mine.length) }, worker));
    return { sent, failed: mine.length - sent, reasons: [...reasons].slice(0, 3) };
};

module.exports = { PROVIDER, TEMPLATE, valuesFor, numberOf, publicUrl, prepare, componentsFor, forPortal, storedText, deliver };
