const { DataTypes } = require('sequelize');

/**
 * Contact Messages (2026-12-23): messages from the public website's contact form and
 * everything staff do with them. Tables: database/ensureContactMessages.js.
 * Not for guests or sales: those are EventContactInquiry and ClientSalesEnquiry.
 */
module.exports = (sequelize) => {
    // Functions, not constants: Sequelize writes the column's name into the object it is given.
    const id = () => ({ type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true });
    const user = () => ({ type: DataTypes.INTEGER, allowNull: true });

    const ContactMessage = sequelize.define('ContactMessage', {
        id: id(),
        company_id: { type: DataTypes.INTEGER, allowNull: false },
        website_id: { type: DataTypes.INTEGER, allowNull: true },
        category_id: { type: DataTypes.INTEGER, allowNull: true },
        name: { type: DataTypes.STRING(150), allowNull: false },
        email: { type: DataTypes.STRING(255), allowNull: false },
        phone: { type: DataTypes.STRING(50), allowNull: true },
        subject: { type: DataTypes.STRING(255), allowNull: true },
        message: { type: DataTypes.TEXT, allowNull: false },
        status: { type: DataTypes.STRING(50), allowNull: false, defaultValue: 'new' },
        opened_at: { type: DataTypes.DATE, allowNull: true }, // first opened by staff: the bell lets go of it
        assigned_to: user(), // not used (Jamal, 2026-12-23); the column stays
        // Declared so paranoid / timestamps read the same names from raw queries.
        created_at: { type: DataTypes.DATE, allowNull: true },
    }, {
        tableName: 'company_website_contact_messages',
        timestamps: true,
        paranoid: true,
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        deletedAt: 'deleted_at',
    });

    /** Who is emailed about a new message. No row or no email = nobody. */
    const ContactAlertSetting = sequelize.define('ContactAlertSetting', {
        company_id: { type: DataTypes.INTEGER, primaryKey: true },
        email: { type: DataTypes.STRING(190), allowNull: true },
        updated_by: user(),
    }, { tableName: 'contact_alert_settings', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

    const work = require('./inboxTables')(sequelize, {
        name: 'Contact',
        fk: 'contact_message_id',
        tables: { followUps: 'contact_follow_ups', notes: 'contact_message_notes', replies: 'contact_message_replies', events: 'contact_message_events' },
        Message: ContactMessage,
    });

    return { ContactMessage, ContactAlertSetting, ...work };
};
