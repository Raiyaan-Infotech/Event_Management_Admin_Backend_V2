/**
 * Performance indexes (2026-12-04). Added on server start (PM2 instance 0 only) when missing,
 * because the production database has no public IP for a manual migration. Re-running is a
 * no-op: each index is looked up in information_schema first. Same SQL, for the record:
 * src/database/migrations/sql/20261204-performance-indexes.sql
 *
 *   guests(created_at)            nightly digest: guests added today
 *   guests(rsvp_responded_at)     nightly digest / RSVP summary: answers set today
 *   activity_logs(created_at)     admin Activity Log, newest first (table grows every action)
 *   events(end_date)              daily jobs: "event ends on day d" (end_date = d OR ...)
 */

const INDEXES = [
    { table: 'guests', name: 'idx_guests_created_at', columns: 'created_at' },
    { table: 'guests', name: 'idx_guests_rsvp_responded_at', columns: 'rsvp_responded_at' },
    { table: 'activity_logs', name: 'idx_activity_logs_created_at', columns: 'created_at' },
    { table: 'events', name: 'idx_events_end_date', columns: 'end_date' },
];

const ensureIndexes = async () => {
    const { sequelize } = require('../models');
    const added = [];
    for (const ix of INDEXES) {
        const [[tbl]] = await sequelize.query(
            'SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
            { replacements: [ix.table, ix.columns] },
        );
        if (!Number(tbl.n)) continue; // table or column not on this database: skip quietly
        const [[has]] = await sequelize.query(
            'SELECT COUNT(*) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?',
            { replacements: [ix.table, ix.name] },
        );
        if (Number(has.n)) continue;
        await sequelize.query(`ALTER TABLE \`${ix.table}\` ADD INDEX \`${ix.name}\` (\`${ix.columns}\`)`);
        added.push(`${ix.table}.${ix.name}`);
    }
    if (added.length) console.log(`[indexes] added: ${added.join(', ')}`);
    return added;
};

module.exports = { ensureIndexes, INDEXES };
