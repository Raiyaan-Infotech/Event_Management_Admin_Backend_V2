/**
 * App Studio themes table (2026-12-18), created on server start when missing (the
 * production database has no public IP for a manual migration). Re-running is a
 * no-op; safe with PM2 cluster (CREATE TABLE IF NOT EXISTS).
 * Same SQL, for the record: src/database/migrations/sql/20261218-app-studio-themes.sql
 * No permission rows: App Studio uses the Home Screen Themes permissions
 * (home_screen_templates.view / create / edit / delete).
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

const ensureAppStudio = async () => {
    const { sequelize } = require('../models');
    const [[has]] = await sequelize.query(
        "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'app_studio_themes'",
    );
    if (Number(has.n)) return false;
    await sequelize.query(SQL);
    console.log('[app studio] created table app_studio_themes');
    return true;
};

module.exports = { ensureAppStudio, SQL };
