const { Op } = require('sequelize');
const {
    sequelize, AppStudioTheme, HomeScreenTemplate, Event, EventCategory, AppStudioFont, AppStudioIconSet, AppStudioPalette,
} = require('../models');
const crud = require('./crud.service');
const ApiError = require('../utils/apiError');
const { checkSchema, withRoleColors, designProblem, cleanSchema, buildSnapshot, isDayDesign, DESIGN_DAYS } = require('./appStudioSchema');
const {
    parse, toId, resolvePalette, listComponents, libraryLook, withLibraryLook, LOOK_IDS, loadContext, designHash,
} = require('./appStudioContext');
const { readDesign } = require('./appStudioJson');
const catalog = require('./appStudioCatalog');
const media = require('./media.service');

/**
 * App Studio themes (admin → App Studio, 2026-12-18). The list / create / rename /
 * status / delete come from the common CRUD kit; the design itself has its own calls:
 *
 *   getDesign(id)                  the draft (and published) design for the builder
 *   saveDraft(id, schema, rev)     Save: stored as the draft; refused (409) when the
 *                                  draft changed since the builder loaded it
 *   publish(id)                    Publish: the draft, plus the real values of every library
 *                                  id and palette role, becomes the published design
 *   savePicture(id, version, file, …, day) the picture of that published version, made by the admin
 *                                  portal: the preview picture of the design's home theme
 *   validate(json)                 every problem of a pasted design in plain words (Create
 *                                  Theme, Import JSON); a new theme also needs a look
 *   getCatalog / getFormat         the library for the builder / the format for other tools
 *
 * The mobile app draws `published_schema` for the events whose home theme has this design.
 */

const INCLUDE = [{ model: EventCategory, as: 'eventCategory', attributes: ['id', 'name', 'icon'], required: false }];
const NOT_FOUND = 'App Studio theme not found';

// Rows from before companies were set count as the first company's.
const companyOf = (row, companyId) => row.company_id || companyId || 1;

/** The row with its design columns, company-checked. */
const loadWithSchema = async (id, companyId) => {
    const n = toId(id);
    if (!n) throw ApiError.notFound(NOT_FOUND);
    const row = await AppStudioTheme.scope('withSchema').findByPk(n, { include: INCLUDE });
    if (!row) throw ApiError.notFound(NOT_FOUND);
    if (companyId !== undefined && companyId !== null && row.company_id && row.company_id !== companyId) {
        throw ApiError.notFound(NOT_FOUND);
    }
    return row;
};

/** Did an asset the theme was published with change since? (its version is in the snapshot) */
const libraryChanged = async (published, companyId) => {
    const { fonts, icons, palette } = published?.theme || {};
    // Days share palettes: each one is looked up once.
    const palettes = new Map([palette, ...(published?.screens || []).map((s) => s.palette)].filter((p) => p?.id).map((p) => [p.id, p]));
    const checks = [
        [AppStudioFont, fonts?.heading], [AppStudioFont, fonts?.body], [AppStudioIconSet, icons],
        ...[...palettes.values()].map((p) => [AppStudioPalette, p]),
    ].filter(([, used]) => used?.id);
    const rows = await Promise.all(checks.map(([Model, used]) => Model.findOne({ where: { id: used.id, company_id: companyId }, attributes: ['version'] })));
    return rows.some((r, i) => r && r.version !== checks[i][1].version);
};

/** The home theme a design belongs to, and how many events are drawn with it (by that theme, or set on the event). */
const usage = async (id) => {
    const homeTheme = await HomeScreenTemplate.findOne({
        where: { app_studio_theme_id: id }, attributes: ['id', 'theme_code', 'app_studio_only', 'show_to_organizer', 'is_default'], raw: true,
    });
    const eventCount = await Event.count({
        where: { [Op.or]: [{ app_studio_theme_id: id }, ...(homeTheme ? [{ home_screen_template_id: homeTheme.id }] : [])] },
    });
    return { homeTheme, eventCount };
};

const presentDesign = async (row, companyId) => {
    const plain = row.toJSON();
    const draft = parse(plain.draft_schema);
    const published = parse(plain.published_schema);
    const [changed, { homeTheme, eventCount }] = await Promise.all([
        libraryChanged(published, companyOf(row, companyId)),
        usage(plain.id),
    ]);
    return {
        id: plain.id,
        name: plain.name,
        event_category_id: plain.event_category_id,
        eventCategory: plain.eventCategory || null,
        is_active: plain.is_active,
        draft,
        draft_revision: Number(plain.draft_revision) || 1,
        published,
        version: Number(plain.version) || 0,
        published_at: plain.published_at,
        // Designs published before 2026-12-22 have no fingerprint: draft and published were equal then.
        has_unpublished_changes: !!draft && (published?.sourceHash
            ? designHash(draft) !== published.sourceHash
            : JSON.stringify(draft) !== JSON.stringify(published)),
        library_changed: changed,
        // Events drawn with this design in the app: what an update changes for guests.
        event_count: eventCount,
        // The Home Screen Theme this is the design of; its name and category are edited there.
        home_theme: homeTheme,
        updated_at: plain.updated_at,
    };
};

/** A new theme takes its look from the project library, or names all four parts itself. */
const NO_LIBRARY = 'No project library is uploaded yet. Upload it in App Studio → Project library first. Only a JSON that names its own headingFontId, bodyFontId, iconSetId and paletteId works without it.';

/** Pictures savePicture stored: replaced by the next one, so the old file can go. */
const pictureName = (id, version, ext, day) => `app-studio-design-${id}-v${version}${blank(day) ? '' : `-day${Number(day)}`}.${ext}`;
const OWN_PICTURE = /^app-studio-design-\d+-v\d+(-day\d)?\.(webp|jpg|png)$/;
const PICTURE_TYPES = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png' };

/** A Multi Day home theme needs a design with day screens, a Single Day one a design without. */
const assertDaysMatch = (design, multi) => {
    if (isDayDesign(design) === multi) return;
    throw ApiError.badRequest(multi
        ? `This is a Multi Day theme: its design needs a screen for each of the ${DESIGN_DAYS} days.`
        : 'This design has a screen for each day. It only fits a Multi Day theme.');
};
const assertFitsHomeTheme = async (id, design) => {
    const theme = await HomeScreenTemplate.findOne({ where: { app_studio_theme_id: id }, attributes: ['screen_type'], raw: true });
    if (theme) assertDaysMatch(design, theme.screen_type === 'multi');
};

const blank = (v) => v === undefined || v === null || v === '';

const metaFor = (row, version) => ({
    id: row.id,
    name: row.name,
    version,
    category: row.eventCategory ? row.eventCategory.name : null,
});

const service = crud.build({
    Model: AppStudioTheme,
    modelName: 'AppStudioTheme',
    moduleSlug: 'home_screen_templates',
    writable: ['name', 'event_category_id', 'is_active'],
    searchFields: ['name'],
    sortableFields: ['name', 'version', 'created_at', 'updated_at'],
    defaultSort: { sort_by: 'updated_at', sort_order: 'DESC' },
    include: INCLUDE,
    notFound: NOT_FOUND,
    reload: true,
    name: {
        required: 'Theme name is required',
        duplicate: (n) => `An App Studio theme named "${n}" already exists.`,
    },
    listWhere: (q) => {
        const where = {};
        const cat = toId(q.event_category_id);
        if (cat) where.event_category_id = cat;
        if (q.status === 'active') where.is_active = 1;
        else if (q.status === 'inactive') where.is_active = 0;
        return where;
    },
    prepareList: (query, where) => {
        const { status, event_category_id: _c, ...rest } = query;
        return { query: rest, where };
    },
    beforeSave: async (payload) => {
        if (payload.name !== undefined) payload.name = String(payload.name ?? '').trim().slice(0, 120);
        if (payload.event_category_id !== undefined) {
            payload.event_category_id = toId(payload.event_category_id);
            if (payload.event_category_id) {
                const cat = await EventCategory.findByPk(payload.event_category_id, { attributes: ['id'] });
                if (!cat) throw ApiError.badRequest('Pick an event category that exists.');
            }
        }
        if (payload.is_active !== undefined) payload.is_active = Number(payload.is_active) === 0 ? 0 : 1;
    },
    // Guests would lose the look of their event, or clients would be offered a theme without one.
    beforeDelete: async (id) => {
        const { homeTheme, eventCount } = await usage(id);
        if (eventCount) throw ApiError.badRequest(`This design is used by ${eventCount} event${eventCount === 1 ? '' : 's'}. Move ${eventCount === 1 ? 'it' : 'them'} to another theme first.`);
        if (homeTheme && (Number(homeTheme.show_to_organizer) === 1 || Number(homeTheme.is_default) === 1) && Number(homeTheme.app_studio_only) === 1) {
            throw ApiError.badRequest(`This is the design of ${homeTheme.theme_code}, which is offered to clients. Hide that theme or delete it in Home Screen Themes first.`);
        }
    },
    extend: () => ({
        getDesign: async (id, companyId) => presentDesign(await loadWithSchema(id, companyId), companyId),

        saveDraft: async (id, { schema, revision } = {}, userId = null, companyId = undefined) => {
            const row = await loadWithSchema(id, companyId);
            const current = Number(row.draft_revision) || 1;
            if (revision !== undefined && revision !== null && Number(revision) !== current) {
                throw ApiError.conflict('Someone saved this theme after you opened it. Reload to get the latest design.');
            }
            const clean = cleanSchema(schema, metaFor(row, Number(row.version) || 0), await loadContext(schema, companyOf(row, companyId)));
            await assertFitsHomeTheme(row.id, clean);
            // Only the row it was loaded at: a save racing another one changes nothing (409).
            const [n] = await AppStudioTheme.update(
                { draft_schema: clean, draft_revision: current + 1, updated_by: userId },
                { where: { id: row.id, draft_revision: current } },
            );
            if (!n) throw ApiError.conflict('Someone saved this theme after you opened it. Reload to get the latest design.');
            return presentDesign(await loadWithSchema(row.id, companyId), companyId);
        },

        publish: async (id, userId = null, companyId = undefined) => {
            const row = await loadWithSchema(id, companyId);
            const draft = parse(row.draft_schema);
            if (!draft) throw ApiError.badRequest('Save the design before publishing it.');
            const version = (Number(row.version) || 0) + 1;
            await assertFitsHomeTheme(row.id, draft);
            const ctx = await loadContext(draft, companyOf(row, companyId));
            const snapshot = {
                ...buildSnapshot(cleanSchema(draft, metaFor(row, version), ctx), ctx),
                sourceHash: designHash(draft),
            };
            // The draft stays as it is (it keeps the ids and roles). Only at the revision read
            // above: a save or another publish in between is not overwritten.
            const [n] = await AppStudioTheme.update(
                { published_schema: snapshot, version, published_at: new Date(), updated_by: userId },
                { where: { id: row.id, draft_revision: row.draft_revision, version: row.version } },
            );
            if (!n) throw ApiError.conflict('Someone saved or published this theme just now. Reload to get the latest design.');
            return presentDesign(await loadWithSchema(row.id, companyId), companyId);
        },

        /**
         * The home theme's preview picture, sent right after each publish. Only for the version
         * that is live now: a slow one never replaces the picture of a newer publish. A Multi Day
         * theme gets one per design day (`day` 1..7); Day 1's is also its main picture.
         */
        savePicture: async (id, version, file, userId = null, companyId = undefined, day = null) => {
            const ext = PICTURE_TYPES[file?.mimetype];
            if (!ext) throw ApiError.badRequest('Send the picture as a WebP, JPG or PNG file.');
            const design = toId(id);
            const company = companyId || 1;
            const themeFor = async (options = {}) => {
                const row = design && await AppStudioTheme.findByPk(design, { attributes: ['id', 'version', 'company_id'], ...options });
                if (!row || companyOf(row, companyId) !== company) throw ApiError.notFound(NOT_FOUND);
                if (!row.version || Number(row.version) !== Number(version)) throw ApiError.conflict('This design was published again. Its newer picture is used.');
                const theme = await HomeScreenTemplate.findOne({
                    where: { app_studio_theme_id: design }, attributes: ['id', 'screen_type', 'image_url', 'image_name', 'day_images'], ...options,
                });
                if (!theme) throw ApiError.badRequest('This design has no home screen theme to show its picture on.');
                const multi = theme.screen_type === 'multi';
                if (multi && !(Number.isInteger(Number(day)) && day >= 1 && day <= DESIGN_DAYS)) throw ApiError.badRequest(`Say which day this picture is of (1 to ${DESIGN_DAYS}).`);
                if (!multi && !blank(day)) throw ApiError.badRequest('A Single Day theme has one picture, without a day.');
                return theme;
            };
            await themeFor(); // before anything is stored

            const name = pictureName(design, Number(version), ext, day);
            const stored = await media.upload({ ...file, originalname: name }, { folder: 'home-screen-themes' }, company);
            let old;
            try {
                old = await sequelize.transaction(async (transaction) => {
                    const theme = await themeFor({ transaction, lock: transaction.LOCK.UPDATE });
                    const picture = { image_url: stored.url, image_name: name, image_size: stored.size ?? file.size };
                    if (blank(day)) {
                        const before = { url: theme.image_url, name: theme.image_name };
                        await theme.update({ ...picture, updated_by: userId }, { transaction });
                        return before;
                    }
                    const list = parse(theme.day_images) || [];
                    const before = list.find((d) => Number(d.day) === Number(day));
                    const days = [...list.filter((d) => d !== before), { day: Number(day), ...picture }].sort((a, b) => a.day - b.day);
                    await theme.update({ day_images: days, ...(Number(day) === 1 ? picture : {}), updated_by: userId }, { transaction });
                    return { url: before?.image_url, name: before?.image_name };
                });
            } catch (e) {
                await media.deleteByUrl(stored.url, company);
                throw e;
            }
            // A picture somebody uploaded is never deleted. The new one is saved: a failure here changes nothing.
            if (OWN_PICTURE.test(old.name || '') && old.url !== stored.url) await media.deleteByUrl(old.url, company);
            return { image_url: stored.url };
        },

        /**
         * A pasted design (text or object). One that does not name its fonts, icons or colours
         * gets the project library's. `forNew`: it will be a theme's first design. `paletteId`:
         * the colour set chosen in the form, which wins over the JSON's.
         */
        validate: async (raw, companyId, { forNew = false, paletteId } = {}) => {
            const read = readDesign(raw);
            if (read.error) return { valid: false, errors: [read.error], warnings: [], design: null };
            const look = await libraryLook(companyId || 1);
            const own = read.design.theme ?? {};
            const schema = typeof own === 'object' && !Array.isArray(own) ? { ...read.design, theme: { ...withLibraryLook(own, look), ...(blank(paletteId) ? {} : { paletteId }) } } : read.design;
            if (forNew && !look && LOOK_IDS.some((k) => !toId(schema.theme?.[k]))) {
                return { valid: false, errors: [NO_LIBRARY], warnings: [], design: null };
            }
            const ctx = await loadContext(schema, companyId || 1);
            const { errors, warnings, design } = checkSchema(schema, { imported: true }, ctx);
            return { valid: !errors.length, errors, warnings, design: withRoleColors(design, ctx) };
        },

        /** The first design of a theme, for saving with it: checked again here, or a 400 with every problem. */
        firstDesign: async (raw, companyId, paletteId, multi = false) => {
            const { errors, design } = await service.validate(raw, companyId, { forNew: true, paletteId });
            if (errors.length) throw designProblem(errors);
            assertDaysMatch(design, multi);
            return design;
        },

        /** Everything the builder offers, in one answer. */
        getCatalog: async (companyId) => {
            const where = { company_id: companyId || 1 };
            const order = [['name', 'ASC']];
            const [components, library, fonts, iconSets, palettes] = await Promise.all([
                listComponents(where.company_id),
                libraryLook(where.company_id),
                AppStudioFont.findAll({ where, order, attributes: ['id', 'name', 'files', 'version', 'is_active'] }),
                AppStudioIconSet.findAll({ where, order, attributes: ['id', 'name', 'icon_count', 'version', 'is_active'] }),
                AppStudioPalette.findAll({ where, order, attributes: ['id', 'name', 'light', 'dark', 'version', 'is_active'] }),
            ]);
            return {
                components,
                library,
                fonts: fonts.map((f) => ({ ...f.toJSON(), files: undefined, weights: Object.keys(parse(f.files)) })),
                iconSets,
                palettes: palettes.map((p) => resolvePalette({ ...p.toJSON(), light: parse(p.light), dark: parse(p.dark) })),
                builtinIcons: catalog.BUILTIN_ICONS,
                colorRoles: catalog.COLOR_ROLES,
                menus: catalog.MENUS,
                defaultMenuIcons: catalog.DEFAULT_MENU_ICONS,
                appPages: catalog.APP_PAGES,
            };
        },

        /** The JSON format in words and lists, for a tool (or a person) that writes designs. */
        getFormat: async (query, companyId) => {
            const asked = { headingFontId: toId(query.heading_font_id), bodyFontId: toId(query.body_font_id), iconSetId: toId(query.icon_set_id), paletteId: toId(query.palette_id) };
            const theme = withLibraryLook(Object.fromEntries(Object.entries(asked).filter(([, id]) => id)), await libraryLook(companyId || 1));
            const [ctx, palettes] = await Promise.all([
                loadContext({ theme }, companyId || 1),
                AppStudioPalette.findAll({ where: { company_id: companyId || 1, is_active: 1 }, attributes: ['id', 'name'], order: [['name', 'ASC']] }),
            ]);
            for (const [key, asset] of [['headingFontId', ctx.fonts.heading], ['bodyFontId', ctx.fonts.body], ['iconSetId', ctx.iconSet], ['paletteId', ctx.palette]]) if (!asset) delete theme[key];
            const components = [...ctx.components.values()].filter((c) => c.is_active);
            const { heading, body } = ctx.fonts;
            const use = {
                primaryColor: ctx.palette ? ctx.palette.light.primary : '#813D4E',
                headingFontFamily: heading ? heading.name : 'Inter',
                fontFamily: body ? body.name : 'Inter',
                ...theme,
            };
            const iconNames = ctx.iconSet ? Object.keys(ctx.iconSet.glyphs) : catalog.BUILTIN_ICONS;
            const known = new Set(iconNames);
            const describeFont = (f) => (f ? { name: f.name, weights: Object.keys(f.files) } : null);
            return {
                format: 'EventInvit App Studio design',
                schemaVersion: 1,
                rules: [
                    'Answer with one JSON object shaped like "example". No comments, no code.',
                    'Use only the components, properties, icons, data sources and actions listed here. Anything else is refused.',
                    'widgets is a flat list, drawn top to bottom. To put one inside another, set parentId to the id of a component with canHoldChildren = true on the same screen; otherwise parentId is null.',
                    'Ids use letters, digits, - and _ and are unique (screens in the design, widgets in their screen).',
                    'dataSource links a widget to real event data; text in properties is only the sample shown until then. Never put real guest data in a design.',
                    `A colour is "#RRGGBB"${ctx.palette ? ' or the name of a colour role (better: it follows the palette and has a dark version; a #RRGGBB stays the same in dark mode)' : ''}.`,
                    ...(ctx.palette ? ['On anything filled with "primary", words and icons use "on_primary".'] : []),
                    'A theme has two fonts. fontRole "heading" is for names and titles, "body" for everything else.',
                    ...(ctx.palette ? ['A colour left out follows the palette (startsWith), in light and dark.'] : []),
                    'A property with onlyWhen counts only while the named property has one of those values ("set" = it is filled in).',
                    'Properties of kind "items" are a list of objects with the named fields; action is { type, target } with a type from "actions" of that property.',
                    'In a bottom bar, "raised": true on ONE item draws it in a filled circle, like the Scan QR button of the app (icon scan_qr, action open_app_page scan_qr, in the middle of 5 items). Leave it out on the others.',
                    'Properties of kind "menuIcons" are { "<menu name>": { "icon": "...", "label": "optional" } } with names from "menus". They only choose icons: which menus show is the client\'s choice, and one without an icon here gets defaultIcon. Never build a fixed menu list from other components.',
                    `A Multi Day design has one screen per day: "day" 1 to ${DESIGN_DAYS}, all ${DESIGN_DAYS} of them, Day 1 first. An event of fewer days uses some of them, in any order, so never write "Day 2" on one. The Home item of each day's bottom bar opens that same screen. A screen can have its own colours: "paletteId" with an id from "palettes". A Single Day design has no "day".`,
                    'curved_hero and top_buttons sit on the page itself (parentId null); top_buttons at most once per screen. A bottom bar stays at the bottom edge of the screen.',
                    'Pictures (properties of kind "image") are https links; leave them out when there is none.',
                    'Components with status "planned" can be saved but not published yet.',
                ],
                theme: {
                    use,
                    fonts: { heading: describeFont(heading), body: describeFont(body) },
                    palette: ctx.palette ? { name: ctx.palette.name, light: ctx.palette.light, dark: ctx.palette.dark } : null,
                },
                palettes: palettes.map((p) => ({ id: p.id, name: p.name })),
                colorRoles: ctx.palette ? catalog.COLOR_ROLES : [],
                icons: { library: ctx.iconSet ? ctx.iconSet.name : 'built-in', names: iconNames },
                menus: Object.fromEntries(Object.entries(catalog.MENUS).map(([slug, m]) => [slug, { label: m.label, suggestedIcon: m.icons.find((n) => known.has(n)) || null }])),
                appPages: catalog.APP_PAGES,
                dataSources: catalog.BINDINGS,
                actions: catalog.ACTIONS,
                stages: catalog.STAGES,
                limits: { screens: 40, widgetsPerScreen: 250, nesting: 12, bytes: 1048576 },
                components: components.map((c) => ({
                    type: c.type_key,
                    label: c.label,
                    group: c.category,
                    ...(c.description ? { description: c.description } : {}),
                    status: c.status,
                    canHoldChildren: !!c.can_hold_children,
                    minAppVersion: c.min_app_version,
                    properties: c.properties.filter((p) => !p.hidden).map(({
                        group: _g, role, since: _s, suggest, showIf, default: start, ...p
                    }) => ({
                        ...p,
                        ...(ctx.palette && role ? { startsWith: role } : start !== undefined ? { default: start } : {}),
                        ...(suggest ? { suggestedIcon: suggest.find((n) => known.has(n)) || null } : {}),
                        ...(showIf ? { onlyWhen: showIf } : {}),
                    })),
                })),
                example: {
                    schemaVersion: 1,
                    theme: use,
                    screens: [{
                        id: 'home',
                        name: 'Home',
                        background: ctx.palette ? 'background' : '#FFF9F5',
                        widgets: [
                            { id: 'banner', type: 'hero', parentId: null, visible: true, dataSource: 'event.details', visibility: { stage: 'all' }, action: { type: 'none', target: null }, properties: { title: 'You are invited', text: 'Event name', ...(ctx.palette ? { background: 'primary', color: 'on_primary' } : { background: '#5F293D' }) } },
                            { id: 'venue-button', type: 'button', parentId: null, visible: true, dataSource: null, visibility: { stage: 'all' }, action: { type: 'open_module', target: 'venue' }, properties: { text: 'See the venue', align: 'center' } },
                        ],
                    }],
                },
            };
        },
    }),
});

module.exports = service;
