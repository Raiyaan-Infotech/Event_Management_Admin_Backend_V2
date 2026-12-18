const { DataTypes } = require('sequelize');

/**
 * App Studio themes (admin → App Studio, 2026-12-18): the mobile app's screens built
 * visually in the admin portal (FlutterFlow-style). The app has no coded themes; it
 * will draw `published_schema` (mapping in the app comes later).
 *
 *   draft_schema      what the builder saves (Save)
 *   draft_revision    +1 on every save; a save from an older copy is refused (409)
 *   published_schema  what the app gets (Publish copies the draft here)
 *   version           +1 on every publish
 *
 * The two JSON columns are left out of every query by default (lists stay light);
 * use `AppStudioTheme.scope('withSchema')` to read them. Table: ensureAppStudio.js.
 */
module.exports = (sequelize) => {
    const AppStudioTheme = sequelize.define('AppStudioTheme', {
        id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
        name: { type: DataTypes.STRING(120), allowNull: false },
        // Any occasion: an Event Category row (Wedding, Corporate, Festival…).
        event_category_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        draft_schema: { type: DataTypes.JSON, allowNull: true },
        draft_revision: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 },
        published_schema: { type: DataTypes.JSON, allowNull: true },
        version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
        published_at: { type: DataTypes.DATE, allowNull: true },
        is_active: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 1 },
        company_id: { type: DataTypes.INTEGER, allowNull: true },
        created_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        updated_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    }, {
        tableName: 'app_studio_themes',
        timestamps: true,
        paranoid: true,
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        deletedAt: 'deleted_at',
        defaultScope: { attributes: { exclude: ['draft_schema', 'published_schema'] } },
        scopes: { withSchema: { attributes: { include: ['draft_schema', 'published_schema'] } } },
    });

    return AppStudioTheme;
};
