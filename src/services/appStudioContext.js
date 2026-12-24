const crypto = require('crypto');
const {
    sequelize, AppStudioFont, AppStudioIconSet, AppStudioPalette, AppStudioComponent, AppStudioLibrary,
} = require('../models');
const { BUILTIN_COMPONENTS, COLOR_ROLES } = require('./appStudioCatalog');
const { readableOn } = require('../utils/contrast');

/**
 * What an App Studio design is checked and published against (2026-12-22): the company's
 * component definitions and the font / icon library / palette the design names. Also which
 * themes use an asset (a used one cannot be deleted).
 */

/** MySQL returns JSON as an object; some drivers / old rows as text. */
const parse = (v) => {
    if (v === null || v === undefined || typeof v === 'object') return v ?? null;
    try { return JSON.parse(v); } catch { return null; }
};

/** A palette without on_primary gets white or near-black, whichever reads better on its primary. */
const withOnPrimary = (colors) => {
    if (!colors || colors.on_primary) return colors;
    return { ...colors, on_primary: readableOn(colors.primary) };
};
/** MySQL sorts JSON keys; the builder shows the roles in their own order. */
const inOrder = (colors) => colors && Object.fromEntries(COLOR_ROLES.filter((r) => colors[r]).map((r) => [r, colors[r]]));
const resolvePalette = (p) => p && ({ ...p, light: inOrder(withOnPrimary(p.light)), dark: inOrder(withOnPrimary(p.dark)) });

const toId = (raw) => {
    const n = Number(raw);
    return Number.isInteger(n) && n > 0 && n <= 4294967295 ? n : null;
};

const sortKeys = (v) => {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v === null || typeof v !== 'object') return v;
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
};
const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));

/** The code's settings of a built-in, with the starting values the admin gave this row. */
const withOwnDefaults = (properties, row) => {
    const own = new Map((parse(row.properties) || []).map((p) => [p.key, p]));
    return properties.map((p) => {
        if (!own.has(p.key)) return p;
        const mine = own.get(p.key).default;
        if (mine === p.default) return p;
        // The admin's own colour is what new pieces start with, not the palette's.
        const { default: _code, role: _role, ...rest } = p;
        return mine === undefined ? rest : { ...rest, default: mine };
    });
};

/**
 * The built-in components as rows of this company: added the first time it opens App
 * Studio, and given the settings a newer release added. Once per server start.
 */
const seeded = new Set();
const ensureBuiltins = async (companyId) => {
    if (seeded.has(companyId)) return;
    const rows = new Map((await AppStudioComponent.findAll({
        where: { company_id: companyId, is_builtin: 1 }, attributes: ['id', 'type_key', 'properties'],
    })).map((r) => [r.type_key, r]));
    const missing = BUILTIN_COMPONENTS.filter((c) => !rows.has(c.type_key));
    // ignoreDuplicates + the unique key: two server copies may do this together.
    if (missing.length) await AppStudioComponent.bulkCreate(missing.map((c) => ({ ...c, company_id: companyId })), { ignoreDuplicates: true });
    await Promise.all(BUILTIN_COMPONENTS.filter((c) => rows.has(c.type_key)).map((c) => {
        const row = rows.get(c.type_key);
        const properties = withOwnDefaults(c.properties, row);
        return same(properties, parse(row.properties)) ? null : row.update({ properties });
    }));
    seeded.add(companyId);
};

const listComponents = async (companyId) => {
    await ensureBuiltins(companyId);
    const rows = await AppStudioComponent.findAll({ where: { company_id: companyId }, order: [['sort_order', 'ASC'], ['label', 'ASC']] });
    return rows.map((r) => ({ ...r.toJSON(), properties: parse(r.properties) || [], behaviour: parse(r.behaviour) || {} }));
};

const plainAsset = (row, jsonFields) => {
    if (!row) return null;
    const p = row.toJSON();
    for (const f of jsonFields) p[f] = parse(p[f]);
    return p;
};

const one = (Model, id, companyId) => (toId(id) ? Model.findOne({ where: { id: toId(id), company_id: companyId } }) : null);

/** The project library's look, which new themes start with; null = no library uploaded yet. */
const libraryLook = async (companyId) => {
    const row = await AppStudioLibrary.findOne({ where: { company_id: companyId } });
    return row && {
        name: row.name, project: row.project, version: row.version,
        headingFontId: row.heading_font_id, bodyFontId: row.body_font_id, iconSetId: row.icon_set_id, paletteId: row.palette_id,
    };
};

const LOOK_IDS = ['headingFontId', 'bodyFontId', 'iconSetId', 'paletteId'];
/** Fills the look ids a theme block does not mention with the project library's; null = "none" and stays. */
const withLibraryLook = (theme, look) => ({
    ...(look ? Object.fromEntries(LOOK_IDS.map((k) => [k, look[k]])) : {}),
    ...Object.fromEntries(Object.entries(theme || {}).filter(([k, v]) => v !== undefined || !LOOK_IDS.includes(k))),
});

/** `schema` = the design (object or JSON text); only its theme ids are read here. */
const loadContext = async (schema, companyId) => {
    const design = parse(schema) || {};
    const theme = design.theme || {};
    // A screen can have its own palette (a Multi Day design).
    const own = [...new Set((Array.isArray(design.screens) ? design.screens : []).map((s) => toId(s?.paletteId)).filter(Boolean))];
    const [components, heading, body, iconSet, palette, ownPalettes] = await Promise.all([
        listComponents(companyId),
        one(AppStudioFont, theme.headingFontId, companyId),
        one(AppStudioFont, theme.bodyFontId, companyId),
        one(AppStudioIconSet.scope('full'), theme.iconSetId, companyId),
        one(AppStudioPalette, theme.paletteId, companyId),
        own.length ? AppStudioPalette.findAll({ where: { id: own, company_id: companyId } }) : [],
    ]);
    const readPalette = (row) => resolvePalette(plainAsset(row, ['light', 'dark']));
    return {
        components: new Map(components.map((c) => [c.type_key, c])),
        fonts: { heading: plainAsset(heading, ['files']), body: plainAsset(body, ['files']) },
        iconSet: plainAsset(iconSet, ['glyphs']),
        palette: readPalette(palette),
        palettes: new Map(ownPalettes.map((p) => [p.id, readPalette(p)])),
    };
};

/**
 * Which themes (draft or published) use which assets: one query for all of them.
 * Returns has(kind, value) → theme names; kind = fontId | iconSetId | paletteId | type.
 */
const loadUsage = async (companyId) => {
    const [rows] = await sequelize.query(
        `SELECT name,
            draft_schema->>'$.theme.headingFontId' AS d_head, draft_schema->>'$.theme.bodyFontId' AS d_body,
            published_schema->>'$.theme.fonts.heading.id' AS p_head, published_schema->>'$.theme.fonts.body.id' AS p_body,
            draft_schema->>'$.theme.iconSetId' AS d_icon, published_schema->>'$.theme.icons.id' AS p_icon,
            draft_schema->>'$.theme.paletteId' AS d_pal, published_schema->>'$.theme.palette.id' AS p_pal,
            draft_schema->'$.screens[*].paletteId' AS d_pals, published_schema->'$.screens[*].paletteId' AS p_pals,
            draft_schema->'$.screens[*].widgets[*].type' AS d_types, published_schema->'$.screens[*].widgets[*].type' AS p_types
         FROM app_studio_themes
         WHERE deleted_at IS NULL AND (company_id = :companyId OR company_id IS NULL)
         ORDER BY name`,
        { replacements: { companyId } },
    );
    const map = new Map();
    const add = (kind, value, name) => {
        if (value === null || value === undefined || value === 'null') return;
        const key = `${kind}:${value}`;
        if (!map.has(key)) map.set(key, new Set());
        map.get(key).add(name);
    };
    for (const r of rows) {
        for (const id of [r.d_head, r.d_body, r.p_head, r.p_body]) add('fontId', id, r.name);
        add('iconSetId', r.d_icon, r.name); add('iconSetId', r.p_icon, r.name);
        add('paletteId', r.d_pal, r.name); add('paletteId', r.p_pal, r.name);
        for (const id of [...(parse(r.d_pals) || []), ...(parse(r.p_pals) || [])]) add('paletteId', id, r.name);
        for (const t of [...(parse(r.d_types) || []), ...(parse(r.p_types) || [])]) add('type', t, r.name);
    }
    return (kind, value) => [...(map.get(`${kind}:${value}`) || [])];
};

/** Fingerprint of a draft: tells whether it changed since it was published. */
const designHash = (design) => {
    const { themeVersion: _v, ...rest } = design;
    return crypto.createHash('sha1').update(JSON.stringify(sortKeys(rest))).digest('hex');
};

module.exports = { resolvePalette, parse, toId, ensureBuiltins, listComponents, libraryLook, withLibraryLook, LOOK_IDS, loadContext, loadUsage, designHash };
