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
const SQL_FILE = path.join(__dirname, 'migrations/sql/20261228-app-banners.sql');
const PERMISSIONS = [
    ['View Ads', 'app_banners.view'],
    ['Create Ads', 'app_banners.create'],
    ['Edit Ads', 'app_banners.edit'],
    ['Delete Ads', 'app_banners.delete'],
];

const ensureAppBanners = async () => {
    const { sequelize } = require('../models');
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
    await sequelize.query(fs.readFileSync(SQL_FILE, 'utf8').replace(/^--.*$/gm, ''));
    console.log('[ad management] table and permissions ready');
    return true;
};

module.exports = { ensureAppBanners };

if (require.main === module) {
    require('dotenv').config();
    ensureAppBanners()
        .then((made) => console.log(`${process.env.DB_NAME}: ${made ? 'created' : 'already up to date'}`))
        .catch((e) => { console.error(e.message); process.exitCode = 1; })
        .finally(() => require('../models').sequelize.close());
}
