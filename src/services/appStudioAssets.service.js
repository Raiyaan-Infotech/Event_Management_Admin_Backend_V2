const {
    AppStudioFont, AppStudioIconSet, AppStudioPalette, AppStudioComponent, AppStudioLibrary,
} = require('../models');
const crud = require('./crud.service');
const mediaService = require('./media.service');
const ApiError = require('../utils/apiError');
const { assertFont, glyphLookup } = require('../utils/fontFile');
const { parseIconConfig } = require('../utils/iconConfig');
const { readStoredFile } = require('../utils/storedFile');
const { KINDS, GROUPS, COLOR_ROLES, BINDINGS, ACTIONS, BUILTIN_COMPONENTS } = require('./appStudioCatalog');
const { parse, toId, ensureBuiltins, loadUsage } = require('./appStudioContext');

/**
 * App Studio asset library (admin → App Studio → Library, 2026-12-22): fonts, icon
 * libraries, colour palettes, components. List / status / rename / company scoping come
 * from the common CRUD kit; the rules here:
 *   - a file replaced gets a NEW address and version, the old file stays in storage, so a
 *     published theme keeps drawing what it was published with;
 *   - an asset a theme uses (draft or published) cannot be deleted; the answer names the themes.
 */

const HEX = /^#[0-9a-fA-F]{6}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9 ]{0,59}$/;
/** A palette's name is only shown, so "Emerald & Champagne" is fine. */
const PALETTE_NAME = /^[^<>"`\\]{1,60}$/;
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** A family name goes into CSS and into the app: letters, digits and spaces only. */
const checkName = (payload, what, rule = NAME) => {
    if (payload.name === undefined) return;
    payload.name = String(payload.name ?? '').replace(/\s+/g, ' ').trim();
    if (payload.name && !rule.test(payload.name)) throw ApiError.badRequest(`${what} name: use ${rule === NAME ? 'letters, digits and spaces only' : 'plain words'} (at most 60).`);
};

const upload = (file, folder, companyId) => mediaService.upload(file, { folder }, companyId);

/** Ids of the rows that are part of the project library now. */
const libraryRows = async (kind, companyId) => {
    const lib = kind === 'type' ? null : await AppStudioLibrary.findOne({ where: { company_id: companyId } });
    if (!lib) return new Set();
    const items = parse(lib.items);
    const current = (group) => Object.values(group).filter((x) => x.current).map((x) => x.id);
    return new Set({ fontId: current(items.fonts), paletteId: current(items.palettes), iconSetId: [lib.icon_set_id] }[kind] || []);
};

/** crud.build + "used by" on every list row + the in-use check on delete. */
const build = (cfg, { kind, keyOf = (r) => r.id, title, jsonFields = [], beforeRemove, extend }) => {
    const plain = (r) => {
        const p = r.toJSON ? r.toJSON() : { ...r };
        for (const f of jsonFields) if (p[f] !== undefined) p[f] = parse(p[f]);
        return p;
    };
    return crud.build({
        ...cfg,
        moduleSlug: undefined, // no approval step for App Studio
        notFound: `${title} not found`,
        reload: true,
        decorateList: async (rows) => {
            if (!rows.length) return rows;
            const [usedBy, inLibrary] = await Promise.all([loadUsage(rows[0].company_id), libraryRows(kind, rows[0].company_id)]);
            return rows.map((r) => ({ ...plain(r), used_by: usedBy(kind, keyOf(r)), in_library: inLibrary.has(r.id) }));
        },
        extend: (base) => {
            // A copy: the methods returned here replace the kit's own on `base` itself.
            const kit = { ...base };
            const load = async (id, companyId) => {
                const row = toId(id) && await cfg.Model.findOne({ where: { id: toId(id), company_id: companyId } });
                if (!row) throw ApiError.notFound(`${title} not found`);
                return row;
            };
            const remove = async (id, userId, companyId) => {
                const row = await load(id, companyId);
                if (beforeRemove) beforeRemove(row);
                if ((await libraryRows(kind, companyId)).has(row.id)) {
                    throw ApiError.badRequest(`${title} "${row.name}" belongs to the project library, so it cannot be deleted. Switch it off to hide it from the builder.`);
                }
                const names = (await loadUsage(companyId))(kind, keyOf(row));
                if (names.length) {
                    const list = names.slice(0, 5).map((n) => `"${n}"`).join(', ') + (names.length > 5 ? ` and ${names.length - 5} more` : '');
                    throw ApiError.conflict(`${title} "${row.name || row.label}" is used by ${names.length === 1 ? 'the theme' : 'the themes'} ${list}. Change ${names.length === 1 ? 'it' : 'them'} first (and publish again if it is live), then delete.`);
                }
                return kit.deleteById(id, userId, companyId);
            };
            return {
                getById: async (id, companyId) => plain(await load(id, companyId)),
                deleteById: remove,
                remove,
                ...(extend ? extend(kit, { load, plain }) : {}),
            };
        },
    });
};

/* ----------------------------------------------------------------- fonts -- */

const WEIGHTS = ['400', '500', '700'];

const fonts = build({
    Model: AppStudioFont,
    modelName: 'AppStudioFont',
    writable: ['name', 'is_active', 'files', 'version', 'license_confirmed_at', 'license_confirmed_by'],
    sortableFields: ['name', 'created_at', 'updated_at'],
    defaultSort: { sort_by: 'name', sort_order: 'ASC' },
    name: { required: 'Font name is required', duplicate: (n) => `A font named "${n}" already exists.` },
    beforeSave: async (p) => checkName(p, 'Font'),
}, {
    kind: 'fontId',
    title: 'Font',
    jsonFields: ['files'],
    extend: (kit, { load, plain }) => {
        /** New files only; `version` = the version they belong to. */
        const store = async (files, version, companyId) => {
            const given = WEIGHTS.filter((w) => files[`file_${w}`]?.[0]);
            for (const w of given) assertFont(files[`file_${w}`][0], `Weight ${w}`);
            const done = await Promise.all(given.map(async (w) => {
                const f = files[`file_${w}`][0];
                const saved = await upload(f, 'app-studio-fonts', companyId);
                return [w, { url: saved.url, name: String(f.originalname).slice(0, 200), size: f.size, version }];
            }));
            return Object.fromEntries(done);
        };
        const licence = (body, userId) => {
            if (!['1', 'true'].includes(String(body.license_confirmed))) {
                throw ApiError.badRequest('Please confirm that you may use this font inside a mobile app.');
            }
            return { license_confirmed_at: new Date(), license_confirmed_by: userId };
        };
        const checkFree = async (name, companyId, exceptId) => {
            const row = await AppStudioFont.findOne({ where: { name, company_id: companyId }, attributes: ['id'] });
            if (row && row.id !== exceptId) throw ApiError.badRequest(`A font named "${name}" already exists.`);
        };
        return {
            create: async (body, files, userId, companyId) => {
                const payload = { name: body.name ?? '' };
                checkName(payload, 'Font');
                if (!payload.name) throw ApiError.badRequest('Font name is required');
                if (!files.file_400?.[0]) throw ApiError.badRequest('Add the Regular (400) font file.');
                const agreed = licence(body, userId);
                await checkFree(payload.name, companyId); // before anything is stored
                return plain(await kit.create({ ...payload, ...agreed, files: await store(files, 1, companyId), version: 1 }, userId, companyId));
            },
            update: async (id, body, files, userId, companyId) => {
                const row = await load(id, companyId);
                const patch = {};
                if (body.name !== undefined) patch.name = body.name;
                if (body.is_active !== undefined) patch.is_active = Number(body.is_active) ? 1 : 0;
                const removed = WEIGHTS.filter((w) => w !== '400' && String(body[`remove_${w}`]) === '1');
                const replacing = WEIGHTS.some((w) => files[`file_${w}`]?.[0]);
                if (replacing || removed.length) {
                    if (replacing) Object.assign(patch, licence(body, userId));
                    patch.version = row.version + 1;
                    const kept = { ...parse(row.files) };
                    for (const w of removed) delete kept[w];
                    patch.files = { ...kept, ...await store(files, patch.version, companyId) };
                }
                return plain(await kit.update(id, patch, userId, companyId));
            },
            /** The bytes of one weight, for the admin's phone preview (public: see the route). */
            readFile: async (id, weight) => {
                const row = toId(id) && await AppStudioFont.findByPk(toId(id));
                const file = row && WEIGHTS.includes(weight) ? parse(row.files)[weight] : null;
                if (!file) throw ApiError.notFound('Font not found.');
                return readStoredFile(file.url);
            },
        };
    },
});

/* ------------------------------------------------------------ icon sets -- */

/** Both files of an icon library, checked against each other: { font, format, glyphs }. */
const readIconFiles = (files) => {
    const font = files.font?.[0];
    const config = files.config?.[0];
    if (!font || !config) throw ApiError.badRequest('Add both files: the icon font (.ttf / .otf) and its config file (.json).');
    assertFont(font, 'Icon font');
    const { format, glyphs } = parseIconConfig(config.buffer);
    const hasGlyph = glyphLookup(font.buffer);
    const missing = Object.keys(glyphs).filter((n) => !hasGlyph(glyphs[n]));
    if (missing.length) {
        throw ApiError.badRequest(`The font and the config file do not belong together: ${missing.length} icon${missing.length > 1 ? 's are' : ' is'} not in the font (${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ', …' : ''}).`);
    }
    return { font, format, glyphs };
};

const iconSets = build({
    Model: AppStudioIconSet,
    modelName: 'AppStudioIconSet',
    writable: ['name', 'is_active', 'font_url', 'font_name', 'config_format', 'glyphs', 'icon_count', 'version'],
    sortableFields: ['name', 'created_at', 'updated_at'],
    defaultSort: { sort_by: 'name', sort_order: 'ASC' },
    name: { required: 'Icon library name is required', duplicate: (n) => `An icon library named "${n}" already exists.` },
    beforeSave: async (p) => checkName(p, 'Icon library'),
}, {
    kind: 'iconSetId',
    title: 'Icon library',
    extend: (kit, { load, plain }) => {
        const store = async ({ font, format, glyphs }, companyId) => ({
            font_url: (await upload(font, 'app-studio-icons', companyId)).url,
            font_name: String(font.originalname).slice(0, 200),
            config_format: format,
            glyphs,
            icon_count: Object.keys(glyphs).length,
        });
        return {
            create: async (body, files, userId, companyId) => {
                const payload = { name: body.name ?? '' };
                checkName(payload, 'Icon library');
                if (!payload.name) throw ApiError.badRequest('Icon library name is required');
                const parsed = readIconFiles(files);
                if (await AppStudioIconSet.findOne({ where: { name: payload.name, company_id: companyId }, attributes: ['id'] })) {
                    throw ApiError.badRequest(`An icon library named "${payload.name}" already exists.`);
                }
                return plain(await kit.create({ ...payload, ...await store(parsed, companyId), version: 1 }, userId, companyId));
            },
            update: async (id, body, files, userId, companyId) => {
                const row = await load(id, companyId);
                const patch = {};
                if (body.name !== undefined) patch.name = body.name;
                if (body.is_active !== undefined) patch.is_active = Number(body.is_active) ? 1 : 0;
                if (files.font?.[0] || files.config?.[0]) {
                    Object.assign(patch, await store(readIconFiles(files), companyId), { version: row.version + 1 });
                }
                return plain(await kit.update(id, patch, userId, companyId));
            },
            getGlyphs: async (id, companyId) => {
                await load(id, companyId);
                return parse((await AppStudioIconSet.scope('full').findByPk(toId(id), { attributes: ['glyphs'] })).glyphs);
            },
            readFile: async (id) => {
                const row = toId(id) && await AppStudioIconSet.findByPk(toId(id));
                if (!row) throw ApiError.notFound('Icon library not found.');
                return readStoredFile(row.font_url);
            },
        };
    },
});

/* ------------------------------------------------------------- palettes -- */

/** Every role as #RRGGBB; on_primary may be left out (then it is worked out when read). */
const cleanColors = (raw, mode) => {
    if (!isObj(raw)) throw ApiError.badRequest(`Give the ${mode} colours.`);
    const roles = COLOR_ROLES.filter((role) => role !== 'on_primary' || raw.on_primary);
    return Object.fromEntries(roles.map((role) => {
        const v = typeof raw[role] === 'string' ? raw[role].trim() : '';
        if (!HEX.test(v)) throw ApiError.badRequest(`${mode === 'dark' ? 'Dark' : 'Light'} ${role}: give a colour as #RRGGBB.`);
        return [role, v.toUpperCase()];
    }));
};
const sameColors = (a, b) => (!a || !b ? !a === !b : COLOR_ROLES.every((r) => a[r] === b[r]));

const palettes = build({
    Model: AppStudioPalette,
    modelName: 'AppStudioPalette',
    writable: ['name', 'light', 'dark', 'is_active'],
    sortableFields: ['name', 'created_at', 'updated_at'],
    defaultSort: { sort_by: 'name', sort_order: 'ASC' },
    name: { required: 'Palette name is required', duplicate: (n) => `A palette named "${n}" already exists.` },
    beforeSave: async (p, { row, isCreate }) => {
        checkName(p, 'Palette', PALETTE_NAME);
        if (isCreate || p.light !== undefined) p.light = cleanColors(p.light, 'light');
        if (p.dark !== undefined) p.dark = p.dark === null ? null : cleanColors(p.dark, 'dark');
        const changed = row && ((p.light && !sameColors(p.light, parse(row.light))) || (p.dark !== undefined && !sameColors(p.dark, parse(row.dark))));
        if (changed) p.version = row.version + 1;
        if (p.is_active !== undefined) p.is_active = Number(p.is_active) ? 1 : 0;
    },
}, { kind: 'paletteId', title: 'Palette', jsonFields: ['light', 'dark'] });

/* ----------------------------------------------------------- components -- */

const TYPE = /^[a-z][a-z0-9_]{1,39}$/;
const PROP = /^[a-z][A-Za-z0-9]{0,39}$/;
// Keys the builder itself keeps on a component.
const RESERVED = new Set(['id', 'type', 'parentId', 'binding', 'dataSource', 'action', 'target', 'stage', 'visible', 'visibility', 'properties', 'constructor', 'prototype']);

const cleanDefault = (p, v, at) => {
    if (v === undefined || v === null || v === '') return undefined;
    if (p.kind === 'number') {
        const n = Number(v);
        if (!Number.isFinite(n) || n < p.min || n > p.max) throw ApiError.badRequest(`${at}: the default must be a number from ${p.min} to ${p.max}.`);
        return n;
    }
    if (p.kind === 'color') {
        if (!HEX.test(String(v))) throw ApiError.badRequest(`${at}: the default must be a colour (#RRGGBB).`);
        return String(v).toUpperCase();
    }
    if (p.kind === 'choice') {
        if (!p.options.includes(String(v))) throw ApiError.badRequest(`${at}: the default must be one of the choices.`);
        return String(v);
    }
    if (p.kind === 'toggle') return v === true || v === 'true' || v === 1;
    if (p.kind === 'text') return String(v).slice(0, p.maxLength);
    return undefined; // pictures and icons have no default: they depend on the theme
};

const cleanProperties = (raw) => {
    if (!Array.isArray(raw)) throw ApiError.badRequest('Give the component\'s settings as a list.');
    if (raw.length > 60) throw ApiError.badRequest('A component can have at most 60 settings.');
    const keys = new Set();
    return raw.map((x, i) => {
        const key = String(x?.key ?? '').trim();
        const at = `Setting ${key || i + 1}`;
        if (!PROP.test(key)) throw ApiError.badRequest(`${at}: the key starts with a small letter, then letters and digits only (e.g. glowColor).`);
        if (RESERVED.has(key)) throw ApiError.badRequest(`${at}: this word is used by App Studio itself. Choose another key.`);
        if (keys.has(key)) throw ApiError.badRequest(`${at}: two settings have this key.`);
        keys.add(key);
        if (!KINDS.includes(x.kind)) throw ApiError.badRequest(`${at}: the kind must be one of ${KINDS.join(', ')}.`);
        const p = {
            key, label: text(x.label, 60) || key, kind: x.kind, group: GROUPS.includes(x.group) ? x.group : 'Appearance',
        };
        if (p.kind === 'number') {
            p.min = Number(x.min ?? 0);
            p.max = Number(x.max ?? 100);
            if (![p.min, p.max].every((n) => Number.isFinite(n) && Math.abs(n) <= 10000) || p.min >= p.max) {
                throw ApiError.badRequest(`${at}: the smallest value must be below the largest (both within -10000 to 10000).`);
            }
        }
        if (p.kind === 'choice') {
            p.options = [...new Set((Array.isArray(x.options) ? x.options : []).map((o) => text(o, 40)).filter(Boolean))];
            if (p.options.length < 2 || p.options.length > 30) throw ApiError.badRequest(`${at}: give 2 to 30 choices.`);
        }
        if (p.kind === 'text') p.maxLength = Math.min(2000, Math.max(1, Math.round(Number(x.max_length ?? x.maxLength)) || 200));
        const def = cleanDefault(p, x.default, at);
        if (def !== undefined) p.default = def;
        return p;
    });
};

const cleanBehaviour = (raw) => {
    const b = isObj(raw) ? raw : {};
    const dataSource = b.data_source ?? b.dataSource ?? null;
    if (dataSource && !has(BINDINGS, dataSource)) throw ApiError.badRequest('Pick a data source from the list.');
    const action = b.action || 'none';
    if (!has(ACTIONS, action)) throw ApiError.badRequest('Pick a tap action from the list.');
    return { dataSource: dataSource || null, action, target: null };
};

const components = build({
    Model: AppStudioComponent,
    modelName: 'AppStudioComponent',
    writable: ['type_key', 'label', 'category', 'description', 'properties', 'behaviour', 'can_hold_children', 'min_app_version', 'status', 'is_active'],
    searchFields: ['label', 'type_key', 'category'],
    sortableFields: ['sort_order', 'label', 'created_at', 'updated_at'],
    defaultSort: { sort_by: 'sort_order', sort_order: 'ASC' },
    deleteUniqueFields: ['type_key'],
    // `status` is ready / planned here; base.service would read ?status= as well.
    listWhere: (q) => (['ready', 'planned'].includes(q.status) ? { status: q.status } : {}),
    beforeSave: async (p, { row, companyId, isCreate }) => {
        if (isCreate) {
            p.type_key = String(p.type_key ?? '').trim();
            if (!TYPE.test(p.type_key)) throw ApiError.badRequest('Component type: small letters, digits and _ only, starting with a letter (e.g. dress_code).');
            await ensureBuiltins(companyId);
            const clash = await AppStudioComponent.findOne({ where: { company_id: companyId, type_key: p.type_key }, attributes: ['id'] });
            if (clash) throw ApiError.badRequest(`A component with the type "${p.type_key}" already exists.`);
        } else {
            delete p.type_key; // saved designs name it
        }
        for (const [key, what, max] of [['label', 'Component name', 60], ['category', 'Group', 60]]) {
            if (isCreate || p[key] !== undefined) {
                p[key] = text(p[key], max);
                if (!p[key]) throw ApiError.badRequest(`${what} is required`);
            }
        }
        if (p.description !== undefined) p.description = text(p.description, 300) || null;
        if (row?.is_builtin) {
            // A built-in keeps its settings, limits and status; only the starting values change.
            for (const k of ['behaviour', 'can_hold_children', 'min_app_version', 'status']) delete p[k];
            if (p.properties !== undefined) {
                const given = new Map((Array.isArray(p.properties) ? p.properties : []).map((x) => [x?.key, x]));
                p.properties = parse(row.properties).map((own) => {
                    if (!given.has(own.key)) return own;
                    const { default: _old, ...rest } = own;
                    const def = cleanDefault(rest, given.get(own.key).default, own.label);
                    if (def === own.default) return own;
                    // The admin's own colour instead of the palette's; back at ours, the palette's again.
                    const code = BUILTIN_COMPONENTS.find((c) => c.type_key === row.type_key)?.properties.find((x) => x.key === own.key);
                    if (code && def === code.default) return code;
                    delete rest.role;
                    return def === undefined ? rest : { ...rest, default: def };
                });
            }
        } else {
            if (isCreate || p.properties !== undefined) p.properties = cleanProperties(p.properties ?? []);
            if (isCreate || p.behaviour !== undefined) p.behaviour = cleanBehaviour(p.behaviour);
            if (p.can_hold_children !== undefined) p.can_hold_children = Number(p.can_hold_children) ? 1 : 0;
            if (p.min_app_version !== undefined && !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(String(p.min_app_version))) throw ApiError.badRequest('App version: write it as 2.1.0.');
            if (p.status !== undefined && !['ready', 'planned'].includes(p.status)) throw ApiError.badRequest('Status must be ready or planned.');
        }
        if (p.is_active !== undefined) p.is_active = Number(p.is_active) ? 1 : 0;
    },
}, {
    kind: 'type',
    keyOf: (r) => r.type_key,
    title: 'Component',
    jsonFields: ['properties', 'behaviour'],
    beforeRemove: (row) => {
        if (row.is_builtin) throw ApiError.badRequest('Built-in components cannot be deleted. Switch it off to hide it from the builder.');
    },
    extend: (kit, { load, plain }) => ({
        getAll: async (query, companyId) => {
            await ensureBuiltins(companyId);
            const { status, ...rest } = query;
            // The kit's list reads `status` twice (its own filter too): hand it over once.
            return kit.getAll(['ready', 'planned'].includes(status) ? query : rest, companyId);
        },
        setDart: async (id, file, userId, companyId) => {
            const row = await load(id, companyId);
            if (!file) throw ApiError.badRequest('Choose a .dart file.');
            await AppStudioComponent.update(
                { dart_name: String(file.originalname).replace(/[^A-Za-z0-9._-]/g, '_').slice(-120), dart_source: file.buffer.toString('utf8'), updated_by: userId },
                { where: { id: row.id } },
            );
            return plain(await load(id, companyId));
        },
        removeDart: async (id, userId, companyId) => {
            const row = await load(id, companyId);
            await AppStudioComponent.update({ dart_name: null, dart_source: null, updated_by: userId }, { where: { id: row.id } });
            return plain(await load(id, companyId));
        },
        getDart: async (id, companyId) => {
            await load(id, companyId);
            const row = await AppStudioComponent.scope('full').findByPk(toId(id), { attributes: ['dart_name', 'dart_source'] });
            if (!row.dart_name) throw ApiError.notFound('This component has no .dart file.');
            return { name: row.dart_name, source: row.dart_source };
        },
    }),
});

module.exports = { fonts, iconSets, palettes, components, WEIGHTS, NAME, readIconFiles, cleanColors, sameColors };
