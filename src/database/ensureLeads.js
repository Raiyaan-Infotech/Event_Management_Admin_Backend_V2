const fs = require('fs');
const path = require('path');

/**
 * Lead Management schema (2026-12-28), run on server start because the production database has no
 * public address. Re-running is a no-op; safe with PM2 cluster. By hand:
 *
 *   node src/database/ensureLeads.js
 *
 * The leads.* permissions are made on the first run only. No role is given them: developer and
 * super admin have them already, other roles are ticked in Roles.
 */
const SQL_FILE = path.join(__dirname, 'migrations/sql/20261228-leads.sql');
const TABLES = ['leads', 'lead_follow_ups', 'lead_notes', 'lead_replies', 'lead_events'];
const PERMISSIONS = [
    ['View Leads', 'leads.view'],
    ['Edit Leads', 'leads.edit'],
    ['Delete Leads', 'leads.delete'],
];

const ensureLeads = async () => {
    const { sequelize } = require('../models');
    const [found] = await sequelize.query(
        'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (:names)',
        { replacements: { names: TABLES } },
    );
    if (found.length === TABLES.length) return false;

    // Permissions first: the last table marks the run as done.
    await sequelize.query(
        "INSERT IGNORE INTO modules (name, slug, description) VALUES ('Lead Management', 'leads', 'Enquiries from the mobile app')",
    );
    for (const [name, slug] of PERMISSIONS) {
        await sequelize.query(
            "INSERT IGNORE INTO permissions (name, slug, module_id, module) SELECT ?, ?, id, 'leads' FROM modules WHERE slug = 'leads'",
            { replacements: [name, slug] },
        );
    }
    const statements = fs.readFileSync(SQL_FILE, 'utf8').replace(/^--.*$/gm, '').split(/;\s*(?:\r?\n|$)/).filter((s) => s.trim());
    for (const sql of statements) await sequelize.query(sql);
    console.log('[leads] tables and permissions ready');
    return true;
};

module.exports = { ensureLeads };

if (require.main === module) {
    require('dotenv').config();
    ensureLeads()
        .then((made) => console.log(`${process.env.DB_NAME}: ${made ? 'created' : 'already up to date'}`))
        .catch((e) => { console.error(e.message); process.exitCode = 1; })
        .finally(() => require('../models').sequelize.close());
}
