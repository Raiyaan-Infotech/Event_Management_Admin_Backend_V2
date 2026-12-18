-- App Studio themes (2026-12-18). Applied on server start by src/database/ensureAppStudio.js;
-- this file is the record. Mobile app screens built in admin -> App Studio.
CREATE TABLE IF NOT EXISTS `app_studio_themes` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(120) NOT NULL,
  `event_category_id` INT UNSIGNED NULL,
  `draft_schema` JSON NULL,
  `draft_revision` INT UNSIGNED NOT NULL DEFAULT 1,
  `published_schema` JSON NULL,
  `version` INT UNSIGNED NOT NULL DEFAULT 0,
  `published_at` DATETIME NULL,
  `is_active` TINYINT NOT NULL DEFAULT 1,
  `company_id` INT NULL,
  `created_by` INT UNSIGNED NULL,
  `updated_by` INT UNSIGNED NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted_at` DATETIME NULL,
  PRIMARY KEY (`id`),
  KEY `ix_app_studio_themes_category` (`event_category_id`, `is_active`),
  KEY `ix_app_studio_themes_company` (`company_id`, `deleted_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
