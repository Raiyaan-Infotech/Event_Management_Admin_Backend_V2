/**
 * multer, plus a check that every uploaded file's content matches its type
 * (2026-12-18, security — see utils/fileSignature.js).
 *
 * Drop-in: `const multer = require('../utils/safeMulter')` and keep using
 * multer({...}).single / .array / .fields / .any, multer.memoryStorage(), etc.
 * The check runs right after multer has read the files, before the route
 * handler, so a renamed script never reaches storage. The refusal is a 400
 * with a readable message, passed to the same callback multer's own errors use
 * (so routes that print `err.message` show it as they show "File too large").
 */
const multer = require('multer');
const ApiError = require('./apiError');
const { contentMatches } = require('./fileSignature');

const uploadedFiles = (req) => {
    const out = [];
    if (req.file) out.push(req.file);
    if (Array.isArray(req.files)) out.push(...req.files);
    else if (req.files && typeof req.files === 'object') {
        for (const list of Object.values(req.files)) if (Array.isArray(list)) out.push(...list);
    }
    return out;
};

const withContentCheck = (middleware) => (req, res, next) => middleware(req, res, (err) => {
    if (err) return next(err);
    const bad = uploadedFiles(req).find((f) => f.buffer && !contentMatches(f));
    if (bad) {
        return next(ApiError.badRequest(
            `"${String(bad.originalname || 'This file').slice(0, 80)}" is not a real file of the type it says. Please choose another file.`,
        ));
    }
    return next();
});

function safeMulter(options) {
    const instance = multer(options);
    return {
        single: (...a) => withContentCheck(instance.single(...a)),
        array: (...a) => withContentCheck(instance.array(...a)),
        fields: (...a) => withContentCheck(instance.fields(...a)),
        any: (...a) => withContentCheck(instance.any(...a)),
        none: (...a) => instance.none(...a),
    };
}

safeMulter.memoryStorage = multer.memoryStorage;
safeMulter.diskStorage = multer.diskStorage;
safeMulter.MulterError = multer.MulterError;

module.exports = safeMulter;
