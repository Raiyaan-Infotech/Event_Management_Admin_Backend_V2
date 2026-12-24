-- Alerts for new contact messages (2026-12-24). Applied on server start by
-- src/database/ensureContactAlerts.js, which READS THIS FILE and first adds, when missing:
--   ALTER TABLE company_website_contact_messages ADD COLUMN opened_at DATETIME NULL;
-- Additive, safe to run again. Undo = drop the table and the column.
-- Its own table, not a column of company_website_contact_settings: that row is sent as it is
-- to every visitor of the public website, and this address is internal.
CREATE TABLE IF NOT EXISTS `contact_alert_settings` (
  `company_id` int NOT NULL,
  `email` varchar(190) DEFAULT NULL COMMENT 'Gets an email for each new contact message; NULL = no email',
  `updated_by` int DEFAULT NULL COMMENT 'users.id',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`company_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Where new contact messages are announced by email';
