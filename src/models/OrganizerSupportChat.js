const { DataTypes } = require('sequelize');

/** An organizer's one conversation with the EventInvit team (2026-12-30). Tables: ensureOrganizerSupport.js. */
module.exports = (sequelize) => sequelize.define('OrganizerSupportChat', {
    id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
    website_client_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    last_message: { type: DataTypes.STRING(255), allowNull: true },
    last_message_at: { type: DataTypes.DATE, allowNull: true },
    /** organizer | team */
    last_message_side: { type: DataTypes.STRING(10), allowNull: true },
    team_unread: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
    organizer_unread: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
    team_read_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
    organizer_read_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
    /** open | resolved (somebody chose End chat). The next message opens it again. */
    status: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'open' },
}, {
    tableName: 'organizer_support_chats', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at',
});
