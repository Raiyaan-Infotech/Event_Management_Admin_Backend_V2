-- Codes that confirm deleting an account (2026-12-24, services/accountDeletion.service.js).
-- Applied on server start by src/database/ensureAccountDeletion.js, which READS THIS FILE.
-- Additive, safe to run again. Undo = drop the table.
CREATE TABLE IF NOT EXISTS `client_deletion_codes` (
  `website_client_id` int unsigned NOT NULL,
  `sent_to` varchar(255) NOT NULL COMMENT 'mobile:+91... or email:..., the address the code went to; it must still be the account''s own',
  `code_hash` varchar(100) DEFAULT NULL COMMENT 'bcrypt; NULL = no live code',
  `expires_at` datetime DEFAULT NULL,
  `attempts` tinyint unsigned NOT NULL DEFAULT 0,
  `last_sent_at` datetime DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`website_client_id`),
  CONSTRAINT `fk_deletion_code_client` FOREIGN KEY (`website_client_id`) REFERENCES `website_clients` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Pending codes for deleting an account';
