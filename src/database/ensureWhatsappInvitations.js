const fs = require('fs');
const path = require('path');

/**
 * WhatsApp invitations (2026-12-30): two columns and one table, added on server start when missing
 * because the production database has no public address. Re-running is a no-op; two PM2 copies may
 * start together (the second one's "duplicate column" is fine). By hand:
 *
 *   node src/database/ensureWhatsappInvitations.js
 */
const SQL_FILE = path.join(__dirname, 'migrations/sql/20261230-whatsapp-invitations.sql');
const COLUMN_EXISTS = 1060;

const ensureWhatsappInvitations = async () => {
    const { sequelize } = require('../models');
    const [cols] = await sequelize.query(
        `SELECT TABLE_NAME AS t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
          AND ((TABLE_NAME = 'msg91_configs' AND COLUMN_NAME = 'whatsapp') OR (TABLE_NAME = 'invitation_sends' AND COLUMN_NAME = 'provider'))`,
    );
    const have = new Set(cols.map((c) => c.t));
    const statements = fs.readFileSync(SQL_FILE, 'utf8').replace(/^--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean);
    for (const sql of statements) {
        const table = /^ALTER TABLE `(\w+)`/.exec(sql)?.[1];
        if (table && have.has(table)) continue;
        await sequelize.query(sql).catch((e) => { if (e.original?.errno !== COLUMN_EXISTS) throw e; });
    }
};

module.exports = { ensureWhatsappInvitations };

if (require.main === module) {
    require('dotenv').config();
    ensureWhatsappInvitations()
        .then(() => console.log(`${process.env.DB_NAME}: ready`))
        .catch((e) => { console.error(e.message); process.exitCode = 1; })
        .finally(() => require('../models').sequelize.close());
}
