const fs = require('fs');
const path = require('path');

/**
 * Alerts for new contact messages (2026-12-24): the "opened" mark the admin bell reads, the
 * alert address table and the "New contact message" email template. Run on server start, after
 * ensureContactMessages, because the production database has no public address. Re-running is a
 * no-op; safe with PM2 cluster. By hand:
 *
 *   node src/database/ensureContactAlerts.js
 *
 * The template is made on the first run only (before the table, which marks the run as done), so
 * one an admin deletes later does not come back; without it no alert email is sent.
 */
const SQL_FILE = path.join(__dirname, 'migrations/sql/20261224-contact-alerts.sql');
const MESSAGES = 'company_website_contact_messages';
const TABLE = 'contact_alert_settings';
const KEY = 'contact_message_received';

const createTemplate = async () => {
    const { NotificationTemplate } = require('../models');
    if (await NotificationTemplate.findOne({ where: { trigger_key: KEY }, paranoid: false })) return;
    const entry = require('../config/notificationCatalog.json').triggers.find((t) => t.key === KEY);
    const e = entry.suggested.email;
    // No sender of its own: it goes out as EventInvit <no-reply@ the SES domain>.
    await NotificationTemplate.create({
        name: entry.label,
        description: 'Tells the team about a new message from the website contact form.',
        trigger_key: KEY,
        audience: entry.audience,
        channels: entry.channels,
        is_active: 1,
        company_id: 1,
        email_subject: e.subject,
        email_preheader: e.preheader,
        email_heading: e.heading,
        email_body: e.body,
        email_button_label: e.button_label,
        email_button_url: e.button_url,
        email_footer: e.footer,
    });
};

const ensureContactAlerts = async () => {
    const { sequelize } = require('../models');
    const [[row]] = await sequelize.query(
        `SELECT (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :messages AND COLUMN_NAME = 'opened_at') AS col,
                (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table) AS tab`,
        { replacements: { messages: MESSAGES, table: TABLE } },
    );
    if (!Number(row.col)) {
        await sequelize.query(`ALTER TABLE \`${MESSAGES}\` ADD COLUMN \`opened_at\` DATETIME NULL COMMENT 'First time staff opened it; clears the bell'`)
            .catch((e) => { if (!/duplicate column/i.test(e.message)) throw e; }); // another PM2 copy was first
    }
    if (Number(row.tab)) return !Number(row.col);

    // A failure here must not stop the table: the bell works without the template.
    await createTemplate().catch((e) => {
        if (e.name !== 'SequelizeUniqueConstraintError') console.error('[contact alerts] template not created:', e.message);
    });
    await sequelize.query(fs.readFileSync(SQL_FILE, 'utf8').replace(/^--.*$/gm, ''));
    console.log('[contact alerts] opened mark, alert address table and email template ready');
    return true;
};

module.exports = { ensureContactAlerts };

if (require.main === module) {
    require('dotenv').config();
    ensureContactAlerts()
        .then((made) => console.log(`${process.env.DB_NAME}: ${made ? 'created' : 'already up to date'}`))
        .catch((e) => { console.error(e.message); process.exitCode = 1; })
        .finally(() => require('../models').sequelize.close());
}
