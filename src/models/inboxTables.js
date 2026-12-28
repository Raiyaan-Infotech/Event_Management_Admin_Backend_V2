const { DataTypes } = require('sequelize');

/**
 * What staff do with the rows of an inbox: follow-ups, notes, email replies and the timeline.
 * The same four tables for Contact Messages and for Lead Management, each with its own.
 * Services: services/inbox/.
 */
module.exports = (sequelize, { name, fk, tables, Message }) => {
    // Functions, not constants: Sequelize writes the column's name into the object it is given.
    const id = () => ({ type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true });
    const user = () => ({ type: DataTypes.INTEGER, allowNull: true });
    const messageId = () => ({ type: DataTypes.INTEGER, allowNull: false });
    const log = (tableName) => ({ tableName, timestamps: true, createdAt: 'created_at', updatedAt: false });

    const FollowUp = sequelize.define(`${name}FollowUp`, {
        id: id(),
        company_id: { type: DataTypes.INTEGER, allowNull: false },
        [fk]: messageId(),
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
    }, { tableName: tables.followUps, timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

    const Note = sequelize.define(`${name}Note`, {
        id: id(),
        [fk]: messageId(),
        follow_up_id: { type: DataTypes.INTEGER, allowNull: true },
        note: { type: DataTypes.STRING(2000), allowNull: false },
        is_pinned: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        created_by: user(),
    }, log(tables.notes));

    const Reply = sequelize.define(`${name}Reply`, {
        id: id(),
        [fk]: messageId(),
        to_email: { type: DataTypes.STRING(255), allowNull: false },
        from_email: { type: DataTypes.STRING(255), allowNull: false },
        subject: { type: DataTypes.STRING(200), allowNull: false },
        body: { type: DataTypes.TEXT('medium'), allowNull: false },
        attachments: { type: DataTypes.JSON, allowNull: true },
        status: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'sending' },
        provider_message_id: { type: DataTypes.STRING(255), allowNull: true },
        error: { type: DataTypes.STRING(500), allowNull: true },
        created_by: user(),
    }, log(tables.replies));

    const Event = sequelize.define(`${name}Event`, {
        id: id(),
        [fk]: messageId(),
        follow_up_id: { type: DataTypes.INTEGER, allowNull: true },
        type: { type: DataTypes.STRING(40), allowNull: false },
        details: { type: DataTypes.JSON, allowNull: true },
        created_by: user(),
    }, log(tables.events));

    const { User } = sequelize.models;
    FollowUp.belongsTo(Message, { foreignKey: fk, as: 'contact', constraints: false });
    Note.belongsTo(User, { foreignKey: 'created_by', as: 'author', constraints: false });
    Event.belongsTo(User, { foreignKey: 'created_by', as: 'author', constraints: false });
    Event.belongsTo(FollowUp, { foreignKey: 'follow_up_id', as: 'follow_up', constraints: false });

    return { [`${name}FollowUp`]: FollowUp, [`${name}Note`]: Note, [`${name}Reply`]: Reply, [`${name}Event`]: Event };
};
