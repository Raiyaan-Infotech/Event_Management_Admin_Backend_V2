/**
 * event_join_requests (2026-12-17, Jamal): someone not on a PRIVATE event's
 * guest list asks to join. Run on server start (PM2 instance 0) because the
 * production database has no public address — same reason as
 * ensureGuestQrSource.js. Re-running is a no-op.
 * The same statement is in initial_setup.sql.
 *
 * 2026-12-18 (db-review): both client columns now point at website_clients like
 * the 30 other tables that hold a client id. Accounts are soft-deleted (paranoid),
 * so the keys only act when a row is removed for real (by hand, in SQL) — then the
 * requests go with it instead of being left pointing at nobody. A table made
 * before this date gets the keys here; rows already pointing at a missing account
 * are removed first, or adding the key would fail.
 */
const FOREIGN_KEYS = [
    { name: 'fk_join_request_host', column: 'website_client_id' },
    { name: 'fk_join_request_requester', column: 'requester_client_id' },
];

const CREATE_SQL = `CREATE TABLE IF NOT EXISTS \`event_join_requests\` (
  \`id\` int unsigned NOT NULL AUTO_INCREMENT,
  \`event_id\` int unsigned NOT NULL,
  \`website_client_id\` int unsigned NOT NULL COMMENT 'The HOST (event owner)',
  \`requester_client_id\` int unsigned NOT NULL COMMENT 'Who asked (website_clients.id)',
  \`status\` enum('pending','approved','declined') NOT NULL DEFAULT 'pending',
  \`name\` varchar(200) NOT NULL,
  \`email\` varchar(255) NOT NULL,
  \`dial_code\` varchar(8) NOT NULL DEFAULT '+91',
  \`mobile\` varchar(20) NOT NULL,
  \`reason\` varchar(500) NOT NULL COMMENT 'Why they want to attend',
  \`created_at\` datetime NOT NULL,
  \`updated_at\` datetime NOT NULL,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`uq_join_request_event_person\` (\`event_id\`,\`requester_client_id\`),
  KEY \`idx_join_request_host\` (\`website_client_id\`,\`status\`,\`created_at\`),
  CONSTRAINT \`fk_join_request_event\` FOREIGN KEY (\`event_id\`) REFERENCES \`events\` (\`id\`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT \`fk_join_request_host\` FOREIGN KEY (\`website_client_id\`) REFERENCES \`website_clients\` (\`id\`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT \`fk_join_request_requester\` FOREIGN KEY (\`requester_client_id\`) REFERENCES \`website_clients\` (\`id\`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Requests to join a private event'`;

const ensureEventJoinRequests = async () => {
    const { sequelize } = require('../models');
    const [[row]] = await sequelize.query(
        'SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
        { replacements: ['event_join_requests'] },
    );
    if (!row || Number(row.n) === 0) {
        await sequelize.query(CREATE_SQL);
        console.log('[event_join_requests] table created');
        return true;
    }

    // Existing table (made 2026-12-17 without the client keys): add what is missing.
    const [have] = await sequelize.query(
        `SELECT CONSTRAINT_NAME AS name FROM information_schema.TABLE_CONSTRAINTS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'event_join_requests' AND CONSTRAINT_TYPE = 'FOREIGN KEY'`,
    );
    const names = new Set(have.map((r) => r.name));
    const missing = FOREIGN_KEYS.filter((fk) => !names.has(fk.name));
    if (!missing.length) return false;

    for (const fk of missing) {
        // A request whose account no longer exists can never be approved or shown.
        const [res] = await sequelize.query(
            `DELETE r FROM event_join_requests r
               LEFT JOIN website_clients c ON c.id = r.\`${fk.column}\`
              WHERE c.id IS NULL`,
        );
        const removed = Number(res?.affectedRows || 0);
        if (removed) console.log(`[event_join_requests] removed ${removed} request(s) with no ${fk.column} account`);
        await sequelize.query(
            `ALTER TABLE event_join_requests ADD CONSTRAINT \`${fk.name}\` FOREIGN KEY (\`${fk.column}\`)
               REFERENCES website_clients (id) ON DELETE CASCADE ON UPDATE CASCADE`,
        );
        console.log(`[event_join_requests] added ${fk.name}`);
    }
    return true;
};

module.exports = { ensureEventJoinRequests };
