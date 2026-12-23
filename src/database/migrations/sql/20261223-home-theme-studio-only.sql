-- Themes made with the short Create Theme form (2026-12-23). Applied on server start by
-- src/database/ensureAppStudio.js; this file is the record.
-- 1 = the theme's only look is its App Studio design (no look coded in the app), so it is
-- not offered to clients until events can show App Studio designs.
ALTER TABLE `home_screen_templates`
  ADD COLUMN `app_studio_only` TINYINT NOT NULL DEFAULT 0 COMMENT '1 = its only look is its App Studio design; not offered to clients yet';
