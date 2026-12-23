#!/usr/bin/env node
/**
 * Emerald Garden becomes the only theme (Jamal, 2026-12-23), LOCAL database only.
 *
 *   node src/database/tools/emerald-only-theme.js --image <preview picture>            dry run
 *   node src/database/tools/emerald-only-theme.js --image <preview picture> --apply
 *
 * 1. Emerald Garden (an App Studio design) gets a home theme: Single Day, for every event
 *    category, shown to clients, the default. --image is only needed the first time.
 * 2. Events of the themes below move to it.
 * 3. Those themes and designs are deleted the normal way (soft delete).
 * 4. Events without any theme or design get it too (Jamal, 2026-12-23); deleted events do not.
 *    An event of several days shows it on every day, as with any Single Day theme.
 *
 * Of the themes and designs only the ones listed here are touched, matched by id AND name; any
 * other is reported and left alone. Running it again changes nothing. Take a dump first. Run by hand:
 * nothing calls it on server start or deploy, and it refuses a database that is not local.
 */
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '..', '.env') });

const EMERALD = { id: 23, name: 'Emerald Garden' };
const OLD_THEMES = [
    { id: 4, theme_code: 'THM-001', name: 'Classic Romance' },
    { id: 5, theme_code: 'THM-002', name: 'Royal Celebration' },
    { id: 6, theme_code: 'THM-003', name: 'Modern Elegance' },
    { id: 7, theme_code: 'THM-004', name: 'Traditional Charm' },
    { id: 8, theme_code: 'THM-005', name: 'Graceful Ivory' },
    { id: 10, theme_code: 'THM-006', name: 'QA Multi Day Royal' },
];
const OLD_DESIGNS = [
    { id: 1, name: 'Royal Wedding Studio' },
    { id: 2, name: 'Corporate Christmas Party' },
    { id: 3, name: 'Pongal Vizha' },
];

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const image = args.includes('--image') ? args[args.indexOf('--image') + 1] : null;
const say = (text) => console.log(`${APPLY ? '' : '[dry run] '}${text}`);

const run = async () => {
    if (!/^(localhost|127\.0\.0\.1|::1)$/.test(process.env.DB_HOST || '') || process.env.NODE_ENV === 'production') {
        throw new Error('Local database only.');
    }
    const { Sequelize, sequelize, AppStudioTheme, HomeScreenTemplate, Event, User } = require('../../models');
    const themes = require('../../services/homeScreenTemplate.service');
    const designs = require('../../services/appStudioTheme.service');
    const { Op } = Sequelize;
    sequelize.options.logging = false;

    const design = await AppStudioTheme.findOne({ where: EMERALD });
    if (!design || !design.version) throw new Error('The Emerald Garden design is missing or not published.');
    const companyId = design.company_id;
    const admin = await User.findOne({ where: { email: 'superadmin@admin.com' }, attributes: ['id'] });
    const userId = admin?.id ?? null;

    const find = async (Model, list) => (await Promise.all(list.map((where) => Model.findOne({ where })))).filter(Boolean);
    const [oldThemes, oldDesigns, allThemes, allDesigns] = await Promise.all([
        find(HomeScreenTemplate, OLD_THEMES), find(AppStudioTheme, OLD_DESIGNS),
        HomeScreenTemplate.findAll({ attributes: ['id', 'theme_code', 'name', 'app_studio_theme_id'] }),
        AppStudioTheme.findAll({ attributes: ['id', 'name'] }),
    ]);
    const themeIds = oldThemes.map((t) => t.id);
    const designIds = oldDesigns.map((d) => d.id);
    let emerald = allThemes.find((t) => t.app_studio_theme_id === design.id) ?? null;
    for (const t of allThemes) if (t.id !== emerald?.id && !themeIds.includes(t.id)) say(`LEFT ALONE: theme ${t.theme_code} "${t.name}"`);
    for (const d of allDesigns) if (d.id !== design.id && !designIds.includes(d.id)) say(`LEFT ALONE: design ${d.id} "${d.name}"`);

    // 1. The home theme.
    if (emerald) say(`Emerald Garden already is ${emerald.theme_code}`);
    else {
        if (!image || !fs.existsSync(image)) throw new Error('Give the preview picture: --image <file>');
        say(`create the home theme of design ${design.id} (v${design.version}) as ${await themes.nextThemeCode()}, for all categories, shown, default`);
        if (APPLY) {
            const buffer = fs.readFileSync(image);
            const ext = path.extname(image).slice(1).toLowerCase();
            const file = { buffer, originalname: path.basename(image), mimetype: `image/${ext === 'jpg' ? 'jpeg' : ext}`, size: buffer.length };
            const uploaded = await require('../../services/media.service').upload(file, { folder: 'home-screen-themes' }, companyId);
            if (!uploaded?.url) throw new Error('The preview picture could not be stored.');
            emerald = await HomeScreenTemplate.create({
                theme_code: await themes.nextThemeCode(), name: design.name, event_category_id: null, screen_type: 'single',
                description: 'Emerald green and gold, with a curved photo, a countdown and the event menus.',
                image_url: uploaded.url, image_name: file.originalname, image_size: buffer.length,
                colors: [], is_active: 1, is_default: 0, show_to_organizer: 0, sort_order: 1,
                app_studio_only: 1, app_studio_theme_id: design.id, company_id: companyId, created_by: userId,
            });
        }
    }
    if (APPLY) {
        // Through the service, so its rules (published design, one default) apply here too.
        await themes.update(emerald.id, { show_to_organizer: 1 }, userId, companyId);
        await themes.setDefault(emerald.id, userId, companyId);
        await themes.openDesign(emerald.id, {}, userId, companyId);
    }

    // 2. Their events, deleted ones too (a restored event must not point at a deleted theme).
    const where = { [Op.or]: [{ home_screen_template_id: { [Op.in]: themeIds } }, { app_studio_theme_id: { [Op.in]: designIds } }] };
    const events = await Event.findAll({ where, attributes: ['id', 'name', 'home_screen_template_id'], paranoid: false });
    for (const e of events) say(`move event ${e.id} "${e.name}" (theme ${e.home_screen_template_id}) to Emerald Garden`);
    if (APPLY && events.length) {
        await Event.update(
            { home_screen_template_id: emerald.id, home_day_order: null, app_studio_theme_id: null },
            { where: { id: { [Op.in]: events.map((e) => e.id) } }, paranoid: false, silent: true, hooks: false },
        );
    }

    // 3. The old themes and designs.
    for (const t of oldThemes) {
        say(`delete theme ${t.theme_code} "${t.name}"`);
        if (APPLY) await themes.deleteById(t.id, userId, companyId); // eslint-disable-line no-await-in-loop
    }
    for (const d of oldDesigns) {
        say(`delete design ${d.id} "${d.name}"`);
        if (APPLY) await designs.deleteById(d.id, userId, companyId); // eslint-disable-line no-await-in-loop
    }

    // 4. Live events that never had a theme.
    const bare = { home_screen_template_id: null, app_studio_theme_id: null, ...(companyId ? { company_id: companyId } : {}) };
    const without = await Event.findAll({ where: bare, attributes: ['id', 'name', 'start_date', 'end_date'], order: [['id', 'ASC']] });
    for (const e of without) say(`give event ${e.id} "${e.name}" (${e.start_date} to ${e.end_date}) Emerald Garden`);
    say(`${without.length} events without a theme`);
    if (APPLY && without.length) {
        const [n] = await Event.update(
            { home_screen_template_id: emerald.id, home_day_order: null },
            { where: { ...bare, id: { [Op.in]: without.map((e) => e.id) } }, silent: true, hooks: false },
        );
        say(`${n} events updated`);
    }
    say('done');
};

run().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
