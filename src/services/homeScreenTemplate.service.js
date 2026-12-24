const { Sequelize, User, HomeScreenTemplate, AppStudioTheme, EventCategory, HomeScreenCategory, Event, WebsiteClient, sequelize } = require('../models');
const baseService = require('./base.service');
const appStudioThemes = require('./appStudioTheme.service');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');

const MODEL_NAME = 'HomeScreenTemplate';
const MODULE_SLUG = 'home_screen_templates';

/**
 * Home Screen Templates — the mobile app's event home screen design per event
 * category (admin → Template → Home Screen Templates, 2026-10-30).
 *
 * The row is: a name + description, the event category it is for, a Template
 * Style (a home_screen_categories row: Classic, Royal...), the uploaded 9:16 image,
 * and a 2–5 colour palette in a fixed role order.
 */

/** The colour roles, in order. `color_count` takes the first N. */
const COLOR_ROLES = [
    { key: 'primary', label: 'Primary' },
    { key: 'secondary', label: 'Secondary' },
    { key: 'accent', label: 'Accent' },
    { key: 'background', label: 'Background' },
    { key: 'text', label: 'Text' },
];
const MIN_COLORS = 2;
const MAX_COLORS = 5;

const { Op } = Sequelize;

/** Theme ID: "THM-" + at least 3 digits. The app codes each theme by it. */
const THEME_CODE = /^THM-\d{3,6}$/;

/**
 * Theme types (2026-12-12). A multi theme has a design for EVERY one of 7 days
 * (Jamal: "all multi day should be 7 days mandatory"); an event of N days picks
 * which N of the 7 it uses (events.home_day_order).
 */
const SCREEN_TYPES = ['single', 'multi'];
const MAX_DAYS = 7;
/** The longest an event can run, start to end inclusive (all events, 2026-12-12). */
const MAX_EVENT_DAYS = 7;

const WRITABLE_FIELDS = [
    'theme_code', 'is_default', 'show_to_organizer', 'screen_type', 'day_images',
    'name', 'description', 'event_category_id', 'home_screen_category_id',
    'image_url', 'image_name', 'image_size', 'color_count', 'colors',
    'notes', 'is_active', 'sort_order',
];

const INCLUDE = [
    { model: EventCategory, as: 'eventCategory', attributes: ['id', 'name', 'icon'], required: false },
    { model: HomeScreenCategory, as: 'style', attributes: ['id', 'name', 'slug'], required: false },
];
const AUDIT_INCLUDE = [
    { model: User, as: 'creator', attributes: ['id', 'full_name'], required: false },
    { model: User, as: 'updater', attributes: ['id', 'full_name'], required: false },
];

const toBit = (value, fallback = 1) => {
    if (value === undefined || value === null || value === '') return fallback;
    if (typeof value === 'boolean') return value ? 1 : 0;
    const s = String(value).toLowerCase();
    if (s === '2') return 2; // pending approval, set by the approval middleware
    return s === 'true' || s === '1' || s === 'yes' ? 1 : 0;
};

const toId = (raw) => {
    if (raw === undefined) return undefined;
    const n = parseInt(raw, 10);
    return Number.isNaN(n) || n <= 0 ? null : n;
};

/** `#abc` / `abc` → `#AABBCC`; anything else → null. */
const normaliseHex = (raw) => {
    const body = String(raw || '').trim().replace(/^#/, '');
    if (!/^[0-9a-fA-F]+$/.test(body)) return null;
    if (body.length === 3) return `#${body.split('').map((c) => c + c).join('').toUpperCase()}`;
    if (body.length === 6) return `#${body.toUpperCase()}`;
    return null;
};

/**
 * The palette, validated: `count` entries in COLOR_ROLES order, each a real
 * 6-digit hex. Accepts a list of {key, hex} or of plain hex strings; a role is
 * matched by `key` first, then by position.
 */
const toColors = (raw, count) => {
    const list = Array.isArray(raw) ? raw : [];
    const byKey = new Map();
    list.forEach((item) => {
        if (item && typeof item === 'object' && item.key) byKey.set(String(item.key), item.hex);
    });
    return COLOR_ROLES.slice(0, count).map((role, i) => {
        const source = byKey.has(role.key)
            ? byKey.get(role.key)
            : (typeof list[i] === 'string' ? list[i] : list[i]?.hex);
        const hex = normaliseHex(source);
        if (!hex) throw ApiError.badRequest(`Please enter a valid ${role.label} colour (e.g. #F76AA5).`);
        return { key: role.key, label: role.label, hex };
    });
};

/**
 * Multi Day screenshots: a list of { day, image_url, image_name?, image_size? }.
 * Empty slots are dropped; the days that remain must be 1, 2, 3... with no gap,
 * at most MAX_DAYS. Shape only — the count rule (all MAX_DAYS for a multi
 * theme) is in assertComplete.
 */
const toDayImages = (raw) => {
    if (raw === null || raw === '') return null;
    let list = raw;
    if (typeof list === 'string') {
        try { list = JSON.parse(list); } catch { throw ApiError.badRequest('Invalid day preview images.'); }
    }
    if (!Array.isArray(list)) throw ApiError.badRequest('Invalid day preview images.');
    const days = list
        .filter((d) => d && typeof d === 'object' && String(d.image_url || '').trim())
        .map((d) => {
            const day = parseInt(d.day, 10);
            if (!Number.isInteger(day) || day < 1 || day > MAX_DAYS) {
                throw ApiError.badRequest(`Day preview images go from Day 1 to Day ${MAX_DAYS}.`);
            }
            const size = parseInt(d.image_size, 10);
            return {
                day,
                image_url: String(d.image_url).trim().slice(0, 500),
                image_name: d.image_name ? String(d.image_name).trim().slice(0, 255) : null,
                image_size: Number.isNaN(size) || size < 0 ? null : size,
            };
        })
        .sort((a, b) => a.day - b.day);
    days.forEach((d, i) => {
        if (d.day !== i + 1) throw ApiError.badRequest(`Please upload the Day ${i + 1} preview image (days must follow on with no gap).`);
    });
    return days.length ? days : null;
};

/** The day screenshots stored on a row, as a list (JSON may come back as a string). */
const dayList = (raw) => {
    let v = raw;
    if (typeof v === 'string') {
        try { v = JSON.parse(v); } catch { v = null; }
    }
    return Array.isArray(v) ? v : [];
};

/**
 * Normalise the type pair on the row being saved: a single theme keeps no day list;
 * a multi theme's main screenshot (image_url, used by every list / card) is Day 1's.
 */
const applyType = (p, current = {}) => {
    const type = p.screen_type ?? current.screen_type ?? 'single';
    if (type === 'single') {
        if (p.screen_type !== undefined || p.day_images !== undefined) p.day_images = null;
        return;
    }
    const days = p.day_images !== undefined ? (p.day_images || []) : dayList(current.day_images);
    if (days[0]) {
        p.image_url = days[0].image_url;
        p.image_name = days[0].image_name;
        p.image_size = days[0].image_size;
    }
};

const pickWritable = (data = {}) => {
    const p = WRITABLE_FIELDS.reduce((acc, key) => {
        if (data[key] !== undefined) acc[key] = data[key];
        return acc;
    }, {});
    if (p.name !== undefined) p.name = String(p.name ?? '').trim().slice(0, 150);
    for (const [key, max] of [['description', 300], ['notes', 200], ['image_url', 500], ['image_name', 255]]) {
        if (p[key] !== undefined) p[key] = String(p[key] ?? '').trim().slice(0, max) || null;
    }
    if (p.event_category_id !== undefined) p.event_category_id = toId(p.event_category_id);
    if (p.home_screen_category_id !== undefined) p.home_screen_category_id = toId(p.home_screen_category_id);
    if (p.image_size !== undefined) {
        const n = parseInt(p.image_size, 10);
        p.image_size = Number.isNaN(n) || n < 0 ? null : n;
    }
    if (p.color_count !== undefined) {
        const n = parseInt(p.color_count, 10);
        if (Number.isNaN(n) || n < MIN_COLORS || n > MAX_COLORS) {
            throw ApiError.badRequest(`Colour count must be between ${MIN_COLORS} and ${MAX_COLORS}.`);
        }
        p.color_count = n;
    }
    if (p.screen_type !== undefined) {
        const t = String(p.screen_type ?? '').trim().toLowerCase();
        if (!SCREEN_TYPES.includes(t)) throw ApiError.badRequest('Theme type must be Single Day or Multi Day.');
        p.screen_type = t;
    }
    if (p.day_images !== undefined) p.day_images = toDayImages(p.day_images);
    if (p.theme_code !== undefined) p.theme_code = String(p.theme_code ?? '').trim().toUpperCase() || null;
    if (p.is_default !== undefined) p.is_default = toBit(p.is_default, 0) === 1 ? 1 : 0;
    if (p.show_to_organizer !== undefined) p.show_to_organizer = toBit(p.show_to_organizer, 1) === 1 ? 1 : 0;
    if (p.is_active !== undefined) p.is_active = toBit(p.is_active, 1);
    if (p.sort_order !== undefined) {
        const n = parseInt(p.sort_order, 10);
        p.sort_order = Number.isNaN(n) ? 0 : Math.max(0, n);
    }
    return p;
};

const assertRefs = async (p) => {
    if (p.event_category_id) {
        const c = await EventCategory.findByPk(p.event_category_id, { attributes: ['id'] });
        if (!c) throw ApiError.badRequest('Selected event category does not exist.');
    }
    if (p.home_screen_category_id) {
        const c = await HomeScreenCategory.findByPk(p.home_screen_category_id, { attributes: ['id'] });
        if (!c) throw ApiError.badRequest('Selected template style does not exist.');
    }
};

/** Its only look is its App Studio design (made with the short Create Theme form). */
const isStudioOnly = (row) => Number(row?.app_studio_only) === 1;

/** Which of these App Studio designs are published (a Set of ids), in one query. */
const publishedDesigns = async (ids) => {
    const wanted = [...new Set(ids.filter(Boolean).map(Number))];
    if (!wanted.length) return new Set();
    const rows = await AppStudioTheme.findAll({ where: { id: { [Op.in]: wanted }, version: { [Op.gt]: 0 } }, attributes: ['id'], raw: true });
    return new Set(rows.map((r) => Number(r.id)));
};

/**
 * An App Studio theme is offered to clients, or made a default, only once its design is
 * PUBLISHED (2026-12-23): the app draws the published design, and without one guests would
 * get the app's Classic look. A Multi Day one (2026-12-24) also needs the picture of each day,
 * which publishing makes: clients pick their days by them. [row] = as it would be saved.
 */
const assertStudioDesignReady = async (row) => {
    if (!isStudioOnly(row)) return;
    const shown = Number(row.show_to_organizer) === 1;
    if ((shown || Number(row.is_default) === 1) && !(await publishedDesigns([row.app_studio_theme_id])).size) {
        throw ApiError.badRequest(`The design of this theme is not published yet. Publish it in App Studio first, then ${shown ? 'show it to organizers' : 'set it as default'}.`);
    }
    if ((shown || Number(row.is_default) === 1) && row.screen_type === 'multi' && dayList(row.day_images).length < MAX_DAYS) {
        throw ApiError.badRequest('The day pictures of this theme are not complete. Press Update in App Studio to make them, then try again.');
    }
};

/** The required-field check shared by create and update (on the merged row) — the Create Theme form's starred fields. */
const assertComplete = (row, { allCategories = false } = {}) => {
    const missing = [];
    if (!row.theme_code) missing.push('Theme ID');
    if (!row.name) missing.push('Theme Name');
    if (!row.event_category_id && !allCategories) missing.push('Event Category');
    // An App Studio theme gets its pictures when its design is published.
    if ((row.screen_type || 'single') === 'multi' && !isStudioOnly(row)) {
        const have = new Set(dayList(row.day_images).map((d) => Number(d.day)));
        const absent = [];
        for (let d = 1; d <= MAX_DAYS; d++) if (!have.has(d)) absent.push(d);
        if (absent.length) missing.push(`Day ${absent.join(', ')} Preview Image${absent.length > 1 ? 's' : ''} (a Multi Day theme needs all ${MAX_DAYS} days)`);
    } else if (!row.image_url && !isStudioOnly(row)) missing.push('Theme Screenshot');
    if (missing.length) throw ApiError.badRequest(`Please fill all mandatory fields: ${missing.join(', ')}.`);
};

/** Theme ID shape + unique (deleted themes keep theirs, so an old id is never reused). */
const assertThemeCode = async (code, exceptId = null) => {
    if (!THEME_CODE.test(code || '')) throw ApiError.badRequest('Theme ID must look like THM-001.');
    const where = { theme_code: code };
    if (exceptId) where.id = { [Op.ne]: exceptId };
    const taken = await HomeScreenTemplate.findOne({ where, attributes: ['id'], paranoid: false });
    if (taken) throw ApiError.badRequest(`Theme ID ${code} is already used by another theme.`);
};

/**
 * A category's DEFAULT theme is what new events get — it must stay active
 * (Jamal, 2026-12-11). To retire it, make another theme the default first.
 * [row] is the theme as it would be saved.
 */
const assertDefaultStaysActive = (row) => {
    if (Number(row.is_default) === 1 && Number(row.is_active) === 0) {
        throw ApiError.badRequest(
            'The default theme cannot be deactivated. Set another theme as default for this category first.',
        );
    }
};

/**
 * One default per event category: switching one on switches the others off. A theme for ALL
 * categories (no category, 2026-12-23) becomes the default of every category; a category can
 * get its own default again later, which then wins there.
 */
const clearOtherDefaults = async (row) => {
    if (!row || Number(row.is_default) !== 1) return;
    await HomeScreenTemplate.update({ is_default: 0 }, {
        where: {
            id: { [Op.ne]: row.id },
            is_default: 1,
            ...(row.event_category_id ? { event_category_id: row.event_category_id } : {}),
            ...(!row.event_category_id && row.company_id ? { company_id: row.company_id } : {}),
        },
    });
};

/** Themes that suit an event category: its own, and the ones for all categories. */
const forCategory = (categoryId) => ({ [Op.or]: [categoryId, null] });

/**
 * The theme a new event of this category gets when none is picked: the category's own default,
 * else the default for all categories; one that does not suit the event's days is skipped.
 */
const defaultThemeId = async (categoryId, start, end) => {
    const rows = await HomeScreenTemplate.findAll({
        where: { event_category_id: forCategory(categoryId), is_default: 1, is_active: 1 },
        attributes: ['id', 'event_category_id', 'screen_type', 'day_images'],
        raw: true,
    });
    return rows
        .sort((a, b) => Number(!a.event_category_id) - Number(!b.event_category_id))
        .find((t) => !themeFitError(t, start, end))?.id ?? null;
};

/** { [templateId]: number of live events using it } in one grouped query. */
const assignedCounts = async (ids) => {
    if (!ids.length) return {};
    const rows = await Event.findAll({
        where: { home_screen_template_id: { [Op.in]: ids } },
        attributes: ['home_screen_template_id', [sequelize.fn('COUNT', sequelize.col('id')), 'n']],
        group: ['home_screen_template_id'],
        raw: true,
    });
    return Object.fromEntries(rows.map((r) => [Number(r.home_screen_template_id), Number(r.n) || 0]));
};

const shape = (row) => {
    const plain = row && row.toJSON ? row.toJSON() : { ...row };
    let colors = plain.colors;
    if (typeof colors === 'string') {
        try { colors = JSON.parse(colors); } catch { colors = []; }
    }
    plain.colors = Array.isArray(colors) ? colors : [];
    plain.screen_type = plain.screen_type || 'single';
    plain.day_images = plain.screen_type === 'multi' ? dayList(plain.day_images) : [];
    plain.day_count = plain.screen_type === 'multi' ? plain.day_images.length : 1;
    return plain;
};

const getAll = async (query = {}, companyId = undefined) => {
    const where = {};
    const eventCategoryId = toId(query.event_category_id);
    if (eventCategoryId) where.event_category_id = forCategory(eventCategoryId);
    const styleId = toId(query.home_screen_category_id);
    if (styleId) where.home_screen_category_id = styleId;
    if (query.status === 'active') where.is_active = 1;
    else if (query.status === 'inactive') where.is_active = 0;
    if (SCREEN_TYPES.includes(query.screen_type)) where.screen_type = query.screen_type;

    const { status, screen_type: _type, ...rest } = { sort_by: 'created_at', sort_order: 'DESC', ...query };
    const result = await baseService.getAll(HomeScreenTemplate, MODEL_NAME, rest, {
        searchFields: ['name', 'description', 'theme_code'],
        sortableFields: ['sort_order', 'name', 'theme_code', 'created_at', 'updated_at'],
        companyId,
        moduleSlug: MODULE_SLUG,
        include: INCLUDE,
        where,
    });
    const data = result.data.map(shape);
    const [counts, published] = await Promise.all([
        assignedCounts(data.map((r) => r.id)),
        publishedDesigns(data.map((r) => r.app_studio_theme_id)),
    ]);
    data.forEach((r) => {
        r.assigned_events = counts[r.id] || 0;
        r.design_published = published.has(Number(r.app_studio_theme_id));
    });
    return { ...result, data };
};

/** The list's count cards: Total / Active / Inactive / Default / Assigned to Events. */
/**
 * The next free Theme ID ("THM-007"). Counts DELETED themes too: a Theme ID is
 * never reused (the uniqueness check is paranoid:false), so the create form
 * must not suggest a deleted theme's code (found on live 2026-12-12: THM-006).
 */
const nextThemeCode = async (transaction = undefined) => {
    const rows = await HomeScreenTemplate.findAll({ attributes: ['theme_code'], paranoid: false, raw: true, transaction });
    let max = 0;
    for (const r of rows) {
        const m = /^THM-(\d+)$/.exec(r.theme_code || '');
        if (m) max = Math.max(max, Number(m[1]));
    }
    return `THM-${String(max + 1).padStart(3, '0')}`;
};

const getStats = async (companyId = undefined) => {
    const where = {};
    if (companyId !== undefined && companyId !== null) where.company_id = companyId;
    const [rows, ids] = await Promise.all([
        HomeScreenTemplate.findAll({
            where,
            attributes: ['is_active', 'is_default', [sequelize.fn('COUNT', sequelize.col('id')), 'count']],
            group: ['is_active', 'is_default'],
            raw: true,
        }),
        HomeScreenTemplate.findAll({ where, attributes: ['id'], raw: true }),
    ]);
    const stats = { total: 0, active: 0, inactive: 0, default: 0, assigned_events: 0 };
    for (const r of rows) {
        const n = Number(r.count) || 0;
        stats.total += n;
        if (Number(r.is_active) === 1) stats.active += n;
        else if (Number(r.is_active) === 0) stats.inactive += n;
        if (Number(r.is_default) === 1) stats.default += n;
    }
    if (ids.length) {
        stats.assigned_events = await Event.count({
            where: { home_screen_template_id: { [Op.in]: ids.map((r) => r.id) } },
        });
    }
    return stats;
};

const getById = async (id, companyId = undefined) => {
    const row = await baseService.getById(HomeScreenTemplate, MODEL_NAME, id, {
        companyId,
        include: [...INCLUDE, ...AUDIT_INCLUDE],
    });
    const plain = shape(row);
    const [assigned, organizers, published] = await Promise.all([
        Event.count({ where: { home_screen_template_id: plain.id } }),
        Event.count({ where: { home_screen_template_id: plain.id }, distinct: true, col: 'website_client_id' }),
        publishedDesigns([plain.app_studio_theme_id]),
    ]);
    plain.assigned_events = assigned;
    plain.organizers = organizers;
    plain.design_published = published.size > 0;
    return plain;
};

/** A theme's design row, made from a checked JSON. The theme's name and category win over the JSON's. */
const saveFirstDesign = async (design, { name, category, companyId, userId }, transaction) => {
    const row = await AppStudioTheme.create(
        { name: name.slice(0, 120), event_category_id: category?.id ?? null, company_id: companyId, created_by: userId }, { transaction },
    );
    await row.update({
        draft_schema: { ...design, themeId: row.id, themeName: row.name, themeVersion: 0, category: category?.name ?? null },
    }, { transaction });
    return row;
};

/**
 * The short Create Theme form (2026-12-23): a name, an event category and the theme JSON make
 * a theme with that design, all of it or nothing: Single Day, or Multi Day from a JSON with a
 * screen for each of the 7 days. The JSON is checked again here,
 * so a call without a good one makes nothing either. `palette_id`: another colour set. The Theme ID is the next free one; the
 * theme is active but hidden from organizers. The category row is locked meanwhile, so the
 * same form sent twice (or by two people) makes one theme and the second gets a message.
 * People creating in two categories at once can meet on the Theme ID: its unique key
 * refuses one of them, which then takes the next.
 */
const createWithDesign = async (data, userId = null, companyId = undefined) => {
    const p = pickWritable(data);
    // Refused, not put right quietly: what is typed in the form is what is saved.
    if (data.description && String(data.description).trim().length > 250) throw ApiError.badRequest('The description can be at most 250 characters.');
    if (data.sort_order !== undefined && !/^\d{1,6}$/.test(String(data.sort_order).trim())) throw ApiError.badRequest('Display Order must be a whole number, 0 or more.');
    if (data.is_active !== undefined && !['0', '1', '2', 'true', 'false'].includes(String(data.is_active))) throw ApiError.badRequest('Theme Status must be Active or Inactive.');
    await assertStudioDesignReady({ ...p, app_studio_only: 1 });
    const missing = [];
    if (!p.name) missing.push('Theme Name');
    if (!p.event_category_id) missing.push('Event Category');
    if (missing.length) throw ApiError.badRequest(`Please fill all mandatory fields: ${missing.join(', ')}.`);
    const company = companyId ?? null;
    const checked = await appStudioThemes.firstDesign(data.schema, companyId, data.palette_id, p.screen_type === 'multi');

    const once = () => sequelize.transaction(async (transaction) => {
        const category = await EventCategory.findByPk(p.event_category_id, { attributes: ['id', 'name'], transaction, lock: transaction.LOCK.UPDATE });
        if (!category) throw ApiError.badRequest('Selected event category does not exist.');
        const same = await HomeScreenTemplate.findOne({
            where: { name: p.name, event_category_id: p.event_category_id, ...(company ? { company_id: company } : {}) },
            attributes: ['theme_code'],
            transaction,
        });
        if (same) throw ApiError.badRequest(`This category already has a theme named "${p.name}" (${same.theme_code}). Please choose another name.`);
        const design = await saveFirstDesign(checked, { name: p.name, category, companyId: company, userId }, transaction);
        return HomeScreenTemplate.create({
            name: p.name,
            description: p.description ?? null,
            event_category_id: p.event_category_id,
            theme_code: await nextThemeCode(transaction),
            screen_type: p.screen_type ?? 'single',
            is_active: p.is_active ?? 1,
            is_default: 0,
            show_to_organizer: 0,
            sort_order: p.sort_order ?? 1,
            colors: [],
            app_studio_only: 1,
            app_studio_theme_id: design.id,
            company_id: company,
            created_by: userId,
        }, { transaction });
    });

    for (let attempt = 1; ; attempt++) {
        try {
            const row = await once();
            await logger.logActivity(userId, 'create', MODEL_NAME, `Created ${MODEL_NAME}`, { recordId: row.id, companyId });
            return await getById(row.id, companyId);
        } catch (e) {
            const again = e.name === 'SequelizeUniqueConstraintError' || e.original?.code === 'ER_LOCK_DEADLOCK';
            if (!again || attempt === 5) throw e;
        }
    }
};

const create = async (data, userId = null, companyId = undefined) => {
    if (toBit(data.app_studio_only, 0) === 1) return createWithDesign(data, userId, companyId);
    const p = pickWritable(data);
    // Colours are optional now (the Create Theme form has none); validated only when sent.
    const sentColors = Array.isArray(data.colors) && data.colors.length > 0;
    if (p.color_count === undefined) p.color_count = sentColors ? Math.min(MAX_COLORS, Math.max(MIN_COLORS, data.colors.length)) : 4;
    p.colors = sentColors ? toColors(data.colors, p.color_count) : [];
    if (!p.screen_type) p.screen_type = 'single';
    applyType(p);
    assertComplete(p);
    assertDefaultStaysActive({ is_active: 1, ...p });
    await assertThemeCode(p.theme_code);
    await assertRefs(p);
    const created = await baseService.create(HomeScreenTemplate, MODEL_NAME, p, userId, companyId);
    await clearOtherDefaults({ ...p, id: created.id });
    return getById(created.id, companyId);
};

const update = async (id, data, userId = null, companyId = undefined) => {
    const row = await HomeScreenTemplate.findByPk(id);
    if (!row) throw ApiError.notFound('Home screen template not found');
    if (companyId !== undefined && companyId !== null && row.company_id && row.company_id !== companyId) {
        throw ApiError.notFound('Home screen template not found');
    }
    const p = pickWritable(data);
    // The Theme ID is fixed once created (events and the app refer to it) — except
    // on an old row that has none yet.
    if (row.theme_code) delete p.theme_code;
    else if (p.theme_code) await assertThemeCode(p.theme_code, row.id);
    // Colours are re-validated whenever either the list or the count changes (and only if any).
    if ((Array.isArray(data.colors) && data.colors.length > 0) || (p.color_count !== undefined && shape(row).colors.length > 0)) {
        const count = p.color_count ?? row.color_count;
        p.colors = toColors(data.colors !== undefined ? data.colors : shape(row).colors, count);
    }
    // The type is fixed while events use the theme (their home screens are built for it).
    if (p.screen_type !== undefined && p.screen_type !== (row.screen_type || 'single')) {
        if (isStudioOnly(row)) throw ApiError.badRequest('The type of a theme made in App Studio cannot be changed: its design is made for it.');
        const used = await Event.count({ where: { home_screen_template_id: row.id } });
        if (used > 0) {
            throw ApiError.badRequest(`The theme type cannot be changed while ${used} event${used === 1 ? ' uses' : 's use'} this theme.`);
        }
    }
    // The default theme stays the default until ANOTHER theme is set as default
    // (Set as Default) — it cannot be unticked here, or deactivated in the same save.
    if (Number(row.is_default) === 1 && p.is_default !== undefined && Number(p.is_default) !== 1) {
        throw ApiError.badRequest(
            'This is the default theme for its category. Set another theme as default first.',
        );
    }
    // A status-only change (toggle / approval activation) skips the full check.
    const onlyStatus = Object.keys(p).every((k) => k === 'is_active');
    if (!onlyStatus) applyType(p, row.toJSON());
    // A theme for all categories stays one until a category is picked for it.
    if (!onlyStatus) assertComplete({ ...shape(row), ...p }, { allCategories: !row.event_category_id });
    if (!onlyStatus) await assertStudioDesignReady({ ...shape(row), ...p });
    assertDefaultStaysActive({ ...shape(row), ...p });
    await assertRefs(p);
    await baseService.update(HomeScreenTemplate, MODEL_NAME, id, p, userId, companyId);
    await clearOtherDefaults({ ...shape(row), ...p, id: row.id });
    return getById(id, companyId);
};

const updateStatus = async (id, isActive, userId = null, companyId = undefined) => {
    const row = await getById(id, companyId);
    assertDefaultStaysActive({ ...row, is_active: toBit(isActive, 1) });
    await baseService.update(HomeScreenTemplate, MODEL_NAME, id, { is_active: toBit(isActive, 1) }, userId, companyId);
    return getById(id, companyId);
};

/** Action menu → Set as Default: this theme becomes its category's default (others lose it). */
const setDefault = async (id, userId = null, companyId = undefined) => {
    const row = await getById(id, companyId);
    if (Number(row.is_active) === 0) throw ApiError.badRequest('Activate this theme before setting it as default.');
    await assertStudioDesignReady({ ...row, is_default: 1, show_to_organizer: 0 });
    await HomeScreenTemplate.update({ is_default: 1, updated_by: userId }, { where: { id: row.id } });
    await clearOtherDefaults({ ...row, is_default: 1 });
    return getById(id, companyId);
};

/**
 * Action menu → Edit Theme (2026-12-22): the theme's App Studio design. A theme from before
 * App Studio has none: opening it answers null and changes nothing; sent with `schema` (its
 * theme JSON, 2026-12-23) the design is made and linked. The theme row is locked meanwhile,
 * so a double click makes one design. Name and category belong to the theme: the design's
 * copy follows them on every open.
 */
const openDesign = async (id, { schema, palette_id } = {}, userId = null, companyId = undefined) => {
    // Checked before the lock, so nobody waits for it.
    let checked = null;
    if (schema !== undefined) {
        const type = await HomeScreenTemplate.findOne({ where: { id: Number(id) || 0 }, attributes: ['screen_type'], raw: true });
        checked = await appStudioThemes.firstDesign(schema, companyId, palette_id, type?.screen_type === 'multi');
    }
    return sequelize.transaction((transaction) => designOf(id, checked, userId, companyId, transaction));
};

const designOf = async (id, checked, userId, companyId, transaction) => {
    const n = Number(id);
    const row = Number.isInteger(n) && n > 0
        ? await HomeScreenTemplate.findByPk(n, { transaction, lock: transaction.LOCK.UPDATE })
        : null;
    if (!row || (companyId !== undefined && companyId !== null && row.company_id && row.company_id !== companyId)) {
        throw ApiError.notFound('Home screen template not found');
    }
    // The older Multi Day themes are drawn by code in the app.
    if (row.screen_type === 'multi' && !isStudioOnly(row)) {
        throw ApiError.badRequest('This Multi Day theme cannot be edited in App Studio yet. Edit its details instead.');
    }
    const own = { name: row.name.slice(0, 120), event_category_id: row.event_category_id };
    const design = row.app_studio_theme_id
        ? await AppStudioTheme.findByPk(row.app_studio_theme_id, { transaction })
        : null;
    if (design) {
        if (checked) throw ApiError.conflict('This theme already has a design. Open it with Edit Theme.');
        if (design.name !== own.name || design.event_category_id !== own.event_category_id) {
            await design.update({ ...own, updated_by: userId }, { transaction });
        }
        return { app_studio_theme_id: design.id, created: false };
    }
    // None yet, or it was deleted in App Studio.
    if (!checked) return { app_studio_theme_id: null, created: false };
    const category = row.event_category_id
        ? await EventCategory.findByPk(row.event_category_id, { attributes: ['id', 'name'], transaction })
        : null;
    const made = await saveFirstDesign(checked, { name: row.name, category, companyId: row.company_id ?? companyId ?? null, userId }, transaction);
    await row.update({ app_studio_theme_id: made.id }, { transaction, silent: true });
    return { app_studio_theme_id: made.id, created: true };
};

const EVENT_STATUS_LABEL = { live: 'Active', upcoming: 'Upcoming', past: 'Completed', draft: 'Draft', cancelled: 'Cancelled' };

/**
 * Action menu → View Assigned Events: the events that use this theme, with the
 * Active (live) / Upcoming / Completed (past) counts. Status is derived the same
 * way as everywhere else (clientEvent deriveStatus), so it is filtered here.
 * Filters: ?status=live|upcoming|past|draft|cancelled &organizer_id= &search= &page= &limit=
 */
const assignedEvents = async (id, query = {}, companyId = undefined) => {
    const theme = await getById(id, companyId);
    const { deriveStatus } = require('./clientEvent.service');
    const rows = await Event.findAll({
        where: { home_screen_template_id: theme.id },
        attributes: [
            'id', 'name', 'start_date', 'end_date', 'status', 'venue_name', 'venue_landmark',
            'cover_image', 'website_client_id', 'created_at',
        ],
        include: [
            { model: WebsiteClient, as: 'client', attributes: ['id', 'name'], required: false },
            { model: EventCategory, as: 'category', attributes: ['id', 'name'], required: false },
        ],
        order: [['created_at', 'DESC']],
    });
    const all = rows.map((r) => {
        const plain = r.toJSON();
        const derived = deriveStatus(plain);
        return { ...plain, derived_status: derived, status_label: EVENT_STATUS_LABEL[derived] || derived };
    });

    const stats = { assigned: all.length, live: 0, upcoming: 0, past: 0 };
    all.forEach((e) => { if (stats[e.derived_status] !== undefined) stats[e.derived_status] += 1; });

    const organizerMap = new Map();
    all.forEach((e) => { if (e.client && !organizerMap.has(e.client.id)) organizerMap.set(e.client.id, e.client); });

    const q = String(query.search || '').trim().toLowerCase();
    const organizerId = toId(query.organizer_id);
    const filtered = all.filter((e) =>
        (!query.status || e.derived_status === query.status)
        && (!organizerId || Number(e.website_client_id) === organizerId)
        && (!q || String(e.name).toLowerCase().includes(q) || String(e.client?.name || '').toLowerCase().includes(q)));

    const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 10));
    const totalPages = Math.max(1, Math.ceil(filtered.length / limit));
    const page = Math.min(totalPages, Math.max(1, parseInt(query.page, 10) || 1));
    return {
        theme: {
            id: theme.id, theme_code: theme.theme_code, name: theme.name, image_url: theme.image_url,
            eventCategory: theme.eventCategory ?? null,
        },
        stats,
        organizers: [...organizerMap.values()],
        data: filtered.slice((page - 1) * limit, page * limit),
        pagination: { page, limit, totalItems: filtered.length, totalPages },
    };
};

/**
 * For the Client Portal's Create Event wizard (Step 1).
 *
 * Only ACTIVE templates, optionally for one event category. The style chips
 * are NOT a fixed list: `styles` is built from the Template Categories the
 * returned templates actually use (in that category's own sort order), so a new
 * style added in the admin appears in the portal with no code change, and a
 * style with no template for this category is never shown as an empty chip.
 */
const listForClient = async ({ eventCategoryId } = {}) => {
    // Hidden themes ("Show in Organizer Theme Selection" off) are not offered.
    const where = { is_active: 1, show_to_organizer: 1 };
    const categoryId = toId(eventCategoryId);
    if (categoryId) where.event_category_id = forCategory(categoryId);

    const rows = await HomeScreenTemplate.findAll({
        where,
        attributes: [
            'id', 'theme_code', 'name', 'description', 'event_category_id', 'home_screen_category_id',
            'image_url', 'screen_type', 'day_images', 'color_count', 'colors', 'is_default', 'sort_order', 'created_at',
        ],
        include: [
            { model: EventCategory, as: 'eventCategory', attributes: ['id', 'name'], required: false },
            { model: HomeScreenCategory, as: 'style', attributes: ['id', 'name', 'slug', 'sort_order'], required: false },
        ],
        order: [['sort_order', 'ASC'], ['created_at', 'ASC']],
    });

    const templates = rows.map(shape);

    const styleMap = new Map();
    for (const t of templates) {
        if (t.style && !styleMap.has(t.style.id)) styleMap.set(t.style.id, t.style);
    }
    const styles = [...styleMap.values()]
        .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0) || String(a.name).localeCompare(String(b.name)))
        .map(({ id, name, slug }) => ({ id, name, slug }));

    return { templates, styles };
};

/** Days an event runs, start to end inclusive (1 when either date is missing). */
const eventDays = (start, end) => {
    if (!start) return 1;
    const a = Date.parse(`${String(start).slice(0, 10)}T00:00:00Z`);
    const b = Date.parse(`${String(end || start).slice(0, 10)}T00:00:00Z`);
    if (Number.isNaN(a) || Number.isNaN(b) || b < a) return 1;
    return Math.round((b - a) / 86400000) + 1;
};

/**
 * Can this theme be the home screen of an event on these dates? A single theme fits
 * any event; a multi theme needs a multi-day event and at least as many day designs
 * as the event has days (the client picks which ones — home_day_order). Returns null
 * when it fits, else the reason.
 */
const themeFitError = (theme, start, end) => {
    if (!theme || (theme.screen_type || 'single') !== 'multi') return null;
    const days = eventDays(start, end);
    if (days < 2) return 'A Multi Day theme needs an event that runs on more than one day. Please choose a Single Day theme.';
    const have = dayList(theme.day_images).length;
    if (have < days) return `This theme has designs for ${have} days, but the event runs for ${days} days. Please choose another theme.`;
    return null;
};

const assertThemeFits = async (templateId, start, end) => {
    const id = Number(templateId);
    if (!id) return;
    const theme = await HomeScreenTemplate.findByPk(id, { attributes: ['id', 'screen_type', 'day_images'], raw: true });
    const reason = themeFitError(theme, start, end);
    if (reason) throw ApiError.badRequest(reason);
};

/**
 * Which theme design each event day uses: the client's pick when it is whole, else
 * designs 1, 2, 3… in order. Always `days` long, values 1..available.
 */
const dayOrderFor = (order, days, available = MAX_DAYS) => {
    let list = order;
    if (typeof list === 'string') { try { list = JSON.parse(list); } catch { list = null; } }
    const ok = Array.isArray(list) && list.length === days
        && list.every((n) => Number.isInteger(Number(n)) && Number(n) >= 1 && Number(n) <= available)
        && new Set(list.map(Number)).size === list.length;
    if (ok) return list.map(Number);
    return Array.from({ length: days }, (_, i) => Math.min(i + 1, available));
};

/**
 * The submitted home_day_order: null (= in order) or one distinct design day per event
 * day. Throws a message for the form when it does not match the event's days.
 */
const toDayOrder = (raw, days) => {
    if (raw === null || raw === undefined || raw === '') return null;
    let list = raw;
    if (typeof list === 'string') { try { list = JSON.parse(list); } catch { list = null; } }
    if (!Array.isArray(list)) throw ApiError.badRequest('Invalid day designs.');
    const nums = list.map((n) => parseInt(n, 10));
    if (nums.some((n) => !Number.isInteger(n) || n < 1 || n > MAX_DAYS)) {
        throw ApiError.badRequest(`Each day design must be one of Day 1 to Day ${MAX_DAYS}.`);
    }
    if (new Set(nums).size !== nums.length) throw ApiError.badRequest('Please choose a different design for each day.');
    if (nums.length !== days) {
        throw ApiError.badRequest(`Please choose ${days} day design${days === 1 ? '' : 's'} — one for each day of the event.`);
    }
    return nums;
};

/** A theme still used by events, or its category's default, cannot be deleted. */
const assertNotInUse = async (id) => {
    // The category's default theme cannot be deleted (Jamal, 2026-12-12).
    const theme = await HomeScreenTemplate.findByPk(id, { attributes: ['id', 'is_default', 'app_studio_only', 'app_studio_theme_id'] });
    if (theme && Number(theme.is_default) === 1) {
        throw ApiError.badRequest('The default theme cannot be deleted. Set another theme as default for this category first.');
    }
    // An App Studio theme takes its design with it: not while an event is drawn with that design.
    const design = isStudioOnly(theme) ? theme.app_studio_theme_id : null;
    const n = await Event.count({
        where: { [Op.or]: [{ home_screen_template_id: id }, ...(design ? [{ app_studio_theme_id: design }] : [])] },
    });
    if (n > 0) {
        throw ApiError.badRequest(
            `This theme is used by ${n} event${n === 1 ? '' : 's'}. Move ${n === 1 ? 'it' : 'them'} to another theme, or deactivate this theme instead.`,
        );
    }
};

const deleteById = async (id, userId = null, companyId = undefined) => {
    await assertNotInUse(id);
    const theme = await HomeScreenTemplate.findByPk(id, { attributes: ['id', 'app_studio_only', 'app_studio_theme_id'] });
    const removed = await baseService.remove(HomeScreenTemplate, MODEL_NAME, id, userId, companyId);
    // Made together, deleted together (both rows are kept with deleted_at).
    if (isStudioOnly(theme) && theme.app_studio_theme_id) await AppStudioTheme.destroy({ where: { id: theme.app_studio_theme_id } });
    return removed;
};

module.exports = {
    nextThemeCode,
    getAll,
    getStats,
    getById,
    create,
    update,
    updateStatus,
    deleteById,
    assertNotInUse,
    setDefault,
    openDesign,
    assignedEvents,
    listForClient,
    defaultThemeId,
    eventDays,
    dayOrderFor,
    toDayOrder,
    MAX_DAYS,
    MAX_EVENT_DAYS,
    themeFitError,
    assertThemeFits,
    // Alias used by approval.service.js executeApprovedAction
    remove: deleteById,
    COLOR_ROLES,
    MAX_DAYS,
};
