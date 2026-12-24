const fs = require('fs');
const path = require('path');

/**
 * Table behind services/accountDeletion.service.js (2026-12-24). Run on server start; re-running is
 * a no-op, safe with PM2 cluster. By hand:
 *
 *   node src/database/ensureAccountDeletion.js
 */
const SQL_FILE = path.join(__dirname, 'migrations/sql/20261224-account-deletion.sql');

const ensureAccountDeletion = async () => {
    const { sequelize } = require('../models');
    const [rows] = await sequelize.query(
        "SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'client_deletion_codes'",
    );
    if (rows.length) return false;
    await sequelize.query(fs.readFileSync(SQL_FILE, 'utf8').replace(/^--.*$/gm, ''));
    console.log('[account deletion] table ready');
    return true;
};

module.exports = { ensureAccountDeletion };

if (require.main === module) {
    require('dotenv').config();
    ensureAccountDeletion()
        .then((made) => console.log(`${process.env.DB_NAME}: ${made ? 'created' : 'already up to date'}`))
        .catch((e) => { console.error(e.message); process.exitCode = 1; })
        .finally(() => require('../models').sequelize.close());
}
