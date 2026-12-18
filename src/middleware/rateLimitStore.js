/**
 * Shared hit counter for express-rate-limit, kept in MySQL (2026-12-18).
 *
 * ── WHY ─────────────────────────────────────────────────────────────────────
 * The default store counts in each Node process's memory. Live runs PM2 in
 * cluster mode with 2 processes, so every limit was really twice as loose (10
 * wrong codes became 20) and every deploy / restart wiped the counts. There is
 * no Redis on the server; MySQL is already shared by both processes, and these
 * limits sit only on sign-in / code routes, so one small write per attempt is
 * nothing next to the bcrypt check behind it.
 *
 * ── TABLE ───────────────────────────────────────────────────────────────────
 * rate_limit_hits: one row per (limiter, IP). `reset_at_ms` is epoch
 * milliseconds from Node's clock (both processes share the machine), so no
 * MySQL / JS timezone conversion can shift a window. Created here on first use
 * (CREATE TABLE IF NOT EXISTS) because the production database has no public
 * address; the same statement is in initial_setup.sql. Expired rows are swept
 * now and then.
 *
 * If MySQL is unreachable the limiter lets the request through
 * (passOnStoreError in rateLimit.js): a sign-in outage is worse than an
 * unthrottled minute, and sign-in needs the database anyway.
 */
const CREATE_SQL = `CREATE TABLE IF NOT EXISTS \`rate_limit_hits\` (
  \`rl_key\` varchar(191) NOT NULL COMMENT 'limiter prefix + client IP',
  \`hits\` int unsigned NOT NULL DEFAULT 0,
  \`reset_at_ms\` bigint unsigned NOT NULL COMMENT 'Window end, epoch milliseconds',
  PRIMARY KEY (\`rl_key\`),
  KEY \`idx_rate_limit_reset\` (\`reset_at_ms\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Shared rate-limit counters (express-rate-limit)'`;

let ready = null;
const ensureTable = (sequelize) => {
    if (!ready) {
        ready = sequelize.query(CREATE_SQL).catch((e) => {
            ready = null; // try again on the next request
            throw e;
        });
    }
    return ready;
};

class MySqlRateLimitStore {
    /** @param {string} prefix one per limiter, so their counts never mix */
    constructor(prefix) {
        this.prefix = `${prefix}:`;
        // Counts live in the database, shared by every process.
        this.localKeys = false;
    }

    init(options) {
        this.windowMs = options.windowMs;
    }

    db() {
        // Required lazily: models load the DB config, which this file must not do at import time.
        return require('../models').sequelize;
    }

    async increment(key) {
        const sequelize = this.db();
        await ensureTable(sequelize);
        const k = this.prefix + key;
        const now = Date.now();
        const end = now + this.windowMs;
        // A new key, or a window that has ended, starts again at 1. MySQL applies the
        // assignments left to right, so `hits` still sees the OLD reset_at_ms.
        await sequelize.query(
            `INSERT INTO rate_limit_hits (rl_key, hits, reset_at_ms) VALUES (?, 1, ?)
             ON DUPLICATE KEY UPDATE
               hits = IF(reset_at_ms <= ?, 1, hits + 1),
               reset_at_ms = IF(reset_at_ms <= ?, ?, reset_at_ms)`,
            { replacements: [k, end, now, now, end] },
        );
        const [[row]] = await sequelize.query(
            'SELECT hits, reset_at_ms FROM rate_limit_hits WHERE rl_key = ?',
            { replacements: [k] },
        );
        if (Math.random() < 0.01) {
            sequelize.query('DELETE FROM rate_limit_hits WHERE reset_at_ms < ?', { replacements: [now] })
                .catch(() => {});
        }
        return {
            totalHits: Number(row?.hits || 1),
            resetTime: new Date(Number(row?.reset_at_ms || end)),
        };
    }

    async decrement(key) {
        const sequelize = this.db();
        await ensureTable(sequelize);
        await sequelize.query(
            'UPDATE rate_limit_hits SET hits = GREATEST(CAST(hits AS SIGNED) - 1, 0) WHERE rl_key = ? AND reset_at_ms > ?',
            { replacements: [this.prefix + key, Date.now()] },
        );
    }

    async resetKey(key) {
        const sequelize = this.db();
        await ensureTable(sequelize);
        await sequelize.query('DELETE FROM rate_limit_hits WHERE rl_key = ?', { replacements: [this.prefix + key] });
    }
}

module.exports = { MySqlRateLimitStore, CREATE_SQL };
