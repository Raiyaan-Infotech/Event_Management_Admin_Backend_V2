-- Home Screen Theme -> its App Studio design (2026-12-22). Applied on server start by
-- src/database/ensureAppStudio.js; this file is the record. One design per theme.
-- NULL = no design yet (made the first time "Edit Theme" is pressed).
ALTER TABLE `home_screen_templates`
  ADD COLUMN `app_studio_theme_id` INT UNSIGNED NULL COMMENT 'App Studio design of this theme. Not read by the app yet',
  ADD UNIQUE KEY `uq_home_screen_templates_app_studio_theme` (`app_studio_theme_id`);
