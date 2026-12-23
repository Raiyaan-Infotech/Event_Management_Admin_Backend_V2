/**
 * A theme JSON as people paste it (2026-12-23): text copied from an AI chat or a file.
 * Finds the JSON in it, or says in plain words why it is not a theme.
 *
 *   readDesign(raw) → { design } or { error }
 */
const MAX_BYTES = 1024 * 1024;

const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

const EMPTY = 'Paste the theme JSON first, or choose a .json file.';
const DART = 'This is Dart code, not a theme JSON. Ask for the theme JSON written in the format of "See the format".';
const RAIYAAN = 'This is a Raiyaan App AI Studio project file. It holds Dart code, not a theme JSON. Ask for the theme JSON written in the format of "See the format".';
const FORMAT = 'This is the format description, not a theme. Give it to the tool that writes the design, then paste the JSON it answers with.';

const looksLikeDart = (text) => /^\s*import\s+['"](package|dart):/m.test(text) || /\bextends\s+(Stateless|Stateful|Consumer)Widget\b/.test(text) || /\bWidget\s+build\s*\(/.test(text);
/** Read from the text as well, because a cut-off export does not parse. */
const looksLikeRaiyaan = (text) => /"format"\s*:\s*"raiyaan-/.test(text);

/** The part between ``` marks when the paste has them, without a BOM. */
const unwrap = (text) => {
    const s = text.replace(/^\uFEFF/, '').trim();
    if (s.startsWith('{') || s.startsWith('[')) return s;
    const fence = /```[a-z]*\s*([\s\S]*?)(?:```|$)/i.exec(s);
    return fence ? fence[1].trim() : s;
};

/** JSON.parse's message is for developers: keep only where it went wrong. */
const parseProblem = (e, text) => {
    const at = Number(/position (\d+)/.exec(e.message)?.[1]);
    if (/unexpected end|unterminated string/i.test(e.message) || at >= text.length) return 'The JSON is not complete: its end is missing. Copy all of it and paste it again.';
    const where = Number.isInteger(at) ? ` near line ${text.slice(0, at).split('\n').length}` : '';
    return `This is not valid JSON${where}. A comma, a quote or a bracket is wrong or missing, or there are other words around it.`;
};

const readDesign = (raw) => {
    let design = raw;
    if (typeof raw === 'string') {
        if (Buffer.byteLength(raw) > MAX_BYTES) return { error: 'The design is too large (max 1 MB). Upload pictures instead of pasting them.' };
        const text = unwrap(raw);
        if (!text) return { error: EMPTY };
        try { design = JSON.parse(text); } catch (e) {
            if (looksLikeRaiyaan(text)) return { error: RAIYAAN };
            if (looksLikeDart(text)) return { error: DART };
            return { error: parseProblem(e, text) };
        }
    }
    if (design === undefined || design === null || design === '') return { error: EMPTY };
    if (!isObj(design)) return { error: 'This JSON is not a theme. A theme is one object: { "screens": [ … ] }.' };
    if (!Object.keys(design).length) return { error: EMPTY };
    if (!Array.isArray(design.screens)) {
        if (/^raiyaan-/.test(String(design.export_info?.format ?? design.format ?? ''))) return { error: RAIYAAN };
        if (Array.isArray(design.components) && isObj(design.example)) return { error: FORMAT };
        return { error: 'This JSON is not a theme: it has no "screens" list.' };
    }
    return { design };
};

module.exports = { readDesign };
