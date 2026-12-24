const path = require('path');
const ApiError = require('./apiError');

/** Where the local storage driver keeps its files. */
const UPLOADS_ROOT = path.resolve(__dirname, '../../uploads');

/**
 * The full path of a stored file from its storage path ("event-gallery/12/a.jpg"). The ONE place
 * that turns a path into a file on this server: anything that ends up outside the uploads folder
 * ("../.env") is refused, whatever it looked like before. [allowRoot]: the folder itself is fine
 * too (listing), which a delete must never accept.
 */
const uploadPath = (relative, { allowRoot = false } = {}) => {
    const text = String(relative ?? '');
    const full = path.resolve(path.join(UPLOADS_ROOT, text));
    const inside = full.startsWith(UPLOADS_ROOT + path.sep) || (allowRoot && full === UPLOADS_ROOT);
    if (!inside || text.includes('\0')) throw ApiError.badRequest('That file path is not allowed.');
    return full;
};

module.exports = { uploadPath, UPLOADS_ROOT };
