-- Send Invitation redesign (2026-12-15): one channel per send (Email / In App / Push),
-- each with its own extra fields, and the template it used.
-- Applied on server start by src/database/ensureInvitationSendPayload.js (production has
-- no public DB address); this file is the record.

ALTER TABLE `invitation_sends`
  ADD COLUMN `payload` JSON NULL COMMENT 'channel fields: title, short_message, image, button_label, destination, sound, badge, timezone' AFTER `message`,
  ADD COLUMN `template_code` VARCHAR(60) NULL COMMENT 'themes.code used for this send' AFTER `payload`;

-- Invitation History (part 2): the send's name, and when the guest clicked.
ALTER TABLE `invitation_sends` ADD COLUMN `campaign_name` VARCHAR(120) NULL AFTER `batch_key`;
ALTER TABLE `invitation_sends` ADD COLUMN `clicked_at` DATETIME NULL AFTER `opened_at`;
