/**
 * Home Screen Themes (2026-12-11): three columns on `home_screen_templates`, added on
 * server start when missing (the production database has no public IP for a manual
 * migration). Awaited BEFORE the server listens, because the model reads the columns.
 * Same SQL, for the record: src/database/migrations/sql/20261211-home-screen-themes.sql
 *
 *   theme_code         "THM-001" — the id the mobile app codes each theme by
 *   is_default         the theme new events of a category get when none is picked
 *   show_to_organizer  0 = hidden from the client portal's picker
 *   screen_type        'single' | 'multi' (2026-12-12) — multi = one home screen per event day
 *   day_images         multi only: [{ day, image_url, image_name, image_size }], Day 1..7
 *   events.home_day_order  (2026-12-12) the design day each event day uses, see below
 *
 * Existing rows get THM-001, THM-002 ... in id order (soft-deleted rows count too), so
 * the first two (Classic Romance, Royal Celebration) match the app's themes 1 and 2.
 * Re-running is a no-op. Safe with PM2 cluster: a "duplicate column" from the other
 * copy doing the same at the same moment is ignored.
 */

const COLUMNS = [
    { name: 'theme_code', sql: 'ADD COLUMN `theme_code` VARCHAR(20) NULL AFTER `id`' },
    { name: 'is_default', sql: 'ADD COLUMN `is_default` TINYINT NOT NULL DEFAULT 0 AFTER `is_active`' },
    { name: 'show_to_organizer', sql: 'ADD COLUMN `show_to_organizer` TINYINT NOT NULL DEFAULT 1 AFTER `is_default`' },
    // Theme type (Jamal, 2026-12-12): 'single' = one home screen for the whole event,
    // 'multi' = one home screen per event day; `day_images` = the Day 1..7 screenshots.
    { name: 'screen_type', sql: "ADD COLUMN `screen_type` VARCHAR(10) NOT NULL DEFAULT 'single' AFTER `show_to_organizer`" },
    { name: 'day_images', sql: 'ADD COLUMN `day_images` JSON NULL AFTER `image_size`' },
];

const ensureHomeThemes = async () => {
    const { sequelize } = require('../models');
    const [[tbl]] = await sequelize.query(
        "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'home_screen_templates'",
    );
    if (!Number(tbl.n)) return [];

    const added = [];
    for (const col of COLUMNS) {
        const [[has]] = await sequelize.query(
            "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'home_screen_templates' AND COLUMN_NAME = ?",
            { replacements: [col.name] },
        );
        if (Number(has.n)) continue;
        try {
            await sequelize.query(`ALTER TABLE \`home_screen_templates\` ${col.sql}`);
            added.push(col.name);
        } catch (e) {
            if (!/duplicate column/i.test(e.message)) throw e;
        }
    }

    // Theme IDs for rows that have none: next free numbers, in id order.
    const [rows] = await sequelize.query(
        'SELECT id, theme_code FROM home_screen_templates ORDER BY id ASC',
    );
    let next = rows.reduce((max, r) => {
        const m = /^THM-(\d+)$/.exec(r.theme_code || '');
        return m ? Math.max(max, Number(m[1])) : max;
    }, 0);
    for (const r of rows) {
        if (r.theme_code) continue;
        next += 1;
        await sequelize.query(
            'UPDATE home_screen_templates SET theme_code = ? WHERE id = ? AND theme_code IS NULL',
            { replacements: [`THM-${String(next).padStart(3, '0')}`, r.id] },
        );
    }

    const [[uq]] = await sequelize.query(
        "SELECT COUNT(*) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'home_screen_templates' AND INDEX_NAME = 'uq_home_screen_templates_theme_code'",
    );
    if (!Number(uq.n)) {
        try {
            await sequelize.query('ALTER TABLE `home_screen_templates` ADD UNIQUE KEY `uq_home_screen_templates_theme_code` (`theme_code`)');
            added.push('uq theme_code');
        } catch (e) {
            if (!/duplicate key name/i.test(e.message)) throw e;
        }
    }

    // events.home_day_order (2026-12-12): which of a Multi Day theme's 7 designs each
    // event day uses; NULL = 1, 2, 3… The Event model reads it on every event query.
    // Same SQL as src/database/tools/apply-event-home-day-order.js.
    const [[dayOrder]] = await sequelize.query(
        "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'events' AND COLUMN_NAME = 'home_day_order'",
    );
    if (!Number(dayOrder.n)) {
        try {
            await sequelize.query(
                "ALTER TABLE `events` ADD COLUMN `home_day_order` JSON NULL COMMENT 'Multi Day theme: design day (1-7) per event day, in order. NULL = 1,2,3...' AFTER `home_screen_template_id`",
            );
            added.push('events.home_day_order');
        } catch (e) {
            if (!/duplicate column/i.test(e.message)) throw e;
        }
    }

    if (added.length) console.log(`[home themes] added: ${added.join(', ')}`);
    return added;
};

module.exports = { ensureHomeThemes };
