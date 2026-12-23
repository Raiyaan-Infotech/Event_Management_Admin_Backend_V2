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

// Far above any real icon font; a made-up font could otherwise keep the server busy for minutes.
const MAX_SUBTABLES = 20;
const MAX_RANGES = 50000;

/** A function telling whether the font has a glyph for a code point. */
const glyphLookup = (buf) => {
    const damaged = () => ApiError.badRequest('The icon font\'s character table could not be read. The file may be damaged.');
    const { cmap } = readTables(buf);
    const tables = []; // { size, start(i), end(i), has(i, code) }, ranges in ascending order
    try {
        const n = buf.readUInt16BE(cmap.offset + 2);
        if (n > MAX_SUBTABLES) throw damaged();
        // Several entries may name the same sub-table: each is read once.
        const offsets = new Set(Array.from({ length: n }, (_, i) => cmap.offset + buf.readUInt32BE(cmap.offset + 8 + i * 8)));
        let total = 0;
        for (const sub of offsets) {
            const format = buf.readUInt16BE(sub);
            let t = null;
            if (format === 12) {
                const at = (i) => sub + 16 + i * 12;
                t = {
                    size: buf.readUInt32BE(sub + 12),
                    start: (i) => buf.readUInt32BE(at(i)),
                    end: (i) => buf.readUInt32BE(at(i) + 4),
                    has: (i, c) => buf.readUInt32BE(at(i) + 8) + c - buf.readUInt32BE(at(i)) !== 0,
                };
            } else if (format === 4) {
                const seg2 = buf.readUInt16BE(sub + 6) & ~1;
                const starts = sub + 16 + seg2;
                t = {
                    size: seg2 / 2,
                    start: (i) => buf.readUInt16BE(starts + i * 2),
                    end: (i) => buf.readUInt16BE(sub + 14 + i * 2),
                    has: (i, c) => {
                        if (c === 0xffff) return false;
                        const roAt = starts + seg2 * 2 + i * 2;
                        const ro = buf.readUInt16BE(roAt);
                        if (!ro) return ((c + buf.readUInt16BE(starts + seg2 + i * 2)) & 0xffff) !== 0;
                        const at = roAt + ro + (c - buf.readUInt16BE(starts + i * 2)) * 2;
                        return at + 2 <= buf.length && buf.readUInt16BE(at) !== 0;
                    },
                };
            }
            if (!t) continue;
            total += t.size;
            if (total > MAX_RANGES) throw damaged();
            // Ascending, as the format demands: the search below relies on it.
            for (let i = 0, last = -1; i < t.size; i += 1) {
                const end = t.end(i);
                if (end < last || t.start(i) > end) throw damaged();
                last = end;
            }
            if (format === 4 && t.size) buf.readUInt16BE(sub + 14 + t.size * 8); // the last table is there too
            tables.push(t);
        }
    } catch (e) {
        throw e instanceof ApiError ? e : damaged();
    }
    return (code) => tables.some((t) => {
        let low = 0;
        let high = t.size;
        while (low < high) { const mid = (low + high) >> 1; if (t.end(mid) < code) low = mid + 1; else high = mid; }
        return low < t.size && t.start(low) <= code && t.has(low, code);
    });
};

/** The family name written in the font ("Poppins", not "Poppins Medium"); '' when there is none. */
const fontFamily = (buf) => {
    const { name } = readTables(buf);
    if (!name) return '';
    const found = {};
    try {
        const strings = name.offset + buf.readUInt16BE(name.offset + 4);
        for (let i = 0; i < buf.readUInt16BE(name.offset + 2); i += 1) {
            const at = name.offset + 6 + i * 12;
            const id = buf.readUInt16BE(at + 6);
            // 16 = the family of all weights, 1 = the family; Windows names (platform 3) are UTF-16.
            if ((id !== 16 && id !== 1) || buf.readUInt16BE(at) !== 3 || found[id]) continue;
            const from = strings + buf.readUInt16BE(at + 10);
            found[id] = Buffer.from(buf.subarray(from, from + (buf.readUInt16BE(at + 8) & ~1))).swap16().toString('utf16le');
        }
    } catch { /* a name table that cannot be read: the file name is used */ }
    return (found[16] || found[1] || '').trim();
};

module.exports = { assertFont, glyphLookup, fontFamily };
