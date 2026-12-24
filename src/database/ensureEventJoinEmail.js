const fs = require('fs');
const path = require('path');

/**
 * Joining a public event by email code (2026-12-24): event_participants.unverified_mobile, the
 * codes table and the "Join code" email template. Run on server start because the production
 * database has no public address. Re-running is a no-op; safe with PM2 cluster. By hand:
 *
 *   node src/database/ensureEventJoinEmail.js
 *
 * The template is made on the first run only (before the table, which marks the run as done),
 * so one an admin deletes later does not come back; the code is then sent as a plain email.
 */
const SQL_FILE = path.join(__dirname, 'migrations/sql/20261224-event-join-email.sql');
const TABLE = 'event_join_email_codes';
const KEY = 'event_join_code';
/** Copied for its sender, Reply-To and company, like ensureEmailLogin.js. */
const SOURCE = 'password_reset_code';

const createTemplate = async () => {
    const { NotificationTemplate } = require('../models');
    if (await NotificationTemplate.findOne({ where: { trigger_key: KEY }, paranoid: false })) return;
    const entry = require('../config/notificationCatalog.json').triggers.find((t) => t.key === KEY);
    const source = await NotificationTemplate.findOne({ where: { trigger_key: SOURCE }, raw: true });
    const e = entry.suggested.email;
    await NotificationTemplate.create({
        name: entry.label,
        description: 'Code for joining a public event from the mobile app (2026-12-24).',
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

const ensureEventJoinEmail = async () => {
    const { sequelize } = require('../models');
    const [[row]] = await sequelize.query(
        `SELECT (SELECT COUNT(*) FROM information_schema.TABLES
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?) AS has_table,
                (SELECT COUNT(*) FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'event_participants' AND COLUMN_NAME = 'unverified_mobile') AS has_column`,
        { replacements: [TABLE] },
    );
    // First and on its own: the model reads this column on every participant query.
    if (!Number(row.has_column)) {
        await sequelize.query(
            "ALTER TABLE `event_participants` ADD COLUMN `unverified_mobile` varchar(20) DEFAULT NULL COMMENT 'Typed on the join form, never proven: for the organizer to read, never to match on' AFTER `mobile`",
        ).catch((e) => {
            if (e.original?.code !== 'ER_DUP_FIELDNAME') throw e; // the other PM2 process added it
        });
    }
    if (Number(row.has_table)) return !Number(row.has_column);

    // Without the template the code still goes out, so a failure here must not stop the table.
    await createTemplate().catch((e) => {
        if (e.name !== 'SequelizeUniqueConstraintError') console.error('[join email] template not created:', e.message);
    });
    await sequelize.query(fs.readFileSync(SQL_FILE, 'utf8').replace(/^--.*$/gm, ''));
    console.log('[join email] column, table and "Join code" template ready');
    return true;
};

module.exports = { ensureEventJoinEmail };

if (require.main === module) {
    require('dotenv').config();
    ensureEventJoinEmail()
        .then((made) => console.log(`${process.env.DB_NAME}: ${made ? 'created' : 'already up to date'}`))
        .catch((e) => { console.error(e.message); process.exitCode = 1; })
        .finally(() => require('../models').sequelize.close());
}
