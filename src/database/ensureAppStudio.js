const fs = require('fs');
const path = require('path');

/**
 * App Studio themes table (2026-12-18), created on server start when missing (the
 * production database has no public IP for a manual migration). Re-running is a
 * no-op; safe with PM2 cluster (CREATE TABLE IF NOT EXISTS).
 * Same SQL, for the record: src/database/migrations/sql/20261218-app-studio-themes.sql
 * No permission rows: App Studio uses the Home Screen Themes permissions
 * (home_screen_templates.view / create / edit / delete).
 *
 * The asset library tables (2026-12-22: fonts, icon sets, palettes, components) come from
 * migrations/sql/20261222-app-studio-assets.sql, read here so there is one copy of the SQL.
 *
 * events.app_studio_theme_id (2026-12-22): the theme an event's home page is drawn with in
 * the mobile app; NULL = its home screen theme, as before. The Event model reads it on every
 * event query. Same SQL: migrations/sql/20261222-event-app-studio-theme.sql
 *
 * home_screen_templates.app_studio_theme_id (2026-12-22): the design "Edit Theme" opens, one
 * per theme. Same SQL: migrations/sql/20261222-home-theme-design.sql
 */
const SQL = `CREATE TABLE IF NOT EXISTS \`app_studio_themes\` (
  \`id\` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  \`name\` VARCHAR(120) NOT NULL,
  \`event_category_id\` INT UNSIGNED NULL,
  \`draft_schema\` JSON NULL,
  \`draft_revision\` INT UNSIGNED NOT NULL DEFAULT 1,
  \`published_schema\` JSON NULL,
  \`version\` INT UNSIGNED NOT NULL DEFAULT 0,
  \`published_at\` DATETIME NULL,
  \`is_active\` TINYINT NOT NULL DEFAULT 1,
  \`company_id\` INT NULL,
  \`created_by\` INT UNSIGNED NULL,
  \`updated_by\` INT UNSIGNED NULL,
  \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`deleted_at\` DATETIME NULL,
  PRIMARY KEY (\`id\`),
  KEY \`ix_app_studio_themes_category\` (\`event_category_id\`, \`is_active\`),
  KEY \`ix_app_studio_themes_company\` (\`company_id\`, \`deleted_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;

const ASSETS_SQL = path.join(__dirname, 'migrations/sql/20261222-app-studio-assets.sql');
const TABLES = ['app_studio_themes', 'app_studio_fonts', 'app_studio_icon_sets', 'app_studio_palettes', 'app_studio_components'];

const ensureEventColumn = async (sequelize) => {
    const [[has]] = await sequelize.query(
        "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'events' AND COLUMN_NAME = 'app_studio_theme_id'",
    );
    if (Number(has.n)) return;
    try {
        await sequelize.query("ALTER TABLE `events` ADD COLUMN `app_studio_theme_id` INT UNSIGNED NULL COMMENT 'App Studio theme drawn as the home page in the app. NULL = home_screen_template_id' AFTER `home_day_order`");
        console.log('[app studio] added events.app_studio_theme_id');
    } catch (e) {
        // The other PM2 copy added it at the same moment.
        if (!/duplicate column/i.test(e.message)) throw e;
    }
};

const ensureHomeThemeColumn = async (sequelize) => {
    const [[state]] = await sequelize.query(
        `SELECT (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'home_screen_templates') AS tbl,
                (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'home_screen_templates' AND COLUMN_NAME = 'app_studio_theme_id') AS col`,
    );
    if (!Number(state.tbl) || Number(state.col)) return;
    try {
        // Column and unique key in one statement: never one without the other.
        await sequelize.query("ALTER TABLE `home_screen_templates` ADD COLUMN `app_studio_theme_id` INT UNSIGNED NULL COMMENT 'App Studio design of this theme. Not read by the app yet', ADD UNIQUE KEY `uq_home_screen_templates_app_studio_theme` (`app_studio_theme_id`)");
        console.log('[app studio] added home_screen_templates.app_studio_theme_id');
    } catch (e) {
        // The other PM2 copy added it at the same moment.
        if (!/duplicate column/i.test(e.message)) throw e;
    }
};

const ensureAppStudio = async () => {
    const { sequelize } = require('../models');
    await ensureEventColumn(sequelize);
    await ensureHomeThemeColumn(sequelize);
    const [rows] = await sequelize.query(
        'SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (:names)',
        { replacements: { names: TABLES } },
    );
    const have = new Set(rows.map((r) => r.name));
    const missing = TABLES.filter((t) => !have.has(t));
    if (!missing.length) return false;

    const assets = fs.readFileSync(ASSETS_SQL, 'utf8').replace(/^--.*$/gm, '').split(/;\s*(?:\r?\n|$)/);
    for (const sql of [SQL, ...assets]) {
        if (sql.trim()) await sequelize.query(sql);
    }
    console.log(`[app studio] created table(s) ${missing.join(', ')}`);
    return true;
};

module.exports = { ensureAppStudio, SQL };
