#!/usr/bin/env node
/**
 * Moves video tutorial files that were saved INSIDE the database (base64 data URLs in
 * company_website_video_tutorials.video_file_url / thumbnail_url) to media storage (S3,
 * per that environment's Media settings) and keeps only the URL. 2026-11-30 load test:
 * the list endpoint returned ~4 MB because of these.
 *
 *   node src/database/tools/move-video-tutorials-to-storage.js                  dry run, local
 *   node src/database/tools/move-video-tutorials-to-storage.js --apply          local
 *   node src/database/tools/move-video-tutorials-to-storage.js --prod           dry run, production
 *   node src/database/tools/move-video-tutorials-to-storage.js --prod --apply   production
 *
 * Re-runnable: rows already holding a URL are skipped. One row at a time.
 */
const path = require('path');
const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const PROD = args.includes('--prod');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '..', '.env') });
if (PROD) require('dotenv').config({ path: path.join(__dirname, '..', '..', '..', '.env.production'), override: true });

// Models AFTER the env is chosen, so they connect to the right database.
const { sequelize, Sequelize } = require('../../models');
const media = require('../../services/media.service');
const FIELDS = [['video_file_url', 'tutorial-video'], ['thumbnail_url', 'tutorial-thumbnail']];

(async () => {
    console.log(`\n${PROD ? 'PRODUCTION' : 'LOCAL'}  ${process.env.DB_NAME}  ${APPLY ? '(APPLY)' : '(dry run)'}\n`);
    const ids = await sequelize.query(
        "SELECT id, company_id, title FROM company_website_video_tutorials WHERE video_file_url LIKE 'data:%' OR thumbnail_url LIKE 'data:%' ORDER BY id",
        { type: Sequelize.QueryTypes.SELECT },
    );
    if (!ids.length) console.log('  nothing to move - every tutorial already uses a URL');
    for (const r of ids) {
        const [row] = await sequelize.query(
            'SELECT id, company_id, video_file_url, thumbnail_url FROM company_website_video_tutorials WHERE id = ?',
            { replacements: [r.id], type: Sequelize.QueryTypes.SELECT },
        );
        const sets = {};
        for (const [field, name] of FIELDS) {
            const v = row[field];
            if (typeof v !== 'string' || !v.startsWith('data:')) continue;
            const mb = (Buffer.byteLength(v) / 1048576).toFixed(1);
            if (!APPLY) { console.log(`  #${r.id} ${String(r.title).slice(0, 30).padEnd(30)} ${field} ${mb} MB  WOULD move`); continue; }
            sets[field] = await media.uploadDataUri(v, { folder: 'website-builder/video-tutorials', originalName: name }, row.company_id || 1);
            console.log(`  #${r.id} ${String(r.title).slice(0, 30).padEnd(30)} ${field} ${mb} MB  -> ${sets[field]}`);
        }
        if (APPLY && Object.keys(sets).length) {
            const cols = Object.keys(sets);
            await sequelize.query(
                `UPDATE company_website_video_tutorials SET ${cols.map((c) => `\`${c}\` = ?`).join(', ')} WHERE id = ?`,
                { replacements: [...cols.map((c) => sets[c]), r.id] },
            );
        }
    }
    await sequelize.close();
    console.log('\nDone.');
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
