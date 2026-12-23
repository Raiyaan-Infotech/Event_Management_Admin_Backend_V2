const fs = require('fs');
const path = require('path');

/**
 * Email login for the mobile app (2026-12-23): the codes table and the "Login code" email
 * template. Run on server start because the production database has no public address.
 * Re-running is a no-op; safe with PM2 cluster. By hand:
 *
 *   node src/database/ensureEmailLogin.js
 *
 * The template is made on the first run only (before the table, which marks the run as done),
 * so one an admin deletes later does not come back; the code is then sent as a plain email.
 */
const SQL_FILE = path.join(__dirname, 'migrations/sql/20261223-client-email-login.sql');
const TABLE = 'client_email_login_codes';
const KEY = 'email_login_code';
/** Copied for its sender, Reply-To and company, like password-set-template.seeder.js. */
const SOURCE = 'password_reset_code';

const createTemplate = async () => {
    const { NotificationTemplate } = require('../models');
    if (await NotificationTemplate.findOne({ where: { trigger_key: KEY }, paranoid: false })) return;
    const entry = require('../config/notificationCatalog.json').triggers.find((t) => t.key === KEY);
    const source = await NotificationTemplate.findOne({ where: { trigger_key: SOURCE }, raw: true });
    const e = entry.suggested.email;
    await NotificationTemplate.create({
        name: entry.label,
        description: 'Code for signing in to the mobile app by email (2026-12-23).',
        trigger_key: KEY,
        audience: entry.audience,
        channels: entry.channels,
        is_active: 1,
        company_id: source?.company_id ?? 1,
        email_sender_name: source?.email_sender_name ?? null,
        email_sender_email: source?.email_sender_email ?? null,
        email_reply_to: source?.email_reply_to ?? null,
        email_subject: e.subject,
        email_preheader: e.preheader,
        email_heading: e.heading,
        email_body: e.body,
        email_footer: e.footer,
    });
};

const ensureEmailLogin = async () => {
    const { sequelize } = require('../models');
    const [[row]] = await sequelize.query(
        'SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
        { replacements: [TABLE] },
    );
    if (Number(row.n)) return false;

    // Without the template the code still goes out, so a failure here must not stop the table.
    await createTemplate().catch((e) => {
        if (e.name !== 'SequelizeUniqueConstraintError') console.error('[email login] template not created:', e.message);
    });
    await sequelize.query(fs.readFileSync(SQL_FILE, 'utf8').replace(/^--.*$/gm, ''));
    console.log('[email login] table and "Login code" template ready');
    return true;
};

module.exports = { ensureEmailLogin };

if (require.main === module) {
    require('dotenv').config();
    ensureEmailLogin()
        .then((made) => console.log(`${process.env.DB_NAME}: ${made ? 'created' : 'already up to date'}`))
        .catch((e) => { console.error(e.message); process.exitCode = 1; })
        .finally(() => require('../models').sequelize.close());
}
