/**
 * Per-event plans — reset the account Free plan of existing clients (Jamal, 2026-12-16).
 *
 * Every event is booked with its own plan, and new signups get no account plan. Clients who
 * signed up earlier were given the free plan on their ACCOUNT (2026-11-18 rule); Jamal: "existing
 * client if free plan present reset that based on each event". Runs ONCE on server start (the
 * production database has no public address), recorded in `data_migrations` so a later restart
 * never clears a plan an admin assigns on purpose. In one transaction:
 *
 *   1. Backfill — an event of such a client saved WITHOUT a plan gets the owner's plan, so its
 *      menus and limits stay exactly what they were (they used to fall back to the account plan).
 *   2. Their active free `client_subscriptions` row is ended (status cancelled + a history row),
 *      so no renewal / expiry reminder is sent for an account plan that no longer exists.
 *   3. `website_clients.subscription_plan_id` → NULL.
 *
 * "Free plan" = price 0 and visible to clients (what signup assigned). Paid account plans and
 * hidden 0-price plans (e.g. the QA full-access grant) are left alone.
 * SQL for the record: src/database/migrations/sql/20261216-per-event-plans-reset.sql
 */

const NAME = '20261216-reset-free-account-plans';

const ensurePerEventPlans = async () => {
    const { sequelize } = require('../models');
    await sequelize.query(
        `CREATE TABLE IF NOT EXISTS data_migrations (
            name VARCHAR(120) NOT NULL PRIMARY KEY,
            applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            note TEXT NULL
        )`,
    );
    const [[done]] = await sequelize.query('SELECT COUNT(*) AS n FROM data_migrations WHERE name = ?', { replacements: [NAME] });
    if (Number(done.n)) return null;

    const t = await sequelize.transaction();
    try {
        const [plans] = await sequelize.query(
            'SELECT id FROM subscription_plans WHERE price = 0 AND is_visible = 1',
            { transaction: t },
        );
        const ids = plans.map((p) => Number(p.id));
        const result = { free_plan_ids: ids, events_backfilled: 0, subscriptions_ended: 0, clients_reset: 0 };

        if (ids.length) {
            // 1. Events with no plan keep what they had: the owner's (free) plan.
            const [, bf] = await sequelize.query(
                `UPDATE events e JOIN website_clients w ON w.id = e.website_client_id
                    SET e.subscription_plan_id = w.subscription_plan_id
                  WHERE e.subscription_plan_id IS NULL AND w.subscription_plan_id IN (:ids)`,
                { replacements: { ids }, transaction: t },
            );
            result.events_backfilled = Number(bf?.affectedRows ?? bf ?? 0);

            // 2. End the free account subscriptions, with a history row each.
            const [subs] = await sequelize.query(
                `SELECT s.id, s.website_client_id, s.subscription_plan_id
                   FROM client_subscriptions s JOIN website_clients w ON w.id = s.website_client_id
                  WHERE s.deleted_at IS NULL AND s.status IN ('trialing', 'active')
                    AND s.subscription_plan_id IN (:ids) AND w.subscription_plan_id IN (:ids)`,
                { replacements: { ids }, transaction: t },
            );
            if (subs.length) {
                const subIds = subs.map((s) => s.id);
                await sequelize.query(
                    `UPDATE client_subscriptions
                        SET status = 'cancelled', cancelled_at = NOW(), cancel_at_period_end = 0,
                            pending_plan_id = NULL, pending_effective_at = NULL,
                            cancellation_reason = 'Plans are per event — account plan removed', updated_at = NOW()
                      WHERE id IN (:subIds)`,
                    { replacements: { subIds }, transaction: t },
                );
                await sequelize.query(
                    `INSERT INTO client_subscription_events
                        (client_subscription_id, website_client_id, type, from_plan_id, to_plan_id, description, actor, occurred_at, created_at, updated_at)
                     VALUES ${subs.map(() => "(?, ?, 'cancelled', ?, NULL, 'Plans are now chosen per event — the account Free plan was removed.', 'system', NOW(), NOW(), NOW())").join(', ')}`,
                    { replacements: subs.flatMap((s) => [s.id, s.website_client_id, s.subscription_plan_id]), transaction: t },
                );
                result.subscriptions_ended = subs.length;
            }

            // 3. No account plan any more.
            const [, cr] = await sequelize.query(
                'UPDATE website_clients SET subscription_plan_id = NULL WHERE subscription_plan_id IN (:ids)',
                { replacements: { ids }, transaction: t },
            );
            result.clients_reset = Number(cr?.affectedRows ?? cr ?? 0);
        }

        // INSERT IGNORE: with two PM2 copies starting together, the second finds nothing left to
        // change and its marker insert is a no-op.
        await sequelize.query(
            'INSERT IGNORE INTO data_migrations (name, note) VALUES (?, ?)',
            { replacements: [NAME, JSON.stringify(result)], transaction: t },
        );
        await t.commit();
        return result;
    } catch (e) {
        await t.rollback().catch(() => {});
        throw e;
    }
};

module.exports = { ensurePerEventPlans };
