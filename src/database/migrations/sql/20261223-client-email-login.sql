-- Mobile app login by a code sent to the account's email (2026-12-23). Applied on server
-- start by src/database/ensureEmailLogin.js, which READS THIS FILE. Additive, safe to run
-- again. Undo = drop the table (only pending codes are lost).
-- Its own table, not website_clients.otp_*: those hold the mobile login / password reset
-- code, and a code sent to one place must never work in the other. One row per account.
CREATE TABLE IF NOT EXISTS `client_email_login_codes` (
  `website_client_id` int unsigned NOT NULL,
  `email` varchar(255) NOT NULL COMMENT 'Address the code went to; void once the account email changes',
  `code_hash` varchar(100) DEFAULT NULL COMMENT 'bcrypt; NULL = no live code',
  `expires_at` datetime DEFAULT NULL,
  `attempts` tinyint unsigned NOT NULL DEFAULT 0,
  `last_sent_at` datetime DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`website_client_id`),
  CONSTRAINT `fk_email_login_client` FOREIGN KEY (`website_client_id`) REFERENCES `website_clients` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Pending email login codes (mobile app)';
