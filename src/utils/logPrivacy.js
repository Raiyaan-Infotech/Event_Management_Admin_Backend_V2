/**
 * What may be written to a log (2026-12-24). Logs are kept for weeks and are read by more people
 * than the database, so outside development they hold no login code and no full phone number.
 */
const { isDevelopment } = require('./env');

/** "••••••9435"; the number as it is in development. */
const mobileForLog = (value) => {
    const text = String(value ?? '');
    if (isDevelopment()) return text;
    const digits = text.replace(/\D/g, '');
    return digits.length > 4 ? `${'•'.repeat(digits.length - 4)}${digits.slice(-4)}` : '•'.repeat(digits.length);
};

/** Free text from elsewhere (a provider's answer, a database error): long numbers and codes are masked. */
const textForLog = (value) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value) ?? '';
    if (isDevelopment()) return text;
    return text
        .replace(/\+?\d(?:[\s-]?\d){6,14}/g, (n) => mobileForLog(n))
        .replace(/(?<!\d)\d{6}(?!\d)/g, '••••••');
};

/** Address parameters that carry a code, a token or a phone number. */
const PRIVATE_PARAMS = /([?&](?:code|state|otp|token|link_token|challenge_token|mobile|phone|whatsapp|search|q)=)[^&#\s]*/gi;
const urlForLog = (url) => (isDevelopment() ? String(url ?? '') : String(url ?? '').replace(PRIVATE_PARAMS, '$1•••'));

/**
 * An error for the server log. Database errors carry the whole statement with its values
 * (phone numbers, password and code hashes) and web errors the whole request, so outside
 * development only what is needed to find the fault is kept.
 */
const errorForLog = (err) => {
    if (isDevelopment() || !(err instanceof Error)) return err;
    const code = err.original?.code || err.code;
    // The stack begins with the message, so it is masked too; ":120:15" positions stay readable.
    return `${textForLog(err.message)}${code ? ` [${code}]` : ''}\n${String(err.stack || '').split('\n').filter((l) => /^\s+at /.test(l)).join('\n')}`;
};

module.exports = { mobileForLog, textForLog, urlForLog, errorForLog };
