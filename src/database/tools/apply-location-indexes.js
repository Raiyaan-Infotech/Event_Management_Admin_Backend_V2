#!/usr/bin/env node
/**
 * Adds the list indexes for cities / districts (20261130-location-list-indexes.sql).
 *
 *   node src/database/tools/apply-location-indexes.js                  dry run, local
 *   node src/database/tools/apply-location-indexes.js --apply          local
 *   node src/database/tools/apply-location-indexes.js --prod           dry run, production
 *   node src/database/tools/apply-location-indexes.js --prod --apply   production
 *
 * Re-runnable: an index that already exists is skipped. MySQL 8 builds these online
 * (reads and writes keep working while it runs).
 */
require('dotenv').config();
const path = require('path');
const mysql = require('mysql2/promise');

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const PROD = args.includes('--prod');
if (PROD) {
    require('dotenv').config({ path: path.join(__dirname, '..', '..', '..', '.env.production'), override: true });
}

const INDEXES = [
    { table: 'cities', name: 'idx_cities_deleted_created', cols: ['deleted_at', 'created_at'] },
    { table: 'districts', name: 'idx_districts_deleted_created', cols: ['deleted_at', 'created_at'] },
];

(async () => {
    const conn = await mysql.createConnection({
        host: process.env.DB_HOST,
        port: Number(process.env.DB_PORT) || 3306,
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
    });
    console.log(`\n${PROD ? 'PRODUCTION' : 'LOCAL'}  ${process.env.DB_NAME}  ${APPLY ? '(APPLY)' : '(dry run)'}\n`);
    try {
        for (const ix of INDEXES) {
            const [have] = await conn.query('SHOW INDEX FROM ?? WHERE Key_name = ?', [ix.table, ix.name]);
            if (have.length) { console.log(`  = ${ix.name.padEnd(32)} already there`); continue; }
            if (!APPLY) { console.log(`  + ${ix.name.padEnd(32)} WOULD add on ${ix.table}(${ix.cols.join(', ')})`); continue; }
            const t = Date.now();
            await conn.query(`CREATE INDEX ?? ON ?? (${ix.cols.map(() => '??').join(', ')})`, [ix.name, ix.table, ...ix.cols]);
            console.log(`  + ${ix.name.padEnd(32)} added (${Date.now() - t} ms)`);
        }
    } finally {
        await conn.end();
    }
    console.log('\nDone.');
})().catch((e) => { console.error(e.message); process.exit(1); });
