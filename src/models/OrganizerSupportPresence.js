const { DataTypes } = require('sequelize');

/** Organizer Support, Online / Offline (2026-12-31): one row per team (company) or per organizer. */
module.exports = (sequelize) => sequelize.define('OrganizerSupportPresence', {
    id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
    company_id: { type: DataTypes.INTEGER, allowNull: true },
    website_client_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    last_seen_at: { type: DataTypes.DATE, allowNull: false },
}, { tableName: 'organizer_support_presence', timestamps: false });
