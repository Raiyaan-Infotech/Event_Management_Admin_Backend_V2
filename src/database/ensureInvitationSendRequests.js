const fs = require('fs');
const path = require('path');

/**
 * The table that stops an invitation going out twice (2026-12-24). Run on server start because
 * the production database has no public address. Re-running is a no-op; safe with PM2 cluster.
 * By hand:
 *
 *   node src/database/ensureInvitationSendRequests.js
 */
const SQL_FILE = path.join(__dirname, 'migrations/sql/20261224-invitation-send-requests.sql');

const ensureInvitationSendRequests = async () => {
    const { sequelize } = require('../models');
    await sequelize.query(fs.readFileSync(SQL_FILE, 'utf8').replace(/^--.*$/gm, ''));
};

module.exports = { ensureInvitationSendRequests };

if (require.main === module) {
    require('dotenv').config();
    ensureInvitationSendRequests()
        .then(() => console.log(`${process.env.DB_NAME}: ready`))
        .catch((e) => { console.error(e.message); process.exitCode = 1; })
        .finally(() => require('../models').sequelize.close());
}
