#!/usr/bin/env node
/**
 * `events` grows `home_day_order` — which Multi Day theme designs an event uses.
 *
 * ── WHAT IT IS FOR ──────────────────────────────────────────────────────────
 * Every Multi Day home theme has 7 day designs (Jamal, 2026-12-12). An event of
 * N days (1–7) picks which N of them it shows, one per event day, in the client
 * portal's Theme step: [2, 5, 7] = Day 1 shows design 2, Day 2 design 5, Day 3
 * design 7. The mobile app reads it through `home_day_images[].design_day`.
 *
 * ── SHAPE ───────────────────────────────────────────────────────────────────
 * JSON NULL, after `home_screen_template_id`. NULL = designs 1, 2, 3… in order,
 * so existing events are unchanged.
 *
 * ── HOW TO RUN ──────────────────────────────────────────────────────────────
 *   node src/database/tools/apply-event-home-day-order.js
 *   node src/database/tools/apply-event-home-day-order.js --apply
 *   node src/database/tools/apply-event-home-day-order.js --prod
 *   node src/database/tools/apply-event-home-day-order.js --prod --apply
 *
 * Dry runs by default; `--prod` dry-runs too until `--apply` is added.
 * Re-running is a no-op once the column exists. The server also adds the column
 * on start (src/database/ensureHomeThemes.js) — production has no public DB address.
 */

require('dotenv').config();
const path = require('path');
const mysql = require('mysql2/promise');

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const PROD = args.includes('--prod') || args.includes('prod');

if (PROD) {
    require('dotenv').config({
        path: path.join(__dirname, '..', '..', '..', '.env.production'),
        override: true,
    });
}

const TABLE = 'events';
const COLUMN = 'home_day_order';

(async () => {
    const conn = await mysql.createConnection({
        host: process.env.DB_HOST,
        port: Number(process.env.DB_PORT) || 3306,
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
        charset: 'utf8mb4',
        ...(PROD ? { ssl: { rejectUnauthorized: false } } : {}),
    });

    console.log(`\n${PROD ? 'PRODUCTION' : 'LOCAL'}  ${process.env.DB_NAME} @ ${process.env.DB_HOST}`);
    console.log(APPLY ? 'MODE: APPLY\n' : 'MODE: DRY RUN (add --apply to write)\n');

    try {
        const [rows] = await conn.query(
            `SELECT COLUMN_NAME FROM information_schema.COLUMNS
              WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
            [process.env.DB_NAME, TABLE, COLUMN],
        );

        if (rows.length) {
            console.log(`  = ${COLUMN.padEnd(20)} already present`);
        } else if (!APPLY) {
            console.log(`  + ${COLUMN.padEnd(20)} WOULD ADD  (json NULL, after home_screen_template_id)`);
        } else {
            await conn.query(
                `ALTER TABLE \`${TABLE}\`
                   ADD COLUMN \`${COLUMN}\` JSON NULL
                   COMMENT 'Multi Day theme: design day (1-7) per event day, in order. NULL = 1,2,3...'
                   AFTER \`home_screen_template_id\``,
            );
            console.log(`  + ${COLUMN.padEnd(20)} added`);
        }
        console.log('');
    } finally {
        await conn.end();
    }
})().catch((err) => {
    console.error('\nFAILED:', err.message, '\n');
    process.exit(1);
});
