-- Contact Messages (2026-12-23): admin -> Communication -> Contact Messages.
-- Messages from the public website's contact form, their history, notes, email replies and follow-ups.
--
-- company_website_contact_messages (existing, was never written to by the public form) is EXTENDED by
-- src/database/ensureContactMessages.js, because MySQL has no "ADD COLUMN IF NOT EXISTS":
--   + assigned_to int NULL, + deleted_at datetime NULL
--   + KEY idx_contact_msg_list (company_id, deleted_at, created_at)
--   status default 'unread' -> 'new'; old values unread / read -> new
--   (new | in_progress | awaiting_reply | resolved | archived | spam)
--
-- Run it all, any number of times:   node src/database/ensureContactMessages.js
-- The server also runs it on start (the live database has no public address).
-- All times are UTC. "Overdue" is worked out (scheduled + time passed), never stored.
-- Undo: DROP the four tables below (children first), then the two columns and the key.

CREATE TABLE IF NOT EXISTS `contact_follow_ups` (
  `id` int NOT NULL AUTO_INCREMENT,
  `company_id` int NOT NULL,
  `contact_message_id` int NOT NULL,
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
  KEY `idx_follow_up_calendar` (`company_id`,`scheduled_at`),
  KEY `idx_follow_up_status` (`company_id`,`status`,`scheduled_at`),
  KEY `idx_follow_up_contact` (`contact_message_id`,`status`,`scheduled_at`),
  CONSTRAINT `fk_follow_up_message` FOREIGN KEY (`contact_message_id`) REFERENCES `company_website_contact_messages` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Planned follow-ups on contact form messages';

CREATE TABLE IF NOT EXISTS `contact_message_notes` (
  `id` int NOT NULL AUTO_INCREMENT,
  `contact_message_id` int NOT NULL,
  `follow_up_id` int DEFAULT NULL COMMENT 'Set when written on a follow-up',
  `note` varchar(2000) COLLATE utf8mb4_unicode_ci NOT NULL,
  `is_pinned` tinyint(1) NOT NULL DEFAULT 0,
  `created_by` int DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_contact_note_message` (`contact_message_id`,`is_pinned`,`created_at`),
  KEY `idx_contact_note_follow_up` (`follow_up_id`),
  CONSTRAINT `fk_contact_note_message` FOREIGN KEY (`contact_message_id`) REFERENCES `company_website_contact_messages` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_contact_note_follow_up` FOREIGN KEY (`follow_up_id`) REFERENCES `contact_follow_ups` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Internal notes, staff only';

CREATE TABLE IF NOT EXISTS `contact_message_replies` (
  `id` int NOT NULL AUTO_INCREMENT,
  `contact_message_id` int NOT NULL,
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
  KEY `idx_contact_reply_message` (`contact_message_id`,`created_at`),
  CONSTRAINT `fk_contact_reply_message` FOREIGN KEY (`contact_message_id`) REFERENCES `company_website_contact_messages` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Email replies sent to the person who wrote';

CREATE TABLE IF NOT EXISTS `contact_message_events` (
  `id` int NOT NULL AUTO_INCREMENT,
  `contact_message_id` int NOT NULL,
  `follow_up_id` int DEFAULT NULL,
  `type` varchar(40) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'status_changed, note_added, reply_sent, follow_up_scheduled ...',
  `details` json DEFAULT NULL,
  `created_by` int DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_contact_event_message` (`contact_message_id`,`created_at`),
  KEY `idx_contact_event_follow_up` (`follow_up_id`,`created_at`),
  CONSTRAINT `fk_contact_event_message` FOREIGN KEY (`contact_message_id`) REFERENCES `company_website_contact_messages` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_contact_event_follow_up` FOREIGN KEY (`follow_up_id`) REFERENCES `contact_follow_ups` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Activity timeline of a contact message';
