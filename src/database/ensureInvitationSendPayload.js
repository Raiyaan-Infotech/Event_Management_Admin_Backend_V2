/**
 * Send Invitation redesign (2026-12-15): invitation_sends.payload + template_code.
 * Added on server start when missing — production's database has no public address for a
 * manual migration (same reason as ensurePushAudience.js). Re-running is a no-op.
 * Same SQL, for the record: src/database/migrations/sql/20261215-invitation-send-payload.sql
 */

const ensureInvitationSendPayload = async () => {
    const { sequelize } = require('../models');
    const [cols] = await sequelize.query(
        `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'invitation_sends'`,
    );
    if (!cols.length) return []; // no table yet: nothing to extend
    const have = new Set(cols.map((c) => c.name));
    const done = [];
    if (!have.has('payload')) {
        await sequelize.query("ALTER TABLE `invitation_sends` ADD COLUMN `payload` JSON NULL COMMENT 'channel fields: title, short_message, image, button_label, destination, sound, badge, timezone' AFTER `message`");
        done.push('payload');
    }
    if (!have.has('template_code')) {
        await sequelize.query("ALTER TABLE `invitation_sends` ADD COLUMN `template_code` VARCHAR(60) NULL COMMENT 'themes.code used for this send' AFTER `payload`");
        done.push('template_code');
    }
    if (done.length) console.log(`invitation_sends: added ${done.join(', ')}`);
    return done;
};

module.exports = { ensureInvitationSendPayload };
