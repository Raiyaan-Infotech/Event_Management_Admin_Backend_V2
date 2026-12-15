/**
 * "Set Your Password" email template (trigger password_set_code), Jamal 2026-12-15.
 *
 * A Google sign-up has no password. Forgot password and Settings -> Security -> Set Password
 * email it a code with this template instead of "Reset Your Password". The row is a copy of
 * the live password_reset_code template, so it keeps that one's sender, Reply-To and design;
 * only the wording (from src/config/notificationCatalog.json) changes.
 *
 *   node src/database/seeders/password-set-template.seeder.js                 dry run, local
 *   node src/database/seeders/password-set-template.seeder.js --apply         local
 *   node src/database/seeders/password-set-template.seeder.js --prod          dry run, production
 *   node src/database/seeders/password-set-template.seeder.js --prod --apply  production
 *
 * Re-runnable: skipped when a password_set_code template already exists (never overwritten).
 * Without the template the code still goes out, as a plain "Set Your Password" email.
 */
const path = require('path');

const args = process.argv.slice(2);
const PROD = args.includes('--prod');
const APPLY = args.includes('--apply');

require('dotenv').config({ path: path.join(__dirname, '..', '..', '..', PROD ? '.env.production' : '.env'), override: true });
if (PROD) process.env.NODE_ENV = 'production';

const { sequelize, NotificationTemplate } = require('../../models');
const catalog = require('../../config/notificationCatalog.json');

const KEY = 'password_set_code';
const SOURCE = 'password_reset_code';

(async () => {
    const target = PROD ? 'PRODUCTION' : 'local';
    try {
        if (await NotificationTemplate.findOne({ where: { trigger_key: KEY } })) {
            console.log(`[${target}] ${KEY} already has a template - nothing to do.`);
            return;
        }
        const source = await NotificationTemplate.findOne({ where: { trigger_key: SOURCE }, raw: true });
        if (!source) {
            console.log(`[${target}] no ${SOURCE} template to copy - create one first.`);
            return;
        }
        const entry = catalog.triggers.find((t) => t.key === KEY);
        if (!entry) throw new Error(`${KEY} is missing from notificationCatalog.json`);
        const e = entry.suggested.email;

        const { id, created_at, updated_at, deleted_at, ...rest } = source;
        const row = {
            ...rest,
            name: entry.label.replace(/\s*\([^)]*\)\s*$/, '').trim(),
            trigger_key: KEY,
            description: `Copy of ${SOURCE} with "Set your password" wording (2026-12-15).`,
            email_subject: e.subject,
            email_preheader: e.preheader,
            email_heading: e.heading,
            email_body: e.body,
            email_footer: e.footer,
        };
        console.log(`[${target}] will create "${row.name}" (${KEY}), sender ${row.email_sender_email || '(default)'}, channels ${row.channels}`);
        if (!APPLY) {
            console.log('Dry run - add --apply to write.');
            return;
        }
        const created = await NotificationTemplate.create(row);
        console.log(`[${target}] created template id ${created.id}.`);
    } catch (err) {
        console.error(err.message);
        process.exitCode = 1;
    } finally {
        await sequelize.close();
    }
})();
