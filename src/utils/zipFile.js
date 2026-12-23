const zlib = require('zlib');
const ApiError = require('./apiError');

/**
 * Reads a small ZIP held in memory (2026-12-23, App Studio project library). Nothing is
 * written to disk. The whole ZIP is refused, in plain words, when it is damaged, has a
 * password, is too large unpacked, or holds a file that points outside it (../, absolute
 * paths, links) or two files with one name. A file is unpacked only when it is read, never
 * past the size its entry states, and its checksum must be right.
 */

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});
const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
};

const MB = 1024 * 1024;
const damaged = () => ApiError.badRequest('This ZIP file is damaged or not complete. Download it again and try once more.');

/** Where the "end of central directory" record starts (a comment may follow it). */
const findEnd = (buf) => {
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i -= 1) {
        if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.length) return i;
    }
    return -1;
};

const checkPath = (name) => {
    const bad = !name || name.length > 300 || name.startsWith('/') || /^[A-Za-z]:/.test(name)
        // eslint-disable-next-line no-control-regex
        || /[\x00-\x1f]/.test(name) || name.split('/').some((part) => part === '..');
    if (bad) throw ApiError.badRequest(`The ZIP holds a file with an unsafe path ("${name.replace(/[^\x20-\x7e]/g, '?').slice(0, 80)}"). Nothing was read from it.`);
};

/** { names, has(name), read(name) → Buffer }; folders are left out. */
const openZip = (buf, { maxFiles = 500, maxFileBytes = 10 * MB, maxTotalBytes = 50 * MB } = {}) => {
    const end = Buffer.isBuffer(buf) && buf.length >= 22 ? findEnd(buf) : -1;
    if (end < 0) throw damaged();
    const count = buf.readUInt16LE(end + 10);
    const size = buf.readUInt32LE(end + 12);
    const start = buf.readUInt32LE(end + 16);
    if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) throw ApiError.badRequest('This kind of ZIP (ZIP64) is not supported. Make a normal ZIP file.');
    if (count > maxFiles) throw ApiError.badRequest(`The ZIP holds ${count} files; at most ${maxFiles} are allowed.`);
    if (start + size > end) throw damaged();

    const entries = new Map();
    const seen = new Set();
    let total = 0;
    let at = start;
    for (let i = 0; i < count; i += 1) {
        if (at + 46 > end || buf.readUInt32LE(at) !== 0x02014b50) throw damaged();
        const nameLength = buf.readUInt16LE(at + 28);
        const next = at + 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
        if (next > end) throw damaged();
        const e = {
            // Some Windows tools write \ between folders.
            name: buf.toString('utf8', at + 46, at + 46 + nameLength).replace(/\\/g, '/'),
            method: buf.readUInt16LE(at + 10),
            crc: buf.readUInt32LE(at + 16),
            packed: buf.readUInt32LE(at + 20),
            bytes: buf.readUInt32LE(at + 24),
            offset: buf.readUInt32LE(at + 42),
        };
        const unix = buf.readUInt8(at + 5) === 3 ? (buf.readUInt32LE(at + 38) >>> 28) : 0;
        checkPath(e.name);
        if (unix === 0xa) throw ApiError.badRequest(`The ZIP holds a link ("${e.name.slice(0, 80)}") instead of a real file. Make the ZIP again with real files only.`);
        if (buf.readUInt16LE(at + 8) & 1) throw ApiError.badRequest('This ZIP has a password. Make it again without one.');
        const key = e.name.toLowerCase();
        if (seen.has(key)) throw ApiError.badRequest(`The ZIP holds two files named "${e.name.slice(0, 80)}".`);
        seen.add(key);
        if (!e.name.endsWith('/')) {
            total += e.bytes;
            if (e.bytes > maxFileBytes) throw ApiError.badRequest(`"${e.name.slice(0, 80)}" is too large unpacked (at most ${maxFileBytes / MB} MB for one file).`);
            if (total > maxTotalBytes) throw ApiError.badRequest(`The ZIP is too large unpacked (at most ${maxTotalBytes / MB} MB).`);
            entries.set(e.name, e);
        }
        at = next;
    }

    const read = (name) => {
        const e = entries.get(name);
        if (!e) return null;
        const bad = () => ApiError.badRequest(`"${name.slice(0, 80)}" in the ZIP is damaged. Make or download the ZIP again.`);
        if (e.offset + 30 > start || buf.readUInt32LE(e.offset) !== 0x04034b50) throw bad();
        const from = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
        if (from + e.packed > start || ![0, 8].includes(e.method)) throw bad();
        const raw = buf.subarray(from, from + e.packed);
        let out;
        try {
            out = e.method === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, e.bytes) });
        } catch { throw bad(); }
        if (out.length !== e.bytes || crc32(out) !== e.crc) throw bad();
        return out;
    };
    return { names: [...entries.keys()], has: (n) => entries.has(n), read };
};

module.exports = { openZip };
