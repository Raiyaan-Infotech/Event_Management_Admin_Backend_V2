-- Organizer Support: End chat, feedback and Online / Offline (2026-12-31). Applied on server start by
-- src/database/ensureOrganizerSupport.js, which READS THIS FILE. Additive, safe to run again: a
-- column that is there already is skipped. The old server keeps working on the new tables.
-- Undo = drop the two tables, then `status`.
ALTER TABLE `organizer_support_chats`
  ADD COLUMN `status` varchar(10) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'open' COMMENT 'open | resolved; the next message opens it again';
CREATE TABLE IF NOT EXISTS `organizer_support_requests` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `chat_id` int unsigned NOT NULL,
  `last_message_id` int unsigned NOT NULL COMMENT 'Newest message when the chat was ended; no messages are removed',
  `ended_side` varchar(10) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'organizer | team',
  `staff_user_id` int DEFAULT NULL COMMENT 'Who of the team ended it; the organizer is never told',
  `feedback_status` varchar(10) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'pending' COMMENT 'pending | given | skipped',
  `rating` tinyint unsigned DEFAULT NULL COMMENT '1 to 5',
  `comment` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `feedback_at` datetime DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'When the chat was ended',
  PRIMARY KEY (`id`),
  KEY `idx_organizer_support_requests_chat` (`chat_id`,`id`),
  KEY `idx_organizer_support_requests_staff` (`staff_user_id`),
  CONSTRAINT `fk_organizer_support_request_chat` FOREIGN KEY (`chat_id`) REFERENCES `organizer_support_chats` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_organizer_support_request_staff` FOREIGN KEY (`staff_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `ck_organizer_support_request_rating` CHECK (`rating` IS NULL OR `rating` BETWEEN 1 AND 5)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='One row per ended request of Organizer Support, with the organizer''s feedback';
CREATE TABLE IF NOT EXISTS `organizer_support_presence` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `company_id` int DEFAULT NULL COMMENT 'The team of this company...',
  `website_client_id` int unsigned DEFAULT NULL COMMENT '...or this organizer',
  `last_seen_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_organizer_support_presence_company` (`company_id`),
  UNIQUE KEY `uq_organizer_support_presence_client` (`website_client_id`),
  CONSTRAINT `fk_organizer_support_presence_company` FOREIGN KEY (`company_id`) REFERENCES `companies` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_organizer_support_presence_client` FOREIGN KEY (`website_client_id`) REFERENCES `website_clients` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Organizer Support: who was last here, for Online / Offline';
