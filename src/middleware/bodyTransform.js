/**
 * Convert camelCase to snake_case for request body
 */
const camelToSnake = (str) => {
  return str.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
};

const transformObjectKeys = (obj) => {
  if (obj === null || obj === undefined) {
    return obj;
  }

  if (Array.isArray(obj)) {
    return obj.map(transformObjectKeys);
  }

  if (typeof obj === 'object' && !(obj instanceof Date) && !(obj instanceof RegExp)) {
    const transformed = {};
    for (const key in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        const snakeKey = camelToSnake(key);
        transformed[snakeKey] = transformObjectKeys(obj[key]);
      }
    }
    return transformed;
  }

  return obj;
};

/**
 * Bodies kept exactly as sent (2026-12-22). An App Studio design is a document whose own
 * keys are camelCase; renaming them lost parentId, dataSource, fontSize, primaryColor… on
 * every save, without an error.
 */
const KEEP_AS_SENT = /^\/api\/v1\/app-studio-themes\/(\d+\/design|validate)\/?$/;

const bodyTransform = (req, res, next) => {
  if (KEEP_AS_SENT.test(req.path)) return next();
  if (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0) {
    req.body = transformObjectKeys(req.body);
  }
  next();
};

module.exports = bodyTransform;
