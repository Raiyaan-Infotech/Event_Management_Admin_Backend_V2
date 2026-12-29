const { DataTypes } = require('sequelize');

/** A participant reported by another one of the same event (2026-12-29). Table: ensureParticipantReports.js. */
module.exports = (sequelize) => sequelize.define('ParticipantReport', {
    id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
    company_id: { type: DataTypes.INTEGER, allowNull: false },
    event_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    reporter_client_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    reporter_name: { type: DataTypes.STRING(150), allowNull: false },
    reported_client_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    reported_name: { type: DataTypes.STRING(150), allowNull: false },
    reason: { type: DataTypes.STRING(30), allowNull: false },
    note: { type: DataTypes.STRING(500), allowNull: true },
    times_reported: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 },
    last_reported_at: { type: DataTypes.DATE, allowNull: false },
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'open' },
    closed_at: { type: DataTypes.DATE, allowNull: true },
    closed_by: { type: DataTypes.INTEGER, allowNull: true },
}, {
    tableName: 'participant_reports',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
});
