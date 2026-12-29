const fs = require('fs');
const path = require('path');

/**
 * Ad Management schema (2026-12-28), run on server start because the production database has no
 * public address. Re-running is a no-op; safe with PM2 cluster. By hand:
 *
 *   node src/database/ensureAppBanners.js
 *
 * The app_banners.* permissions are made with the table, on the first run only. No role is given
 * them: developer and super admin have them already, other roles are ticked in Roles.
 */
const readSql = (name) => fs.readFileSync(path.join(__dirname, 'migrations/sql', name), 'utf8').replace(/^--.*$/gm, '').trim();
const TABLE_SQL = '20261228-app-banners.sql';
const TRANSITION_SQL = '20261229-app-banner-transition.sql';
const PERMISSIONS = [
    ['View Ads', 'app_banners.view'],
    ['Create Ads', 'app_banners.create'],
    ['Edit Ads', 'app_banners.edit'],
    ['Delete Ads', 'app_banners.delete'],
];

/** The per-ad transition (2026-12-29), also for a table that is there already. */
const ensureTransition = async (sequelize) => {
    const [found] = await sequelize.query(
        "SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'app_banners' AND COLUMN_NAME = 'transition'",
    );
    if (found.length) return false;
    try {
        await sequelize.query(readSql(TRANSITION_SQL));
    } catch (e) {
        // The other PM2 copy added it in the same moment.
        if ((e.original || e).code === 'ER_DUP_FIELDNAME') return false;
        throw e;
    }
    console.log('[ad management] transition column ready');
    return true;
};

const ensureTable = async (sequelize) => {
    const [found] = await sequelize.query(
        "SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'app_banners'",
    );
    if (found.length) return false;

    // Permissions first: the table marks the run as done.
    await sequelize.query(
        "INSERT IGNORE INTO modules (name, slug, description) VALUES ('Ad Management', 'app_banners', 'Ads on the Home page of the mobile app')",
    );
    for (const [name, slug] of PERMISSIONS) {
        await sequelize.query(
            "INSERT IGNORE INTO permissions (name, slug, module_id, module) SELECT ?, ?, id, 'app_banners' FROM modules WHERE slug = 'app_banners'",
            { replacements: [name, slug] },
        );
    }
    await sequelize.query(readSql(TABLE_SQL));
    console.log('[ad management] table and permissions ready');
    return true;
};

const ensureAppBanners = async () => {
    const { sequelize } = require('../models');
    const made = await ensureTable(sequelize);
    return (await ensureTransition(sequelize)) || made;
};

module.exports = { ensureAppBanners };

if (require.main === module) {
    require('dotenv').config();
    ensureAppBanners()
        .then((made) => console.log(`${process.env.DB_NAME}: ${made ? 'created' : 'already up to date'}`))
        .catch((e) => { console.error(e.message); process.exitCode = 1; })
        .finally(() => require('../models').sequelize.close());
}
