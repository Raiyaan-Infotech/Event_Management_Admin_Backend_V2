#!/usr/bin/env node
/**
 * Lists every event with its days, owner and home theme, and moves the events you name to
 * another home theme (2026-12-24). Run by hand; nothing calls it on server start or deploy.
 *
 *   node src/database/tools/set-event-home-themes.js                              the list, changes nothing
 *   ... --set 22=THM-009,23=THM-010                                               shows what would change
 *   ... --set 22=THM-009,23=THM-010 --backup <new file.json> --apply              saves the old values, then changes
 *   ... --undo <file.json> [--apply]                                              puts the old values back
 *
 * Only the theme fields of the named events change: no email, notification or other date is
 * touched. The theme must be published, shown to organizers, of the event's category and fit its
 * number of days. A database that is not on this PC, or NODE_ENV=production, also needs --live.
 */
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '..', '.env') });

const args = process.argv.slice(2);
const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const APPLY = args.includes('--apply');
const FIELDS = ['home_screen_template_id', 'home_day_order', 'app_studio_theme_id'];
const say = (text) => console.log(`${APPLY ? '' : '[dry run] '}${text}`);
const plain = (row) => Object.fromEntries(FIELDS.map((f) => [f, row[f] ?? null]));

const run = async () => {
    const local = /^(localhost|127\.0\.0\.1|::1)$/.test(process.env.DB_HOST || '') && process.env.NODE_ENV !== 'production';
    if (!local && !args.includes('--live')) throw new Error('This is not a local database. Add --live only after the owner approved the exact list.');
    const { sequelize, HomeScreenTemplate, AppStudioTheme, Event, WebsiteClient } = require('../../models');
    const { themeFitError } = require('../../services/homeScreenTemplate.service');
    sequelize.options.logging = false;

    const events = new Map((await Event.findAll({
        attributes: ['id', 'name', 'start_date', 'end_date', 'event_category_id', 'website_client_id', ...FIELDS], order: [['id', 'ASC']],
    })).map((e) => [e.id, e]));
    const themes = await HomeScreenTemplate.findAll({ attributes: ['id', 'theme_code', 'name', 'screen_type', 'event_category_id', 'is_active', 'show_to_organizer', 'day_images', 'app_studio_theme_id'] });
    const days = (e) => Math.round((new Date(e.end_date || e.start_date) - new Date(e.start_date)) / 86400000) + 1;
    const nameOf = (e) => {
        const theme = themes.find((t) => t.id === e.home_screen_template_id);
        if (theme) return `${theme.theme_code} ${theme.name}`;
        return e.app_studio_theme_id ? `App Studio design ${e.app_studio_theme_id}` : 'no theme';
    };

    const write = async (changes) => sequelize.transaction(async (transaction) => {
        // No hooks, and updated_at keeps its value (MySQL would set it by itself): nothing else reacts.
        for (const [id, fields] of changes) await Event.update({ ...fields, updated_at: sequelize.literal('updated_at') }, { where: { id }, silent: true, hooks: false, transaction }); // eslint-disable-line no-await-in-loop
    });

    if (value('--undo')) {
        const old = JSON.parse(fs.readFileSync(value('--undo'), 'utf8'));
        const missing = old.events.filter((e) => !events.has(e.id));
        if (missing.length) throw new Error(`Not found: event ${missing.map((e) => e.id).join(', ')}`);
        // Changed by somebody since: theirs stays.
        const same = (e) => JSON.stringify(plain(events.get(e.id))) === JSON.stringify(e.after);
        for (const e of old.events) say(`event ${e.id} "${e.name}": ${same(e) ? `back to ${e.was}` : 'LEFT ALONE, its theme was changed again'}`);
        if (APPLY) await write(old.events.filter(same).map((e) => [e.id, e.before]));
        return say('done');
    }

    if (!value('--set')) {
        const owners = new Map((await WebsiteClient.findAll({ attributes: ['id', 'name'], where: { id: [...new Set([...events.values()].map((e) => e.website_client_id).filter(Boolean))] } })).map((c) => [c.id, c.name]));
        console.log('event | name | first day | last day | days | category | owner | theme');
        for (const e of events.values()) console.log([e.id, e.name, e.start_date, e.end_date, days(e), e.event_category_id, `${owners.get(e.website_client_id) ?? '-'} (#${e.website_client_id})`, nameOf(e)].join(' | '));
        console.log('\nthemes:');
        for (const t of themes) console.log([t.theme_code, t.name, t.screen_type, `${[...events.values()].filter((e) => e.home_screen_template_id === t.id).length} events`].join(' | '));
        return undefined;
    }

    const changes = [];
    for (const pair of value('--set').split(',')) {
        const [id, code] = pair.split('=').map((s) => s.trim());
        const event = events.get(Number(id));
        const theme = themes.find((t) => t.theme_code === code);
        if (!event || !theme) throw new Error(`"${pair}": ${event ? 'theme' : 'event'} not found.`);
        const design = theme.app_studio_theme_id && await AppStudioTheme.findByPk(theme.app_studio_theme_id, { attributes: ['version'] }); // eslint-disable-line no-await-in-loop
        const problem = (!theme.is_active || !theme.show_to_organizer) ? 'the theme is not shown to organizers'
            : theme.app_studio_theme_id && !design?.version ? 'the design of the theme is not published'
                : theme.event_category_id && theme.event_category_id !== event.event_category_id ? 'the theme is for another event category'
                    : themeFitError(theme, event.start_date, event.end_date);
        if (problem) throw new Error(`Event ${id} "${event.name}" with ${code}: ${problem.replace(/\.$/, '')}. Nothing was changed.`);
        const after = { home_screen_template_id: theme.id, home_day_order: null, app_studio_theme_id: null };
        changes.push({ id: event.id, name: event.name, was: nameOf(event), before: plain(event), after });
        say(`event ${event.id} "${event.name}" (${days(event)} days): ${nameOf(event)} -> ${code} ${theme.name}`);
    }
    if (!APPLY) return undefined;
    const file = value('--backup');
    if (!file) throw new Error('Give a file for the old values: --backup <new file.json>');
    fs.writeFileSync(file, JSON.stringify({ made_at: new Date().toISOString(), events: changes }, null, 2), { flag: 'wx' });
    await write(changes.map((c) => [c.id, c.after]));
    return say(`${changes.length} events changed. Old values: ${file}`);
};

run().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
