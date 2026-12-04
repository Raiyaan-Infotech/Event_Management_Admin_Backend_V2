/**
 * Push Notifications → Audience (client portal, 2026-12-04). Created on server start (PM2
 * instance 0) when missing — the production database has no public IP for a manual migration,
 * same reason as ensureIndexes.js. Re-running is a no-op. Same SQL, for the record:
 * src/database/migrations/sql/20261204-push-audiences.sql
 *
 *   event_push_audiences            a guest group (rsvp-based or custom)
 *   event_push_audience_members     the guests of a custom group
 *   event_notifications.audience_id + audience ENUM value 'audience'
 */

const has = async (sequelize, sql, replacements) => {
    const [[row]] = await sequelize.query(sql, { replacements });
    return Number(row.n) > 0;
};

const ensurePushAudience = async () => {
    const { sequelize } = require('../models');
    const done = [];

    await sequelize.query(`
CREATE TABLE IF NOT EXISTS \`event_push_audiences\` (
  \`id\`                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  \`event_id\`          INT UNSIGNED NOT NULL,
  \`website_client_id\` INT UNSIGNED NOT NULL,
  \`company_id\`        INT NULL,
  \`name\`              VARCHAR(120) NOT NULL,
  \`description\`       VARCHAR(500) NULL,
  \`type\`              ENUM('rsvp','custom') NOT NULL DEFAULT 'custom',
  \`rsvp_responses\`    JSON NULL COMMENT 'yes / no / maybe / none — rsvp audiences',
  \`status\`            ENUM('active','inactive') NOT NULL DEFAULT 'active',
  \`created_at\`        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  \`updated_at\`        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`deleted_at\`        DATETIME NULL,
  PRIMARY KEY (\`id\`),
  KEY \`idx_epa_event\` (\`event_id\`),
  KEY \`idx_epa_client\` (\`website_client_id\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

    await sequelize.query(`
CREATE TABLE IF NOT EXISTS \`event_push_audience_members\` (
  \`id\`             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  \`audience_id\`    INT UNSIGNED NOT NULL,
  \`participant_id\` INT UNSIGNED NOT NULL,
  \`created_at\`     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`uq_epam_member\` (\`audience_id\`, \`participant_id\`),
  KEY \`idx_epam_participant\` (\`participant_id\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

    const notifications = await has(sequelize,
        'SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
        ['event_notifications']);
    if (notifications) {
        const col = await has(sequelize,
            'SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
            ['event_notifications', 'audience_id']);
        if (!col) {
            await sequelize.query("ALTER TABLE `event_notifications` ADD COLUMN `audience_id` INT UNSIGNED NULL COMMENT 'event_push_audiences.id — audience audience' AFTER `audience`");
            done.push('event_notifications.audience_id');
        }
        const [[enumRow]] = await sequelize.query(
            'SELECT COLUMN_TYPE AS t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
            { replacements: ['event_notifications', 'audience'] },
        );
        if (enumRow && !String(enumRow.t).includes("'audience'")) {
            await sequelize.query("ALTER TABLE `event_notifications` MODIFY `audience` ENUM('all','specific','groups','audience') NOT NULL DEFAULT 'all'");
            done.push("event_notifications.audience += 'audience'");
        }
    }
    if (done.length) console.log(`[push-audience] schema: ${done.join(', ')}`);
    return done;
};

module.exports = { ensurePushAudience };
