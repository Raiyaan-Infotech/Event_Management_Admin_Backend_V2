-- The App Studio theme an event uses in the mobile app (2026-12-22). Applied on server start by
-- src/database/ensureAppStudio.js; this file is the record. NULL = the home screen theme, as before.
ALTER TABLE `events` ADD COLUMN `app_studio_theme_id` INT UNSIGNED NULL
  COMMENT 'App Studio theme drawn as the home page in the app. NULL = home_screen_template_id' AFTER `home_day_order`;
