-- 2026-11-30 (load test): GET /locations/cities and /locations/districts read the whole
-- table (~227k / ~148k rows on prod) and sorted it on every request -> seconds, and DB errors
-- under concurrent load. The list query is WHERE deleted_at IS NULL ORDER BY created_at.
-- Applied by src/database/tools/apply-location-indexes.js (re-runnable).
CREATE INDEX `idx_cities_deleted_created` ON `cities` (`deleted_at`, `created_at`);
CREATE INDEX `idx_districts_deleted_created` ON `districts` (`deleted_at`, `created_at`);
