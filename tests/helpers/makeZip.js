const zlib = require('zlib');

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = ~0; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };

/** A ZIP from [[name, content, tricks?]]; tricks: { mode, flags, bytes, crc } to build bad ones. */
const makeZip = (list) => {
    const parts = [], dir = [];
    let at = 0;
    for (const [name, content, t = {}] of list) {
        const data = Buffer.isBuffer(content) ? content : Buffer.from(typeof content === 'string' ? content : JSON.stringify(content));
        const packed = zlib.deflateRawSync(data), n = Buffer.from(name);
        const h = Buffer.alloc(30), c = Buffer.alloc(46);
        const size = t.bytes ?? data.length, crc = t.crc ?? crc32(data);
        h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8); h.writeUInt32LE(crc, 14); h.writeUInt32LE(packed.length, 18); h.writeUInt32LE(size, 22); h.writeUInt16LE(n.length, 26);
        c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(t.mode ? 0x0314 : 20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(t.flags || 0, 8); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc, 16); c.writeUInt32LE(packed.length, 20); c.writeUInt32LE(size, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(((t.mode || 0) << 16) >>> 0, 38); c.writeUInt32LE(at, 42);
        parts.push(h, n, packed); dir.push(c, n);
        at += 30 + n.length + packed.length;
    }
    const cd = Buffer.concat(dir), e = Buffer.alloc(22);
    e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(list.length, 8); e.writeUInt16LE(list.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(at, 16);
    return Buffer.concat([...parts, cd, e]);
};
module.exports = { makeZip };
