-- Joining a PUBLIC event with a code sent to the guest's email (2026-12-24). Applied on server
-- start by src/database/ensureEventJoinEmail.js, which READS THIS FILE and also adds
--   ALTER TABLE `event_participants` ADD COLUMN `unverified_mobile` varchar(20) DEFAULT NULL ... AFTER `mobile`;
-- Additive, safe to run again. Undo = drop the table (only pending codes are lost) and the column.
-- Not client_email_login_codes: the person has no account yet, and a join code must never sign
-- anybody in. One row per event and address; utf8mb4_bin because jose@ and josé@ are two mailboxes.
CREATE TABLE IF NOT EXISTS `event_join_email_codes` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `event_id` int unsigned NOT NULL,
  `email` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `code_hash` varchar(100) DEFAULT NULL COMMENT 'bcrypt; NULL = no live code',
  `expires_at` datetime DEFAULT NULL,
  `attempts` tinyint unsigned NOT NULL DEFAULT 0,
  `last_sent_at` datetime DEFAULT NULL,
  `ticket_hash` char(64) DEFAULT NULL COMMENT 'sha256; given for the right code, asked for by Confirm',
  `ticket_expires_at` datetime DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_join_email_event_address` (`event_id`,`email`),
  KEY `idx_join_email_updated` (`updated_at`),
  CONSTRAINT `fk_join_email_event` FOREIGN KEY (`event_id`) REFERENCES `events` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Pending email codes for joining an event (mobile app)';
