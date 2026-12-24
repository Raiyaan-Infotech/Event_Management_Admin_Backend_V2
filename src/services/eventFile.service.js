/**
 * Files that belong to ONE event (2026-12-24, security review S2 + S3).
 *
 * The forms upload a file first and then send its address with the row (folder cover, download,
 * stream cover, link icon, agenda image, album cover and song, family photo). The address comes
 * from the caller, and replacing or deleting the row deletes the file. So:
 *   - [assertEventFile]: an address is saved only when it is a file uploaded for that event;
 *   - [dropEventFiles]: a file is deleted only when it lies in that event's own folder AND no other
 *     row still shows it.
 * A row that already holds an older address keeps it (sending the same one back is fine).
 */
const { sequelize, Sequelize, WebsiteClient } = require('../models');
const models = require('../models');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');
const mediaService = require('./media.service');

/** Every folder the client services store an event's files in: `<folder>/<event id>/…`. */
const EVENT_FOLDERS = [
    'event-gallery', 'event-agenda', 'event-live-streams', 'event-social-links', 'event-downloads',
    'event-nearby', 'event-notifications', 'event-wishes', 'gallery',
];

/** Where a stored file's address can be: [model, columns, column naming the event]. */
const USES = [
    ['EventGalleryItem', ['url', 'thumbnail_url'], 'event_id'],
    ['EventGalleryCategory', ['cover_image'], 'event_id'],
    ['EventGalleryAlbum', ['cover_image', 'music_url'], 'event_id'],
    ['EventLiveStream', ['cover_image'], 'event_id'],
    ['EventSocialLink', ['icon_url'], 'event_id'],
    ['EventDownload', ['file_url'], 'event_id'],
    ['EventFamilyMember', ['photo'], 'event_id'],
    ['EventNearbyPlace', ['photo_url'], 'event_id'],
    ['EventNotification', ['image_url'], 'event_id'],
    ['EventWish', ['photo', 'video_url', 'thumbnail_url'], 'event_id'],
    ['EventWishComment', ['photo'], 'event_id'],
    ['EventMessageCampaign', ['image_url'], 'event_id'],
    ['EventParticipant', ['photo'], 'event_id'],
    ['Guest', ['photo'], 'event_id'],
    ['SplashScreen', ['background_url', 'decoration_url'], 'event_id'],
    ['Event', ['venue_image', 'cover_image', 'organizer_image', 'custom_image', 'invitation_image', 'logo_image'], 'id'],
    ['WebsiteClient', ['avatar_url', 'cover_image_url'], null],
    ['HomeScreenTemplate', ['image_url'], null],
];
const JSON_USES = [
    ['EventAgendaItem', 'images', 'event_id'],
    ['SplashScreen', 'components', 'event_id'],
    ['HomeScreenTemplate', 'day_images', null],
];

const decode = (text) => { try { return decodeURIComponent(text); } catch { return null; } };

/** "event-gallery/12/a.jpg" of an address our storage gave out; null for any other address. */
const storagePathOf = async (url, companyId = 1) => {
    const text = String(url || '');
    const config = await mediaService.getMediaSettings(companyId || 1);
    let path = null;
    if ((config.driver || 'local') === 'local') {
        const appUrl = (process.env.APP_URL || '').replace(/\/+$/, '');
        const base = ['/uploads/', appUrl && `${appUrl}/uploads/`].filter(Boolean).find((b) => text.startsWith(b))
            // On a developer's PC the app and the portal reach the server under different hosts.
            || (process.env.NODE_ENV !== 'production' && /^https?:\/\/[^/?#]+\/uploads\//i.exec(text)?.[0]);
        path = base ? decode(text.slice(base.length).split(/[?#]/)[0]) : null;
    } else {
        path = mediaService.s3KeyFromUrl(text, config);
        const prefix = config.custom_s3_path ? `${config.custom_s3_path.replace(/\/+$/, '')}/` : '';
        if (path && prefix && path.startsWith(prefix)) path = path.slice(prefix.length);
    }
    return path && !path.includes('..') && !path.includes('\\') ? path : null;
};

const inFolders = (path, folders) => folders.some((f) => path.startsWith(f) && path.length > f.length);
const eventFolders = (eventId) => EVENT_FOLDERS.map((f) => `${f}/${Number(eventId)}/`);

/** Upload names carry a time and a random part, so the name alone finds every spelling of an address. */
const nameOf = (url) => decode(String(url).split(/[?#]/)[0].split('/').pop()) || '';

const NAME_SQL = (column) => `SUBSTRING_INDEX(SUBSTRING_INDEX(\`${column}\`, '?', 1), '/', -1)`;

/**
 * The names among [names] that a live row uses, in one query. [exceptEvent] leaves that event's
 * rows out (it is being deleted).
 */
const usedNames = async (names, exceptEvent = null) => {
    const used = new Set();
    if (!names.length) return used;
    const scope = (model, eventColumn) => [
        models[model].options.paranoid ? '`deleted_at` IS NULL' : '1 = 1',
        ...(exceptEvent && eventColumn ? [`NOT (\`${eventColumn}\` <=> :eventId)`] : []),
    ].join(' AND ');
    const plain = USES.flatMap(([model, columns, eventColumn]) => columns.map((c) =>
        `SELECT ${NAME_SQL(c)} COLLATE utf8mb4_bin AS name FROM \`${models[model].getTableName()}\` WHERE ${scope(model, eventColumn)} AND ${NAME_SQL(c)} IN (:names)`));
    const likes = names.map((_, i) => `:like${i}`);
    const json = JSON_USES.map(([model, column, eventColumn]) =>
        `SELECT CAST(\`${column}\` AS CHAR) COLLATE utf8mb4_bin AS name FROM \`${models[model].getTableName()}\` WHERE ${scope(model, eventColumn)} AND (${likes.map((l) => `CAST(\`${column}\` AS CHAR) LIKE ${l}`).join(' OR ')})`);
    const rows = await sequelize.query([...plain, ...json].join(' UNION ALL '), {
        replacements: {
            names,
            eventId: exceptEvent,
            ...Object.fromEntries(names.map((n, i) => [`like${i}`, `%${n.replace(/[\\%_]/g, '\\$&')}%`])),
        },
        type: Sequelize.QueryTypes.SELECT,
    });
    for (const n of names) {
        if (rows.some((r) => r.name === n || String(r.name).includes(n))) used.add(n);
    }
    return used;
};

/**
 * Refuses an address that is not a file of [event] ({ id, company_id, website_client_id }).
 * Accepted: nothing, the row's [current] address(es), a file in one of the event's folders, a file
 * in [folders] (e.g. a photo this caller uploaded), or one another row of this event already shows.
 */
const assertEventFile = async (url, event, { current = null, folders = [], message = 'Please upload this file again.' } = {}) => {
    if (!url || [].concat(current || []).includes(url)) return;
    if (!/[?#%\\]/.test(url)) {
        const allowed = [...eventFolders(event.id), ...folders];
        const tried = new Set();
        const fits = async (companyId) => {
            const id = Number(companyId) || 1;
            if (tried.has(id)) return false;
            tried.add(id);
            const path = await storagePathOf(url, id);
            return Boolean(path && inFolders(path, allowed));
        };
        if (await fits(event.company_id) || await fits(1)) return;
        // Uploads fall back to the owner's company when the event has none.
        const owner = await WebsiteClient.findByPk(event.website_client_id, { attributes: ['company_id'], raw: true });
        if (await fits(owner?.company_id)) return;
    }
    // The same file under an older storage address: this event already shows it.
    if (!(await exactInEvent(url, event.id))) throw ApiError.badRequest(message);
};

/** Whether a row of the event holds exactly this address (the event's own images are free text: not counted). */
const exactInEvent = async (url, eventId) => {
    const sql = USES.filter(([, , c]) => c === 'event_id').flatMap(([model, columns, eventColumn]) => [
        `SELECT 1 AS hit FROM \`${models[model].getTableName()}\` WHERE \`${eventColumn}\` = :eventId`
        + ` AND ${models[model].options.paranoid ? '`deleted_at` IS NULL AND ' : ''}(${columns.map((c) => `\`${c}\` = BINARY :url`).join(' OR ')})`,
    ]).join(' UNION ALL ');
    const rows = await sequelize.query(`SELECT hit FROM (${sql}) AS uses LIMIT 1`, {
        replacements: { url, eventId: Number(eventId) }, type: Sequelize.QueryTypes.SELECT,
    });
    return rows.length > 0;
};

/**
 * Delete files a row of [eventId] no longer uses. Call it AFTER the row was changed or removed.
 * Never throws: whatever cannot be deleted for certain stays in storage.
 * [eventDeleted]: the whole event goes, so its other rows do not keep a file.
 */
const dropEventFiles = async (urls, { eventId, companyId = 1, eventDeleted = false }) => {
    try {
        const own = [];
        for (const url of new Set([].concat(urls).filter(Boolean))) {
            // eslint-disable-next-line no-await-in-loop
            const path = await storagePathOf(url, companyId || 1);
            if (path && inFolders(path, eventFolders(eventId))) own.push(url);
        }
        for (let i = 0; i < own.length; i += 50) {
            const some = own.slice(i, i + 50);
            // eslint-disable-next-line no-await-in-loop
            const used = await usedNames([...new Set(some.map(nameOf))], eventDeleted ? Number(eventId) : null);
            const free = some.filter((u) => !used.has(nameOf(u)));
            for (let j = 0; j < free.length; j += 5) {
                // eslint-disable-next-line no-await-in-loop
                await Promise.all(free.slice(j, j + 5).map((u) => mediaService.deleteByUrl(u, companyId || 1)));
            }
        }
    } catch (err) {
        logger.logError(err);
    }
};

/** Folders a person's own files can be in, beside EVENT_FOLDERS (which are per event). */
const ACCOUNT_FOLDERS = [
    'client-avatars', 'client-covers', 'event-contact-chat', 'guests', 'organizer-contacts',
    'availability-requests', 'event-covers', 'event-invitations', 'splash-screens',
];
/** Addresses only the account deletion has to look at. */
const OTHER_USES = [['event_contact_chat_messages', 'photo'], ['client_qr_contacts', 'photo'], ['availability_requests', 'attachment_url']];

/**
 * Delete the files of a deleted account. Call it AFTER the commit. A file goes only when it is in a
 * folder guests and hosts upload to AND no row that is left still shows it. Never throws.
 * Returns { removed, kept }.
 */
const dropAccountFiles = async (urls, companyId = 1) => {
    const result = { removed: 0, kept: 0 };
    try {
        const folders = [...EVENT_FOLDERS, ...ACCOUNT_FOLDERS].map((f) => `${f}/`);
        const own = [];
        for (const url of new Set(urls.filter(Boolean))) {
            for (const id of new Set([Number(companyId) || 1, 1])) {
                // eslint-disable-next-line no-await-in-loop
                const path = await storagePathOf(url, id);
                if (path && inFolders(path, folders)) { own.push([url, id]); break; }
            }
        }
        for (let i = 0; i < own.length; i += 50) {
            const some = own.slice(i, i + 50);
            const names = [...new Set(some.map(([u]) => nameOf(u)))];
            // eslint-disable-next-line no-await-in-loop
            const [used, others] = await Promise.all([
                usedNames(names),
                sequelize.query(OTHER_USES.map(([t, c]) => `SELECT ${NAME_SQL(c)} COLLATE utf8mb4_bin AS name FROM \`${t}\` WHERE ${NAME_SQL(c)} IN (:names)`).join(' UNION '),
                    { replacements: { names }, type: Sequelize.QueryTypes.SELECT }),
            ]);
            others.forEach((r) => used.add(r.name));
            for (const [url, id] of some) {
                // eslint-disable-next-line no-await-in-loop
                if (!used.has(nameOf(url)) && await mediaService.deleteByUrl(url, id)) result.removed += 1;
                else result.kept += 1;
            }
        }
    } catch (err) {
        logger.logError(err);
    }
    return result;
};

module.exports = { assertEventFile, dropEventFiles, dropAccountFiles, storagePathOf };
