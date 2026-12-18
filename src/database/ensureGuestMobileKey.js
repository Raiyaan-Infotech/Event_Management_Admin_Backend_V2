/**
 * guests.mobile_key (2026-12-18, db-review): the last 10 digits of `mobile`,
 * kept by MySQL itself (a STORED generated column) and indexed.
 *
 * Guest look-ups by mobile used to compare RIGHT(REGEXP_REPLACE(mobile, ...), 10)
 * on every row: no index can serve a function of a column, so finding "the
 * guest with this number" read the host's whole guest list — and the app's
 * "invited events for this number" read the WHOLE guests table, every host.
 * Queries now compare mobile_key, which the index below answers directly.
 *
 * (A functional index on the expression itself is refused by MySQL here:
 * REGEXP_REPLACE with a plain '...' literal mixes the binary and unicode
 * character sets inside an index. Hence the explicit _utf8mb4 literals.)
 *
 * Run on server start (PM2 instance 0) like the other ensure* files, because
 * the production database has no public address. Re-running is a no-op.
 * The same column and index are in initial_setup.sql.
 */
const COLUMN_SQL = "ALTER TABLE guests ADD COLUMN `mobile_key` varchar(10) "
    + "GENERATED ALWAYS AS (RIGHT(REGEXP_REPLACE(`mobile`, _utf8mb4'[^0-9]' COLLATE utf8mb4_unicode_ci, "
    + "_utf8mb4'' COLLATE utf8mb4_unicode_ci), 10)) STORED COMMENT 'Last 10 digits of mobile (kept by MySQL)'";
const INDEX_SQL = 'ALTER TABLE guests ADD INDEX `idx_guests_mobile_key` (`mobile_key`, `website_client_id`)';

const ensureGuestMobileKey = async () => {
    const { sequelize } = require('../models');
    const [[col]] = await sequelize.query(
        `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'guests' AND COLUMN_NAME = 'mobile_key'`,
    );
    const [[idx]] = await sequelize.query(
        `SELECT COUNT(*) AS n FROM information_schema.STATISTICS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'guests' AND INDEX_NAME = 'idx_guests_mobile_key'`,
    );
    let changed = false;
    if (!Number(col.n)) {
        await sequelize.query(COLUMN_SQL);
        console.log('[guests.mobile_key] column added');
        changed = true;
    }
    if (!Number(idx.n)) {
        await sequelize.query(INDEX_SQL);
        console.log('[guests.mobile_key] index added');
        changed = true;
    }
    return changed;
};

module.exports = { ensureGuestMobileKey };
