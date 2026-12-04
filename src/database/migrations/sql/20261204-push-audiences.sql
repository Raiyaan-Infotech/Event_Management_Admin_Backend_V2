-- Push Notifications -> Audience (client portal, 2026-12-04).
-- Applied automatically on server start by src/database/ensurePushAudience.js.

CREATE TABLE IF NOT EXISTS `event_push_audiences` (
  `id`                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `event_id`          INT UNSIGNED NOT NULL,
  `website_client_id` INT UNSIGNED NOT NULL,
  `company_id`        INT NULL,
  `name`              VARCHAR(120) NOT NULL,
  `description`       VARCHAR(500) NULL,
  `type`              ENUM('rsvp','custom') NOT NULL DEFAULT 'custom',
  `rsvp_responses`    JSON NULL COMMENT 'yes / no / maybe / none — rsvp audiences',
  `status`            ENUM('active','inactive') NOT NULL DEFAULT 'active',
  `created_at`        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted_at`        DATETIME NULL,
  PRIMARY KEY (`id`),
  KEY `idx_epa_event` (`event_id`),
  KEY `idx_epa_client` (`website_client_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `event_push_audience_members` (
  `id`             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `audience_id`    INT UNSIGNED NOT NULL,
  `participant_id` INT UNSIGNED NOT NULL,
  `created_at`     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_epam_member` (`audience_id`, `participant_id`),
  KEY `idx_epam_participant` (`participant_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `event_notifications` ADD COLUMN `audience_id` INT UNSIGNED NULL AFTER `audience`;
ALTER TABLE `event_notifications` MODIFY `audience` ENUM('all','specific','groups','audience') NOT NULL DEFAULT 'all';
