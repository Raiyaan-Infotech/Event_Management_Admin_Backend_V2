/**
 * Does an uploaded file's CONTENT match the type it claims? (2026-12-18, security)
 *
 * Every upload filter checks `file.mimetype`, which is whatever the sender's
 * browser — or a script — wrote in the request. A page of HTML/JavaScript
 * labelled `image/png` passed every filter and was stored as a "picture". This
 * reads the first bytes of the file (its signature, "magic bytes") and refuses
 * a file whose content is not the kind its type or extension names.
 *
 * Expected kind comes from the declared mimetype; when that is generic
 * (application/octet-stream, empty, an Office type) it comes from the file
 * extension. A file whose kind cannot be told from either is refused.
 *
 * SVG is text, so it is checked differently: it must really be an <svg> and
 * must not carry script (<script>, on…= handlers, javascript: links), because
 * an SVG opened on its own runs its scripts like a web page.
 */

const KIND_BY_MIME = {
    'image/jpeg': 'jpeg', 'image/jpg': 'jpeg', 'image/pjpeg': 'jpeg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico',
    'image/svg+xml': 'svg',
    'video/mp4': 'isobmff', 'video/quicktime': 'isobmff', 'video/x-m4v': 'isobmff', 'video/3gpp': 'isobmff',
    'audio/mp4': 'isobmff', 'audio/x-m4a': 'isobmff', 'audio/m4a': 'isobmff', 'audio/aac': 'aac',
    'video/webm': 'ebml', 'audio/webm': 'ebml',
    'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mpeg3': 'mp3', 'audio/x-mpeg': 'mp3',
    'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/vnd.wave': 'wav',
    'audio/ogg': 'ogg', 'audio/flac': 'flac', 'audio/x-flac': 'flac',
    'application/pdf': 'pdf',
    'application/json': 'json',
    'application/zip': 'zip', 'application/x-zip-compressed': 'zip', 'application/x-zip': 'zip',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'zip',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'zip',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'zip',
    'application/msword': 'ole', 'application/vnd.ms-excel': 'ole', 'application/vnd.ms-powerpoint': 'ole',
    'font/ttf': 'font', 'font/otf': 'font', 'font/woff': 'font', 'font/woff2': 'font', 'font/collection': 'font',
    'application/x-font-ttf': 'font', 'application/x-font-otf': 'font', 'application/font-woff': 'font',
    'application/font-woff2': 'font', 'application/vnd.ms-opentype': 'font', 'application/x-font-woff': 'font',
};

const KIND_BY_EXT = {
    jpg: 'jpeg', jpeg: 'jpeg', jfif: 'jpeg', png: 'png', gif: 'gif', webp: 'webp', ico: 'ico', svg: 'svg',
    mp4: 'isobmff', mov: 'isobmff', m4v: 'isobmff', m4a: 'isobmff', '3gp': 'isobmff', aac: 'aac',
    webm: 'ebml', mp3: 'mp3', wav: 'wav', ogg: 'ogg', oga: 'ogg', flac: 'flac',
    pdf: 'pdf', json: 'json', zip: 'zip', docx: 'zip', xlsx: 'zip', pptx: 'zip',
    doc: 'ole', xls: 'ole', ppt: 'ole', ttf: 'font', otf: 'font', woff: 'font', woff2: 'font', ttc: 'font', dart: 'text',
};

const ascii = (buf, start, end) => buf.subarray(start, end).toString('latin1');

/** What the bytes say. Returns true when `buf` is the given kind. */
const IS = {
    jpeg: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
    png: (b) => b.length >= 8 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a,
    gif: (b) => /^GIF8[79]a/.test(ascii(b, 0, 6)),
    webp: (b) => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP',
    // Icons: the ICO header, or a PNG saved with an .ico name (common).
    ico: (b) => (b.length >= 4 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) || IS.png(b),
    // MP4 / MOV / M4A / 3GP: an ISO base media box, 'ftyp' (sometimes 'moov'/'wide'/'free'/'mdat' first in old MOVs).
    isobmff: (b) => ['ftyp', 'moov', 'wide', 'free', 'mdat', 'skip'].includes(ascii(b, 4, 8)),
    ebml: (b) => b.length >= 4 && b.readUInt32BE(0) === 0x1a45dfa3,
    // MP3: an ID3 tag, or straight into an MPEG audio frame (11 sync bits).
    mp3: (b) => ascii(b, 0, 3) === 'ID3' || (b.length >= 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0),
    aac: (b) => (b.length >= 2 && b[0] === 0xff && (b[1] & 0xf6) === 0xf0) || IS.isobmff(b),
    wav: (b) => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WAVE',
    ogg: (b) => ascii(b, 0, 4) === 'OggS',
    flac: (b) => ascii(b, 0, 4) === 'fLaC',
    pdf: (b) => ascii(b, 0, Math.min(b.length, 1024)).includes('%PDF-'),
    zip: (b) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && [0x0304, 0x0506, 0x0708].includes(b.readUInt16BE(2)),
    ole: (b) => b.length >= 8 && b.readUInt32BE(0) === 0xd0cf11e0 && b.readUInt32BE(4) === 0xa1b11ae1,
    font: (b) => b.length >= 4 && (b.readUInt32BE(0) === 0x00010000 || ['OTTO', 'true', 'wOFF', 'wOF2', 'ttcf'].includes(ascii(b, 0, 4))),
    // Plain text (a .dart source file): no binary bytes. Stored as text, never run.
    text: (b) => !b.includes(0),
    json: (b) => {
        const text = b.toString('utf8').replace(/^﻿/, '').trimStart();
        return text.startsWith('{') || text.startsWith('[');
    },
    svg: (b) => {
        const text = b.toString('utf8');
        if (!/<svg[\s>]/i.test(text)) return false;
        // Anything that runs script when the SVG is opened directly.
        return !/<script[\s>]|<foreignObject[\s>]|\son[a-z]+\s*=|javascript:|<iframe[\s>]|<embed[\s>]|<object[\s>]/i.test(text);
    },
};

const extOf = (name) => {
    const m = /\.([a-z0-9]+)$/i.exec(String(name || '').split('?')[0]);
    return m ? m[1].toLowerCase() : '';
};

/** The kind a file SHOULD be, from its declared type, else its extension. */
const expectedKind = (file) => {
    const mime = String(file.mimetype || '').toLowerCase().split(';')[0].trim();
    return KIND_BY_MIME[mime] || KIND_BY_EXT[extOf(file.originalname)] || null;
};

/** True when the file's bytes are the kind its type / extension says. */
const contentMatches = (file) => {
    const buf = file && file.buffer;
    if (!Buffer.isBuffer(buf) || !buf.length) return false;
    const kind = expectedKind(file);
    if (!kind) return false;
    // SVG / JSON look at the whole (small) text; everything else at the first bytes.
    const head = kind === 'svg' || kind === 'json' ? buf : buf.subarray(0, 4096);
    return IS[kind](head);
};

module.exports = { contentMatches, expectedKind };
