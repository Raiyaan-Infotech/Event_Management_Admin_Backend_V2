const fs = require('fs');
const path = require('path');

/**
 * Contact Messages schema (2026-12-23), run on server start because the production database
 * has no public address. Re-running is a no-op; safe with PM2 cluster. By hand:
 *
 *   node src/database/ensureContactMessages.js
 *
 * Tables: migrations/sql/20261223-contact-messages.sql (one copy of the SQL, read here).
 * Here: the two new columns + index on the existing company_website_contact_messages, the
 * contact.* permissions (the sidebar already asked for contact.view, which did not exist) and
 * the first reply template. No role is given the permissions: developer and super admin have
 * them already, other roles are ticked in Roles.
 */
const SQL_FILE = path.join(__dirname, 'migrations/sql/20261223-contact-messages.sql');
const TABLE = 'company_website_contact_messages';
const NEW_TABLES = ['contact_follow_ups', 'contact_message_notes', 'contact_message_replies', 'contact_message_events'];

const PERMISSIONS = [
    ['View Contact Messages', 'contact.view'],
    ['Edit Contact Messages', 'contact.edit'],
    ['Delete Contact Messages', 'contact.delete'],
];

const TEMPLATE = {
    name: 'Contact Enquiry Response',
    slug: 'contact_enquiry_response',
    subject: 'Re: {{subject}}',
    body: '<p>Hi {{first_name}},</p><p>Thank you for contacting EventInvit. We would be happy to assist with your enquiry. '
        + 'You can compare our plans on our website at any time.</p><p>Regards,<br>EventInvit Support</p>',
};
/** The first text asked for an answer; replies are one-way since 2026-12-24. */
const FIRST_BODY = TEMPLATE.body.replace('You can compare our plans on our website at any time.', 'Please share your preferred plan and guest count so we can recommend suitable options.');

/** Another PM2 copy may do the same step at the same moment. */
const alter = async (sequelize, sql) => {
    try {
        await sequelize.query(sql);
    } catch (e) {
        if (!/duplicate (column|key name)/i.test(e.message)) throw e;
    }
};

const ensureContactMessages = async () => {
    const { sequelize } = require('../models');
    const [cols] = await sequelize.query(
        'SELECT COLUMN_NAME AS name, COLUMN_DEFAULT AS def FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
        { replacements: [TABLE] },
    );
    // Part of initial_setup.sql; without the website builder there is nothing to extend.
    if (!cols.length) throw new Error(`${TABLE} does not exist`);
    const has = (name) => cols.some((c) => c.name === name);
    if (!has('assigned_to')) await alter(sequelize, `ALTER TABLE \`${TABLE}\` ADD COLUMN \`assigned_to\` INT NULL COMMENT 'users.id'`);
    if (!has('deleted_at')) await alter(sequelize, `ALTER TABLE \`${TABLE}\` ADD COLUMN \`deleted_at\` DATETIME NULL`);
    const [idx] = await sequelize.query(
        "SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = 'idx_contact_msg_list' LIMIT 1",
        { replacements: [TABLE] },
    );
    if (!idx.length) await alter(sequelize, `ALTER TABLE \`${TABLE}\` ADD KEY \`idx_contact_msg_list\` (\`company_id\`,\`deleted_at\`,\`created_at\`)`);
    if (cols.find((c) => c.name === 'status')?.def !== 'new') {
        await sequelize.query(`UPDATE \`${TABLE}\` SET status = 'new', updated_at = updated_at WHERE status IS NULL OR status IN ('unread','read')`);
        await sequelize.query(`ALTER TABLE \`${TABLE}\` MODIFY \`status\` VARCHAR(50) NOT NULL DEFAULT 'new'`);
    }

    const [tables] = await sequelize.query(
        'SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (:names)',
        { replacements: { names: NEW_TABLES } },
    );
    if (tables.length === NEW_TABLES.length) {
        // Only while it is still word for word ours: a template staff edited is theirs.
        await sequelize.query('UPDATE email_templates SET body = :body WHERE slug LIKE :slug AND BINARY body = :first', { replacements: { body: TEMPLATE.body, slug: `${TEMPLATE.slug}%`, first: FIRST_BODY } });
        return false;
    }

    const statements = fs.readFileSync(SQL_FILE, 'utf8').replace(/^--.*$/gm, '').split(/;\s*(?:\r?\n|$)/).filter((s) => s.trim());
    for (const sql of statements) await sequelize.query(sql);

    // First run only, so a permission or template an admin removes later does not come back.
    await sequelize.query(
        "INSERT IGNORE INTO modules (name, slug, description) VALUES ('Contact Messages', 'contact', 'Messages from the public website contact form')",
    );
    for (const [name, slug] of PERMISSIONS) {
        await sequelize.query(
            "INSERT IGNORE INTO permissions (name, slug, module_id, module) SELECT ?, ?, id, 'contact' FROM modules WHERE slug = 'contact'",
            { replacements: [name, slug] },
        );
    }
    // email_templates.slug is unique across companies: company 1 gets the plain one, others their id added.
    await sequelize.query(
        `INSERT IGNORE INTO email_templates (name, slug, company_id, type, subject, body, variables, description, is_active, created_at, updated_at)
         SELECT :name, IF(c.id = 1, :slug, CONCAT(:slug, '_', c.id)), c.id, 'template', :subject, :body, :variables,
                'Reply to a contact form message', 1, UTC_TIMESTAMP(), UTC_TIMESTAMP()
           FROM companies c`,
        { replacements: { ...TEMPLATE, variables: JSON.stringify(['first_name', 'name', 'subject']) } },
    );
    console.log(`[contact messages] tables, permissions and reply template ready`);
    return true;
};

module.exports = { ensureContactMessages };

if (require.main === module) {
    require('dotenv').config();
    ensureContactMessages()
        .then((made) => console.log(`${process.env.DB_NAME}: ${made ? 'created' : 'already up to date'}`))
        .catch((e) => { console.error(e.message); process.exitCode = 1; })
        .finally(() => require('../models').sequelize.close());
}
