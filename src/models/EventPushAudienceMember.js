const { DataTypes } = require('sequelize');

/** One guest (event participant) in a custom push audience. */
module.exports = (sequelize) => {
    const EventPushAudienceMember = sequelize.define('EventPushAudienceMember', {
        id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
        audience_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        participant_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    }, {
        tableName: 'event_push_audience_members',
        timestamps: true,
        updatedAt: false,
        createdAt: 'created_at',
    });
    return EventPushAudienceMember;
};
