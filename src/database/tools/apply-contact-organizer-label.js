#!/usr/bin/env node
/**
 * The "Contact Person" menu is called "Contact Organizer" (Jamal, 2026-12-31): renames the
 * stored texts. Run by hand; nothing calls it on server start or deploy.
 *
 *   node src/database/tools/apply-contact-organizer-label.js              shows what would change
 *   ... --backup <new file.json> --apply                                  saves the old values, then changes
 *   ... --undo <file.json> [--apply]                                      puts the old values back
 *
 * Only rows that still hold exactly the old default text are changed, so a name somebody chose
 * stays, and a second run finds nothing. Slugs and kinds keep their value. Notification
 * templates that say "contact person" are only listed: staff word those themselves.
 * A database that is not on this PC, or NODE_ENV=production, also needs --live.
 */
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '..', '.env') });

const args = process.argv.slice(2);
const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const APPLY = args.includes('--apply');
const say = (text) => console.log(`${APPLY ? '' : '[dry run] '}${text}`);

/** `only`: which rows of the table may hold the default. */
const TEXTS = [
    { table: 'event_menus', column: 'name', only: "slug REGEXP '^contact-us(-[0-9]+)?$'", from: 'Contact Person', to: 'Contact Organizer' },
    {
        table: 'modules', column: 'description', only: "slug = 'event_responsibilities'",
        from: 'Manage the Contact Person responsibilities per event category', to: 'Manage the organizer responsibilities per event category',
    },
    // Saved with a scanned QR code, shown under the person's name in My Favourites.
    { table: 'client_qr_contacts', column: 'relation', only: "person_kind = 'contact_person'", from: 'Contact Person', to: 'Organizer' },
];

const run = async () => {
    const local = /^(localhost|127\.0\.0\.1|::1)$/.test(process.env.DB_HOST || '') && process.env.NODE_ENV !== 'production';
    if (!local && !args.includes('--live')) throw new Error('This is not a local database. Add --live only after the owner approved the exact list.');
    const { sequelize } = require('../../models');
    sequelize.options.logging = false;
    const select = (sql, replacements) => sequelize.query(sql, { replacements, type: sequelize.QueryTypes.SELECT });

    /** Table and column come from TEXTS, never from outside. A row changed meanwhile is left alone. */
    const write = (changes) => sequelize.transaction(async (transaction) => {
        let done = 0;
        for (const c of changes) {
            const [, meta] = await sequelize.query( // eslint-disable-line no-await-in-loop
                `UPDATE \`${c.table}\` SET \`${c.column}\` = :to WHERE id = :id AND BINARY \`${c.column}\` = BINARY :from`,
                { replacements: c, transaction },
            );
            done += Number(meta?.affectedRows ?? 0);
        }
        return done;
    });

    if (value('--undo')) {
        const { changes } = JSON.parse(fs.readFileSync(value('--undo'), 'utf8'));
        const back = changes.map((c) => ({ ...c, from: c.to, to: c.from }));
        if (back.some((c) => !TEXTS.some((t) => t.table === c.table && t.column === c.column))) throw new Error('This file is not from this tool.');
        for (const c of back) say(`${c.table} ${c.id}: "${c.from}" -> "${c.to}"`);
        return say(APPLY ? `${await write(back)} of ${back.length} put back (one changed since then stays)` : `${back.length} to put back`);
    }

    const changes = [];
    for (const { only, ...t } of TEXTS) {
        const rows = await select(`SELECT id, \`${t.column}\` AS now_text FROM \`${t.table}\` WHERE ${only} ORDER BY id`); // eslint-disable-line no-await-in-loop
        const old = rows.filter((r) => r.now_text === t.from);
        say(`${t.table}.${t.column}: ${old.length} of ${rows.length} to change`);
        for (const r of old) { changes.push({ ...t, id: r.id }); say(`  ${r.id}: "${t.from}" -> "${t.to}"`); }
        for (const r of t.table === 'event_menus' ? rows.filter((x) => !old.includes(x)) : []) say(`  ${r.id}: "${r.now_text}" stays`);
    }
    const templates = await select(`SELECT id, name, is_active FROM notification_templates WHERE deleted_at IS NULL
        AND CONCAT_WS(' ', title, content, email_subject, email_preheader, email_heading, email_body, email_footer) LIKE '%contact person%'`);
    for (const t of templates) say(`notification template ${t.id} "${t.name}" (${t.is_active ? 'on' : 'off'}) says "contact person": change it in the admin portal if you want`);

    if (!APPLY || !changes.length) return say(`${changes.length} to change`);
    const file = value('--backup');
    if (!file) throw new Error('Give a file for the old values: --backup <new file.json>');
    fs.writeFileSync(file, JSON.stringify({ made_at: new Date().toISOString(), changes }, null, 2), { flag: 'wx' });
    return say(`${await write(changes)} of ${changes.length} changed. Old values: ${file}`);
};

run().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
