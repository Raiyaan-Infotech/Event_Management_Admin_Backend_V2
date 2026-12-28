-- Ad Management (2026-12-28): the ads the mobile app shows in a carousel on the participant's
-- Home. Applied on server start by src/database/ensureAppBanners.js, which READS THIS FILE.
-- Additive, safe to run again. Undo = drop the table.
-- Named "banners", not "ads": browser ad blockers stop addresses with "/ads" in them.
CREATE TABLE IF NOT EXISTS `app_banners` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `company_id` int NOT NULL DEFAULT '1',
  `type` varchar(10) NOT NULL COMMENT 'text = words, buttons and an optional background picture; image = one finished picture',
  `image_url` varchar(1000) DEFAULT NULL,
  `title` varchar(70) DEFAULT NULL,
  `description` varchar(300) DEFAULT NULL,
  `title_color` varchar(7) NOT NULL DEFAULT '#FFFFFF',
  `description_color` varchar(7) NOT NULL DEFAULT '#FFFFFF',
  `overlay_enabled` tinyint NOT NULL DEFAULT '1',
  `overlay_color` varchar(7) NOT NULL DEFAULT '#000000',
  `overlay_opacity` tinyint unsigned NOT NULL DEFAULT '60' COMMENT 'Percent',
  `button_1_json` json DEFAULT NULL COMMENT '{ enabled, label, style, link_type: page|url, link }',
  `button_2_json` json DEFAULT NULL,
  `button_layout` varchar(20) NOT NULL DEFAULT 'left',
  `content_alignment` varchar(10) NOT NULL DEFAULT 'left',
  `sort_order` int NOT NULL DEFAULT '0',
  `is_active` tinyint NOT NULL DEFAULT '1' COMMENT '1 shown, 0 hidden, 2 waiting for approval',
  `created_by` int DEFAULT NULL,
  `updated_by` int DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_app_banners_list` (`company_id`,`deleted_at`,`sort_order`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Ads in the mobile app Home carousel';
