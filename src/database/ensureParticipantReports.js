const fs = require('fs');
const path = require('path');

/**
 * Participant reports schema (2026-12-29), run on server start because the production database has
 * no public address. Re-running is a no-op; safe with PM2 cluster. By hand:
 *
 *   node src/database/ensureParticipantReports.js
 *
 * The participant_reports.* permissions are made with the table, on the first run only. No role is
 * given them: developer and super admin have them already, other roles are ticked in Roles.
 */
const SQL_FILE = path.join(__dirname, 'migrations/sql/20261229-participant-reports.sql');
const PERMISSIONS = [
    ['View Participant Reports', 'participant_reports.view'],
    ['Edit Participant Reports', 'participant_reports.edit'],
];

const ensureParticipantReports = async () => {
    const { sequelize } = require('../models');
    const [found] = await sequelize.query(
        "SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'participant_reports'",
    );
    if (found.length) return false;

    // Permissions first: the table marks the run as done.
    await sequelize.query(
        "INSERT IGNORE INTO modules (name, slug, description) VALUES ('Participant Reports', 'participant_reports', 'Reports about participants from the mobile app')",
    );
    for (const [name, slug] of PERMISSIONS) {
        await sequelize.query(
            "INSERT IGNORE INTO permissions (name, slug, module_id, module) SELECT ?, ?, id, 'participant_reports' FROM modules WHERE slug = 'participant_reports'",
            { replacements: [name, slug] },
        );
    }
    await sequelize.query(fs.readFileSync(SQL_FILE, 'utf8').replace(/^--.*$/gm, '').trim());
    console.log('[participant reports] table and permissions ready');
    return true;
};

module.exports = { ensureParticipantReports };

if (require.main === module) {
    require('dotenv').config();
    ensureParticipantReports()
        .then((made) => console.log(`${process.env.DB_NAME}: ${made ? 'created' : 'already up to date'}`))
        .catch((e) => { console.error(e.message); process.exitCode = 1; })
        .finally(() => require('../models').sequelize.close());
}
