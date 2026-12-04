const { DataTypes } = require('sequelize');

/**
 * A guest group for push notifications (client portal → event → Push Notifications → Audience,
 * Jamal's mockup 2026-12-04).
 *
 *   rsvp   — everyone whose RSVP answer is one of `rsvp_responses` (yes / no / maybe / none).
 *            Membership follows the RSVP: nothing is stored per guest.
 *   custom — the guests picked by hand, in `event_push_audience_members`.
 *
 * "All Guests" (the Default row of the list) is not stored: it is every participant of the event.
 * Scoped to one EVENT, because its members are that event's participants.
 */
module.exports = (sequelize) => {
    const EventPushAudience = sequelize.define('EventPushAudience', {
        id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
        event_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        website_client_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        company_id: { type: DataTypes.INTEGER, allowNull: true },
        name: { type: DataTypes.STRING(120), allowNull: false },
        description: { type: DataTypes.STRING(500), allowNull: true },
        type: { type: DataTypes.ENUM('rsvp', 'custom'), allowNull: false, defaultValue: 'custom' },
        /** RSVP answers included — rsvp audiences only. */
        rsvp_responses: { type: DataTypes.JSON, allowNull: true },
        status: { type: DataTypes.ENUM('active', 'inactive'), allowNull: false, defaultValue: 'active' },
    }, {
        tableName: 'event_push_audiences',
        timestamps: true,
        paranoid: true,
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        deletedAt: 'deleted_at',
    });
    return EventPushAudience;
};
