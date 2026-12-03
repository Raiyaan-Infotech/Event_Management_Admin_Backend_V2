-- Performance indexes (2026-12-04). src/database/ensureIndexes.js adds these on server start
-- when missing (production DB has no public IP); kept here as the definition.
ALTER TABLE guests ADD INDEX idx_guests_created_at (created_at);
ALTER TABLE guests ADD INDEX idx_guests_rsvp_responded_at (rsvp_responded_at);
ALTER TABLE activity_logs ADD INDEX idx_activity_logs_created_at (created_at);
ALTER TABLE events ADD INDEX idx_events_end_date (end_date);
