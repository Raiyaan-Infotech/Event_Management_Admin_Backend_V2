const { DataTypes } = require('sequelize');

/**
 * Home Screen Templates — the mobile app's event home screen design, per event
 * category (admin portal → Template → Home Screen Templates, 2026-10-30).
 *
 * The uploaded image is the design; `colors` are the palette the app paints
 * the rest of the home screen with (countdown, menu tiles, background):
 *   [{ key: 'primary', label: 'Primary', hex: '#F76AA5' }, ...]
 * `color_count` (2–5) entries, keys in the fixed order of COLOR_ROLES in the
 * service. `home_screen_category_id` is the "Template Style" (Classic, Royal...),
 * from its own master table `home_screen_categories` (Template → Home Screen Categories).
 */
module.exports = (sequelize) => {
    const HomeScreenTemplate = sequelize.define('HomeScreenTemplate', {
        id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
        // Theme ID (Home Screen Themes, 2026-12-11): "THM-001". The mobile app
        // codes each theme's design and picks it by this id.
        theme_code: { type: DataTypes.STRING(20), allowNull: true },
        name: { type: DataTypes.STRING(150), allowNull: false },
        // The theme new events of this category get when none is picked (one per category).
        is_default: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
        // Off = hidden from the client portal's theme picker.
        show_to_organizer: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 1 },
        // Theme type (2026-12-12): 'single' = one home screen for the whole event,
        // 'multi' = one per event day (multi-day events, up to 7 days).
        screen_type: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'single' },
        description: { type: DataTypes.STRING(300), allowNull: true },
        // NULL = for every event category (2026-12-23).
        event_category_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        home_screen_category_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        image_url: { type: DataTypes.STRING(500), allowNull: true },
        image_name: { type: DataTypes.STRING(255), allowNull: true },
        image_size: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        // Multi only: [{ day: 1, image_url, image_name, image_size }, ...] Day 1..N (N 2–7,
        // no gaps). image_url above is always Day 1's, so lists and cards need no change.
        day_images: { type: DataTypes.JSON, allowNull: true },
        color_count: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 4 },
        colors: { type: DataTypes.JSON, allowNull: true },
        notes: { type: DataTypes.STRING(200), allowNull: true },
        // 1 active, 0 inactive, 2 pending approval (approval middleware).
        is_active: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 1 },
        sort_order: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        // Its App Studio design (2026-12-22), made the first time Edit Theme is pressed; one
        // design per theme. Once published, the app draws the events of this theme with it.
        app_studio_theme_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        // 1 = made with the short Create Theme form (2026-12-23): its only look is that design,
        // so it needs no screenshot, and is offered to clients only when the design is published.
        app_studio_only: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
        company_id: { type: DataTypes.INTEGER, allowNull: true },
        created_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
        updated_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    }, {
        tableName: 'home_screen_templates',
        timestamps: true,
        paranoid: true,
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        deletedAt: 'deleted_at',
    });

    return HomeScreenTemplate;
};
