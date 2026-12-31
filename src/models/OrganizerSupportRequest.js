const { DataTypes } = require('sequelize');

/** One ended request of Organizer Support, with the organizer's feedback (2026-12-31). Made by "End chat". */
module.exports = (sequelize) => sequelize.define('OrganizerSupportRequest', {
    id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
    chat_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    /** Newest message at that moment: this request is the messages after the one before it, up to here. */
    last_message_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    /** organizer | team */
    ended_side: { type: DataTypes.STRING(10), allowNull: false },
    /** Staff see it, the organizer never does. */
    staff_user_id: { type: DataTypes.INTEGER, allowNull: true },
    /** pending | given | skipped */
    feedback_status: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'pending' },
    rating: { type: DataTypes.TINYINT.UNSIGNED, allowNull: true },
    comment: { type: DataTypes.STRING(500), allowNull: true },
    feedback_at: { type: DataTypes.DATE, allowNull: true },
}, {
    tableName: 'organizer_support_requests', timestamps: true, createdAt: 'created_at', updatedAt: false,
});
