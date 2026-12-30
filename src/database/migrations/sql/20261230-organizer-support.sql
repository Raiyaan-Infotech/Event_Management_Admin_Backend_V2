-- Organizer Support (2026-12-30): one conversation per organizer account with the EventInvit team.
-- Organizers write in Event Studio, staff answer in admin -> Organizer Support. Applied on server
-- start by src/database/ensureOrganizerSupport.js, which READS THIS FILE. Additive, safe to run again.
-- Undo = drop the two tables (messages first).
CREATE TABLE IF NOT EXISTS `organizer_support_chats` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `website_client_id` int unsigned NOT NULL COMMENT 'The organizer; one conversation each',
  `last_message` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `last_message_at` datetime DEFAULT NULL,
  `last_message_side` varchar(10) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'organizer | team',
  `team_unread` int unsigned NOT NULL DEFAULT '0' COMMENT 'Organizer messages the team has not opened',
  `organizer_unread` int unsigned NOT NULL DEFAULT '0' COMMENT 'Team messages the organizer has not opened',
  `team_read_id` int unsigned NOT NULL DEFAULT '0' COMMENT 'Newest message the team has opened',
  `organizer_read_id` int unsigned NOT NULL DEFAULT '0' COMMENT 'Newest message the organizer has opened',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_organizer_support_client` (`website_client_id`),
  KEY `idx_organizer_support_unread` (`team_unread`),
  CONSTRAINT `fk_organizer_support_client` FOREIGN KEY (`website_client_id`) REFERENCES `website_clients` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Organizer Support: one conversation per organizer';
CREATE TABLE IF NOT EXISTS `organizer_support_messages` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `chat_id` int unsigned NOT NULL,
  `sender_side` varchar(10) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'organizer | team',
  `staff_user_id` int DEFAULT NULL COMMENT 'Who of the team wrote it; the organizer is never told',
  `client_key` varchar(64) COLLATE utf8mb4_bin NOT NULL COMMENT 'Made by the sender: sending again makes no second message',
  `body` text COLLATE utf8mb4_unicode_ci NOT NULL,
  `photo` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `size_bytes` bigint unsigned NOT NULL DEFAULT '0',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_organizer_support_message` (`client_key`,`chat_id`,`sender_side`),
  KEY `idx_organizer_support_messages_chat` (`chat_id`,`id`),
  KEY `idx_organizer_support_messages_staff` (`staff_user_id`),
  CONSTRAINT `fk_organizer_support_message_chat` FOREIGN KEY (`chat_id`) REFERENCES `organizer_support_chats` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_organizer_support_message_staff` FOREIGN KEY (`staff_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Messages of Organizer Support'
