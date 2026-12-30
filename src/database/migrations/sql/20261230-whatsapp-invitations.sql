-- WhatsApp invitations through MSG91 (2026-12-30).
-- Applied on server start by src/database/ensureWhatsappInvitations.js (production has no public
-- DB address); this file is the record. Only additions: the old code keeps working next to it.
-- Undo: DROP TABLE whatsapp_messages; and drop the two columns.

-- The switch: { "invitations_enabled": false }. NULL = off.
ALTER TABLE `msg91_configs`
  ADD COLUMN `whatsapp` JSON NULL COMMENT 'invitations_enabled' AFTER `otp`;

-- 'msg91' = made for real sending. NULL on a WhatsApp row = saved before WhatsApp was connected: never sent.
ALTER TABLE `invitation_sends`
  ADD COLUMN `provider` VARCHAR(20) NULL COMMENT 'msg91 = WhatsApp row made for real sending' AFTER `channel`;

-- One row per message MSG91 accepted, to count (and later charge) messages per event.
CREATE TABLE IF NOT EXISTS `whatsapp_messages` (
  `id`                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `website_client_id`  INT UNSIGNED NOT NULL,
  `event_id`           INT UNSIGNED NOT NULL,
  `invitation_send_id` INT UNSIGNED NOT NULL,
  `template_name`      VARCHAR(100) NOT NULL,
  `country_code`       VARCHAR(4) NOT NULL,
  `request_id`         VARCHAR(64) NULL COMMENT 'MSG91 message id',
  `created_at`         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_wm_event` (`event_id`, `created_at`),
  KEY `idx_wm_request` (`request_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
