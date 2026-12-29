const { AppBanner } = require('../models');
const crud = require('./crud.service');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');
const { applySortOrder } = require('../utils/sortOrder');
const { APP_PAGES } = require('./appStudioCatalog');

/**
 * Ad Management (2026-12-28): the ads the mobile app shows in a carousel on the participant's
 * Home, in sort order. Two types:
 *   text   title, description, two buttons, position and an optional background picture, with the
 *          same settings and value names as the website builder's hero section;
 *   image  one finished picture (2:1). Its words are in the picture, so it keeps no text.
 * A button opens a page of the app (APP_PAGES), an https link or the enquiry form (Lead
 * Management). An image ad opens the enquiry form when it is tapped, or nothing; that is kept in
 * button_1_json too.
 */
const TYPES = ['text', 'image'];
const STYLES = ['Primary', 'Outline', 'Ghost'];
const LAYOUTS = ['left', 'center', 'right', 'space-between', 'stack'];
const ALIGNMENTS = ['left', 'center', 'right'];
/** How an ad comes in. The app reads a value it does not know as slide. */
const TRANSITIONS = ['slide', 'fade', 'zoom', 'none'];
/** What fits the banner on a phone. The columns are wider: ads written before 2026-12-29 may be longer. */
const TITLE_MAX = 50;
const DESCRIPTION_MAX = 150;
const DESCRIPTION_LINES = 3;
/** The app is one product: its ads are the platform company's, whatever company the guest is in. */
const APP_COMPANY_ID = 1;
/** What the app gets; nothing about who made it. */
const APP_FIELDS = [
    'id', 'type', 'image_url', 'title', 'description', 'title_color', 'description_color', 'overlay_enabled',
    'overlay_color', 'overlay_opacity', 'button_1_json', 'button_2_json', 'button_layout', 'content_alignment', 'transition',
];
const MAX_IN_APP = 20;

const text = (raw, max, label) => {
    const s = String(raw ?? '').trim();
    if (s.length > max) throw ApiError.badRequest(`${label} can have at most ${max} characters.`);
    return s || null;
};
/** A title or description. Words already stored stay as they are, also when they are over the limit. */
const adText = (raw, stored, max, label) => {
    const s = String(raw ?? '').replace(/\r\n?/g, '\n').trim();
    return s && s === String(stored ?? '').replace(/\r\n?/g, '\n').trim() ? stored : text(s, max, label);
};
const oneOf = (raw, list, fallback, label) => {
    if (raw === undefined || raw === null || raw === '') return fallback;
    if (!list.includes(raw)) throw ApiError.badRequest(`${label} must be one of: ${list.join(', ')}.`);
    return raw;
};
const colour = (raw, fallback, label) => {
    if (raw === undefined || raw === null || raw === '') return fallback;
    if (!/^#[0-9a-f]{6}$/i.test(raw)) throw ApiError.badRequest(`${label} must be a colour like #FFFFFF.`);
    return String(raw).toUpperCase();
};
const isOn = (raw) => raw === true || raw === 1 || raw === '1' || raw === 'true';

/** An uploaded picture's address: a web address, or a local upload. */
const picture = (raw) => {
    const s = String(raw ?? '').trim();
    if (!s) return null;
    if (s.length > 1000 || !/^(https?:\/\/|\/uploads\/)[^\s"'<>]+$/i.test(s)) throw ApiError.badRequest('Please upload the picture again.');
    return s;
};

const button = (raw, label, defaultStyle) => {
    const b = raw && typeof raw === 'object' ? raw : {};
    if (!isOn(b.enabled)) return { enabled: false, label: '', style: defaultStyle, link_type: 'page', link: 'home' };
    const words = text(b.label, 30, `${label} text`);
    if (!words) throw ApiError.badRequest(`Please enter the ${label} text, or switch the button off.`);
    const link_type = oneOf(b.link_type, ['page', 'url', 'enquiry'], 'page', `${label} link type`);
    const link = link_type === 'enquiry' ? '' : String(b.link ?? '').trim();
    if (link_type === 'page') {
        if (!Object.hasOwn(APP_PAGES, link)) throw ApiError.badRequest(`Please choose the app page ${label} opens.`);
    } else if (link_type === 'url') {
        let url = null;
        try { url = new URL(link); } catch { /* refused below */ }
        if (!url || url.protocol !== 'https:' || link.length > 500) throw ApiError.badRequest(`${label} needs a full link that starts with https://`);
    }
    return { enabled: true, label: words, style: oneOf(b.style, STYLES, defaultStyle, `${label} style`), link_type, link };
};

/** What a tap on an image ad does: null = nothing. A button left over from a text ad is dropped. */
const imageTap = (raw) => (raw && isOn(raw.enabled) && raw.link_type === 'enquiry'
    ? { enabled: true, label: '', style: 'Primary', link_type: 'enquiry', link: '' } : null);

/** The whole ad, checked, from what is stored plus what was sent. */
const clean = (v, stored = {}) => {
    const type = oneOf(v.type, TYPES, null, 'Ad type');
    if (!type) throw ApiError.badRequest('Please choose the ad type.');
    const image_url = picture(v.image_url);
    const transition = oneOf(v.transition, TRANSITIONS, 'slide', 'Transition');
    if (type === 'image') {
        if (!image_url) throw ApiError.badRequest('Please upload the ad image.');
        return { type, image_url, transition, title: null, description: null, button_1_json: imageTap(v.button_1_json), button_2_json: null };
    }
    const title = adText(v.title, stored.title, TITLE_MAX, 'Title');
    if (!title) throw ApiError.badRequest('Please enter the title.');
    const description = adText(v.description, stored.description, DESCRIPTION_MAX, 'Description');
    if (description && description !== stored.description && description.split('\n').length > DESCRIPTION_LINES) {
        throw ApiError.badRequest(`Description can have at most ${DESCRIPTION_LINES} lines.`);
    }
    const opacity = v.overlay_opacity === undefined || v.overlay_opacity === null || v.overlay_opacity === '' ? 60 : Number(v.overlay_opacity);
    if (!Number.isInteger(opacity) || opacity < 0 || opacity > 100) throw ApiError.badRequest('Overlay opacity must be 0 to 100.');
    return {
        type,
        image_url,
        transition,
        title,
        description,
        title_color: colour(v.title_color, '#FFFFFF', 'Title colour'),
        description_color: colour(v.description_color, '#FFFFFF', 'Description colour'),
        overlay_enabled: v.overlay_enabled === undefined ? 1 : Number(isOn(v.overlay_enabled)),
        overlay_color: colour(v.overlay_color, '#000000', 'Overlay colour'),
        overlay_opacity: opacity,
        button_1_json: button(v.button_1_json, 'Button 1', 'Primary'),
        button_2_json: button(v.button_2_json, 'Button 2', 'Outline'),
        button_layout: oneOf(v.button_layout, LAYOUTS, 'left', 'Button layout'),
        content_alignment: oneOf(v.content_alignment, ALIGNMENTS, 'left', 'Content alignment'),
    };
};

module.exports = Object.assign(crud.build({
    Model: AppBanner,
    modelName: 'AppBanner',
    moduleSlug: 'app_banners',
    writable: [
        'type', 'image_url', 'title', 'description', 'title_color', 'description_color', 'overlay_enabled', 'overlay_color',
        'overlay_opacity', 'button_1_json', 'button_2_json', 'button_layout', 'content_alignment', 'transition', 'sort_order', 'is_active',
    ],
    searchFields: ['title', 'description'],
    sortableFields: ['sort_order', 'created_at'],
    defaultSort: { sort_by: 'sort_order', sort_order: 'ASC' },
    notFound: 'Ad not found',
    beforeSave: async (payload, { row, companyId, isCreate }) => {
        const stored = row ? row.toJSON() : {};
        Object.assign(payload, clean({ ...stored, ...payload }, stored));
        // 2 = waiting for approval, set by the approval middleware.
        if (payload.is_active !== undefined) payload.is_active = Number(payload.is_active) === 2 ? 2 : Number(isOn(payload.is_active));
        // A developer works without a company; the app shows the platform's ads.
        if (isCreate && !companyId) payload.company_id = APP_COMPANY_ID;
        if (payload.sort_order === undefined || payload.sort_order === null || payload.sort_order === '') {
            delete payload.sort_order;
            if (isCreate) payload.sort_order = (Number(await AppBanner.max('sort_order', { where: { company_id: companyId || APP_COMPANY_ID } })) || 0) + 1;
        } else {
            const n = Number(payload.sort_order);
            if (!Number.isInteger(n) || n < 0 || n > 9999) throw ApiError.badRequest('Sort order must be a whole number from 0 to 9999.');
            payload.sort_order = n;
        }
    },
    extend: () => ({
        reorder: async (items, userId = null, companyId = undefined) => {
            const result = await applySortOrder(AppBanner, items, { userId, companyId });
            await logger.logActivity(userId, 'update', 'AppBanner', `Reordered ${result.updated} ads`, { companyId });
            return result;
        },

        /** The active ads in order, for the app's Home. */
        forApp: (companyId = APP_COMPANY_ID) => AppBanner.findAll({
            where: { company_id: companyId, is_active: 1 },
            attributes: APP_FIELDS,
            order: [['sort_order', 'ASC'], ['id', 'ASC']],
            limit: MAX_IN_APP,
        }),
    }),
}), { APP_COMPANY_ID });
