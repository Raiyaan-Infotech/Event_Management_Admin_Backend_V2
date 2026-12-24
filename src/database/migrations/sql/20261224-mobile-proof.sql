-- Organizer access only for a mobile number that was really proved with a code (2026-12-24, S1).
-- Applied on server start by src/database/ensureMobileProof.js, which READS THIS FILE and also adds,
-- each only when missing:
--   ALTER TABLE `website_clients` ADD COLUMN `mobile_proved` varchar(20) DEFAULT NULL ... ;
--   ALTER TABLE `website_clients` ADD COLUMN `mobile_proved_at` datetime DEFAULT NULL;
--   ALTER TABLE `website_clients` ADD COLUMN `otp_sent_to` varchar(60) DEFAULT NULL ... ;
--   ALTER TABLE `client_sessions` ADD COLUMN `mobile_unproved` tinyint(1) NOT NULL DEFAULT 0 ... ;
-- Additive, safe to run again. Nobody is marked as proved here: the old `mobile_verified` was also set
-- while OTP_ACCEPT_ANY accepted any digits. Undo = drop the table and the four columns.
CREATE TABLE IF NOT EXISTS `client_mobile_codes` (
  `website_client_id` int unsigned NOT NULL,
  `dial_code` varchar(8) NOT NULL,
  `mobile` varchar(20) NOT NULL COMMENT 'The number asked for (national digits); the account changes only after the right code',
  `code_hash` varchar(100) DEFAULT NULL COMMENT 'bcrypt; NULL = no live code',
  `expires_at` datetime DEFAULT NULL,
  `attempts` tinyint unsigned NOT NULL DEFAULT 0,
  `last_sent_at` datetime DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`website_client_id`),
  CONSTRAINT `fk_mobile_code_client` FOREIGN KEY (`website_client_id`) REFERENCES `website_clients` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Pending codes for changing or confirming a mobile number';
