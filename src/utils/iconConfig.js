const ApiError = require('./apiError');

/**
 * The icon names of an uploaded icon font, from the JSON its maker gives with it
 * (2026-12-22): Fontello / FlutterIcon `config.json` ({ glyphs: [{ css, code }] }) or
 * IcoMoon `selection.json` ({ icons: [{ properties: { name, code } }] }).
 */

const MAX_ICONS = 3000;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/;

/** A name; an object or a list is none. */
const text = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');

/** { format, glyphs: { name: codepoint } }; throws a readable 400. */
const parseIconConfig = (buffer) => {
    let json;
    try { json = JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, '')); } catch {
        throw ApiError.badRequest('Icon config: the file is not valid JSON.');
    }
    let format; let list;
    if (Array.isArray(json?.glyphs)) {
        format = 'fontello';
        // Custom pictures left unticked stay in the config but are not in the font.
        list = json.glyphs.filter((g) => g && g.selected !== false).map((g) => [g.css, g.code]);
    } else if (Array.isArray(json?.icons)) {
        format = 'icomoon';
        // "home, house": the first name is the icon's, the others are its aliases.
        list = json.icons.map((i) => [text(i?.properties?.name).split(',')[0], i?.properties?.code]);
    } else {
        throw ApiError.badRequest('Icon config: use the config.json from Fontello / FlutterIcon, or the selection.json from IcoMoon.');
    }
    if (!list.length) throw ApiError.badRequest('Icon config: there are no icons in this file.');
    if (list.length > MAX_ICONS) throw ApiError.badRequest(`Icon config: at most ${MAX_ICONS} icons in one library.`);

    const glyphs = new Map();
    for (const [rawName, rawCode] of list) {
        const name = text(rawName).trim();
        if (!NAME.test(name)) throw ApiError.badRequest(`Icon config: "${name.slice(0, 40)}" is not a usable icon name (letters, digits, - and _).`);
        if (!Number.isInteger(rawCode) || rawCode < 1 || rawCode > 0x10ffff) throw ApiError.badRequest(`Icon config: "${name}" has no valid character code.`);
        if (glyphs.has(name)) throw ApiError.badRequest(`Icon config: two icons are named "${name}". Rename one and export again.`);
        glyphs.set(name, rawCode);
    }
    return { format, glyphs: Object.fromEntries(glyphs) };
};

module.exports = { parseIconConfig };
