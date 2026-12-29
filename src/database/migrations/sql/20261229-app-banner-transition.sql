-- Ad Management (2026-12-29): how each ad comes in on the app's Home. Applied on server start by
-- src/database/ensureAppBanners.js, which READS THIS FILE and runs it only while the column is
-- missing. Additive, no row is rewritten: every ad so far slides, as it did.
-- Undo = ALTER TABLE `app_banners` DROP COLUMN `transition`; (put the older backend back first).
ALTER TABLE `app_banners` ADD COLUMN `transition` varchar(10) NOT NULL DEFAULT 'slide' COMMENT 'slide, fade, zoom or none' AFTER `content_alignment`;
