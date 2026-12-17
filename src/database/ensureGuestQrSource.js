/**
 * guests.source += 'qr' (2026-12-16, Jamal's live run): a guest made by someone
 * scanning the event QR in the app was saved as 'manual', so the host could not
 * tell a QR self-registration from a guest they typed in. Run on server start
 * (PM2 instance 0) because the production database has no public address —
 * same reason as ensurePushAudience.js. Re-running is a no-op.
 *
 * Same SQL by hand:
 *   ALTER TABLE `guests` MODIFY `source` ENUM('manual','import','qr') NOT NULL DEFAULT 'manual';
 */
const ensureGuestQrSource = async () => {
    const { sequelize } = require('../models');
    const [[row]] = await sequelize.query(
        'SELECT COLUMN_TYPE AS t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
        { replacements: ['guests', 'source'] },
    );
    if (!row || String(row.t).includes("'qr'")) return false;
    await sequelize.query(
        "ALTER TABLE `guests` MODIFY `source` ENUM('manual','import','qr') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'manual'",
    );
    console.log("[guests] source += 'qr'");
    return true;
};

module.exports = { ensureGuestQrSource };
