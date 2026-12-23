const { DataTypes } = require('sequelize');

/**
 * App Studio asset library (2026-12-22): fonts, icon libraries, colour palettes and
 * component definitions that App Studio themes use. A draft theme stores their ids;
 * Publish copies the real values into the published design, so editing an asset never
 * changes a live theme. Tables: database/ensureAppStudio.js.
 */
module.exports = (sequelize) => {
    const common = {
        is_active: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 1 },
        company_id: { type: DataTypes.INTEGER, allowNull: false },
        created_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        updated_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    };
    const id = { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true };
    // +1 whenever what the app would get changes (a new file, a new colour).
    const version = { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 };
    const options = (tableName, heavy = []) => ({
        tableName,
        timestamps: true,
        paranoid: true,
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        deletedAt: 'deleted_at',
        ...(heavy.length ? {
            defaultScope: { attributes: { exclude: heavy } },
            scopes: { full: {} },
        } : {}),
    });

    const AppStudioFont = sequelize.define('AppStudioFont', {
        id,
        name: { type: DataTypes.STRING(60), allowNull: false },
        // { "400": { url, name, size, version }, "500": …, "700": … }; 400 is always there.
        files: { type: DataTypes.JSON, allowNull: false },
        version,
        license_confirmed_at: { type: DataTypes.DATE, allowNull: false },
        license_confirmed_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        ...common,
    }, options('app_studio_fonts'));

    const AppStudioIconSet = sequelize.define('AppStudioIconSet', {
        id,
        name: { type: DataTypes.STRING(60), allowNull: false },
        font_url: { type: DataTypes.STRING(500), allowNull: false },
        font_name: { type: DataTypes.STRING(255), allowNull: false },
        config_format: { type: DataTypes.STRING(20), allowNull: false },
        // { iconName: codepoint }: up to 3000, so lists leave it out (scope 'full').
        glyphs: { type: DataTypes.JSON, allowNull: false },
        icon_count: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        version,
        ...common,
    }, options('app_studio_icon_sets', ['glyphs']));

    const AppStudioPalette = sequelize.define('AppStudioPalette', {
        id,
        name: { type: DataTypes.STRING(60), allowNull: false },
        // { primary: '#RRGGBB', … } for the ten roles (on_primary may be absent); dark is optional.
        light: { type: DataTypes.JSON, allowNull: false },
        dark: { type: DataTypes.JSON, allowNull: true },
        version,
        ...common,
    }, options('app_studio_palettes'));

    const AppStudioComponent = sequelize.define('AppStudioComponent', {
        id,
        type_key: { type: DataTypes.STRING(80), allowNull: false },
        label: { type: DataTypes.STRING(60), allowNull: false },
        category: { type: DataTypes.STRING(60), allowNull: false },
        description: { type: DataTypes.STRING(300), allowNull: true },
        properties: { type: DataTypes.JSON, allowNull: false },
        behaviour: { type: DataTypes.JSON, allowNull: false },
        can_hold_children: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
        min_app_version: { type: DataTypes.STRING(20), allowNull: false, defaultValue: '2.0.0' },
        // planned = the app cannot draw it yet: usable in a draft, blocks Publish.
        status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'planned' },
        is_builtin: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
        sort_order: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1000 },
        // The developer's .dart file, kept as text for reference. Never run, never public.
        dart_name: { type: DataTypes.STRING(120), allowNull: true },
        dart_source: { type: DataTypes.TEXT('medium'), allowNull: true },
        ...common,
    }, options('app_studio_components', ['dart_source']));

    return { AppStudioFont, AppStudioIconSet, AppStudioPalette, AppStudioComponent };
};
