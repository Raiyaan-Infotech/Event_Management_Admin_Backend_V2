-- Invitation sent twice (2026-12-24): one row per send request, so a double click or a retry is
-- recognised by both server processes. Applied on server start by
-- src/database/ensureInvitationSendRequests.js, which READS THIS FILE. Additive, safe to run again.
-- Undo = drop the table (only the repeat check is lost, no invitations).
CREATE TABLE IF NOT EXISTS `invitation_send_requests` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `website_client_id` int unsigned NOT NULL,
  `request_hash` char(64) NOT NULL COMMENT 'sha256 of the request key, or of content + guests when there is none',
  `content_hash` char(64) NOT NULL COMMENT 'sha256; the same key with other content is refused',
  `batch_key` varchar(40) NOT NULL COMMENT 'invitation_sends.batch_key of the send it made',
  `picked` int unsigned NOT NULL DEFAULT 0 COMMENT 'Guests chosen, for the skipped count',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_invitation_send_request` (`website_client_id`,`request_hash`),
  CONSTRAINT `fk_invitation_request_client` FOREIGN KEY (`website_client_id`) REFERENCES `website_clients` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Send requests already taken, kept 30 days';
