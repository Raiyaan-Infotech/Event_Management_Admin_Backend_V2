const fs = require('fs');
const path = require('path');

/**
 * Organizer Support tables (2026-12-30), run on server start because the production database has
 * no public address. Re-running is a no-op; safe with PM2 cluster. By hand:
 *
 *   node src/database/ensureOrganizerSupport.js
 *
 * The organizer_support.* permissions are made with the tables, on the first run only. No role is
 * given them: developer and super admin have them already, other roles are ticked in Roles.
 */
const SQL_FILE = path.join(__dirname, 'migrations/sql/20261230-organizer-support.sql');
/** End chat, feedback and Online / Offline (2026-12-31). */
const END_SQL_FILE = path.join(__dirname, 'migrations/sql/20261231-organizer-support-end.sql');
const PERMISSIONS = [
    ['View Organizer Support', 'organizer_support.view'],
    ['Reply in Organizer Support', 'organizer_support.edit'],
];

const statementsOf = (file) => fs.readFileSync(file, 'utf8').replace(/^--.*$/gm, '').split(/;\s*$/m).map((s) => s.trim()).filter(Boolean);

const ensureTables = async (sequelize) => {
    // The second table of the file: it marks the run as done.
    const [found] = await sequelize.query(
        "SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organizer_support_messages'",
    );
    if (found.length) return false;

    await sequelize.query(
        "INSERT IGNORE INTO modules (name, slug, description) VALUES ('Organizer Support', 'organizer_support', 'Chat between organizers (Event Studio) and the EventInvit team')",
    );
    for (const [name, slug] of PERMISSIONS) {
        await sequelize.query(
            "INSERT IGNORE INTO permissions (name, slug, module_id, module) SELECT ?, ?, id, 'organizer_support' FROM modules WHERE slug = 'organizer_support'",
            { replacements: [name, slug] },
        );
    }
    for (const statement of statementsOf(SQL_FILE)) await sequelize.query(statement);
    console.log('[organizer support] tables and permissions ready');
    return true;
};

const ensureEndChat = async (sequelize) => {
    // The last table of the file: it marks the run as done.
    const [found] = await sequelize.query(
        "SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organizer_support_presence'",
    );
    const [column] = await sequelize.query(
        "SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organizer_support_chats' AND COLUMN_NAME = 'status'",
    );
    if (found.length && column.length) return false;
    for (const statement of statementsOf(END_SQL_FILE)) {
        await sequelize.query(statement).catch((e) => {
            if (e.original?.code !== 'ER_DUP_FIELDNAME') throw e; // added before, or by the other PM2 process
        });
    }
    console.log('[organizer support] end chat, feedback and presence ready');
    return true;
};

const ensureOrganizerSupport = async () => {
    const { sequelize } = require('../models');
    const made = await ensureTables(sequelize);
    return (await ensureEndChat(sequelize)) || made;
};

module.exports = { ensureOrganizerSupport };

if (require.main === module) {
    require('dotenv').config();
    ensureOrganizerSupport()
        .then((made) => console.log(`${process.env.DB_NAME}: ${made ? 'created' : 'already up to date'}`))
        .catch((e) => { console.error(e.message); process.exitCode = 1; })
        .finally(() => require('../models').sequelize.close());
}
