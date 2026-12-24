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
    const messageId = () => ({ type: DataTypes.INTEGER, allowNull: false });
    const log = (tableName) => ({ tableName, timestamps: true, createdAt: 'created_at', updatedAt: false });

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

    const ContactFollowUp = sequelize.define('ContactFollowUp', {
        id: id(),
        company_id: { type: DataTypes.INTEGER, allowNull: false },
        contact_message_id: messageId(),
        title: { type: DataTypes.STRING(200), allowNull: false },
        channel: { type: DataTypes.STRING(20), allowNull: false },
        scheduled_at: { type: DataTypes.DATE, allowNull: false },
        timezone: { type: DataTypes.STRING(64), allowNull: false },
        reminder_minutes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        notes: { type: DataTypes.STRING(2000), allowNull: true },
        status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'scheduled' },
        outcome: { type: DataTypes.STRING(40), allowNull: true },
        cancel_reason: { type: DataTypes.STRING(60), allowNull: true },
        closing_note: { type: DataTypes.STRING(2000), allowNull: true },
        closed_at: { type: DataTypes.DATE, allowNull: true },
        closed_by: user(),
        created_by: user(),
        updated_by: user(),
    }, { tableName: 'contact_follow_ups', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

    const ContactNote = sequelize.define('ContactNote', {
        id: id(),
        contact_message_id: messageId(),
        follow_up_id: { type: DataTypes.INTEGER, allowNull: true },
        note: { type: DataTypes.STRING(2000), allowNull: false },
        is_pinned: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        created_by: user(),
    }, log('contact_message_notes'));

    const ContactReply = sequelize.define('ContactReply', {
        id: id(),
        contact_message_id: messageId(),
        to_email: { type: DataTypes.STRING(255), allowNull: false },
        from_email: { type: DataTypes.STRING(255), allowNull: false },
        subject: { type: DataTypes.STRING(200), allowNull: false },
        body: { type: DataTypes.TEXT('medium'), allowNull: false },
        attachments: { type: DataTypes.JSON, allowNull: true },
        status: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'sending' },
        provider_message_id: { type: DataTypes.STRING(255), allowNull: true },
        error: { type: DataTypes.STRING(500), allowNull: true },
        created_by: user(),
    }, log('contact_message_replies'));

    const ContactEvent = sequelize.define('ContactEvent', {
        id: id(),
        contact_message_id: messageId(),
        follow_up_id: { type: DataTypes.INTEGER, allowNull: true },
        type: { type: DataTypes.STRING(40), allowNull: false },
        details: { type: DataTypes.JSON, allowNull: true },
        created_by: user(),
    }, log('contact_message_events'));

    /** Who is emailed about a new message. No row or no email = nobody. */
    const ContactAlertSetting = sequelize.define('ContactAlertSetting', {
        company_id: { type: DataTypes.INTEGER, primaryKey: true },
        email: { type: DataTypes.STRING(190), allowNull: true },
        updated_by: user(),
    }, { tableName: 'contact_alert_settings', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

    const { User } = sequelize.models;
    ContactFollowUp.belongsTo(ContactMessage, { foreignKey: 'contact_message_id', as: 'contact', constraints: false });
    ContactNote.belongsTo(User, { foreignKey: 'created_by', as: 'author', constraints: false });
    ContactEvent.belongsTo(User, { foreignKey: 'created_by', as: 'author', constraints: false });
    ContactEvent.belongsTo(ContactFollowUp, { foreignKey: 'follow_up_id', as: 'follow_up', constraints: false });

    return { ContactMessage, ContactFollowUp, ContactNote, ContactReply, ContactEvent, ContactAlertSetting };
};
