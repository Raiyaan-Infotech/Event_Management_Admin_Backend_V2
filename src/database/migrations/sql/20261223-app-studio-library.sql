-- App Studio project library (2026-12-23): the UI library ZIP of the whole project, uploaded
-- in Admin → App Studio → Project library. Applied on server start by
-- src/database/ensureAppStudio.js, which READS THIS FILE. Additive, safe to run again.
-- Undo = drop the table; the fonts, icons and palettes it made stay usable as normal ones.
-- One row per company (the unique key also stops two first uploads at once). The assets
-- themselves are rows of app_studio_fonts / _icon_sets / _palettes, updated in place by a
-- newer ZIP, so the ids saved in themes stay valid.
CREATE TABLE IF NOT EXISTS `app_studio_libraries` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `company_id` INT NOT NULL,
  `name` VARCHAR(80) NOT NULL,
  `project` VARCHAR(80) NULL,
  `version` VARCHAR(20) NOT NULL,
  `revision` INT UNSIGNED NOT NULL DEFAULT 1 COMMENT '+1 with every upload',
  `file_name` VARCHAR(200) NOT NULL,
  `file_sha1` CHAR(40) NOT NULL,
  `heading_font_id` INT UNSIGNED NOT NULL,
  `body_font_id` INT UNSIGNED NOT NULL,
  `icon_set_id` INT UNSIGNED NOT NULL,
  `palette_id` INT UNSIGNED NOT NULL COMMENT 'the default colour set',
  `items` JSON NOT NULL COMMENT 'which rows came from the library: { fonts, palettes, icons }',
  `components` JSON NOT NULL COMMENT 'how its component list compares with ours',
  `uploaded_at` DATETIME NOT NULL,
  `uploaded_by` INT UNSIGNED NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_app_studio_libraries_company` (`company_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
