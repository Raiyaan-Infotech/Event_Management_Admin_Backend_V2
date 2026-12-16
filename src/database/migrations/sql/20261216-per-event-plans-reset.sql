-- Per-event plans: reset existing clients' account Free plan (Jamal, 2026-12-16).
-- Applied automatically ONCE on server start by src/database/ensurePerEventPlans.js
-- (marker row in data_migrations). Kept here for the record; do not run by hand.

CREATE TABLE IF NOT EXISTS data_migrations (
    name VARCHAR(120) NOT NULL PRIMARY KEY,
    applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    note TEXT NULL
);

-- Free plan = price 0 and visible to clients (what signup assigned).
-- 1. Events without a plan keep the owner's plan.
UPDATE events e JOIN website_clients w ON w.id = e.website_client_id
   SET e.subscription_plan_id = w.subscription_plan_id
 WHERE e.subscription_plan_id IS NULL
   AND w.subscription_plan_id IN (SELECT id FROM subscription_plans WHERE price = 0 AND is_visible = 1);

-- 2. Their active free subscriptions end (+ a 'cancelled' row in client_subscription_events, actor system).
-- 3. The account plan is cleared.
UPDATE website_clients SET subscription_plan_id = NULL
 WHERE subscription_plan_id IN (SELECT id FROM subscription_plans WHERE price = 0 AND is_visible = 1);

INSERT IGNORE INTO data_migrations (name) VALUES ('20261216-reset-free-account-plans');
