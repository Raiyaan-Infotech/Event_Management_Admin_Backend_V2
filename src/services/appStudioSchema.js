const ApiError = require('../utils/apiError');

/**
 * App Studio design check (2026-12-18). The admin's App Studio builder saves its
 * "Flutter JSON schema"; this is the server-side check before it is stored, so the
 * mobile app (which draws it) never gets an unknown piece, a script, a data: picture
 * or a link to a screen that does not exist. Shape (schemaVersion 1):
 *
 * { schemaVersion: 1, themeId, themeName, themeVersion, category, minAppVersion,
 *   theme: { primaryColor: '#813D4E', fontFamily: 'Inter' },
 *   screens: [{ id, name, background: '#FFF9F5',
 *     widgets: [{ id, type, parentId, visible, dataSource, visibility: { stage },
 *                 action: { type, target }, properties: { ...style and words } }] }] }
 *
 * Widgets are a flat list; `parentId` puts one inside a layout piece. Unknown property
 * keys are dropped; numbers are kept inside the builder's own limits.
 */

const SCHEMA_VERSION = 1;
const MAX_BYTES = 1024 * 1024;
const MAX_SCREENS = 40;
const MAX_WIDGETS = 250;
const MAX_DEPTH = 12;

const TYPES = new Set([
    'text', 'image', 'button', 'icon', 'divider', 'spacer',
    'container', 'row', 'column', 'grid', 'card', 'carousel',
    'hero', 'countdown', 'agenda', 'menus', 'venue', 'guests', 'gallery', 'wishes', 'qr', 'speakers', 'rsvp', 'video',
    'header', 'bottom', 'profile', 'announcement',
]);
const PARENTS = new Set(['container', 'row', 'column', 'grid', 'card', 'carousel']);
const BINDINGS = new Set([
    'event.details', 'event.name', 'event.bannerImage', 'event.startDateTime', 'event.agenda', 'event.venue',
    'event.gallery', 'event.participants', 'event.speakers', 'event.announcements', 'event.wishes',
    'participant.profile', 'participant.enabledMenus', 'participant.eventPass',
]);
const ACTIONS = new Set(['none', 'navigate', 'open_module', 'open_url', 'share', 'show_dialog']);
const STAGES = new Set(['all', 'pre', 'during', 'post']);

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const HEX = /^#[0-9a-fA-F]{6}$/;
const FONT = /^[A-Za-z0-9 ]{1,60}$/;

/** Property allow-list → [kind, min, max] (numbers) or [kind, list / max length]. */
const PROPS = {
    width: ['enum', ['fill', 'half', 'fit']],
    height: ['num', 0, 500],
    padding: ['num', 0, 500],
    margin: ['num', 0, 500],
    radius: ['num', 0, 100],
    borderWidth: ['num', 0, 10],
    fontSize: ['num', 8, 48],
    opacity: ['num', 10, 100],
    columns: ['num', 2, 5],
    background: ['hex'],
    color: ['hex'],
    borderColor: ['hex'],
    fontWeight: ['enum', ['300', '400', '500', '600', '700', '800']],
    align: ['enum', ['left', 'center', 'right']],
    shadow: ['bool'],
    title: ['str', 200],
    text: ['str', 2000],
    subtitle: ['str', 300],
    asset: ['url'],
};

const bad = (msg) => ApiError.badRequest(msg);
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

const httpsUrl = (raw, where) => {
    const s = String(raw ?? '').trim();
    if (!s) return null;
    if (s.startsWith('data:')) throw bad(`${where}: pictures must be uploaded (Assets → Upload), not pasted in.`);
    let u;
    try { u = new URL(s); } catch { throw bad(`${where}: the link is not valid.`); }
    if (u.protocol !== 'https:' || s.length > 1000) throw bad(`${where}: links must start with https://`);
    return s;
};

const cleanProps = (raw, where) => {
    const out = {};
    if (!isObj(raw)) return out;
    for (const [key, rule] of Object.entries(PROPS)) {
        const v = raw[key];
        if (v === undefined || v === null || v === '') continue;
        const at = `${where} → ${key}`;
        if (rule[0] === 'num') {
            const n = Number(v);
            if (!Number.isFinite(n)) throw bad(`${at}: must be a number.`);
            out[key] = Math.min(rule[2], Math.max(rule[1], n));
        } else if (rule[0] === 'enum') {
            if (!rule[1].includes(String(v))) throw bad(`${at}: must be one of ${rule[1].join(', ')}.`);
            out[key] = String(v);
        } else if (rule[0] === 'hex') {
            if (!HEX.test(String(v))) throw bad(`${at}: "${String(v).slice(0, 20)}" is not a colour (#RRGGBB).`);
            out[key] = String(v).toUpperCase();
        } else if (rule[0] === 'bool') {
            out[key] = v === true || v === 'true' || v === 1;
        } else if (rule[0] === 'str') {
            out[key] = String(v).slice(0, rule[1]);
        } else if (rule[0] === 'url') {
            out[key] = httpsUrl(v, at);
        }
    }
    return out;
};

/**
 * Checks and cleans a design. `meta` (the stored row) wins over what the builder
 * sent for the theme's id, name, category and version.
 * Throws 400 with a plain message naming the screen / piece.
 */
const cleanSchema = (raw, meta = {}) => {
    let schema = raw;
    if (typeof schema === 'string') {
        try { schema = JSON.parse(schema); } catch { throw bad('The design is not valid JSON.'); }
    }
    if (!isObj(schema)) throw bad('The design is missing.');
    if (Buffer.byteLength(JSON.stringify(schema)) > MAX_BYTES) throw bad('The design is too large (max 1 MB). Upload pictures instead of pasting them.');
    if (Number(schema.schemaVersion ?? SCHEMA_VERSION) !== SCHEMA_VERSION) throw bad('This design was made by a newer App Studio version.');

    const theme = isObj(schema.theme) ? schema.theme : {};
    const primaryColor = String(theme.primaryColor ?? '#813D4E');
    if (!HEX.test(primaryColor)) throw bad('Theme primary colour must be #RRGGBB.');
    const fontFamily = String(theme.fontFamily ?? 'Inter').trim();
    if (!FONT.test(fontFamily)) throw bad('Theme font is not a font name.');

    const screens = Array.isArray(schema.screens) ? schema.screens : [];
    if (!screens.length) throw bad('The design needs at least one screen.');
    if (screens.length > MAX_SCREENS) throw bad(`A design can have at most ${MAX_SCREENS} screens.`);

    const screenIds = new Set();
    for (const s of screens) {
        if (!isObj(s) || !ID.test(String(s.id ?? ''))) throw bad('Every screen needs an id (letters, digits, - and _).');
        if (screenIds.has(s.id)) throw bad(`Two screens have the id "${s.id}".`);
        screenIds.add(s.id);
    }

    const cleanScreens = screens.map((s) => {
        const name = String(s.name ?? '').trim().slice(0, 120);
        if (!name) throw bad(`Screen ${s.id}: give the screen a name.`);
        const background = String(s.background ?? '#FFFFFF');
        if (!HEX.test(background)) throw bad(`Screen ${name}: background must be #RRGGBB.`);
        const list = Array.isArray(s.widgets) ? s.widgets : [];
        if (list.length > MAX_WIDGETS) throw bad(`Screen ${name}: at most ${MAX_WIDGETS} components.`);

        const ids = new Set();
        const widgets = list.map((w, i) => {
            if (!isObj(w) || !ID.test(String(w.id ?? ''))) throw bad(`Screen ${name}: component #${i + 1} has no valid id.`);
            const where = `Screen ${name} → ${w.id}`;
            if (ids.has(w.id)) throw bad(`${where}: two components have this id.`);
            ids.add(w.id);
            if (!TYPES.has(w.type)) throw bad(`${where}: unknown component "${String(w.type).slice(0, 30)}".`);
            const parentId = w.parentId === null || w.parentId === undefined || w.parentId === '' ? null : String(w.parentId);
            const dataSource = w.dataSource === null || w.dataSource === undefined || w.dataSource === '' ? null : String(w.dataSource);
            if (dataSource !== null && !BINDINGS.has(dataSource)) throw bad(`${where}: unknown data source "${dataSource.slice(0, 40)}".`);
            const stage = isObj(w.visibility) && w.visibility.stage ? String(w.visibility.stage) : 'all';
            if (!STAGES.has(stage)) throw bad(`${where}: event stage must be all, pre, during or post.`);
            const actionType = isObj(w.action) && w.action.type ? String(w.action.type) : 'none';
            if (!ACTIONS.has(actionType)) throw bad(`${where}: unknown tap action "${actionType.slice(0, 30)}".`);
            let target = isObj(w.action) && w.action.target != null ? String(w.action.target).trim() : null;
            if (target === '') target = null;
            if (actionType === 'navigate' && !screenIds.has(target)) throw bad(`${where}: "Navigate to screen" needs one of this design's screens.`);
            if (actionType === 'open_url') target = httpsUrl(target, where);
            if (target && target.length > 300) throw bad(`${where}: the action target is too long.`);
            return {
                id: w.id,
                type: w.type,
                parentId,
                visible: w.visible !== false,
                dataSource,
                visibility: { stage },
                action: { type: actionType, target: actionType === 'none' ? null : target },
                properties: cleanProps(w.properties, where),
            };
        });

        // Every parent must be a layout piece on this screen; no loops, not too deep.
        const byId = new Map(widgets.map((w) => [w.id, w]));
        for (const w of widgets) {
            let cur = w;
            const seen = new Set();
            while (cur.parentId) {
                if (seen.has(cur.id) || seen.size >= MAX_DEPTH) throw bad(`Screen ${name} → ${w.id}: components are nested in a loop or too deep.`);
                seen.add(cur.id);
                const parent = byId.get(cur.parentId);
                if (!parent || !PARENTS.has(parent.type)) throw bad(`Screen ${name} → ${w.id}: it sits inside a component that is not a layout.`);
                cur = parent;
            }
        }
        return { id: s.id, name, background: background.toUpperCase(), widgets };
    });

    return {
        schemaVersion: SCHEMA_VERSION,
        themeId: meta.id ?? (Number(schema.themeId) || null),
        themeName: meta.name ?? String(schema.themeName ?? '').slice(0, 120),
        themeVersion: meta.version ?? (Number(schema.themeVersion) || 0),
        category: meta.category ?? (schema.category ? String(schema.category).slice(0, 80) : null),
        minAppVersion: /^\d+\.\d+\.\d+$/.test(String(schema.minAppVersion)) ? String(schema.minAppVersion) : '2.0.0',
        theme: { primaryColor: primaryColor.toUpperCase(), fontFamily },
        screens: cleanScreens,
    };
};

module.exports = { SCHEMA_VERSION, cleanSchema };
