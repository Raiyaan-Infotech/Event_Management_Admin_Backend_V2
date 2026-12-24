/**
 * Which rules apply on this machine. Read at call time, never cached.
 *
 * Only the exact words "development" and "test" relax anything. A missing or unknown NODE_ENV is
 * treated as production (secure cookies, no error details, no login code in an answer or a log),
 * so a lost setting on the server can never open it (2026-12-24).
 *
 * The database block is NOT chosen here: models/index.js keeps its own default, so a live server
 * that misses the setting goes on using the connection it uses today instead of failing to start.
 */
const isDevelopment = () => process.env.NODE_ENV === 'development';
const isProductionLike = () => !['development', 'test'].includes(process.env.NODE_ENV);

/**
 * The testing switch: while on, any code is accepted where it is honoured. Those places are listed
 * in services/mobileCode.service.js. A code let in only by this switch proves nothing.
 */
const acceptAnyCode = () => process.env.OTP_ACCEPT_ANY === 'true';

/** Said once at start, where the server log is read. */
const warnAtStart = () => {
    if (!process.env.NODE_ENV) {
        console.error('NODE_ENV is not set: production rules are used. Set NODE_ENV=production on the server.');
    }
    if (acceptAnyCode() && isProductionLike()) {
        console.error('OTP_ACCEPT_ANY is on: mobile codes are not checked. Turn it off before launch.');
    }
};

module.exports = { isDevelopment, isProductionLike, acceptAnyCode, warnAtStart };
