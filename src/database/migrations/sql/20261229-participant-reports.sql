-- Reports about participants (2026-12-29): in the mobile app a participant reports another one of the
-- same event; staff read them in admin -> Participant Reports. Applied on server start by
-- src/database/ensureParticipantReports.js, which READS THIS FILE. Additive, safe to run again.
-- Undo = drop the table.
-- One row per reporter, reported person and event: reporting again updates it and opens it again.
CREATE TABLE IF NOT EXISTS `participant_reports` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `company_id` int NOT NULL COMMENT 'Whose staff read it: the company that runs the app',
  `event_id` int unsigned NOT NULL,
  `reporter_client_id` int unsigned DEFAULT NULL COMMENT 'NULL = that account was deleted',
  `reporter_name` varchar(150) COLLATE utf8mb4_unicode_ci NOT NULL,
  `reported_client_id` int unsigned NOT NULL,
  `reported_name` varchar(150) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'As it was when reported; the person may change it',
  `reason` varchar(30) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'fake_profile | inappropriate | harassment | spam | other',
  `note` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `times_reported` int unsigned NOT NULL DEFAULT '1',
  `last_reported_at` datetime NOT NULL,
  `status` varchar(20) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'open' COMMENT 'open | closed',
  `closed_at` datetime DEFAULT NULL,
  `closed_by` int DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_participant_report` (`reporter_client_id`,`reported_client_id`,`event_id`),
  KEY `idx_participant_reports_list` (`company_id`,`status`,`last_reported_at`),
  KEY `idx_participant_reports_event` (`event_id`),
  KEY `idx_participant_reports_reported` (`reported_client_id`),
  CONSTRAINT `fk_participant_report_event` FOREIGN KEY (`event_id`) REFERENCES `events` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_participant_report_reporter` FOREIGN KEY (`reporter_client_id`) REFERENCES `website_clients` (`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `fk_participant_report_reported` FOREIGN KEY (`reported_client_id`) REFERENCES `website_clients` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Reports about participants, sent from the mobile app';
