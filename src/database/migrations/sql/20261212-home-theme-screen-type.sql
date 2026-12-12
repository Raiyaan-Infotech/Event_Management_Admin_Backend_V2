-- Home Screen Themes: Single Day / Multi Day theme type (Jamal, 2026-12-12).
-- Applied automatically on server start by src/database/ensureHomeThemes.js; this file is the record.
ALTER TABLE `home_screen_templates`
    ADD COLUMN `screen_type` VARCHAR(10) NOT NULL DEFAULT 'single' AFTER `show_to_organizer`,
    ADD COLUMN `day_images` JSON NULL AFTER `image_size`;
