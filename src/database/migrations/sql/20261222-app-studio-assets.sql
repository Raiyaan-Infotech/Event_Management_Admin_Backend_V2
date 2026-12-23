-- App Studio asset library (2026-12-22). Applied on server start by
-- src/database/ensureAppStudio.js, which READS THIS FILE: one statement per table, each
-- CREATE TABLE IF NOT EXISTS (additive, safe to run again). Undo = drop the four tables.
-- The unique key on components stops two with one type even when saved at once; deleting
-- one renames its type (base.service), so the type is free again.
CREATE TABLE IF NOT EXISTS `app_studio_fonts` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(60) NOT NULL,
  `files` JSON NOT NULL,
  `version` INT UNSIGNED NOT NULL DEFAULT 1,
  `license_confirmed_at` DATETIME NOT NULL,
  `license_confirmed_by` INT UNSIGNED NULL,
  `is_active` TINYINT NOT NULL DEFAULT 1,
  `company_id` INT NOT NULL,
  `created_by` INT UNSIGNED NULL,
  `updated_by` INT UNSIGNED NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted_at` DATETIME NULL,
  PRIMARY KEY (`id`),
  KEY `ix_app_studio_fonts_company` (`company_id`, `deleted_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `app_studio_icon_sets` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(60) NOT NULL,
  `font_url` VARCHAR(500) NOT NULL,
  `font_name` VARCHAR(255) NOT NULL,
  `config_format` VARCHAR(20) NOT NULL,
  `glyphs` JSON NOT NULL,
  `icon_count` INT UNSIGNED NOT NULL,
  `version` INT UNSIGNED NOT NULL DEFAULT 1,
  `is_active` TINYINT NOT NULL DEFAULT 1,
  `company_id` INT NOT NULL,
  `created_by` INT UNSIGNED NULL,
  `updated_by` INT UNSIGNED NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted_at` DATETIME NULL,
  PRIMARY KEY (`id`),
  KEY `ix_app_studio_icon_sets_company` (`company_id`, `deleted_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `app_studio_palettes` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(60) NOT NULL,
  `light` JSON NOT NULL,
  `dark` JSON NULL,
  `version` INT UNSIGNED NOT NULL DEFAULT 1,
  `is_active` TINYINT NOT NULL DEFAULT 1,
  `company_id` INT NOT NULL,
  `created_by` INT UNSIGNED NULL,
  `updated_by` INT UNSIGNED NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted_at` DATETIME NULL,
  PRIMARY KEY (`id`),
  KEY `ix_app_studio_palettes_company` (`company_id`, `deleted_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `app_studio_components` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `type_key` VARCHAR(80) NOT NULL,
  `label` VARCHAR(60) NOT NULL,
  `category` VARCHAR(60) NOT NULL,
  `description` VARCHAR(300) NULL,
  `properties` JSON NOT NULL,
  `behaviour` JSON NOT NULL,
  `can_hold_children` TINYINT NOT NULL DEFAULT 0,
  `min_app_version` VARCHAR(20) NOT NULL DEFAULT '2.0.0',
  `status` VARCHAR(20) NOT NULL DEFAULT 'planned',
  `is_builtin` TINYINT NOT NULL DEFAULT 0,
  `sort_order` INT NOT NULL DEFAULT 1000,
  `dart_name` VARCHAR(120) NULL,
  `dart_source` MEDIUMTEXT NULL,
  `is_active` TINYINT NOT NULL DEFAULT 1,
  `company_id` INT NOT NULL,
  `created_by` INT UNSIGNED NULL,
  `updated_by` INT UNSIGNED NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted_at` DATETIME NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_app_studio_components_type` (`company_id`, `type_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
