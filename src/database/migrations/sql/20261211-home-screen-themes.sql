-- Home Screen Themes (2026-12-11). Applied on server start by src/database/ensureHomeThemes.js;
-- this file is the record. Existing rows are numbered THM-001, THM-002 ... in id order there.
ALTER TABLE `home_screen_templates`
    ADD COLUMN `theme_code` VARCHAR(20) NULL AFTER `id`,
    ADD COLUMN `is_default` TINYINT NOT NULL DEFAULT 0 AFTER `is_active`,
    ADD COLUMN `show_to_organizer` TINYINT NOT NULL DEFAULT 1 AFTER `is_default`;
ALTER TABLE `home_screen_templates` ADD UNIQUE KEY `uq_home_screen_templates_theme_code` (`theme_code`);
