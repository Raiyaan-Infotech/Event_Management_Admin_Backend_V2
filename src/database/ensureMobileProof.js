const fs = require('fs');
const path = require('path');

/**
 * Columns and table behind services/mobileProof.service.js (2026-12-24). Run on server start,
 * awaited: the client and session models read these columns. Re-running is a no-op; safe with
 * PM2 cluster. By hand:
 *
 *   node src/database/ensureMobileProof.js
 */
const SQL_FILE = path.join(__dirname, 'migrations/sql/20261224-mobile-proof.sql');
const COLUMNS = [
    ['website_clients', 'mobile_proved', "varchar(20) DEFAULT NULL COMMENT 'Full number (+91...) a code really proved; counts only while it equals dial_code + mobile'"],
    ['website_clients', 'mobile_proved_at', 'datetime DEFAULT NULL'],
    ['website_clients', 'otp_sent_to', "varchar(60) DEFAULT NULL COMMENT 'Number the live otp_hash was sent to, tied to that hash'"],
    ['client_sessions', 'mobile_unproved', "tinyint(1) NOT NULL DEFAULT 0 COMMENT '1 = opened without a real code: no organizer access'"],
];

const ensureMobileProof = async () => {
    const { sequelize } = require('../models');
    const [rows] = await sequelize.query(
        `SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('website_clients', 'client_sessions', 'client_mobile_codes')`,
    );
    const have = new Set(rows.map((r) => `${r.t}.${r.c}`));
    let changed = false;
    for (const [table, column, type] of COLUMNS) {
        if (have.has(`${table}.${column}`)) continue;
        await sequelize.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${type}`).catch((e) => {
            if (e.original?.code !== 'ER_DUP_FIELDNAME') throw e; // the other PM2 process added it
        });
        changed = true;
    }
    if (!have.has('client_mobile_codes.website_client_id')) {
        await sequelize.query(fs.readFileSync(SQL_FILE, 'utf8').replace(/^--.*$/gm, ''));
        changed = true;
    }
    if (changed) console.log('[mobile proof] columns and table ready');
    return changed;
};

module.exports = { ensureMobileProof };

if (require.main === module) {
    require('dotenv').config();
    ensureMobileProof()
        .then((made) => console.log(`${process.env.DB_NAME}: ${made ? 'created' : 'already up to date'}`))
        .catch((e) => { console.error(e.message); process.exitCode = 1; })
        .finally(() => require('../models').sequelize.close());
}
