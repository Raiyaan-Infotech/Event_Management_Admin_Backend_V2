const {
    AppStudioTheme, HomeScreenTemplate, EventCategory, AppStudioFont, AppStudioIconSet, AppStudioPalette,
} = require('../models');
const crud = require('./crud.service');
const ApiError = require('../utils/apiError');
const { checkSchema, withRoleColors, cleanSchema, buildSnapshot } = require('./appStudioSchema');
const {
    parse, toId, resolvePalette, listComponents, loadContext, designHash,
} = require('./appStudioContext');
const catalog = require('./appStudioCatalog');

/**
 * App Studio themes (admin → App Studio, 2026-12-18). The list / create / rename /
 * status / delete come from the common CRUD kit; the design itself has its own calls:
 *
 *   getDesign(id)                  the draft (and published) design for the builder
 *   saveDraft(id, schema, rev)     Save: stored as the draft; refused (409) when the
 *                                  draft changed since the builder loaded it
 *   publish(id)                    Publish: the draft, plus the real values of every library
 *                                  id and palette role, becomes the published design
 *   validate(schema)               every problem of a design in plain words (Import JSON)
 *   getCatalog / getFormat         the library for the builder / the format for other tools
 *
 * Only stored for now; the mobile app reads `published_schema` later (Jamal, 2026-12-18).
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
    const checks = [[AppStudioFont, fonts?.heading], [AppStudioFont, fonts?.body], [AppStudioIconSet, icons], [AppStudioPalette, palette]].filter(([, used]) => used?.id);
    const rows = await Promise.all(checks.map(([Model, used]) => Model.findOne({ where: { id: used.id, company_id: companyId }, attributes: ['version'] })));
    return rows.some((r, i) => r && r.version !== checks[i][1].version);
};

const presentDesign = async (row, companyId) => {
    const plain = row.toJSON();
    const draft = parse(plain.draft_schema);
    const published = parse(plain.published_schema);
    const [changed, homeTheme] = await Promise.all([
        libraryChanged(published, companyOf(row, companyId)),
        HomeScreenTemplate.findOne({ where: { app_studio_theme_id: plain.id }, attributes: ['id', 'theme_code'], raw: true }),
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
        // The Home Screen Theme this is the design of; its name and category are edited there.
        home_theme: homeTheme,
        updated_at: plain.updated_at,
    };
};

const metaFor = (row, version) => ({
    id: row.id,
    name: row.name,
    version,
    category: row.eventCategory ? row.eventCategory.name : null,
});

module.exports = crud.build({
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
    extend: () => ({
        getDesign: async (id, companyId) => presentDesign(await loadWithSchema(id, companyId), companyId),

        saveDraft: async (id, { schema, revision } = {}, userId = null, companyId = undefined) => {
            const row = await loadWithSchema(id, companyId);
            const current = Number(row.draft_revision) || 1;
            if (revision !== undefined && revision !== null && Number(revision) !== current) {
                throw ApiError.conflict('Someone saved this theme after you opened it. Reload to get the latest design.');
            }
            const clean = cleanSchema(schema, metaFor(row, Number(row.version) || 0), await loadContext(schema, companyOf(row, companyId)));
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

        validate: async (schema, companyId) => {
            const ctx = await loadContext(schema, companyId || 1);
            const { errors, warnings, design } = checkSchema(schema, { imported: true }, ctx);
            return { valid: !errors.length, errors, warnings, design: withRoleColors(design, ctx) };
        },

        /** Everything the builder offers, in one answer. */
        getCatalog: async (companyId) => {
            const where = { company_id: companyId || 1 };
            const order = [['name', 'ASC']];
            const [components, fonts, iconSets, palettes] = await Promise.all([
                listComponents(where.company_id),
                AppStudioFont.findAll({ where, order, attributes: ['id', 'name', 'files', 'version', 'is_active'] }),
                AppStudioIconSet.findAll({ where, order, attributes: ['id', 'name', 'icon_count', 'version', 'is_active'] }),
                AppStudioPalette.findAll({ where, order, attributes: ['id', 'name', 'light', 'dark', 'version', 'is_active'] }),
            ]);
            return {
                components,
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
            const theme = { headingFontId: toId(query.heading_font_id), bodyFontId: toId(query.body_font_id), iconSetId: toId(query.icon_set_id), paletteId: toId(query.palette_id) };
            const ctx = await loadContext({ theme }, companyId || 1);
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
                    'curved_hero and top_buttons sit on the page itself (parentId null); top_buttons at most once per screen. A bottom bar stays at the bottom edge of the screen.',
                    'Pictures (properties of kind "image") are https links; leave them out when there is none.',
                    'Components with status "planned" can be saved but not published yet.',
                ],
                theme: {
                    use,
                    fonts: { heading: describeFont(heading), body: describeFont(body) },
                    palette: ctx.palette ? { name: ctx.palette.name, light: ctx.palette.light, dark: ctx.palette.dark } : null,
                },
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
