const path = require('path');
const ApiError = require('./apiError');

/**
 * Reads the parts of a TTF / OTF file App Studio needs (2026-12-22): is it a whole,
 * usable font, and which characters does it hold (an icon font is checked against its
 * config file). No library: the table directory and `cmap` formats 4 and 12 only.
 */

const TTF = 0x00010000;

/** { tag: { offset, length } }, or null when the bytes are not a complete TTF / OTF. */
const readTables = (buf) => {
    if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
    const tag = buf.toString('latin1', 0, 4);
    if (buf.readUInt32BE(0) !== TTF && tag !== 'OTTO' && tag !== 'true') return null;
    const count = buf.readUInt16BE(4);
    if (!count || 12 + count * 16 > buf.length) return null;
    const tables = {};
    for (let i = 0; i < count; i += 1) {
        const at = 12 + i * 16;
        const offset = buf.readUInt32BE(at + 8);
        const length = buf.readUInt32BE(at + 12);
        if (offset + length > buf.length) return null; // cut-off file
        tables[buf.toString('latin1', at, at + 4)] = { offset, length };
    }
    const outlines = tables.glyf || tables['CFF '] || tables.CFF2;
    return tables.cmap && tables.head && outlines ? tables : null;
};

/** Throws a readable 400 unless `file` (multer, in memory) is a complete .ttf / .otf. */
const assertFont = (file, label) => {
    const ext = path.extname(String(file.originalname || '')).toLowerCase();
    if (ext !== '.ttf' && ext !== '.otf') throw ApiError.badRequest(`${label}: upload a .ttf or .otf file.`);
    if (!readTables(file.buffer)) throw ApiError.badRequest(`${label}: this is not a working TTF or OTF font file. It may be damaged.`);
};

/** A function telling whether the font has a glyph for a code point. */
const glyphLookup = (buf) => {
    const { cmap } = readTables(buf);
    const ranges = []; // [start, end, hasGlyph(code)]
    try {
        const n = buf.readUInt16BE(cmap.offset + 2);
        for (let i = 0; i < n; i += 1) {
            const sub = cmap.offset + buf.readUInt32BE(cmap.offset + 4 + i * 8 + 4);
            const format = buf.readUInt16BE(sub);
            if (format === 12) {
                const groups = Math.min(buf.readUInt32BE(sub + 12), 100000);
                for (let g = 0; g < groups; g += 1) {
                    const at = sub + 16 + g * 12;
                    const start = buf.readUInt32BE(at);
                    const first = buf.readUInt32BE(at + 8);
                    ranges.push([start, buf.readUInt32BE(at + 4), (c) => first + c - start !== 0]);
                }
            } else if (format === 4) {
                const seg2 = buf.readUInt16BE(sub + 6);
                for (let s = 0; s < seg2; s += 2) {
                    const end = buf.readUInt16BE(sub + 14 + s);
                    const start = buf.readUInt16BE(sub + 16 + seg2 + s);
                    const delta = buf.readUInt16BE(sub + 16 + seg2 * 2 + s);
                    const roAt = sub + 16 + seg2 * 3 + s;
                    const ro = buf.readUInt16BE(roAt);
                    ranges.push([start, end, (c) => {
                        if (c === 0xffff) return false;
                        if (!ro) return ((c + delta) & 0xffff) !== 0;
                        const at = roAt + ro + (c - start) * 2;
                        return at + 2 <= buf.length && buf.readUInt16BE(at) !== 0;
                    }]);
                }
            }
        }
    } catch {
        throw ApiError.badRequest('The icon font\'s character table could not be read. The file may be damaged.');
    }
    return (code) => ranges.some(([a, b, has]) => code >= a && code <= b && has(code));
};

module.exports = { assertFont, glyphLookup };
