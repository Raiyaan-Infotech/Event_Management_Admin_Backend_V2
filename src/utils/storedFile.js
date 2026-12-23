const path = require('path');
const fs = require('fs');
const axios = require('axios');
const ApiError = require('./apiError');

/**
 * The bytes of a file media.service stored (local disk or S3), by the address it
 * returned at upload. Only for addresses WE wrote to the database, never one a visitor
 * sent (it would let them make the server fetch any page).
 */
const readStoredFile = async (url) => {
    const appUrl = (process.env.APP_URL || '').replace(/\/+$/, '');
    for (const prefix of ['/uploads/', appUrl ? `${appUrl}/uploads/` : null]) {
        if (prefix && url.startsWith(prefix)) {
            const root = path.resolve(__dirname, '../../uploads');
            const full = path.resolve(root, url.slice(prefix.length));
            if (!full.startsWith(root + path.sep) || !fs.existsSync(full)) throw ApiError.notFound('That file no longer exists.');
            return fs.promises.readFile(full);
        }
    }
    const res = await axios.get(url, { responseType: 'arraybuffer', timeout: 15000 });
    return Buffer.from(res.data);
};

module.exports = { readStoredFile };
