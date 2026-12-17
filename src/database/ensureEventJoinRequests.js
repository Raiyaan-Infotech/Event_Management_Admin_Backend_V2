/**
 * event_join_requests (2026-12-17, Jamal): someone not on a PRIVATE event's
 * guest list asks to join. Run on server start (PM2 instance 0) because the
 * production database has no public address — same reason as
 * ensureGuestQrSource.js. Re-running is a no-op (CREATE TABLE IF NOT EXISTS).
 * The same statement is in initial_setup.sql.
 */
const ensureEventJoinRequests = async () => {
    const { sequelize } = require('../models');
    const [[row]] = await sequelize.query(
        'SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
        { replacements: ['event_join_requests'] },
    );
    if (row && Number(row.n) > 0) return false;
    await sequelize.query(`CREATE TABLE IF NOT EXISTS \`event_join_requests\` (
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
  CONSTRAINT \`fk_join_request_event\` FOREIGN KEY (\`event_id\`) REFERENCES \`events\` (\`id\`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Requests to join a private event'`);
    console.log('[event_join_requests] table created');
    return true;
};

module.exports = { ensureEventJoinRequests };
