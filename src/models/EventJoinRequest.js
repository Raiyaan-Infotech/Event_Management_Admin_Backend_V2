const { DataTypes } = require('sequelize');

/**
 * A request to join a PRIVATE event from someone not on its guest list
 * (Jamal, 2026-12-17). The person scanned the QR and verified their mobile,
 * then filled the Add Guest fields plus why they want to attend.
 *
 * Saved only. The organizer app (not built yet) will approve — which makes
 * them a guest, after which they can join as a participant — or decline.
 * One row per person per event; a repeat request updates the same row.
 */
module.exports = (sequelize) => {
    const EventJoinRequest = sequelize.define('EventJoinRequest', {
        id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
        event_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        // The HOST — the event's owner.
        website_client_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        // The person asking.
        requester_client_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        status: { type: DataTypes.ENUM('pending', 'approved', 'declined'), allowNull: false, defaultValue: 'pending' },
        name: { type: DataTypes.STRING(200), allowNull: false },
        email: { type: DataTypes.STRING(255), allowNull: false },
        dial_code: { type: DataTypes.STRING(8), allowNull: false, defaultValue: '+91' },
        mobile: { type: DataTypes.STRING(20), allowNull: false },
        reason: { type: DataTypes.STRING(500), allowNull: false },
    }, {
        tableName: 'event_join_requests',
        timestamps: true,
        underscored: true,
    });
    return EventJoinRequest;
};
