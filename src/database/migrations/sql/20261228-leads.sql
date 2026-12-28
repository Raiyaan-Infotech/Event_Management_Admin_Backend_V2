-- Lead Management (2026-12-28): admin -> Lead Management. Participants of the mobile app who want an
-- event of their own, and what staff do with them. The last four tables are the twins of Contact
-- Messages' (20261223-contact-messages.sql); both run the same code (src/services/inbox/).
--
-- Applied on server start by src/database/ensureLeads.js, which READS THIS FILE. New tables only,
-- safe to run again. All times are UTC. Undo: DROP the five tables, children first.

CREATE TABLE IF NOT EXISTS `leads` (
  `id` int NOT NULL AUTO_INCREMENT,
  `company_id` int NOT NULL,
  `website_client_id` int unsigned DEFAULT NULL COMMENT 'The app account that sent it',
  `name` varchar(150) COLLATE utf8mb4_unicode_ci NOT NULL,
  `email` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'NULL = the account has none',
  `phone` varchar(50) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `event_category_id` int unsigned DEFAULT NULL,
  `event_category` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'Its name when the form was sent',
  `event_date` date NOT NULL,
  `event_location` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `status` varchar(50) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'new' COMMENT 'new | in_progress | awaiting_reply | resolved | archived | spam',
  `opened_at` datetime DEFAULT NULL COMMENT 'First time staff opened it; clears the bell',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_leads_list` (`company_id`,`deleted_at`,`created_at`),
  KEY `idx_leads_client` (`website_client_id`,`created_at`),
  KEY `idx_leads_category` (`event_category_id`),
  CONSTRAINT `fk_leads_client` FOREIGN KEY (`website_client_id`) REFERENCES `website_clients` (`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `fk_leads_category` FOREIGN KEY (`event_category_id`) REFERENCES `event_categories` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Enquiries of app participants who want their own event';

CREATE TABLE IF NOT EXISTS `lead_follow_ups` (
  `id` int NOT NULL AUTO_INCREMENT,
  `company_id` int NOT NULL,
  `lead_id` int NOT NULL,
  `title` varchar(200) COLLATE utf8mb4_unicode_ci NOT NULL,
  `channel` varchar(20) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'email' COMMENT 'email | phone',
  `scheduled_at` datetime NOT NULL COMMENT 'UTC',
  `timezone` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'The zone it was planned in (IANA name)',
  `reminder_minutes` int unsigned NOT NULL DEFAULT 30 COMMENT 'Shown in the admin bell this long before',
  `notes` varchar(2000) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `status` varchar(20) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'scheduled' COMMENT 'scheduled | completed | cancelled',
  `outcome` varchar(40) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `cancel_reason` varchar(60) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `closing_note` varchar(2000) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'Completion notes or cancellation note',
  `closed_at` datetime DEFAULT NULL COMMENT 'Completed / cancelled at, UTC',
  `closed_by` int DEFAULT NULL,
  `created_by` int DEFAULT NULL,
  `updated_by` int DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_lead_follow_up_calendar` (`company_id`,`scheduled_at`),
  KEY `idx_lead_follow_up_status` (`company_id`,`status`,`scheduled_at`),
  KEY `idx_lead_follow_up_lead` (`lead_id`,`status`,`scheduled_at`),
  CONSTRAINT `fk_lead_follow_up_lead` FOREIGN KEY (`lead_id`) REFERENCES `leads` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Planned follow-ups on leads';

CREATE TABLE IF NOT EXISTS `lead_notes` (
  `id` int NOT NULL AUTO_INCREMENT,
  `lead_id` int NOT NULL,
  `follow_up_id` int DEFAULT NULL COMMENT 'Set when written on a follow-up',
  `note` varchar(2000) COLLATE utf8mb4_unicode_ci NOT NULL,
  `is_pinned` tinyint(1) NOT NULL DEFAULT 0,
  `created_by` int DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_lead_note_lead` (`lead_id`,`is_pinned`,`created_at`),
  KEY `idx_lead_note_follow_up` (`follow_up_id`),
  CONSTRAINT `fk_lead_note_lead` FOREIGN KEY (`lead_id`) REFERENCES `leads` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_lead_note_follow_up` FOREIGN KEY (`follow_up_id`) REFERENCES `lead_follow_ups` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Internal notes, staff only';

CREATE TABLE IF NOT EXISTS `lead_replies` (
  `id` int NOT NULL AUTO_INCREMENT,
  `lead_id` int NOT NULL,
  `to_email` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `from_email` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `subject` varchar(200) COLLATE utf8mb4_unicode_ci NOT NULL,
  `body` mediumtext COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'Cleaned HTML, as sent',
  `attachments` json DEFAULT NULL COMMENT '[{name,size}] names only; the files are not kept',
  `status` varchar(10) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'sending' COMMENT 'sending | sent | failed',
  `provider_message_id` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `error` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `created_by` int DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_lead_reply_lead` (`lead_id`,`created_at`),
  CONSTRAINT `fk_lead_reply_lead` FOREIGN KEY (`lead_id`) REFERENCES `leads` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Email replies sent to the lead';

CREATE TABLE IF NOT EXISTS `lead_events` (
  `id` int NOT NULL AUTO_INCREMENT,
  `lead_id` int NOT NULL,
  `follow_up_id` int DEFAULT NULL,
  `type` varchar(40) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'status_changed, note_added, reply_sent, follow_up_scheduled ...',
  `details` json DEFAULT NULL,
  `created_by` int DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_lead_event_lead` (`lead_id`,`created_at`),
  KEY `idx_lead_event_follow_up` (`follow_up_id`,`created_at`),
  CONSTRAINT `fk_lead_event_lead` FOREIGN KEY (`lead_id`) REFERENCES `leads` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_lead_event_follow_up` FOREIGN KEY (`follow_up_id`) REFERENCES `lead_follow_ups` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Activity timeline of a lead';
