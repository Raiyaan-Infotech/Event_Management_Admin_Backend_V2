const fs = require('fs');
const path = require('path');

/**
 * website_clients.is_client (2026-12-30), run on server start, awaited: the model reads the column.
 *
 * The accounts from before the column are marked ONCE, recorded in `data_migrations` in the same
 * transaction: a server that stops halfway does it at its next start, and later restarts never
 * mark a participant who has since set a password. By hand:
 *
 *   node src/database/ensureIsClient.js
 */
const NAME = '20261230-website-client-is-client';
const SQL_FILE = path.join(__dirname, 'migrations/sql/20261230-website-client-is-client.sql');

const ensureIsClient = async () => {
    const { sequelize } = require('../models');
    const [addColumn, markExisting] = fs.readFileSync(SQL_FILE, 'utf8')
        .replace(/^--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean);

    const [[column]] = await sequelize.query(
        `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'website_clients' AND COLUMN_NAME = 'is_client'`,
    );
    if (!Number(column.n)) {
        await sequelize.query(addColumn).catch((e) => {
            if (e.original?.code !== 'ER_DUP_FIELDNAME') throw e; // the other PM2 process added it
        });
    }

    await sequelize.query(
        `CREATE TABLE IF NOT EXISTS data_migrations (
            name VARCHAR(120) NOT NULL PRIMARY KEY,
            applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            note TEXT NULL
        )`,
    );
    return sequelize.transaction(async (transaction) => {
        // First, so a second PM2 process waits here and then finds it done.
        const [, added] = await sequelize.query('INSERT IGNORE INTO data_migrations (name) VALUES (?)', { replacements: [NAME], transaction });
        if (!Number(added?.affectedRows ?? added ?? 0)) return null;
        const [, meta] = await sequelize.query(markExisting, { transaction });
        const clients = Number(meta?.affectedRows ?? meta ?? 0);
        await sequelize.query('UPDATE data_migrations SET note = ? WHERE name = ?', { replacements: [JSON.stringify({ clients }), NAME], transaction });
        return { clients };
    });
};

module.exports = { ensureIsClient, NAME };

if (require.main === module) {
    require('dotenv').config();
    ensureIsClient()
        .then((r) => console.log(`${process.env.DB_NAME}: ${r ? `marked ${r.clients} client(s)` : 'already done'}`))
        .catch((e) => { console.error(e.message); process.exitCode = 1; })
        .finally(() => require('../models').sequelize.close());
}
