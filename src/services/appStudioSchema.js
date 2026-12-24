const ApiError = require('../utils/apiError');
const { readableOn } = require('../utils/contrast');
const {
    COLOR_ROLES, BINDINGS, ACTIONS, ACTION_SINCE, APP_PAGES, MENUS, DEFAULT_MENU_ICONS, TOP_LEVEL, STAGES, BUILTIN_ICON_SET, BUILTIN_ICONS,
} = require('./appStudioCatalog');

/**
 * App Studio design check (2026-12-18; asset library 2026-12-22). The builder (or an
 * imported JSON) sends a design; this is the server-side check before it is stored, so the
 * mobile app never gets an unknown piece, a script, a data: picture or a link to a screen
 * that does not exist. Shape (schemaVersion 1):
 *
 * { schemaVersion: 1, themeId, themeName, themeVersion, category, minAppVersion,
 *   theme: { primaryColor: '#813D4E', fontFamily: 'Inter', headingFontFamily: 'Inter',
 *            headingFontId, bodyFontId, iconSetId, paletteId },
 *   screens: [{ id, name, background: '#FFF9F5', day, paletteId,
 *     widgets: [{ id, type, parentId, visible, dataSource, visibility: { stage },
 *                 action: { type, target }, properties: { ...style and words } }] }] }
 *
 * A Multi Day design (2026-12-24) has one screen per design day: `day` 1..7, all seven, Day 1 the
 * first screen. An app that does not know `day` draws the first screen, so Day 1. `paletteId`
 * gives a screen its own colours in place of the theme's.
 *
 * Widgets are a flat list; `parentId` puts one inside a layout piece. A colour is #RRGGBB
 * (the same in light and dark) or, with a palette chosen, one of its role names ("primary"). Which components and
 * properties exist comes from `ctx` (appStudioContext.js → the component definitions).
 * Two fonts: heading and body (`fontFamily`); a design with only fontFamily uses it for both.
 * Unknown property keys are dropped; numbers are kept inside the definition's limits.
 * In a pasted JSON a setting beside "properties" is moved into it, with a note; what cannot
 * be used is named with its component id instead of being lost without a word.
 *
 *   checkSchema   → { errors, warnings, design }: every problem, in plain words (Import)
 *   withRoleColors → a design from outside: colours it leaves out become palette colours
 *   cleanSchema   → the design, or a 400 with the problems (Save, Publish)
 *   buildSnapshot → the published design: self-contained, with the real values of every id and role
 */

const SCHEMA_VERSION = 1;
const MAX_BYTES = 1024 * 1024;
const MAX_SCREENS = 40;
const MAX_WIDGETS = 250;
const MAX_DEPTH = 12;
const MAX_ERRORS = 50;
/** Design days of a Multi Day theme (homeScreenTemplate.service.js MAX_DAYS). */
const DESIGN_DAYS = 7;

const ROLES = new Set(COLOR_ROLES);
const BUILTIN_ICON_NAMES = new Set(BUILTIN_ICONS);

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const HEX = /^#[0-9a-fA-F]{6}$/;
const FONT = /^[A-Za-z0-9 ]{1,60}$/;
const VERSION = /^\d+\.\d+\.\d+$/;

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const show = (v, n = 40) => (isObj(v) || Array.isArray(v) ? 'an object' : `"${String(v).slice(0, n)}"`);
const blank = (v) => v === undefined || v === null || v === '';

/** What each level may hold. The last ones of a line are in a published design: known, not read. */
const DESIGN_KEYS = new Set(['schemaVersion', 'themeId', 'themeName', 'themeVersion', 'category', 'minAppVersion', 'theme', 'screens', 'name', 'sourceHash']);
const THEME_KEYS = new Set(['primaryColor', 'fontFamily', 'headingFontFamily', 'headingFontId', 'bodyFontId', 'iconSetId', 'paletteId', 'fonts', 'icons', 'palette']);
const SCREEN_KEYS = new Set(['id', 'name', 'background', 'day', 'paletteId', 'widgets', 'colors', 'palette']);
const WIDGET_KEYS = new Set(['id', 'type', 'parentId', 'visible', 'dataSource', 'visibility', 'action', 'properties', 'colors']);
const names = (keys) => `${keys.slice(0, 6).map((k) => show(k)).join(', ')}${keys.length > 6 ? ` and ${keys.length - 6} more` : ''}`;

const MAX_LABEL = 24;
/** 'gallery-2' (the same menu in another event category) → 'gallery'. */
const baseSlug = (slug) => String(slug).replace(/-\d+$/, '');
const isMenu = (slug) => has(MENUS, slug) || has(MENUS, baseSlug(slug));

/** Has this design a screen per day? */
const isDayDesign = (design) => (design?.screens || []).some((s) => s.day);

/** Stops the check: nothing after this point can be read. */
class Stop extends Error {}

const checker = (ctx) => {
    const errors = [];
    const warnings = new Set();
    // The colours of the screen being checked: its own palette, else the theme's.
    let { palette } = ctx;
    const fail = (msg) => {
        errors.push(msg);
        if (errors.length >= MAX_ERRORS) throw new Stop();
    };
    const stop = (msg) => { errors.push(msg); throw new Stop(); };

    const httpsUrl = (raw, where) => {
        const s = String(raw ?? '').trim();
        if (!s) return null;
        if (s.startsWith('data:')) { fail(`${where}: pictures must be uploaded (Assets → Upload), not pasted in.`); return null; }
        let u;
        try { u = new URL(s); } catch { fail(`${where}: the link is not valid.`); return null; }
        if (u.protocol !== 'https:' || s.length > 1000) { fail(`${where}: links must start with https://`); return null; }
        return s;
    };

    /** '#RRGGBB' or a palette role; undefined (with an error) when it is neither. */
    const color = (raw, where) => {
        const s = String(raw);
        if (HEX.test(s)) return s.toUpperCase();
        if (ROLES.has(s)) {
            if (palette) return s;
            fail(`${where}: uses the palette colour "${s}", but this theme has no colour palette. Choose one in Theme settings.`);
            return undefined;
        }
        fail(`${where}: ${show(raw, 20)} is not a colour (#RRGGBB) or a palette colour (${COLOR_ROLES.join(', ')}).`);
        return undefined;
    };

    const icon = (raw, where) => {
        const name = String(raw);
        if (ctx.iconSet ? has(ctx.iconSet.glyphs, name) : BUILTIN_ICON_NAMES.has(name)) return name;
        fail(`${where}: icon ${show(raw)} is not in ${ctx.iconSet ? `the icon library "${ctx.iconSet.name}"` : 'the built-in icons'}.`);
        return undefined;
    };

    /** What a tap does. `strict` = the pieces with a list of items: only real menus and pages. */
    const action = (raw, where, screenIds, strict) => {
        const type = isObj(raw) && raw.type ? String(raw.type) : 'none';
        if (!has(ACTIONS, type)) fail(`${where}: unknown tap action ${show(type, 30)}.`);
        let target = isObj(raw) && raw.target != null ? String(raw.target).trim() : null;
        if (target === '') target = null;
        if (type === 'navigate' && !screenIds.has(target)) fail(`${where}: "Navigate to screen" needs one of this design's screens.`);
        if (type === 'open_app_page' && !has(APP_PAGES, target ?? '')) fail(`${where}: "Open an app page" needs one of ${Object.keys(APP_PAGES).join(', ')}.`);
        if (strict && type === 'open_module' && !isMenu(target ?? '')) fail(`${where}: "Open an event menu" needs one of ${Object.keys(MENUS).join(', ')}.`);
        if (type === 'open_url') target = httpsUrl(target, where);
        if (target && target.length > 300) fail(`${where}: the action target is too long.`);
        return { type, target: type === 'none' || type === 'go_back' ? null : target };
    };

    /** The buttons of a bottom bar or the floating buttons. */
    const items = (p, raw, at, screenIds) => {
        if (!Array.isArray(raw)) { fail(`${at}: must be a list.`); return undefined; }
        if (raw.length < p.min || raw.length > p.max) { fail(`${at}: must have ${p.min} to ${p.max} items; it has ${raw.length}.`); return undefined; }
        const sides = new Set();
        if (raw.filter((x) => x?.raised === true).length > 1) fail(`${at}: only one item can be the raised button.`);
        return raw.map((x, i) => {
            const where = `${at} → item ${i + 1}`;
            if (!isObj(x)) { fail(`${where}: must be an object.`); return null; }
            const out = {};
            if (p.fields.includes('side')) {
                out.side = String(x.side ?? '');
                if (!['left', 'right'].includes(out.side)) fail(`${where}: side must be left or right.`);
                else if (sides.has(out.side)) fail(`${where}: there is already a button on the ${out.side}.`);
                sides.add(out.side);
            }
            if (blank(x.icon)) fail(`${where}: choose an icon.`);
            else out.icon = icon(x.icon, where);
            if (p.fields.includes('activeIcon') && !blank(x.activeIcon)) out.activeIcon = icon(x.activeIcon, `${where} (open page)`);
            const label = isObj(x.label) || Array.isArray(x.label) ? '' : String(x.label ?? '').trim();
            if (!label) fail(`${where}: give it a name.`);
            else if (label.length > MAX_LABEL) fail(`${where}: the name can have at most ${MAX_LABEL} letters.`);
            out.label = label;
            if (p.fields.includes('raised') && x.raised === true) out.raised = true;
            out.action = action(x.action, where, screenIds, true);
            if (has(ACTIONS, out.action.type) && !p.actions.includes(out.action.type)) fail(`${where}: the tap action must be one of ${p.actions.join(', ')}.`);
            const extra = Object.keys(x).filter((k) => !p.fields.includes(k));
            if (extra.length) warnings.add(`${where}: ${extra.slice(0, 5).map((k) => show(k)).join(', ')} is not used; ignored.`);
            return out;
        });
    };

    /** { "<menu slug>": { icon, label? } } or, for short, { "<menu slug>": "<icon>" }. */
    const menuIcons = (raw, at) => {
        if (!isObj(raw)) { fail(`${at}: must be a list of menus, each with its icon.`); return undefined; }
        const out = {};
        for (const [slug, v] of Object.entries(raw)) {
            const where = `${at} → ${slug.slice(0, 40)}`;
            if (!isMenu(slug)) { fail(`${where}: there is no menu with this name. Menus: ${Object.keys(MENUS).join(', ')}.`); continue; }
            const one = isObj(v) ? v : { icon: v };
            if (blank(one.icon)) { fail(`${where}: choose an icon.`); continue; }
            const label = blank(one.label) || isObj(one.label) || Array.isArray(one.label) ? '' : String(one.label).trim();
            if (label.length > MAX_LABEL) fail(`${where}: the name can have at most ${MAX_LABEL} letters.`);
            out[slug] = { icon: icon(one.icon, where), ...(label ? { label } : {}) };
        }
        return out;
    };

    const value = (p, v, at, screenIds) => {
        switch (p.kind) {
        case 'items': return items(p, v, at, screenIds);
        case 'menuIcons': return menuIcons(v, at);
        case 'number': {
            const n = Number(v);
            if (typeof v === 'boolean' || isObj(v) || Array.isArray(v) || !Number.isFinite(n)) { fail(`${at}: must be a number.`); return undefined; }
            return Math.min(p.max ?? Infinity, Math.max(p.min ?? -Infinity, n));
        }
        case 'choice':
            if (!p.options.includes(String(v))) { fail(`${at}: must be one of ${p.options.join(', ')}.`); return undefined; }
            return String(v);
        case 'color': return color(v, at);
        case 'icon': return icon(v, at);
        case 'toggle': return v === true || v === 'true' || v === 1;
        case 'image': return httpsUrl(v, at) ?? undefined;
        default:
            if (isObj(v) || Array.isArray(v)) { fail(`${at}: must be words.`); return undefined; }
            return String(v).slice(0, p.maxLength || 2000);
        }
    };

    const properties = (sent, def, where, screenIds) => {
        const out = {};
        const raw = isObj(sent) ? sent : {};
        for (const p of def.properties) {
            const v = has(raw, p.key) ? raw[p.key] : undefined;
            if (blank(v)) {
                if (p.required) fail(`${where}: add at least one of its ${p.label.toLowerCase()}.`);
                continue;
            }
            const clean = value(p, v, `${where} → ${p.key}`, screenIds);
            if (clean !== undefined) out[p.key] = clean;
        }
        const known = new Set(def.properties.map((p) => p.key));
        const extra = Object.keys(raw).filter((k) => !known.has(k));
        if (extra.length) warnings.add(`"${def.label}" has no setting called ${extra.slice(0, 5).map((k) => `"${k.slice(0, 40)}"`).join(', ')}; ignored.`);
        return out;
    };

    /** Imported only: keys nothing reads are named, so nobody looks for them in the theme. */
    const unread = (obj, known, where) => {
        const extra = Object.keys(obj).filter((k) => !known.has(k));
        if (extra.length) warnings.add(`${where}: ${names(extra)} ${extra.length > 1 ? 'are' : 'is'} not used; ignored.`);
    };

    /** Imported only: settings written beside "properties" go into it. */
    const gather = (w, def, where) => {
        const inside = isObj(w.properties) ? w.properties : {};
        const known = new Set(def.properties.map((p) => p.key));
        const beside = Object.keys(w).filter((k) => !WIDGET_KEYS.has(k));
        if (!isObj(w.properties) && !blank(w.properties)) fail(`${where}: "properties" must be an object with the settings.`);
        if (Array.isArray(w.children) || Array.isArray(w.widgets)) {
            fail(`${where}: components inside a component are not read. List them next to it, each with "parentId": "${w.id}".`);
        }
        const twice = beside.filter((k) => known.has(k) && !blank(inside[k]) && JSON.stringify(inside[k]) !== JSON.stringify(w[k]));
        const moved = beside.filter((k) => known.has(k) && blank(inside[k]) && !blank(w[k]));
        const lost = beside.filter((k) => !known.has(k) && !['children', 'widgets'].includes(k));
        if (twice.length) warnings.add(`${where}: ${names(twice)} is written twice, outside and inside "properties". The one inside is used.`);
        if (moved.length) warnings.add(`${where}: ${names(moved)} ${moved.length > 1 ? 'were' : 'was'} outside "properties"; moved inside.`);
        if (lost.length) warnings.add(`${where}: ${names(lost)} ${lost.length > 1 ? 'are' : 'is'} not used; ignored. Settings belong inside "properties".`);
        return { ...inside, ...Object.fromEntries(moved.map((k) => [k, w[k]])) };
    };

    const themeBlock = (raw) => {
        const theme = isObj(raw) ? raw : {};
        const out = {};
        const primary = String(theme.primaryColor ?? '#813D4E');
        if (!HEX.test(primary)) fail('Theme primary colour must be #RRGGBB.');
        out.primaryColor = primary.toUpperCase();
        const fontFamily = String(theme.fontFamily ?? 'Inter').trim();
        if (!FONT.test(fontFamily)) fail('Theme font is not a font name.');
        const heading = blank(theme.headingFontFamily) ? fontFamily : String(theme.headingFontFamily).trim();
        if (!FONT.test(heading)) fail('Theme heading font is not a font name.');
        // The library font's own name wins, so the two can never disagree.
        out.fontFamily = ctx.fonts.body ? ctx.fonts.body.name : fontFamily;
        out.headingFontFamily = ctx.fonts.heading ? ctx.fonts.heading.name : heading;
        for (const [key, asset, what] of [['headingFontId', ctx.fonts.heading, 'heading font'], ['bodyFontId', ctx.fonts.body, 'body font'], ['iconSetId', ctx.iconSet, 'icon library'], ['paletteId', ctx.palette, 'colour palette']]) {
            if (blank(theme[key])) continue;
            if (!asset) fail(`Theme: the ${what} #${String(theme[key]).slice(0, 20)} is not in the App Studio library.`);
            else out[key] = asset.id;
        }
        return out;
    };

    const widget = (w, i, screenName, ids, screenIds, imported) => {
        if (!isObj(w) || !ID.test(String(w.id ?? ''))) { fail(`Screen ${screenName}: component #${i + 1} has no valid id.`); return null; }
        const where = `Screen ${screenName} → ${w.id}`;
        if (ids.has(w.id)) { fail(`${where}: two components have this id.`); return null; }
        ids.add(w.id);
        const def = ctx.components.get(w.type);
        if (!def) { fail(`${where}: unknown component ${show(w.type, 30)}.`); return null; }
        if (def.status !== 'ready') warnings.add(`"${def.label}" is planned: the app cannot draw it yet, so this design can be saved but not published.`);
        const parentId = blank(w.parentId) ? null : String(w.parentId);
        const dataSource = blank(w.dataSource) ? null : String(w.dataSource);
        if (dataSource !== null && !has(BINDINGS, dataSource)) fail(`${where}: unknown data source ${show(dataSource)}.`);
        const stage = isObj(w.visibility) && w.visibility.stage ? String(w.visibility.stage) : 'all';
        if (!has(STAGES, stage)) fail(`${where}: event stage must be all, pre, during or post.`);
        const tap = action(w.action, where, screenIds, false);
        if (parentId && TOP_LEVEL.has(w.type)) fail(`${where}: "${def.label}" belongs to the page itself; it cannot be inside another component.`);
        return {
            id: w.id,
            type: w.type,
            parentId,
            visible: w.visible !== false,
            dataSource,
            visibility: { stage },
            action: tap,
            properties: properties(imported ? gather(w, def, where) : w.properties, def, where, screenIds),
        };
    };

    /** Every parent must be a layout piece on this screen; no loops, not too deep. */
    const nesting = (widgets, screenName) => {
        const byId = new Map(widgets.map((w) => [w.id, w]));
        for (const w of widgets) {
            let cur = w;
            const seen = new Set();
            while (cur.parentId) {
                if (seen.has(cur.id) || seen.size >= MAX_DEPTH) { fail(`Screen ${screenName} → ${w.id}: components are nested in a loop or too deep.`); break; }
                seen.add(cur.id);
                const parent = byId.get(cur.parentId);
                if (!parent || !ctx.components.get(parent.type)?.can_hold_children) { fail(`Screen ${screenName} → ${w.id}: it sits inside a component that is not a layout.`); break; }
                cur = parent;
            }
        }
    };

    const design = (raw, meta) => {
        let schema = raw;
        if (typeof schema === 'string') {
            try { schema = JSON.parse(schema); } catch { stop('The design is not valid JSON.'); }
        }
        if (!isObj(schema)) stop('The design is missing.');
        if (Buffer.byteLength(JSON.stringify(schema)) > MAX_BYTES) stop('The design is too large (max 1 MB). Upload pictures instead of pasting them.');
        if (Number(schema.schemaVersion ?? SCHEMA_VERSION) !== SCHEMA_VERSION) stop('This design was made by a newer App Studio version.');

        const theme = themeBlock(schema.theme);
        if (meta.imported) {
            unread(schema, DESIGN_KEYS, 'The JSON');
            if (isObj(schema.theme)) unread(schema.theme, THEME_KEYS, 'Theme');
        }
        const screens = Array.isArray(schema.screens) ? schema.screens : [];
        if (!screens.length) stop('The design needs at least one screen.');
        if (screens.length > MAX_SCREENS) stop(`A design can have at most ${MAX_SCREENS} screens.`);
        const screenIds = new Set();
        for (const s of screens) {
            if (!isObj(s) || !ID.test(String(s.id ?? ''))) stop('Every screen needs an id (letters, digits, - and _).');
            if (screenIds.has(s.id)) stop(`Two screens have the id "${s.id}".`);
            screenIds.add(s.id);
        }

        const cleanScreens = screens.map((s) => {
            const name = String(s.name ?? '').trim().slice(0, 120);
            if (!name) fail(`Screen ${s.id}: give the screen a name.`);
            const own = {};
            if (!blank(s.day)) {
                own.day = Number(s.day);
                if (!Number.isInteger(own.day) || own.day < 1 || own.day > DESIGN_DAYS) fail(`Screen ${name}: day must be 1 to ${DESIGN_DAYS}.`);
            }
            palette = ctx.palette;
            if (!blank(s.paletteId)) {
                const chosen = ctx.palettes.get(Number(s.paletteId));
                if (chosen) {
                    palette = chosen;
                    own.paletteId = chosen.id;
                } else fail(`Screen ${name}: the colour palette #${String(s.paletteId).slice(0, 20)} is not in the App Studio library.`);
            }
            const background = color(s.background ?? (meta.imported && palette ? 'background' : '#FFFFFF'), `Screen ${name} → background`);
            if (meta.imported) {
                if (!Array.isArray(s.widgets)) fail(`Screen ${name || s.id}: it has no "widgets" list with its components.`);
                unread(s, SCREEN_KEYS, `Screen ${name || s.id}`);
            }
            const list = Array.isArray(s.widgets) ? s.widgets : [];
            if (list.length > MAX_WIDGETS) stop(`Screen ${name}: at most ${MAX_WIDGETS} components.`);
            const ids = new Set();
            const before = errors.length;
            const widgets = list.map((w, i) => widget(w, i, name, ids, screenIds, meta.imported)).filter(Boolean);
            // With a broken component missing, its children would be reported as well: skip.
            if (errors.length === before) nesting(widgets, name);
            if (widgets.filter((w) => w.type === 'top_buttons').length > 1) fail(`Screen ${name}: only one set of floating buttons fits on a screen.`);
            return { id: s.id, name, ...own, background, widgets };
        });
        const days = cleanScreens.map((s) => s.day).filter((d) => d !== undefined);
        if (days.length) {
            const absent = Array.from({ length: DESIGN_DAYS }, (_, i) => i + 1).filter((d) => !days.includes(d));
            if (absent.length) fail(`A Multi Day design needs a screen for each of the ${DESIGN_DAYS} days. Missing: Day ${absent.join(', ')}.`);
            if (new Set(days).size !== days.length) fail('Two screens are for the same day.');
            if (cleanScreens[0].day !== 1) fail('The first screen of a Multi Day design must be Day 1.');
        }

        return {
            schemaVersion: SCHEMA_VERSION,
            themeId: meta.id ?? (Number(schema.themeId) || null),
            themeName: meta.name ?? String(schema.themeName ?? '').slice(0, 120),
            themeVersion: meta.version ?? (Number(schema.themeVersion) || 0),
            category: meta.category ?? (schema.category ? String(schema.category).slice(0, 80) : null),
            minAppVersion: VERSION.test(String(schema.minAppVersion)) ? String(schema.minAppVersion) : '2.0.0',
            theme,
            screens: cleanScreens,
        };
    };

    return { errors, warnings, design };
};

/**
 * A design from another tool (Import): every colour it leaves out becomes the palette colour
 * that suits it, so it follows dark mode. Written into the design itself: a saved design is
 * never filled, it keeps the look it had. Only with a palette; without one the codes stay.
 */
const withRoleColors = (design, ctx) => {
    if (!design || (!ctx.palette && !design.screens.some((s) => s.paletteId))) return design;
    return {
        ...design,
        screens: design.screens.map((s) => (!ctx.palette && !s.paletteId ? s : {
            ...s,
            widgets: s.widgets.map((w) => {
                const missing = ctx.components.get(w.type).properties.filter((p) => p.kind === 'color' && p.role && w.properties[p.key] === undefined);
                if (!missing.length) return w;
                const properties = { ...w.properties, ...Object.fromEntries(missing.map((p) => [p.key, p.role])) };
                // Words on a filled piece: readable on its own background, whichever was named.
                if (missing.some((p) => p.key === 'color')) {
                    if (HEX.test(properties.background)) properties.color = readableOn(properties.background);
                    else if (properties.background === 'primary') properties.color = 'on_primary';
                    else if (properties.color === 'on_primary') properties.color = 'text';
                }
                return { ...w, properties };
            }),
        })),
    };
};

/** `meta` (the stored row) wins over what was sent for the theme's id, name, category, version. */
const checkSchema = (raw, meta, ctx) => {
    const c = checker(ctx);
    let design = null;
    try { design = c.design(raw, meta || {}); } catch (e) { if (!(e instanceof Stop)) throw e; }
    return { errors: c.errors, warnings: [...c.warnings], design: c.errors.length ? null : design };
};

/** The 400 for a design with problems: the first in the message, all of them in `errors`. */
const designProblem = (errors) => {
    const more = errors.length - 1;
    return ApiError.badRequest(more ? `${errors[0]} (and ${more} more problem${more > 1 ? 's' : ''})` : errors[0], errors);
};

const cleanSchema = (raw, meta, ctx) => {
    const { errors, design } = checkSchema(raw, meta, ctx);
    if (errors.length) throw designProblem(errors);
    return design;
};

const newer = (a, b) => {
    const x = a.split('.').map(Number);
    const y = b.split('.').map(Number);
    const i = x.findIndex((n, k) => n !== y[k]);
    return i >= 0 && x[i] > y[i] ? a : b;
};

/**
 * The published design: self-contained, so the app needs no other lookup and a later edit
 * of a palette, font or icon library cannot change it. A colour keeps its role name in
 * `properties` (a screen: `background`); `colors.light` and, when the palette has dark
 * colours, `colors.dark` next to it hold the real code of every colour, so the app only
 * picks the mode. A plain #RRGGBB is the same in both.
 * `design` must come from cleanSchema with the same `ctx`.
 */
const buildSnapshot = (design, ctx) => {
    const planned = new Map();
    const icons = new Set();
    let minAppVersion = design.minAppVersion;
    const { palette, fonts, iconSet } = ctx;
    const real = (own, mode, values) => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, ROLES.has(v) ? own[mode][v] : v]));
    const modes = (own, values) => ({ light: real(own, 'light', values), ...(own?.dark ? { dark: real(own, 'dark', values) } : {}) });
    const paletteBlock = (p) => ({ id: p.id, name: p.name, version: p.version, light: p.light, dark: p.dark || null });
    const fontBlock = (font, family) => (font ? {
        id: font.id,
        family: font.name,
        version: font.version,
        files: Object.fromEntries(Object.entries(font.files).map(([weight, f]) => [weight, { url: f.url, version: f.version }])),
    } : { id: null, family }); // a basic font, already on the phone

    const drawScreen = (s, own) => ({
        ...s,
        ...(s.paletteId ? { palette: paletteBlock(own) } : {}),
        colors: modes(own, { background: s.background }),
        widgets: s.widgets.map((w) => {
            const def = ctx.components.get(w.type);
            if (def.status !== 'ready') planned.set(def.label, s.name);
            const needs = (version) => { if (version) minAppVersion = newer(version, minAppVersion); };
            needs(def.min_app_version);
            needs(ACTION_SINCE[w.action.type]);
            const props = { ...w.properties };
            // The app must never be left without an icon for a menu the client switches on later.
            if (props.style === 'cards' && w.type === 'menus' && !props.defaultIcon) {
                const known = iconSet ? iconSet.glyphs : Object.fromEntries(BUILTIN_ICONS.map((n) => [n, 1]));
                props.defaultIcon = DEFAULT_MENU_ICONS.find((n) => has(known, n)) || Object.keys(known)[0];
            }
            const used = {};
            for (const p of def.properties) {
                const v = props[p.key];
                if (v === undefined) continue;
                if (p.since && v !== p.default) needs(p.since);
                if (p.kind === 'icon') icons.add(v);
                if (p.kind === 'menuIcons') Object.values(v).forEach((m) => icons.add(m.icon));
                if (p.kind === 'items') {
                    v.forEach((x) => {
                        icons.add(x.icon);
                        if (x.activeIcon) icons.add(x.activeIcon);
                        needs(ACTION_SINCE[x.action.type]);
                    });
                }
                if (p.kind === 'color') used[p.key] = v;
            }
            return { ...w, properties: props, colors: modes(own, used) };
        }),
    });
    const screens = design.screens.map((s) => drawScreen(s, s.paletteId ? ctx.palettes.get(s.paletteId) : palette));
    if (planned.size) {
        const list = [...planned].map(([label, screen]) => `"${label}" (screen ${screen})`).join(', ');
        throw ApiError.badRequest(`Cannot publish yet: the app cannot draw ${list}. Remove ${planned.size > 1 ? 'them' : 'it'}, or mark ${planned.size > 1 ? 'them' : 'it'} Ready in App Studio → Components once the app supports ${planned.size > 1 ? 'them' : 'it'}.`);
    }

    const used = [...icons].sort();
    return {
        ...design,
        minAppVersion,
        theme: {
            primaryColor: palette ? palette.light.primary : design.theme.primaryColor,
            fontFamily: design.theme.fontFamily,
            headingFontFamily: design.theme.headingFontFamily,
            fonts: {
                heading: fontBlock(fonts.heading, design.theme.headingFontFamily),
                body: fontBlock(fonts.body, design.theme.fontFamily),
            },
            icons: iconSet
                ? { source: 'custom', id: iconSet.id, name: iconSet.name, version: iconSet.version, url: iconSet.font_url, glyphs: Object.fromEntries(used.map((n) => [n, iconSet.glyphs[n]])) }
                : { source: 'builtin', name: BUILTIN_ICON_SET, names: used },
            palette: palette ? paletteBlock(palette) : null,
        },
        screens,
    };
};

module.exports = { SCHEMA_VERSION, DESIGN_DAYS, isDayDesign, checkSchema, withRoleColors, designProblem, cleanSchema, buildSnapshot };
