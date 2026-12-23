const { DataTypes } = require('sequelize');

/**
 * The project's UI library, one per company (2026-12-23): which ZIP version is in use and
 * which font / icon / palette rows came from it. Written only by appStudioLibrary.service.js.
 * Table: migrations/sql/20261223-app-studio-library.sql.
 */
module.exports = (sequelize) => {
    // A new object each time: Sequelize writes the column name into it.
    const ref = () => ({ type: DataTypes.INTEGER.UNSIGNED, allowNull: false });
    return sequelize.define('AppStudioLibrary', {
        id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
        company_id: { type: DataTypes.INTEGER, allowNull: false },
        name: { type: DataTypes.STRING(80), allowNull: false },
        project: { type: DataTypes.STRING(80), allowNull: true },
        version: { type: DataTypes.STRING(20), allowNull: false },
        revision: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 },
        file_name: { type: DataTypes.STRING(200), allowNull: false },
        file_sha1: { type: DataTypes.CHAR(40), allowNull: false },
        heading_font_id: ref(),
        body_font_id: ref(),
        icon_set_id: ref(),
        palette_id: ref(),
        // { fonts: { "<family>": { id, current } }, palettes: { "<key>": { id, current } }, icons: { id, sha1, version } }
        // current: false = an earlier ZIP had it; its row is taken again when it comes back.
        items: { type: DataTypes.JSON, allowNull: false },
        // { match: [types], different: [{ type, notes }], unknown: [types], missing: [types] }
        components: { type: DataTypes.JSON, allowNull: false },
        uploaded_at: { type: DataTypes.DATE, allowNull: false },
        uploaded_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    }, { tableName: 'app_studio_libraries', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });
};
