const crypto = require('crypto');
const path = require('path');
const ApiError = require('../utils/apiError');
const { openZip } = require('../utils/zipFile');
const { assertFont, fontFamily } = require('../utils/fontFile');
const { NAME, WEIGHTS, readIconFiles, cleanColors } = require('./appStudioAssets.service');

/**
 * What is in a project library ZIP (2026-12-23). The ZIP, in a folder of its own or not:
 *   library.json                 { name, version, schemaVersion: 1, project?, defaultPreset?, components: [types], files? }
 *   fonts/heading/, fonts/body/  Regular (400), Medium (500), Bold (700) as .ttf / .otf
 *   icons/                       one icon font + config.json (Fontello) or selection.json (IcoMoon)
 *   tokens/palettes/*.json       the colour sets { name, light, dark }; tokens/palette.json = the default one
 *   schema/components.json       the components' settings
 * Everything else, the Dart code included, is not opened. Every problem is collected in plain
 * words, so the admin sees all of them at once; nothing is saved here.
 */

const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
const TYPE = /^[a-z][a-z0-9_]{0,39}$/;
const KEY = /^[A-Za-z0-9][A-Za-z0-9 &_-]{0,59}$/;
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex');
const words = (v, max) => (typeof v === 'string' ? v.replace(/[<>\s]+/g, ' ').trim().slice(0, max) : '');
/** A text or a number as text; anything else (an object, a list) = ''. */
const text = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
const MAX_PALETTES = 30;
const isFont = (n) => /\.(ttf|otf)$/i.test(n);

const weightOf = (file) => {
    const m = /(?:^|[^a-z0-9])(regular|400|medium|500|bold|700)$/i.exec(path.posix.basename(file).replace(/\.\w+$/, ''));
    return m ? { regular: '400', medium: '500', bold: '700' }[m[1].toLowerCase()] || m[1] : null;
};

/** library.json at the top, or inside the one folder everything is in. */
const findRoot = (names) => {
    const found = names.filter((n) => /^([^/]+\/)?library\.json$/.test(n));
    if (!found.length) throw ApiError.badRequest('This is not a UI library ZIP: it has no library.json. Choose the library ZIP of the project.');
    if (found.length > 1 && !found.includes('library.json')) throw ApiError.badRequest('The ZIP holds more than one library. Upload one library at a time.');
    return found.includes('library.json') ? '' : found[0].slice(0, -'library.json'.length);
};

const readLibraryZip = (file) => {
    const zip = openZip(file.buffer);
    const names = zip.names.filter((n) => !/(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$)/.test(n));
    const root = findRoot(names);
    const files = names.filter((n) => n.startsWith(root)).map((n) => n.slice(root.length));
    const problems = [];
    const notes = [];
    /** Runs one part; its problem goes on the list and the rest is still checked. */
    const part = (fn) => {
        try { return fn(); } catch (e) {
            if (!(e instanceof ApiError)) throw e;
            problems.push(e.message);
            return null;
        }
    };
    const fail = (msg) => { throw ApiError.badRequest(msg); };
    const bytes = (name) => zip.read(root + name) ?? fail(`${name} is missing.`);
    const json = (name) => {
        const source = bytes(name).toString('utf8').replace(/^\uFEFF/, '');
        try { return JSON.parse(source); } catch { return fail(`${name} is not valid JSON.`); }
    };
    const asFile = (name) => { const buffer = bytes(name); return { buffer, size: buffer.length, originalname: path.posix.basename(name), mimetype: { '.ttf': 'font/ttf', '.otf': 'font/otf' }[path.posix.extname(name).toLowerCase()] || 'application/json' }; };

    const raw = json('library.json');
    if (!isObj(raw)) fail('library.json must hold one object.');
    const library = { name: words(raw.name, 80), project: words(raw.project, 80) || null, version: text(raw.version) };
    if (!library.name) problems.push('library.json has no "name".');
    if (!VERSION.test(library.version)) { problems.push('library.json needs a "version" like 2.0.0.'); library.version = null; }
    if (raw.schemaVersion !== undefined && text(raw.schemaVersion) !== '1') problems.push('This library was made for a newer portal (schemaVersion is not 1).');
    if (Array.isArray(raw.files)) {
        const have = new Set(files);
        const gone = raw.files.filter((f) => typeof f === 'string' && !have.has(f));
        if (gone.length) problems.push(`${gone.length} file${gone.length > 1 ? 's' : ''} named in library.json ${gone.length > 1 ? 'are' : 'is'} not in the ZIP: ${gone.slice(0, 5).join(', ').slice(0, 300)}${gone.length > 5 ? ', …' : ''}.`);
    }

    const font = (slot) => part(() => {
        const own = files.filter((n) => n.startsWith(`fonts/${slot}/`) && isFont(n));
        if (!own.length) fail(`There is no ${slot} font: fonts/${slot}/ holds no .ttf or .otf file.`);
        const out = {};
        for (const n of own) {
            const weight = weightOf(n);
            if (!weight) { notes.push(`${n} is not used: themes use Regular, Medium and Bold.`); continue; }
            if (out[weight]) fail(`fonts/${slot}/ holds two files for the ${weight} weight.`);
            const f = asFile(n);
            assertFont(f, n);
            out[weight] = { ...f, sha1: sha1(f.buffer) };
        }
        if (!out['400']) fail(`fonts/${slot}/ has no Regular (400) file.`);
        const missing = WEIGHTS.filter((w) => !out[w]);
        if (missing.length) notes.push(`The ${slot} font has no ${missing.join(' and ')} weight; the nearest one is shown instead.`);
        const family = [fontFamily(out['400'].buffer), path.posix.basename(out['400'].originalname).replace(/[-_ ]?(regular|400)?\.\w+$/i, '').replace(/[-_]/g, ' ')]
            .map((n) => n.replace(/\s+/g, ' ').trim()).find((n) => NAME.test(n));
        if (!family) fail(`The ${slot} font has no usable name.`);
        return { family, files: out };
    });
    const fonts = { heading: font('heading'), body: font('body') };
    const otherFonts = [...new Set(files.filter((n) => isFont(n) && /^fonts\/(?!heading\/|body\/)[^/]+\//.test(n)).map((n) => n.split('/')[1]))];
    if (otherFonts.length) notes.push(`fonts/${otherFonts.join(', fonts/')} is not saved here: a theme has a heading and a body font.`);

    const icons = part(() => {
        const own = files.filter((n) => /^icons\/[^/]+$/.test(n));
        const ttf = own.filter(isFont);
        const config = own.find((n) => n === 'icons/config.json') || own.find((n) => n === 'icons/selection.json');
        if (ttf.length !== 1) fail(ttf.length ? 'icons/ holds more than one font file.' : 'There is no icon font: icons/ holds no .ttf or .otf file.');
        if (!config) fail('icons/config.json is missing.');
        const { font: f, format, glyphs } = readIconFiles({ font: [asFile(ttf[0])], config: [asFile(config)] });
        const name = words(json(config)?.name, 60).replace(/[^A-Za-z0-9 ]+/g, ' ').trim();
        return { name: NAME.test(name) ? name : 'Project icons', file: f, format, glyphs, sha1: sha1(f.buffer) };
    });

    const palette = (name) => {
        const p = json(name);
        if (!isObj(p)) fail(`${name} must hold one colour set.`);
        const label = words(p.name, 60) || path.posix.basename(name, '.json');
        if (!KEY.test(label)) fail(`${name}: "${label.slice(0, 40)}" is not a usable name.`);
        try { return { key: label.toLowerCase(), name: label[0].toUpperCase() + label.slice(1), light: cleanColors(p.light, 'light'), dark: cleanColors(p.dark, 'dark') }; } catch (e) { return fail(`${name}: ${e.message}`); }
    };
    const palettes = [];
    let defaultPalette = null;
    const sets = files.filter((n) => /^tokens\/palettes\/[^/]+\.json$/.test(n)).sort();
    if (sets.length > MAX_PALETTES) problems.push(`tokens/palettes/ holds ${sets.length} colour sets. At most ${MAX_PALETTES} are allowed.`);
    for (const n of sets.slice(0, MAX_PALETTES)) {
        const p = part(() => palette(n));
        if (!p) continue;
        if (palettes.some((x) => x.key === p.key)) problems.push(`Two colour sets are named "${p.name}".`);
        else palettes.push(p);
    }
    if (files.includes('tokens/palette.json') || !sets.length) {
        const first = part(() => palette('tokens/palette.json'));
        if (first) {
            if (!palettes.some((p) => p.key === first.key)) palettes.unshift(first);
            defaultPalette = first.key;
        }
    }
    const preset = words(raw.defaultPreset, 60).toLowerCase();
    if (preset && palettes.some((p) => p.key === preset)) defaultPalette = preset;
    defaultPalette = defaultPalette || palettes[0]?.key || null;

    const components = part(() => {
        const list = json('schema/components.json');
        if (!Array.isArray(list) || !list.length) fail('schema/components.json must hold a list of components.');
        if (list.length > 300) fail('schema/components.json holds more than 300 components.');
        const out = new Map();
        for (const c of list) {
            const type = text(c?.type);
            if (!TYPE.test(type)) fail(`schema/components.json: "${type.slice(0, 40)}" is not a usable component type.`);
            if (out.has(type)) fail(`schema/components.json lists "${type}" twice.`);
            out.set(type, { type, label: words(c.label, 60) || type, properties: (Array.isArray(c.properties) ? c.properties : []).filter(isObj).map((p) => ({ key: text(p.key).slice(0, 40), kind: text(p.kind).slice(0, 20), options: Array.isArray(p.options) ? p.options.map(text) : null })) });
        }
        if (Array.isArray(raw.components)) {
            const extra = raw.components.map(text).filter((t) => !out.has(t));
            if (extra.length) notes.push(`library.json also names ${extra.slice(0, 5).join(', ').slice(0, 200)}, without settings in schema/components.json.`);
        }
        return [...out.values()];
    });

    return { library, fonts, icons, palettes, defaultPalette, components: components || [], problems, notes, sha1: sha1(file.buffer) };
};

module.exports = { readLibraryZip };
