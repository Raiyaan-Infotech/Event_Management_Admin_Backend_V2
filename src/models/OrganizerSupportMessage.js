const { DataTypes } = require('sequelize');

/** One message of Organizer Support (see OrganizerSupportChat). */
module.exports = (sequelize) => sequelize.define('OrganizerSupportMessage', {
    id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
    chat_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    /** organizer | team */
    sender_side: { type: DataTypes.STRING(10), allowNull: false },
    /** Who of the team wrote it. Staff see it, the organizer never does. */
    staff_user_id: { type: DataTypes.INTEGER, allowNull: true },
    client_key: { type: DataTypes.STRING(64), allowNull: false },
    body: { type: DataTypes.TEXT, allowNull: false },
    photo: { type: DataTypes.STRING(500), allowNull: true },
    size_bytes: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false, defaultValue: 0 },
}, {
    tableName: 'organizer_support_messages', timestamps: true, createdAt: 'created_at', updatedAt: false,
});
