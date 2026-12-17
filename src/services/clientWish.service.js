const {
    Sequelize, Event, EventWish, EventWishBlock, EventWishLike, EventWishComment, EventWishReport, EventWishRead, EventParticipant,
    WebsiteClient, ContactPersonLogin,
} = require('../models');
const ApiError = require('../utils/apiError');
const mediaService = require('./media.service');
const notificationService = require('./clientNotification.service');
const gallery = require('./clientGallery.service');
const notificationTrigger = require('./notificationTrigger.service');
const subscriptionPlanService = require('./subscriptionPlan.service');
const { processVideo, videoPoster } = require('../utils/videoProcess');

const { Op } = Sequelize;

/**
 * Wed Wishes (2026-10-16) — an event's feed of wishes.
 *
 * A wish is a POST (Jamal's second mockup): Text, Image or Video, addressed
 * To Groom / To Bride / To Both (a badge — everyone still sees it), that people
 * can LIKE. Since 2026-11-09 (the web Wishes Monitor) people can also COMMENT
 * under a post and REPORT a post; the organizer moderates both.
 *
 * Who does what (Jamal's decisions):
 *   · a participant posts; it is VISIBLE at once — no approval step;
 *   · a participant may edit / delete their OWN post;
 *   · the organizer sees every post, posts as the organizer ("Organizer Post"),
 *     edits, hides / shows, deletes, and blocks / unblocks a writer;
 *   · a block is WISHES ONLY and per event: no new post, edit or like; their
 *     existing posts stay (the organizer hides or deletes them separately);
 *   · participants see every post that is not hidden, plus their own.
 *
 * Media counts against the plan exactly like gallery files: a video takes one
 * of the event's `max_videos` ("Max Videos" — gallery + wishes) and its bytes
 * count in the account's storage ("Max Storage"). Same per-file caps, same
 * server-side video work (mute, playable H.264, first-frame poster).
 *
 * What participants see and may do is also the organizer's call —
 * `events.wish_settings` (the settings icon on the list, like Family's). The
 * server enforces and trims; the organizer and the writer are never trimmed.
 *
 * Content filter (Phase 2, `wish_settings.filter`): the organizer's blocked
 * words / phrases, each with what it is replaced by. A participant's post that
 * contains one is saved with the word REPLACED and flagged (`is_flagged`);
 * with auto-hide it is also hidden until the organizer reviews it, and with
 * notify the organizer gets an in-app notification. Words match whole words,
 * any case, in any script (Tamil / Hindi letters and marks count as letters).
 *
 * Block options: hide the Wed Wishes menu from the person too (`hide_menu`),
 * and optionally remove every post they made on the event.
 *
 * Text is cut by CHARACTERS (code points), not UTF-16 units, so an emoji or a
 * Tamil / Hindi letter at the limit is never split in half.
 *
 * The organizer of someone else's event arrives here as the owner (see
 * eventOrganizerAccess — /events/:id/… and /wishes/:id are both pinned).
 */

const MAX_MESSAGE = 500;
const MAX_NAME = 150;
const POST_TYPES = ['text', 'image', 'video'];
const AUDIENCES = ['groom', 'bride', 'both'];
const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'];
const MEDIA_MIMES = [...IMAGE_MIMES, ...gallery.VIDEO_MIMES];
/** Multer's ceiling; the real per-type caps are checked in storeMedia. */
const MAX_UPLOAD_BYTES = Math.max(gallery.MAX_IMAGE_BYTES, gallery.MAX_VIDEO_BYTES);

const EVENT_ATTRS = [
    'id', 'name', 'website_client_id', 'organizer_client_id', 'company_id', 'wish_settings',
    'subscription_plan_id', 'organizer', 'host_one', 'host_two',
];

const SETTINGS_DEFAULTS = Object.freeze({
    allow_new: true,
    /** Participants may post a text-only wish (2026-11-10). */
    allow_text: true,
    /** Participants may attach an image (a video too until 2026-11-10 — see allow_video). */
    allow_photo: true,
    /** Participants may attach a video (2026-11-10). Unset = follows allow_photo (the old single switch). */
    allow_video: true,
    details_screen: true,
    profile_photo: true,
    /** Participants see the writer's name (2026-11-10; off = "Guest"). */
    name: true,
    /** Participants see the writer's relationship and Bride / Groom side (2026-11-10). */
    relationship: true,
    side: true,
    /** Participants see "Wish To" (Bride / Groom / Both) (2026-11-10). */
    audience: true,
    /** Participants see a post's image / video. */
    wish_photo: true,
    time: true,
    /** Participants may comment under a post (2026-11-09). */
    allow_comments: true,
    /** Participants see like counts (2026-11-09). The organizer always does. */
    show_likes: true,
    /** The organizer gets an in-app notice for every new participant wish (2026-11-10). */
    notify_new: false,
    /** A blocked participant's wishes are hidden from the other participants (2026-11-10). */
    hide_blocked: false,
});

/** What other participants see instead of the writer's name when Show Name is off. */
const HIDDEN_NAME = 'Guest';

/** Why a participant is blocked / a post is reported (2026-11-09). */
const REASONS = ['inappropriate', 'spam', 'harassment', 'other'];
/**
 * What a blocked word does (2026-11-09, per word): replace = masked only; hold = masked,
 * flagged and hidden until reviewed; hide = masked and hidden. A word saved before this
 * (no action) keeps the old rule: flagged, hidden when `auto_hide` is on.
 */
const WORD_ACTIONS = ['replace', 'hold', 'hide'];

const mb = (bytes) => Math.round((bytes / (1024 * 1024)) * 10) / 10;

const parseJson = (raw) => {
    if (!raw) return {};
    if (typeof raw === 'string') {
        try { return JSON.parse(raw) || {}; } catch { return {}; }
    }
    return typeof raw === 'object' ? raw : {};
};

const bool = (value, fallback) => (value === undefined || value === null
    ? fallback
    : value === true || value === 1 || value === '1' || value === 'true');

const storedOf = (event) => parseJson((event?.toJSON ? event.toJSON() : (event || {})).wish_settings);

/** Resolved settings for an event. */
const settingsOf = (event) => {
    const stored = storedOf(event);
    const out = {};
    for (const [k, d] of Object.entries(SETTINGS_DEFAULTS)) out[k] = bool(stored[k], d);
    // Before 2026-11-10 one switch (allow_photo) covered photos AND videos.
    if (stored.allow_video === undefined || stored.allow_video === null) out.allow_video = out.allow_photo;
    return out;
};

// ── Content filter ──────────────────────────────────────────────────────────

const MAX_FILTER_WORDS = 200;
const MAX_FILTER_WORD = 60;
const DEFAULT_REPLACE = '***';

/** The event's filter: on/off, words, auto-hide, notify. Off until switched on. */
const filterOf = (event) => {
    const f = parseJson(storedOf(event).filter);
    const words = [];
    const seen = new Set();
    for (const w of Array.isArray(f.words) ? f.words : []) {
        const word = str(w?.word, MAX_FILTER_WORD);
        if (!word || seen.has(word.toLowerCase())) continue;
        seen.add(word.toLowerCase());
        const replace = typeof w?.replace === 'string' ? Array.from(w.replace.trim()).slice(0, MAX_FILTER_WORD).join('') : '';
        const action = WORD_ACTIONS.includes(w?.action) ? w.action : undefined;
        words.push({ word, replace: replace || DEFAULT_REPLACE, ...(action ? { action } : {}) });
        if (words.length >= MAX_FILTER_WORDS) break;
    }
    return {
        enabled: bool(f.enabled, false),
        words,
        auto_hide: bool(f.auto_hide, true),
        notify: bool(f.notify, true),
    };
};

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * [text] with every blocked word / phrase replaced. A match is a whole word in
 * any script — letters, digits and combining marks (Indic vowel signs) on
 * either side mean it is part of a longer word — any case.
 */
const applyFilter = (text, filter) => {
    if (!filter.enabled || !text || !filter.words.length) return { text, flagged: false, hidden: false };
    let out = text;
    let flagged = false;
    let hidden = false;
    for (const { word, replace, action } of filter.words) {
        const re = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])${escapeRegex(word)}(?![\\p{L}\\p{N}\\p{M}])`, 'giu');
        out = out.replace(re, () => {
            if (action === 'hold') { flagged = true; hidden = true; }
            else if (action === 'hide') hidden = true;
            else if (!action) { flagged = true; if (filter.auto_hide) hidden = true; }
            return replace;
        });
    }
    return { text: out, flagged, hidden };
};

/** Tell the organizer a post was flagged (in-app; best effort, never throws). */
const notifyFlagged = async (event, wish) => {
    const snippet = Array.from(wish.message || '').slice(0, 120).join('');
    // The owner (an event contact person has no account to notify; 2026-10-26).
    const ids = [Number(event.website_client_id)].filter(Boolean);
    await Promise.all(ids.map((id) => notificationService.notify(id, {
        type: 'wish_flagged',
        title: 'A wish was flagged',
        body: `${wish.guest_name}${snippet ? `: ${snippet}` : ''}`,
        eventId: event.id,
        companyId: event.company_id ?? null,
        meta: { wish_id: wish.id },
    }).catch(() => null)));
};

/** The event as the caller may see it: its owner, or one of its participants. */
const resolveEvent = async (clientId, rawId) => {
    const eventId = Number(rawId);
    if (!eventId) throw ApiError.badRequest('Please choose an event.');
    // The event and the participant row do not depend on each other — read
    // together, so a guest pays one round trip here, not two.
    const [event, participant] = await Promise.all([
        Event.findByPk(eventId, { attributes: EVENT_ATTRS }),
        EventParticipant.findOne({
            where: { event_id: eventId, participant_client_id: clientId, is_blocked: false },
            attributes: ['id', 'name', 'mobile', 'photo'],
        }),
    ]);
    if (!event) throw ApiError.notFound('That event was not found.');

    if (Number(event.website_client_id) === Number(clientId)) {
        return { event, isOwner: true, participant: null };
    }
    if (!participant) throw ApiError.notFound('That event is not on your account.');
    return { event, isOwner: false, participant };
};

const resolveWish = async (clientId, wishId) => {
    const wish = await EventWish.findByPk(Number(wishId) || 0);
    if (!wish) throw ApiError.notFound('That wish was not found.');
    const access = await resolveEvent(clientId, wish.event_id);
    return { wish, ...access };
};

const isBlocked = async (eventId, clientId) => !!(await EventWishBlock.findOne({
    where: { event_id: eventId, author_client_id: clientId },
    attributes: ['id'],
}));

const refuseBlocked = () => ApiError.forbidden('You can no longer send wishes for this event.');
const refuseClosed = () => ApiError.forbidden('The organizer has closed wishes for this event.');

/** A participant's post of this kind is allowed by the organizer's settings (2026-11-10). */
const assertKindAllowed = (settings, file, postType) => {
    if (file) {
        const video = String(file.mimetype || '').startsWith('video/');
        if (video && !settings.allow_video) throw ApiError.badRequest('Video wishes are turned off for this event.');
        if (!video && !settings.allow_photo) throw ApiError.badRequest('Image wishes are turned off for this event.');
    } else if (postType === 'text' && !settings.allow_text) {
        throw ApiError.badRequest('Text wishes are turned off for this event. Please add a photo or video.');
    }
};

/** Tell the organizer a participant posted a wish (Notify Organizer of New Wishes; best effort). */
const notifyNew = async (event, wish) => {
    const snippet = Array.from(wish.message || '').slice(0, 120).join('');
    const ownerId = Number(event.website_client_id);
    if (!ownerId) return;
    await notificationService.notify(ownerId, {
        type: 'wish_new',
        title: 'New wish',
        body: `${wish.guest_name}${snippet ? `: ${snippet}` : ''}`,
        eventId: event.id,
        companyId: event.company_id ?? null,
        meta: { wish_id: wish.id },
    }).catch(() => null);
};

/** Trimmed text cut to [max] CHARACTERS (code points) — never half an emoji. */
const str = (v, max) => {
    const s = typeof v === 'string' ? v.trim() : '';
    if (!s) return null;
    const chars = Array.from(s);
    return chars.length > max ? chars.slice(0, max).join('').trim() : s;
};

const pick = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);

/** A stored file no longer used — removed from storage, best effort. */
const dropFile = (url, companyId) => (url ? mediaService.deleteByUrl(url, companyId || 1).catch(() => null) : null);

const dropMediaOf = (w, companyId) => Promise.all(
    [...new Set([w.photo, w.video_url, w.thumbnail_url].filter(Boolean))].map((u) => dropFile(u, companyId)),
);

/** Photos on comments matching [where] — removed from storage with their wish / event. */
const commentPhotosOf = async (where) => (await EventWishComment.findAll({
    where: { ...where, photo: { [Op.ne]: null } }, attributes: ['photo'], raw: true,
})).map((c) => c.photo);

const NO_MEDIA = Object.freeze({ photo: null, video_url: null, thumbnail_url: null, duration_seconds: null, size_bytes: 0 });

/**
 * Who is posting as the organizer: the hosts ("Arjun & Meera"), else the
 * client's own name. NOT `events.organizer` — that is the Contact Person
 * (planner / relative who answers guests), so wishes and comments from the
 * portal were signed with the contact person's name (live run 2026-12-16, #10).
 */
const organizerName = async (event, clientId) => {
    const hosts = str([event.host_one, event.host_two].map((h) => String(h || '').trim()).filter(Boolean).join(' & '), MAX_NAME);
    if (hosts) return hosts;
    const me = await WebsiteClient.findByPk(clientId, { attributes: ['name'] });
    return str(me?.name, MAX_NAME) || 'Organizer';
};

/**
 * Store an uploaded image / video for a wish, with the gallery's rules:
 * per-file cap, the event's video count (gallery + wishes), the owner's storage
 * (gallery + wishes), mute + playable video, poster / thumbnail. [replacing]
 * is the wish whose media this replaces — its own video and bytes are not
 * counted against it.
 */
const storeMedia = async (event, file, body = {}, replacing = null) => {
    if (!file || !file.buffer) throw ApiError.badRequest('Please choose a photo or video.');
    const isImage = IMAGE_MIMES.includes(file.mimetype);
    const isVideo = gallery.VIDEO_MIMES.includes(file.mimetype);
    if (!isImage && !isVideo) {
        throw ApiError.badRequest('Please choose a JPG, PNG or WEBP image, or an MP4, WebM or MOV video.');
    }
    const size = Number(file.size || file.buffer.length || 0);
    const cap = isImage ? gallery.MAX_IMAGE_BYTES : gallery.MAX_VIDEO_BYTES;
    if (size > cap) {
        throw ApiError.badRequest(`${isImage ? 'Images' : 'Videos'} must be ${mb(cap)}MB or smaller. This file is ${mb(size)}MB.`);
    }

    // Every limit and count in ONE round trip (six in a row before — ~2s on
    // production ahead of the upload itself).
    const ownerId = event.website_client_id;
    const [limit, usedCount, owner, storage] = await Promise.all([
        subscriptionPlanService.getPlanLimit(event.subscription_plan_id, isVideo ? 'max_videos' : 'max_photos'),
        isVideo ? gallery.videosUsedFor(event.id) : gallery.photosUsedFor(event.id),
        WebsiteClient.findByPk(ownerId, { attributes: ['subscription_plan_id', 'company_id'] }),
        // Account plan → whole account; no account plan → the event's plan, this event only.
        gallery.storageFor(ownerId, event),
    ]);
    const { plan, used: usedStorage } = storage;

    // Max Photos / Max Videos — per event, gallery and wishes together.
    const kind = isVideo ? 'video' : 'image';
    let countBefore = null;
    let countLimit = null;
    if (limit !== null) {
        const used = usedCount - (replacing && replacing.post_type === kind ? 1 : 0);
        countBefore = used;
        countLimit = limit;
        if (used >= limit) {
            throw ApiError.badRequest(
                `This event has reached its limit of ${limit} ${isVideo ? 'video' : 'photo'}${limit === 1 ? '' : 's'}. Please upgrade your plan to add more.`,
            );
        }
    }

    // Max Storage — gallery and wishes together: per account while the owner holds an account
    // plan, else per event on the event's own plan (2026-12-16).
    const storageLimit = gallery.storageBytesFor(plan);
    let storageBefore = null;
    if (storageLimit !== null) {
        const used = usedStorage - Number(replacing?.size_bytes || 0);
        storageBefore = used;
        if (used + size > storageLimit) {
            const left = Math.max(0, storageLimit - used);
            throw ApiError.badRequest(
                `Your plan includes ${mb(storageLimit)}MB of storage and ${mb(left)}MB is left. This file is ${mb(size)}MB.`,
            );
        }
    }

    let toStore = file;
    if (isVideo) {
        const mute = [true, 'true', 1, '1'].includes(body.mute);
        const out = await processVideo(file.buffer, file.mimetype, { mute });
        if (mute && !out.muted) throw ApiError.badRequest('The sound could not be removed from this video. Please try again.');
        if (out.applied && out.buffer.length <= gallery.MAX_VIDEO_BYTES) {
            const ext = out.mimetype === 'video/webm' ? '.webm' : '.mp4';
            toStore = {
                ...file,
                buffer: out.buffer,
                size: out.buffer.length,
                mimetype: out.mimetype,
                originalname: (file.originalname || 'video').replace(/\.[^.]+$/, '') + ext,
            };
        } else if (mute && out.applied) {
            throw ApiError.badRequest(`Videos must be ${mb(gallery.MAX_VIDEO_BYTES)}MB or smaller.`);
        }
    }

    const companyId = event.company_id || owner?.company_id || 1;
    const folder = { folder: `event-wishes/${event.id}` };
    const stored = await mediaService.upload(toStore, folder, companyId);
    if (!stored || !stored.url) throw ApiError.badRequest('That file could not be stored.');

    // Small picture for the feed: a video's first frame, a photo's ~480 px copy.
    let thumbnail = null;
    try {
        const jpeg = isVideo ? await videoPoster(toStore.buffer) : await gallery.imageThumb(toStore.buffer);
        if (jpeg) {
            const base = (toStore.originalname || 'wish').replace(/\.[^.]+$/, '');
            const t = await mediaService.upload(
                { buffer: jpeg, size: jpeg.length, mimetype: 'image/jpeg', originalname: `${base}-${isVideo ? 'poster' : 'thumb'}.jpg` },
                folder,
                companyId,
            );
            thumbnail = t?.url || null;
        }
    } catch (_) {
        thumbnail = null;
    }

    // Tell the organizer when this takes photos / videos / storage past 50% / 100%.
    if (countLimit !== null && countBefore !== null && !(replacing && replacing.post_type === kind)) {
        notificationTrigger.checkUsageCrossing(
            ownerId, isVideo ? 'videos' : 'photos', countBefore, 1, countLimit,
            { eventName: event.name },
        );
    }
    if (storageLimit !== null && storageBefore !== null) {
        notificationTrigger.checkStorageCrossing(ownerId, storageBefore, Number(stored.size || toStore.size || size), storageLimit);
    }

    const duration = Math.round(Number(body.duration_seconds));
    return {
        post_type: isVideo ? 'video' : 'image',
        photo: isImage ? stored.url : null,
        video_url: isVideo ? stored.url : null,
        thumbnail_url: thumbnail,
        duration_seconds: isVideo && duration > 0 && duration < 3600 ? duration : null,
        size_bytes: Number(stored.size || toStore.size || size),
    };
};

/**
 * One wish as [viewer] may see it. `status` is the organizer's tab:
 * blocked (its writer is blocked) › hidden › visible.
 */
const present = (row, { isOwner, viewerId, ctx, settings = SETTINGS_DEFAULTS }) => {
    const w = row.toJSON ? row.toJSON() : row;
    const author = Number(w.author_client_id) || null;
    const mine = !!author && author === Number(viewerId);
    const authorBlocked = !!author && ctx.blocked.has(author);
    // Others get only what the organizer's settings show; the organizer and the
    // writer always see the post whole (the edit form must not lose the media).
    const whole = isOwner || mine;
    const showMedia = whole || settings.wish_photo;
    let status = 'visible';
    if (Number(w.is_hidden) === 1) status = 'hidden';
    if (isOwner && authorBlocked) status = 'blocked';
    const person = author ? ctx.people.get(author) : null;
    // Participant Display (2026-11-10): what OTHER participants see about the writer.
    const showName = whole || !author || settings.name;
    return {
        id: w.id,
        event_id: w.event_id,
        post_type: w.post_type || 'text',
        audience: w.audience || 'both',
        guest_name: showName ? w.guest_name : HIDDEN_NAME,
        /** The writer's relationship / side from their participant row (null when hidden or unknown). */
        relationship: person && (whole || settings.relationship) ? person.relationship : null,
        side: person && (whole || settings.side) ? person.side : null,
        mobile: whole ? w.mobile : null,
        message: w.message,
        photo: showMedia ? w.photo : null,
        video_url: showMedia ? w.video_url : null,
        thumbnail_url: showMedia ? w.thumbnail_url : null,
        duration_seconds: showMedia ? w.duration_seconds : null,
        /** The media's stored size (organizer / writer only; View Wish shows it, 2026-11-09). */
        size_bytes: whole ? Number(w.size_bytes || 0) : null,
        avatar: person && (whole || settings.profile_photo) ? person.photo : null,
        // Like counts are hidden from participants when the organizer turns them off.
        like_count: whole || settings.show_likes ? (ctx.likes.get(w.id) || 0) : 0,
        /** Comments under it — every one for the organizer, the visible ones (+ own) for others. */
        comment_count: isOwner ? (ctx.comments.get(w.id)?.all || 0) : (ctx.comments.get(w.id)?.visible || 0),
        /** Organizer only: how many participants reported it. */
        report_count: isOwner ? (ctx.reports.get(w.id) || 0) : 0,
        liked_by_me: ctx.mine.has(w.id),
        is_hidden: Number(w.is_hidden) === 1,
        /** New comments allowed on this wish (per wish, 2026-11-09; the event setting still applies). */
        allow_comments: w.allow_comments === undefined ? true : Number(w.allow_comments) === 1,
        /** Organizer only: the content filter caught a word, not reviewed yet. */
        is_flagged: isOwner ? Number(w.is_flagged) === 1 : false,
        status,
        added_by_organizer: !author,
        author_blocked: isOwner ? authorBlocked : false,
        /** Organizer only: why the writer is blocked (reason + internal note). */
        author_block: isOwner && authorBlocked ? (ctx.blockInfo.get(author) || null) : null,
        /** The writer's participant row — the organizer contacts them through it. */
        participant_id: isOwner && person ? person.id : null,
        /** Organizer only: the conversation it belongs to — `c:<writer's client id>`, or `org` (2026-11-09). */
        thread_key: isOwner ? threadKeyOf(w) : null,
        is_mine: mine,
        // The organizer edits only their own posts; a participant's wish is theirs to word.
        // The organizer edits any wish on their event (2026-11-09); a writer their own while not blocked.
        can_edit: isOwner || (mine && !authorBlocked),
        /** A participant's wish whose words / media the organizer changed. Everyone sees the mark. */
        edited_by_organizer: !!author && !!w.edited_by_organizer_at,
        can_delete: isOwner || mine,
        created_at: whole || settings.time ? w.created_at : null,
        updated_at: w.updated_at,
    };
};

/** Writers' participant rows, blocked writers, like counts and the viewer's likes. */
const contextFor = async (eventId, rows, viewerId) => {
    const authors = [...new Set(rows.map((r) => Number(r.author_client_id)).filter(Boolean))];
    const ids = rows.map((r) => r.id);
    const [people, blocks, counts, mine, commentRows, reportRows] = await Promise.all([
        authors.length
            ? EventParticipant.findAll({
                where: { event_id: eventId, participant_client_id: authors },
                attributes: ['id', 'participant_client_id', 'photo', 'relationship', 'rsvp_side'],
                order: [['id', 'ASC']],
                raw: true,
            })
            : [],
        EventWishBlock.findAll({ where: { event_id: eventId }, attributes: ['author_client_id', 'hide_menu', 'reason', 'note', 'created_at'], raw: true }),
        ids.length
            ? EventWishLike.findAll({
                where: { wish_id: ids },
                attributes: ['wish_id', [Sequelize.fn('COUNT', Sequelize.col('id')), 'n']],
                group: ['wish_id'],
                raw: true,
            })
            : [],
        ids.length
            ? EventWishLike.findAll({ where: { wish_id: ids, client_id: viewerId }, attributes: ['wish_id'], raw: true })
            : [],
        ids.length
            ? EventWishComment.findAll({
                where: { wish_id: ids },
                attributes: ['wish_id', 'is_hidden', 'author_client_id', [Sequelize.fn('COUNT', Sequelize.col('id')), 'n']],
                group: ['wish_id', 'is_hidden', 'author_client_id'],
                raw: true,
            })
            : [],
        ids.length
            ? EventWishReport.findAll({
                where: { wish_id: ids },
                attributes: ['wish_id', [Sequelize.fn('COUNT', Sequelize.col('id')), 'n']],
                group: ['wish_id'],
                raw: true,
            })
            : [],
    ]);
    const comments = new Map();
    for (const c of commentRows) {
        const key = Number(c.wish_id);
        const n = Number(c.n);
        const e = comments.get(key) || { all: 0, visible: 0 };
        e.all += n;
        if (Number(c.is_hidden) === 0 || Number(c.author_client_id) === Number(viewerId)) e.visible += n;
        comments.set(key, e);
    }
    const byClient = new Map();
    for (const p of people) {
        const key = Number(p.participant_client_id);
        const seen = byClient.get(key);
        if (!seen || (!seen.photo && p.photo)) {
            byClient.set(key, { id: p.id, photo: p.photo || null, relationship: p.relationship || null, side: p.rsvp_side || null });
        }
    }
    return {
        people: byClient,
        blocked: new Set(blocks.map((b) => Number(b.author_client_id))),
        hiddenMenu: new Set(blocks.filter((b) => Number(b.hide_menu) === 1).map((b) => Number(b.author_client_id))),
        likes: new Map(counts.map((c) => [Number(c.wish_id), Number(c.n)])),
        comments,
        reports: new Map(reportRows.map((r) => [Number(r.wish_id), Number(r.n)])),
        blockInfo: new Map(blocks.map((b) => [Number(b.author_client_id), { reason: b.reason || null, note: b.note || null, blocked_at: b.created_at || null }])),
        mine: new Set(mine.map((m) => Number(m.wish_id))),
    };
};

// ── Conversations (Jamal's chat design, 2026-11-09) ─────────────────────────
//
// The organizer's Wed Wishes page is a chat: one conversation per participant
// (their wishes, oldest first) plus one for the organizer's own posts. The
// organizer's replies are PUBLIC comments on a wish (Jamal: everyone sees them).

const ORG_THREAD = 'org';
/** How recently someone must have used the app to show as Online (same as the Contact Person chat). */
const ONLINE_MS = 3 * 60 * 1000;

const threadKeyOf = (w) => (Number(w.author_client_id) ? `c:${Number(w.author_client_id)}` : ORG_THREAD);

/**
 * When each of [clientIds] last used the app (per-number presence written on every signed-in request by
 * eventOrganizer.touchPresence, at most once a minute). Map client id → Date; no entry = never seen.
 * Online = seen in the last ONLINE_MS (2026-11-10: the chat header also shows "last seen" when offline).
 */
const lastSeenOf = async (clientIds) => {
    const ids = [...new Set(clientIds.map(Number).filter(Boolean))];
    if (!ids.length) return new Map();
    const { nationalOf } = require('./eventOrganizer.service');
    const clients = await WebsiteClient.findAll({ where: { id: ids }, attributes: ['id', 'mobile', 'vendor_id'], raw: true });
    const keyOf = (vendor, mobile) => `${vendor}:${mobile}`;
    const owners = new Map();
    for (const c of clients) {
        const national = nationalOf(c.mobile);
        if (national && c.vendor_id) owners.set(keyOf(c.vendor_id, national), Number(c.id));
    }
    if (!owners.size) return new Map();
    const rows = await ContactPersonLogin.findAll({
        where: {
            vendor_id: [...new Set(clients.map((c) => c.vendor_id).filter(Boolean))],
            mobile: [...new Set([...owners.keys()].map((k) => k.split(':')[1]))],
            last_seen_at: { [Op.ne]: null },
        },
        attributes: ['vendor_id', 'mobile', 'last_seen_at'],
        raw: true,
    });
    const out = new Map();
    for (const r of rows) {
        const id = owners.get(keyOf(r.vendor_id, r.mobile));
        if (id) out.set(id, new Date(r.last_seen_at));
    }
    return out;
};
const isOnlineAt = (seen) => !!seen && Date.now() - seen.getTime() < ONLINE_MS;

/**
 * Organizer only: each wish's conversation replies (the organizer's comments and the writer's
 * own, oldest first) and, per conversation, how many new messages since the organizer last
 * opened it and whether the participant is online.
 */
const threadsFor = async (event, rows, wishes, readerId) => {
    const ids = rows.map((r) => r.id);
    const authorOf = new Map(rows.map((r) => [r.id, Number(r.author_client_id) || null]));
    const authors = [...new Set([...authorOf.values()].filter(Boolean))];
    const [comments, reads, online] = await Promise.all([
        ids.length
            ? EventWishComment.findAll({ where: { wish_id: ids }, order: [['created_at', 'ASC'], ['id', 'ASC']] })
            : [],
        EventWishRead.findAll({ where: { event_id: event.id, reader_client_id: readerId }, raw: true }),
        lastSeenOf(authors).catch(() => new Map()),
    ]);
    const lastRead = new Map(reads.filter((r) => r.last_read_at).map((r) => [r.thread_key, new Date(r.last_read_at).getTime()]));
    const hiddenOf = new Map(reads.filter((r) => Number(r.is_hidden) === 1).map((r) => [r.thread_key, r]));
    const replies = new Map();
    const threads = {};
    const thread = (key) => {
        if (!threads[key]) {
            const author = key === ORG_THREAD ? null : Number(key.slice(2));
            const hid = hiddenOf.get(key);
            threads[key] = {
                unread: 0,
                online: !!author && isOnlineAt(online.get(author)),
                /** When the participant last used the app (null = never). The header shows "last seen". */
                last_seen_at: author && online.get(author) ? online.get(author).toISOString() : null,
                last_read_at: lastRead.has(key) ? new Date(lastRead.get(key)).toISOString() : null,
                /** Hide Chat: out of the main inbox (the Hidden tab lists it). */
                hidden: !!hid,
                hide_note: hid ? hid.hide_note || null : null,
            };
        }
        return threads[key];
    };
    const isNew = (key, at) => {
        const last = lastRead.get(key);
        return !last || new Date(at).getTime() > last;
    };
    for (const r of rows) {
        const key = threadKeyOf(r);
        const t = thread(key);
        if (key !== ORG_THREAD && isNew(key, r.created_at)) t.unread += 1;
    }
    for (const c of comments) {
        const writer = authorOf.get(Number(c.wish_id)) ?? null;
        const by = Number(c.author_client_id) || null;
        // Only the two people in the conversation: the organizer and the wish's writer.
        if (by !== null && by !== writer) continue;
        const list = replies.get(Number(c.wish_id)) || [];
        list.push(presentComment(c, true, readerId));
        replies.set(Number(c.wish_id), list);
        const key = writer ? `c:${writer}` : ORG_THREAD;
        if (by !== null && isNew(key, c.created_at)) thread(key).unread += 1;
    }
    for (const w of wishes) w.replies = replies.get(w.id) || [];
    return { threads };
};

/** The organizer opened a conversation: everything in it up to now is read. */
const markThreadRead = async (clientId, eventId, body = {}) => {
    const { event, isOwner } = await resolveEvent(clientId, eventId);
    if (!isOwner) throw ApiError.forbidden('Only the organizer can do this.');
    const key = String(body.thread || '').trim();
    if (key !== ORG_THREAD && !/^c:\d{1,10}$/.test(key)) throw ApiError.badRequest('Please choose a conversation.');
    const where = { event_id: event.id, reader_client_id: clientId, thread_key: key };
    const now = new Date();
    const [row, created] = await EventWishRead.findOrCreate({ where, defaults: { ...where, last_read_at: now } });
    if (!created) await row.update({ last_read_at: now });
    return { thread: key, last_read_at: now.toISOString() };
};

/** Hide Chat / Show Chat — the organizer's inbox only; the wishes themselves are unchanged. */
const setThreadHidden = async (clientId, eventId, body = {}) => {
    const { event, isOwner } = await resolveEvent(clientId, eventId);
    if (!isOwner) throw ApiError.forbidden('Only the organizer can do this.');
    const key = String(body.thread || '').trim();
    if (key !== ORG_THREAD && !/^c:\d{1,10}$/.test(key)) throw ApiError.badRequest('Please choose a conversation.');
    const hidden = bool(body.hidden, true);
    const values = hidden
        ? { is_hidden: 1, hide_note: str(body.note, 250), hidden_at: new Date() }
        : { is_hidden: 0, hide_note: null, hidden_at: null };
    const where = { event_id: event.id, reader_client_id: clientId, thread_key: key };
    const [row, created] = await EventWishRead.findOrCreate({ where, defaults: { ...where, last_read_at: null, ...values } });
    if (!created) await row.update(values);
    return { thread: key, hidden, hide_note: values.hide_note };
};

const presentOne = async (row, clientId, isOwner, event) => {
    const ctx = await contextFor(row.event_id, [row], clientId);
    return present(row, { isOwner, viewerId: clientId, ctx, settings: settingsOf(event) });
};

const list = async (clientId, eventId) => {
    const { event, isOwner } = await resolveEvent(clientId, eventId);
    const where = { event_id: event.id };
    if (!isOwner) where[Op.or] = [{ is_hidden: 0 }, { author_client_id: clientId }];
    const allRows = await EventWish.findAll({ where, order: [['created_at', 'DESC'], ['id', 'DESC']] });
    const ctx = await contextFor(event.id, allRows, clientId);
    const blockedHere = !isOwner && ctx.blocked.has(Number(clientId));
    // Blocked with the menu hidden: Wed Wishes is not there for them at all.
    if (blockedHere && ctx.hiddenMenu.has(Number(clientId))) {
        throw ApiError.forbidden('Wed Wishes is not available for you on this event.');
    }
    const settings = settingsOf(event);
    // Hide Wishes for Blocked Participants (2026-11-10): others no longer see a blocked writer's posts.
    const rows = !isOwner && settings.hide_blocked
        ? allRows.filter((r) => {
            const author = Number(r.author_client_id);
            return !author || author === Number(clientId) || !ctx.blocked.has(author);
        })
        : allRows;
    const wishes = rows.map((r) => present(r, { isOwner, viewerId: clientId, ctx, settings }));

    const result = {
        wishes,
        settings,
        can_manage: isOwner,
        is_blocked: blockedHere,
        /** New Post: the organizer always; a participant when open and not blocked. */
        can_write: isOwner || (settings.allow_new && !blockedHere),
    };
    if (isOwner) {
        Object.assign(result, await threadsFor(event, rows, wishes, clientId));
        const count = (s) => wishes.filter((w) => w.status === s).length;
        result.counts = {
            all: wishes.length,
            visible: count('visible'),
            hidden: count('hidden'),
            blocked: count('blocked'),
            /** People blocked from Wishes on this event (the dashboard tile). */
            blocked_users: ctx.blocked.size,
            /** Caught by the content filter, not reviewed yet. */
            flagged: wishes.filter((w) => w.is_flagged).length,
            /** Reported by at least one participant. */
            reported: wishes.filter((w) => w.report_count > 0).length,
        };
    }
    return result;
};

const getOne = async (clientId, wishId) => {
    const { wish, event, isOwner } = await resolveWish(clientId, wishId);
    const mine = Number(wish.author_client_id) === Number(clientId);
    if (!isOwner && !mine && Number(wish.is_hidden) === 1) throw ApiError.notFound('That wish was not found.');
    const settings = settingsOf(event);
    if (!isOwner && !mine && !settings.details_screen) {
        throw ApiError.forbidden('Wish details are turned off for this event.');
    }
    if (!isOwner && !mine && settings.hide_blocked && wish.author_client_id && await isBlocked(event.id, wish.author_client_id)) {
        throw ApiError.notFound('That wish was not found.');
    }
    return presentOne(wish, clientId, isOwner, event);
};

/**
 * New post. JSON for a text post; multipart (`file`) for an image / video post.
 * Fields: message, audience; the organizer may also send guest_name (else the
 * post is signed as the organizer).
 */
const create = async (clientId, eventId, body = {}, file = null) => {
    const { event, isOwner, participant } = await resolveEvent(clientId, eventId);
    const settings = settingsOf(event);
    if (!isOwner) {
        if (await isBlocked(event.id, clientId)) throw refuseBlocked();
        if (!settings.allow_new) throw refuseClosed();
    }

    const message = str(body.message, MAX_MESSAGE);
    const wantType = pick(body.post_type, POST_TYPES, file ? 'image' : 'text');
    if (!isOwner) assertKindAllowed(settings, file, wantType);
    if (wantType !== 'text' && !file) throw ApiError.badRequest('Please choose a photo or video.');
    if (wantType === 'text' && !message) throw ApiError.badRequest('Please fill all mandatory fields.');

    let who;
    if (isOwner) {
        who = {
            author_client_id: null,
            guest_name: str(body.guest_name, MAX_NAME) || await organizerName(event, clientId),
            mobile: null,
        };
    } else {
        let name = str(participant.name, MAX_NAME);
        if (!name) {
            const me = await WebsiteClient.findByPk(clientId, { attributes: ['name'] });
            name = str(me?.name, MAX_NAME) || 'Participant';
        }
        who = { author_client_id: clientId, guest_name: name, mobile: participant.mobile || null };
    }

    // Blocked words are masked for everyone. The organizer's own post is only masked —
    // never flagged, hidden or notified (they would be reviewing themselves).
    const filter = filterOf(event);
    const found = applyFilter(message, filter);
    const checked = isOwner ? { text: found.text, flagged: false, hidden: false } : found;
    const flaggedHidden = checked.hidden;

    const media = file ? await storeMedia(event, file, body) : { ...NO_MEDIA, post_type: 'text' };
    const row = await EventWish.create({
        ...who,
        ...media,
        audience: pick(body.audience, AUDIENCES, 'both'),
        message: checked.text || '',
        is_hidden: flaggedHidden ? 1 : 0,
        is_flagged: checked.flagged ? 1 : 0,
        event_id: event.id,
        website_client_id: event.website_client_id,
        company_id: event.company_id ?? null,
    });
    if (checked.flagged && filter.notify) await notifyFlagged(event, row);
    // A flagged wish already sent its own notice.
    else if (!isOwner && settings.notify_new) await notifyNew(event, row);
    return presentOne(row, clientId, isOwner, event);
};

/**
 * Who may change [wish]'s content: its writer while not blocked, or the organizer — any wish
 * on their event (Jamal, 2026-11-09; before this the organizer could only edit their own posts).
 * A participant's wish the organizer changed keeps the participant's name and is marked
 * `edited_by_organizer_at` ("Edited by organizer"); the participant editing it again clears that.
 */
const assertCanEdit = async (wish, event, isOwner, clientId) => {
    const mine = Number(wish.author_client_id) === Number(clientId);
    if (!isOwner && !mine) throw ApiError.forbidden('Only the writer can edit this wish.');
    if (!isOwner && await isBlocked(event.id, clientId)) throw refuseBlocked();
};

/** The organizer changing a participant's wish marks it; the writer editing it clears the mark. */
const editMark = (wish, isOwner) => {
    if (!wish.author_client_id) return {};
    return { edited_by_organizer_at: isOwner ? new Date() : null };
};

/**
 * Edit text / audience; the organizer may also hide / show (`show_in_app`).
 * `post_type: 'text'` drops the media (a post turned back into text).
 * New media goes through replaceMedia.
 */
const update = async (clientId, wishId, body = {}) => {
    const { wish, event, isOwner } = await resolveWish(clientId, wishId);
    const has = (f) => Object.prototype.hasOwnProperty.call(body, f);
    // Hide / show and review alone are moderation, not an edit.
    const editsContent = ['message', 'audience', 'post_type'].some(has);
    if (editsContent || !isOwner) await assertCanEdit(wish, event, isOwner, clientId);

    const data = {};
    const toText = body.post_type === 'text' && wish.post_type !== 'text';
    let flaggedNow = false;
    if (has('message')) {
        data.message = str(body.message, MAX_MESSAGE) || '';
        {
            const filter = filterOf(event);
            const checked = applyFilter(data.message, filter);
            data.message = checked.text;
            if (!isOwner && (checked.flagged || checked.hidden)) {
                if (checked.flagged) { flaggedNow = filter.notify; data.is_flagged = 1; }
                if (checked.hidden) data.is_hidden = 1;
            }
        }
    }
    if ((toText || (wish.post_type === 'text' && has('message'))) && !(data.message ?? wish.message)) {
        throw ApiError.badRequest('Please fill all mandatory fields.');
    }
    if (has('audience')) data.audience = pick(body.audience, AUDIENCES, wish.audience);
    if (isOwner && has('show_in_app')) {
        data.is_hidden = body.show_in_app ? 0 : 1;
        // Showing a flagged post IS the review.
        if (body.show_in_app) data.is_flagged = 0;
    }
    if (isOwner && bool(body.reviewed, false)) data.is_flagged = 0;
    if (isOwner && has('allow_comments')) data.allow_comments = bool(body.allow_comments, true) ? 1 : 0;
    // Reviewed the reports (Reported tab): they are cleared.
    if (isOwner && bool(body.dismiss_reports, false)) await EventWishReport.destroy({ where: { wish_id: wish.id } });

    const before = wish.toJSON();
    if (toText) Object.assign(data, NO_MEDIA, { post_type: 'text' });
    if (editsContent) Object.assign(data, editMark(wish, isOwner));
    await wish.update(data);
    if (toText) await dropMediaOf(before, event.company_id);
    if (flaggedNow) await notifyFlagged(event, wish);
    // Hide Wish → "Also hide their other wishes on this event".
    if (isOwner && data.is_hidden === 1 && wish.author_client_id && bool(body.all_from_writer, false)) {
        await EventWish.update(
            { is_hidden: 1 },
            { where: { event_id: event.id, author_client_id: wish.author_client_id, is_hidden: 0 } },
        );
    }
    return presentOne(wish, clientId, isOwner, event);
};

/** Put a new image / video on an existing post (multipart `file`). */
const replaceMedia = async (clientId, wishId, file, body = {}) => {
    const { wish, event, isOwner } = await resolveWish(clientId, wishId);
    await assertCanEdit(wish, event, isOwner, clientId);
    if (!isOwner) assertKindAllowed(settingsOf(event), file, 'image');

    const before = wish.toJSON();
    const media = await storeMedia(event, file, body, before);
    await wish.update({ ...media, ...editMark(wish, isOwner) });
    await dropMediaOf(before, event.company_id);
    return presentOne(wish, clientId, isOwner, event);
};

const remove = async (clientId, wishId) => {
    const { wish, event, isOwner } = await resolveWish(clientId, wishId);
    const mine = Number(wish.author_client_id) === Number(clientId);
    if (!isOwner && !mine) throw ApiError.forbidden('Only the organizer or the writer can delete this wish.');
    const before = wish.toJSON();
    const commentPhotos = await commentPhotosOf({ wish_id: wish.id });
    await wish.destroy();
    await dropMediaOf(before, event.company_id);
    await Promise.all(commentPhotos.map((u) => dropFile(u, event.company_id)));
    return { removed: true };
};

/** Like / unlike — anyone who can see the post, except a blocked writer. */
const setLiked = async (clientId, wishId, liked) => {
    const { wish, event, isOwner } = await resolveWish(clientId, wishId);
    const mine = Number(wish.author_client_id) === Number(clientId);
    if (!isOwner && !mine && Number(wish.is_hidden) === 1) throw ApiError.notFound('That wish was not found.');
    if (!isOwner && await isBlocked(event.id, clientId)) throw refuseBlocked();

    const where = { wish_id: wish.id, client_id: clientId };
    if (liked) await EventWishLike.findOrCreate({ where, defaults: where });
    else await EventWishLike.destroy({ where });
    return presentOne(wish, clientId, isOwner, event);
};

/**
 * Block / unblock the participant who wrote [wishId] — organizer only.
 * A block always hides the Wed Wishes menu from them; their wishes stay as they
 * are. `remove_wishes` (old app builds only) deletes them, files included.
 * Returns the wish, or null when it was removed with the others.
 */
const setBlocked = async (clientId, wishId, blocked, options = {}) => {
    const { wish, event, isOwner } = await resolveWish(clientId, wishId);
    if (!isOwner) throw ApiError.forbidden('Only the organizer can block a participant.');
    if (!wish.author_client_id) throw ApiError.badRequest('This is your own post — there is no participant to block.');

    const where = { event_id: event.id, author_client_id: wish.author_client_id };
    if (!blocked) {
        await EventWishBlock.destroy({ where });
        return { wish: await presentOne(wish, clientId, true, event), removed: 0 };
    }

    const hideMenu = 1;
    // Why (2026-11-09): one of REASONS, plus the organizer's internal note.
    const reason = options.reason === undefined ? undefined : pick(options.reason, REASONS, 'other');
    const note = options.note === undefined ? undefined : str(options.note, 500);
    const extra = { ...(reason !== undefined ? { reason } : {}), ...(note !== undefined ? { note } : {}) };
    const [row, created] = await EventWishBlock.findOrCreate({ where, defaults: { ...where, hide_menu: hideMenu, ...extra } });
    if (!created) await row.update({ hide_menu: hideMenu, ...extra });

    let removed = 0;
    if (bool(options.remove_wishes, false)) {
        const theirs = await EventWish.findAll({ where, raw: true });
        for (const w of theirs) {
            // eslint-disable-next-line no-await-in-loop
            await dropMediaOf(w, event.company_id);
        }
        removed = await EventWish.destroy({ where });
        return { wish: null, removed };
    }
    return { wish: await presentOne(wish, clientId, true, event), removed };
};

/**
 * Whether the Wed Wishes menu is hidden from [clientId] on these events — a
 * block with `hide_menu`. Returns the set of event ids (clientEvent drops the
 * `wishes` menu for them).
 */
const menuHiddenFor = async (clientId, eventIds) => {
    const ids = [...new Set((eventIds || []).map(Number).filter(Boolean))];
    if (!clientId || !ids.length) return new Set();
    const rows = await EventWishBlock.findAll({
        where: { author_client_id: clientId, event_id: ids, hide_menu: 1 },
        attributes: ['event_id'],
        raw: true,
    });
    return new Set(rows.map((r) => Number(r.event_id)));
};

/** Removes every wish file of a deleted event (with clientGallery.purgeEvent). */
const purgeEvent = async (eventId) => {
    for (const url of await commentPhotosOf({ event_id: eventId })) {
        // eslint-disable-next-line no-await-in-loop
        await dropFile(url, null);
    }
    const rows = await EventWish.findAll({ where: { event_id: eventId }, raw: true });
    for (const w of rows) {
        // eslint-disable-next-line no-await-in-loop
        await dropMediaOf(w, w.company_id);
    }
    await EventWish.destroy({ where: { event_id: eventId } });
};

// ── Comments (2026-11-09) ────────────────────────────────────────────────────

const MAX_COMMENT = 500;

const presentComment = (c, isOwner, viewerId, settings = SETTINGS_DEFAULTS) => {
    const r = c.toJSON ? c.toJSON() : c;
    const author = Number(r.author_client_id) || null;
    const mine = !!author && author === Number(viewerId);
    return {
        id: r.id,
        wish_id: r.wish_id,
        // Show Name off (2026-11-10): other participants see "Guest" for a participant's comment.
        guest_name: isOwner || mine || !author || settings.name ? r.guest_name : HIDDEN_NAME,
        message: r.message,
        /** An attached image (the organizer's photo reply, 2026-11-09). */
        photo: r.photo || null,
        author_client_id: isOwner ? (Number(r.author_client_id) || null) : null,
        is_hidden: Number(r.is_hidden) === 1,
        status: Number(r.is_hidden) === 1 ? 'hidden' : 'visible',
        /** Organizer only: the blocked-words filter caught it, not reviewed yet. */
        is_flagged: isOwner ? Number(r.is_flagged) === 1 : false,
        added_by_organizer: !author,
        is_mine: mine,
        // Same rule as wishes (2026-11-10): the organizer may reword any comment; others only their own.
        can_edit: isOwner || mine,
        can_delete: isOwner || mine,
        created_at: r.created_at,
    };
};

/** A wish the caller may see: the organizer always; others when it is visible or theirs. */
const visibleWish = async (clientId, wishId) => {
    const access = await resolveWish(clientId, wishId);
    const mine = Number(access.wish.author_client_id) === Number(clientId);
    if (!access.isOwner && !mine && Number(access.wish.is_hidden) === 1) throw ApiError.notFound('That wish was not found.');
    return access;
};

const listComments = async (clientId, wishId) => {
    const { wish, event, isOwner } = await visibleWish(clientId, wishId);
    const where = { wish_id: wish.id };
    if (!isOwner) where[Op.or] = [{ is_hidden: 0 }, { author_client_id: clientId }];
    const rows = await EventWishComment.findAll({ where, order: [['created_at', 'ASC'], ['id', 'ASC']] });
    const settings = settingsOf(event);
    return { wish_id: wish.id, comments: rows.map((c) => presentComment(c, isOwner, clientId, settings)) };
};

const addComment = async (clientId, wishId, body = {}, file = null) => {
    const { wish, event, isOwner, participant } = await visibleWish(clientId, wishId);
    // A photo on a comment is the organizer's reply from the conversation (2026-11-09).
    if (file && !isOwner) throw ApiError.forbidden('Only the organizer can add a photo to a comment.');
    if (file && !IMAGE_MIMES.includes(file.mimetype)) throw ApiError.badRequest('Please choose a JPG, PNG or WEBP image.');
    const settings = settingsOf(event);
    if (!isOwner) {
        if (await isBlocked(event.id, clientId)) throw refuseBlocked();
        if (!settings.allow_comments) throw ApiError.forbidden('The organizer has turned off comments for this event.');
        if (Number(wish.allow_comments) === 0) throw ApiError.forbidden('The organizer has closed comments on this wish.');
    }
    const message = str(body.message, MAX_COMMENT) || '';
    if (!message && !file) throw ApiError.badRequest('Please write a comment.');
    const filter = filterOf(event);
    const found = applyFilter(message, filter);
    const checked = isOwner ? { text: found.text, flagged: false, hidden: false } : found;
    let name;
    if (isOwner) name = await organizerName(event, clientId);
    else {
        name = str(participant?.name, MAX_NAME);
        if (!name) {
            const me = await WebsiteClient.findByPk(clientId, { attributes: ['name'] });
            name = str(me?.name, MAX_NAME) || 'Participant';
        }
    }
    // Same rules as a wish photo: per-file cap, the event's Max Photos, the account's storage.
    const media = file ? await storeMedia(event, file, body) : null;
    const row = await EventWishComment.create({
        event_id: event.id,
        wish_id: wish.id,
        website_client_id: event.website_client_id,
        author_client_id: isOwner ? null : clientId,
        guest_name: name,
        message: checked.text || '',
        photo: media ? media.photo : null,
        size_bytes: media ? media.size_bytes : 0,
        is_hidden: checked.hidden ? 1 : 0,
        is_flagged: checked.flagged ? 1 : 0,
        company_id: event.company_id ?? null,
    });
    if (checked.flagged && filter.notify) await notifyFlagged(event, { id: wish.id, guest_name: name, message: checked.text });
    return presentComment(row, isOwner, clientId);
};

const resolveComment = async (clientId, commentId) => {
    const comment = await EventWishComment.findByPk(Number(commentId) || 0);
    if (!comment) throw ApiError.notFound('That comment was not found.');
    const access = await resolveWish(clientId, comment.wish_id);
    return { comment, ...access };
};

/** Edit the text (its writer, or the organizer for any comment), hide / show and review (organizer). */
const updateComment = async (clientId, commentId, body = {}) => {
    const { comment, event, isOwner } = await resolveComment(clientId, commentId);
    const has = (f) => Object.prototype.hasOwnProperty.call(body, f);
    const mine = Number(comment.author_client_id) === Number(clientId);
    const data = {};
    if (has('message')) {
        // The event owner may reword a participant's comment too (2026-11-10, same as wishes); the name stays.
        if (!isOwner && !mine) throw ApiError.forbidden('Only the writer can edit this comment.');
        if (!isOwner && await isBlocked(event.id, clientId)) throw refuseBlocked();
        const message = str(body.message, MAX_COMMENT);
        if (!message) throw ApiError.badRequest('Please write a comment.');
        const checked = applyFilter(message, filterOf(event));
        data.message = checked.text;
        if (!isOwner) {
            if (checked.flagged) data.is_flagged = 1;
            if (checked.hidden) data.is_hidden = 1;
        }
    }
    if (has('show_in_app')) {
        if (!isOwner) throw ApiError.forbidden('Only the organizer can hide or show a comment.');
        data.is_hidden = body.show_in_app ? 0 : 1;
        if (body.show_in_app) data.is_flagged = 0;
    }
    if (isOwner && bool(body.reviewed, false)) data.is_flagged = 0;
    await comment.update(data);
    return presentComment(comment, isOwner, clientId);
};

const removeComment = async (clientId, commentId) => {
    const { comment, isOwner } = await resolveComment(clientId, commentId);
    const mine = Number(comment.author_client_id) === Number(clientId);
    if (!isOwner && !mine) throw ApiError.forbidden('Only the organizer or the writer can delete this comment.');
    const photo = comment.photo;
    await comment.destroy();
    if (photo) await dropFile(photo, comment.company_id);
    return { removed: true };
};

// ── Reports (2026-11-09) ─────────────────────────────────────────────────────

/** A participant reports a post (once per person; again = updates the reason). */
const reportWish = async (clientId, wishId, body = {}) => {
    const { wish, event, isOwner } = await visibleWish(clientId, wishId);
    if (isOwner) throw ApiError.badRequest('You manage this event — hide or delete the wish instead.');
    if (Number(wish.author_client_id) === Number(clientId)) throw ApiError.badRequest('You cannot report your own wish.');
    const where = { wish_id: wish.id, reporter_client_id: clientId };
    const values = { reason: pick(body.reason, REASONS, 'other'), note: str(body.note, 300) };
    const [row, created] = await EventWishReport.findOrCreate({ where, defaults: { ...where, event_id: event.id, ...values } });
    if (!created) await row.update(values);
    if (created) {
        const ids = [Number(event.website_client_id)].filter(Boolean);
        await Promise.all(ids.map((id) => notificationService.notify(id, {
            type: 'wish_reported',
            title: 'A wish was reported',
            body: `${wish.guest_name}: ${Array.from(wish.message || '').slice(0, 100).join('')}`,
            eventId: event.id,
            companyId: event.company_id ?? null,
            meta: { wish_id: wish.id, reason: values.reason },
        }).catch(() => null)));
    }
    return { reported: true, reason: values.reason };
};

/** Organizer: who reported a post, and why. */
const listReports = async (clientId, wishId) => {
    const { wish, event, isOwner } = await resolveWish(clientId, wishId);
    if (!isOwner) throw ApiError.forbidden('Only the organizer can see reports.');
    const rows = await EventWishReport.findAll({ where: { wish_id: wish.id }, order: [['created_at', 'DESC']], raw: true });
    const ids = [...new Set(rows.map((r) => Number(r.reporter_client_id)))];
    const people = ids.length
        ? await EventParticipant.findAll({ where: { event_id: event.id, participant_client_id: ids }, attributes: ['participant_client_id', 'name'], raw: true })
        : [];
    const nameOf = new Map(people.map((p) => [Number(p.participant_client_id), p.name]));
    return {
        wish_id: wish.id,
        reports: rows.map((r) => ({
            id: r.id,
            reporter_name: nameOf.get(Number(r.reporter_client_id)) || 'Participant',
            reason: r.reason,
            note: r.note,
            created_at: r.created_at,
        })),
    };
};

// ── Settings (the settings icon on the Wishes list) ─────────────────────────

const getSettings = async (clientId, eventId) => {
    const { event } = await resolveEvent(clientId, eventId);
    return { event_id: event.id, settings: settingsOf(event) };
};

const updateSettings = async (clientId, eventId, body = {}) => {
    const { event, isOwner } = await resolveEvent(clientId, eventId);
    if (!isOwner) throw ApiError.forbidden('Only the organizer can change wish settings.');
    const current = settingsOf(event);
    const next = {};
    for (const k of Object.keys(SETTINGS_DEFAULTS)) next[k] = bool(body[k], current[k]);
    next.name = true;
    // The content filter is saved on its own screen — keep it.
    await event.update({ wish_settings: { ...storedOf(event), ...next } });
    return { event_id: event.id, settings: next };
};

// ── Content filter settings (Wish Settings → Content Filter) ────────────────

const getFilter = async (clientId, eventId) => {
    const { event, isOwner } = await resolveEvent(clientId, eventId);
    if (!isOwner) throw ApiError.forbidden('Only the organizer can see the content filter.');
    return { event_id: event.id, filter: filterOf(event) };
};

const updateFilter = async (clientId, eventId, body = {}) => {
    const { event, isOwner } = await resolveEvent(clientId, eventId);
    if (!isOwner) throw ApiError.forbidden('Only the organizer can change the content filter.');
    if (body.words !== undefined && !Array.isArray(body.words)) throw ApiError.badRequest('Invalid word list.');
    const current = filterOf(event);
    const merged = {
        enabled: bool(body.enabled, current.enabled),
        words: body.words === undefined ? current.words : body.words,
        auto_hide: bool(body.auto_hide, current.auto_hide),
        notify: bool(body.notify, current.notify),
    };
    // Normalised exactly as it is read back (trim, dedupe, caps, default ***).
    const filter = filterOf({ wish_settings: { filter: merged } });
    await event.update({ wish_settings: { ...storedOf(event), filter } });
    return { event_id: event.id, filter };
};

module.exports = {
    SETTINGS_DEFAULTS,
    applyFilter,
    filterOf,
    getFilter,
    updateFilter,
    menuHiddenFor,
    MAX_UPLOAD_BYTES,
    MEDIA_MIMES,
    settingsOf,
    getSettings,
    updateSettings,
    list,
    getOne,
    create,
    update,
    replaceMedia,
    remove,
    setLiked,
    setBlocked,
    purgeEvent,
    REASONS,
    listComments,
    addComment,
    updateComment,
    removeComment,
    reportWish,
    listReports,
    markThreadRead,
    setThreadHidden,
    // Presence, shared with the Contact Messages chat (2026-11-11).
    lastSeenOf,
    isOnlineAt,
};
