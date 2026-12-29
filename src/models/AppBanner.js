const { DataTypes } = require('sequelize');

/** One ad of the mobile app's Home carousel (admin → Ad Management, 2026-12-28). */
module.exports = (sequelize) => sequelize.define('AppBanner', {
    id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
    company_id: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    type: { type: DataTypes.STRING(10), allowNull: false },
    image_url: { type: DataTypes.STRING(1000), allowNull: true },
    title: { type: DataTypes.STRING(70), allowNull: true },
    description: { type: DataTypes.STRING(300), allowNull: true },
    title_color: { type: DataTypes.STRING(7), allowNull: false, defaultValue: '#FFFFFF' },
    description_color: { type: DataTypes.STRING(7), allowNull: false, defaultValue: '#FFFFFF' },
    overlay_enabled: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 1 },
    overlay_color: { type: DataTypes.STRING(7), allowNull: false, defaultValue: '#000000' },
    overlay_opacity: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 60 },
    button_1_json: { type: DataTypes.JSON, allowNull: true },
    button_2_json: { type: DataTypes.JSON, allowNull: true },
    button_layout: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'left' },
    content_alignment: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'left' },
    /** How the ad comes in: slide, fade, zoom or none. */
    transition: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'slide' },
    sort_order: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    is_active: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 1 },
    created_by: { type: DataTypes.INTEGER, allowNull: true },
    updated_by: { type: DataTypes.INTEGER, allowNull: true },
}, {
    tableName: 'app_banners',
    timestamps: true,
    paranoid: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    deletedAt: 'deleted_at',
});
