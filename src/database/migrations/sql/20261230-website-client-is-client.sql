-- Clients and participants share website_clients (one person can be both); this says who is a client (2026-12-30).
-- Applied on server start by src/database/ensureIsClient.js (production has no public DB address); this file is the
-- record. Only an addition: the old code keeps working next to it.
-- Undo: ALTER TABLE website_clients DROP COLUMN is_client; and delete its data_migrations row.
ALTER TABLE `website_clients`
  ADD COLUMN `is_client` TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1 = client (organizer), 0 = only takes part in events' AFTER `source`;

-- Accounts from before the column: run ONCE, recorded in data_migrations. Deleted events and bookings count too.
UPDATE `website_clients` c SET c.`is_client` = 1, c.`updated_at` = c.`updated_at`
 WHERE c.`is_client` = 0
   AND (c.`password` IS NOT NULL
     OR c.`source` IN ('google', 'facebook')
     OR EXISTS (SELECT 1 FROM `events` e WHERE e.`website_client_id` = c.`id`)
     OR EXISTS (SELECT 1 FROM `event_bookings` b WHERE b.`website_client_id` = c.`id`));
