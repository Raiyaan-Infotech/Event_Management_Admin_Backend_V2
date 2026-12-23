const crypto = require('crypto');
const {
    sequelize, User, AppStudioLibrary, AppStudioFont, AppStudioIconSet, AppStudioPalette, AppStudioTheme,
} = require('../models');
const mediaService = require('./media.service');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');
const { readLibraryZip } = require('./appStudioLibraryZip');
const { sameColors } = require('./appStudioAssets.service');
const { parse, listComponents, loadUsage } = require('./appStudioContext');

/**
 * The project's UI library (admin → App Studio → Project library, 2026-12-23): one ZIP for the
 * whole project, not per theme. Its fonts, icons and colour sets become normal rows of the
 * asset library; new themes start with them.
 *
 *   get(companyId)       what is in use now
 *   check(file)          what the ZIP would change, in words; saves nothing
 *   importZip(file, …)   saves all of it, or nothing. The file is sent again with the `token` of
 *                        the check; anything changed in between is a 409.
 *
 * A newer ZIP updates the SAME rows (found by font family / colour set name), so the ids in
 * saved themes stay valid. Files get a new address and version, the old ones stay in storage:
 * a published theme keeps drawing what it was published with. Nothing is deleted:
 *   - a font or colour set the new ZIP no longer has stays; hidden from the builder if unused;
 *   - icons a theme uses that the new icon font lacks: the old icon library stays as it is for
 *     those themes and the new font becomes a library of its own.
 */

const byKey = (a, b) => (a < b ? -1 : 1);
const same = (a, b) => JSON.stringify(Object.entries(a).sort((x, y) => byKey(x[0], y[0]))) === JSON.stringify(Object.entries(b).sort((x, y) => byKey(x[0], y[0])));
const compareVersions = (a, b) => {
    const [x, y] = [a, b].map((v) => v.split('.').map(Number));
    const i = x.findIndex((n, k) => n !== y[k]);
    return i < 0 ? 0 : x[i] - y[i];
};
const quoted = (names) => names.slice(0, 3).map((n) => `"${n}"`).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');

/** The first free name: "Figtree", "EventInvit Figtree", "EventInvit Figtree 2"… */
const freeName = (wanted, prefix, taken) => {
    if (!taken.has(wanted.toLowerCase())) return wanted;
    const base = `${prefix} ${wanted}`.slice(0, 56);
    let name = base;
    for (let i = 2; taken.has(name.toLowerCase()); i += 1) name = `${base} ${i}`;
    return name;
};

/** The ZIP's component list against ours. Ours is never changed: the app draws ours. */
const compareComponents = (theirs, ours) => {
    const known = new Map(ours.map((c) => [c.type_key, c]));
    const out = { match: [], different: [], unknown: [], missing: [] };
    for (const c of theirs) {
        const mine = known.get(c.type);
        if (!mine || mine.status !== 'ready') { out.unknown.push(c.type); continue; }
        const props = new Map(mine.properties.map((p) => [p.key, p]));
        const sent = new Set(c.properties.map((p) => p.key));
        const extra = c.properties.filter((p) => !props.has(p.key)).map((p) => p.key);
        const absent = mine.properties.filter((p) => !p.hidden && !sent.has(p.key)).map((p) => p.key);
        const other = c.properties.filter((p) => props.has(p.key) && (props.get(p.key).kind !== p.kind
            || (p.options || []).some((o) => !(props.get(p.key).options || []).map(String).includes(o)))).map((p) => p.key);
        const notes = [
            extra.length && `the portal does not know: ${extra.slice(0, 5).join(', ')}`,
            absent.length && `not in the ZIP: ${absent.slice(0, 5).join(', ')}`,
            other.length && `works differently: ${other.slice(0, 5).join(', ')}`,
        ].filter(Boolean);
        if (notes.length) out.different.push({ type: c.type, notes: notes.join('; ') });
        else out.match.push(c.type);
    }
    const sent = new Set(theirs.map((c) => c.type));
    out.missing = ours.filter((c) => c.is_builtin && !sent.has(c.type_key)).map((c) => c.type_key);
    return out;
};

/** Theme name → the icons its draft and its published design take from this icon library. */
const iconsInUse = async (iconSetId, companyId, components, options = {}) => {
    const kinds = new Map(components.map((c) => [c.type_key, c.properties.filter((p) => ['icon', 'items', 'menuIcons'].includes(p.kind))]));
    const names = (design) => {
        const out = new Set();
        for (const w of (design.screens || []).flatMap((s) => s.widgets || [])) {
            for (const p of kinds.get(w.type) || []) {
                const v = w.properties?.[p.key];
                if (!v) continue;
                if (p.kind === 'icon') out.add(v);
                else if (p.kind === 'items') v.forEach((x) => { out.add(x.icon); if (x.activeIcon) out.add(x.activeIcon); });
                else Object.values(v).forEach((m) => out.add(m.icon));
            }
        }
        return out;
    };
    const themes = await AppStudioTheme.scope('withSchema').findAll({ where: { company_id: [companyId, null] }, attributes: ['id', 'name', 'draft_schema', 'published_schema'], ...options });
    return themes.map((t) => {
        const draft = parse(t.draft_schema);
        const live = parse(t.published_schema);
        return {
            name: t.name,
            icons: new Set([
                ...(draft?.theme?.iconSetId === iconSetId ? names(draft) : []),
                ...(live?.theme?.icons?.id === iconSetId ? Object.keys(live.theme.icons.glyphs || {}) : []),
            ]),
        };
    });
};

/** The dropped icons that themes still use: [{ theme, icons }]. */
const lostIcons = async (gone, iconSetId, companyId, components, options) => (gone.length
    ? (await iconsInUse(iconSetId, companyId, components, options)).map((t) => ({ theme: t.name, icons: gone.filter((n) => t.icons.has(n)) })).filter((t) => t.icons.length)
    : []);

/** What importing this ZIP would do now. `write` = what importZip needs and the answer leaves out. */
const makePlan = async (file, companyId) => {
    const zip = readLibraryZip(file);
    const where = { company_id: companyId };
    const [row, components, usedBy, fontRows, iconRows, paletteRows] = await Promise.all([
        AppStudioLibrary.findOne({ where }),
        listComponents(companyId),
        loadUsage(companyId),
        AppStudioFont.findAll({ where }),
        AppStudioIconSet.scope('full').findAll({ where }),
        AppStudioPalette.findAll({ where }),
    ]);
    const { library, problems, notes } = zip;
    const items = row ? parse(row.items) : { fonts: {}, palettes: {}, icons: null };
    const prefix = (library.project || 'Project').replace(/[^A-Za-z0-9 ]+/g, ' ').trim() || 'Project';
    const confirm = [];
    const removed = [];
    const find = (rows, id) => rows.find((r) => r.id === id) || null;
    const takenBy = (rows) => new Set(rows.map((r) => r.name.toLowerCase()));

    if (row && library.name && library.name !== row.name) {
        problems.push(`This is the library "${library.name}", but this project uses "${row.name}". A project has one library: upload a newer version of the same one.`);
    }
    const order = row && library.version ? compareVersions(library.version, row.version) : null;
    const change = !row ? 'first' : order === null ? null : order > 0 ? 'newer' : order < 0 ? 'older' : 'same';

    // Fonts, by family.
    const fontNames = takenBy(fontRows);
    const fonts = [];
    for (const slot of ['heading', 'body']) {
        const f = zip.fonts[slot];
        if (!f) continue;
        const twin = fonts.find((x) => x.family === f.family);
        const old = twin ? null : find(fontRows, items.fonts[f.family]?.id);
        const now = old ? parse(old.files) : {};
        const weights = Object.keys(f.files).sort();
        const status = twin ? twin.status : !old ? 'new' : weights.join() === Object.keys(now).sort().join() && weights.every((w) => now[w].sha1 === f.files[w].sha1) ? 'same' : 'changed';
        const name = twin ? twin.name : old ? old.name : freeName(f.family, prefix, fontNames);
        fontNames.add(name.toLowerCase());
        fonts.push({ slot, family: f.family, name, weights, status, used_by: old ? usedBy('fontId', old.id) : [], id: old?.id || null, version: old?.version, twin: !!twin, files: f.files });
    }
    if (zip.fonts.heading && zip.fonts.body) {
        for (const [family, x] of Object.entries(items.fonts)) {
            const old = x.current && !fonts.some((f) => f.family === family) && find(fontRows, x.id);
            if (old) removed.push({ kind: 'font', name: old.name, used_by: usedBy('fontId', old.id), id: old.id });
        }
    }

    // Colour sets, by name.
    const paletteNames = takenBy(paletteRows);
    const palettes = zip.palettes.map((p) => {
        const old = find(paletteRows, items.palettes[p.key]?.id);
        const status = !old ? 'new' : sameColors(parse(old.light), p.light) && sameColors(parse(old.dark), p.dark) ? 'same' : 'changed';
        const name = old ? old.name : freeName(p.name, prefix, paletteNames);
        paletteNames.add(name.toLowerCase());
        return { ...p, name, status, is_default: p.key === zip.defaultPalette, used_by: old ? usedBy('paletteId', old.id) : [], id: old?.id || null, version: old?.version };
    });
    if (palettes.length) {
        for (const [key, x] of Object.entries(items.palettes)) {
            const old = x.current && !palettes.some((p) => p.key === key) && find(paletteRows, x.id);
            if (old) removed.push({ kind: 'colour set', name: old.name, used_by: usedBy('paletteId', old.id), id: old.id });
        }
    }

    const start = palettes.find((p) => p.is_default);
    if (row && start && start.id !== row.palette_id) notes.push(`New themes will start with the colours "${start.name}". Themes you already have keep theirs.`);

    // Icons: one library.
    let icons = null;
    if (zip.icons) {
        const old = find(iconRows, items.icons?.id);
        const before = old ? parse(old.glyphs) : {};
        const now = zip.icons.glyphs;
        const gone = Object.keys(before).filter((n) => !Object.hasOwn(now, n));
        const unchanged = old && old.version === items.icons.version && items.icons.sha1 === zip.icons.sha1 && same(before, now);
        const lost = await lostIcons(gone, old?.id, companyId, components);
        const taken = takenBy(iconRows);
        icons = {
            name: old ? old.name : freeName(zip.icons.name, prefix, taken),
            count: Object.keys(now).length,
            status: !old ? 'new' : unchanged ? 'same' : 'changed',
            added: old ? Object.keys(now).filter((n) => !Object.hasOwn(before, n)) : [],
            removed: gone,
            lost,
            used_by: old ? usedBy('iconSetId', old.id) : [],
            id: old?.id || null,
            version: old?.version,
            keptAs: lost.length ? freeName(`${old.name.slice(0, 40)} old`, prefix, taken) : null,
        };
    }

    const parts = compareComponents(zip.components, components);
    if (zip.components.length && !parts.match.length && !parts.different.length) problems.push('None of the components in this ZIP is known to the portal. Is it the library of this project?');

    if (change === 'same') {
        const differs = [...fonts, ...palettes, ...(icons ? [icons] : [])].some((x) => x.status !== 'same') || removed.length;
        confirm.push(`Version ${library.version} is already in use. ${differs ? 'This ZIP has the same version number, but what is in it is different.' : 'Nothing in it is different.'} Upload it again?`);
    }
    if (change === 'older') confirm.push(`This ZIP is older (${library.version}) than the one in use (${row.version}). Go back to it?`);
    for (const r of removed.filter((x) => x.used_by.length)) {
        confirm.push(`The new version has no ${r.kind} "${r.name}", but ${quoted(r.used_by)} ${r.used_by.length === 1 ? 'uses' : 'use'} it. It is kept, so nothing breaks, but later versions will not update it.`);
    }
    if (icons?.lost.length) {
        const list = [...new Set(icons.lost.flatMap((t) => t.icons))];
        const who = icons.lost.map((t) => t.theme);
        confirm.push(`The new version has no icon ${list.slice(0, 5).join(', ')}${list.length > 5 ? ` and ${list.length - 5} more` : ''}, but ${quoted(who)} ${who.length === 1 ? 'uses' : 'use'} ${list.length === 1 ? 'it' : 'them'}. The old icons are kept as "${icons.keptAs}" for every theme that uses them now; new themes get the new icons.`);
    }

    const rows = [...fonts, ...palettes, ...(icons ? [icons] : [])].map((x) => [x.id, x.version, x.status, x.name]);
    const token = crypto.createHash('sha1').update(JSON.stringify([zip.sha1, row ? row.revision : 0, confirm, removed.map((r) => r.id), icons?.keptAs || null, problems, rows])).digest('hex');
    return {
        row, zip, items, fonts, palettes, icons, removed, parts, components,
        view: {
            token,
            can_import: !problems.length,
            file_name: String(file.originalname || 'library.zip').slice(-200),
            library,
            current_version: row ? row.version : null,
            change,
            fonts: fonts.map(({ slot, name, weights, status, used_by: u }) => ({ slot, name, weights, status, used_by: u })),
            icons: icons && {
                name: icons.name, count: icons.count, status: icons.status, added: icons.added.length, removed: icons.removed.length,
                removed_names: icons.removed.slice(0, 20), used_by: icons.used_by,
            },
            palettes: palettes.map(({ key, name, status, is_default: d, light, dark, used_by: u }) => ({ key, name, status, is_default: d, light, dark, used_by: u })),
            removed: removed.map(({ kind, name, used_by: u }) => ({ kind, name, used_by: u })),
            components: parts,
            problems,
            confirm,
            notes,
        },
    };
};

const present = async (companyId) => {
    const row = await AppStudioLibrary.findOne({ where: { company_id: companyId } });
    if (!row) return null;
    const items = parse(row.items);
    const ids = (group) => Object.values(group).filter((x) => x.current).map((x) => x.id);
    const [fonts, icons, palettes, person] = await Promise.all([
        AppStudioFont.findAll({ where: { id: ids(items.fonts) }, attributes: ['id', 'name', 'files', 'version'] }),
        AppStudioIconSet.findByPk(row.icon_set_id, { attributes: ['id', 'name', 'icon_count', 'version'] }),
        AppStudioPalette.findAll({ where: { id: ids(items.palettes) }, attributes: ['id', 'name', 'light', 'dark', 'version', 'is_active'], order: [['name', 'ASC']] }),
        row.uploaded_by ? User.findByPk(row.uploaded_by, { attributes: ['full_name'] }) : null,
    ]);
    const font = (id) => {
        const f = fonts.find((x) => x.id === id);
        return f ? { id: f.id, name: f.name, version: f.version, weights: Object.keys(parse(f.files)) } : null;
    };
    return {
        name: row.name,
        project: row.project,
        version: row.version,
        file_name: row.file_name,
        uploaded_at: row.uploaded_at,
        uploaded_by: person ? person.full_name : null,
        heading_font: font(row.heading_font_id),
        body_font: font(row.body_font_id),
        icons,
        palettes: palettes.map((p) => ({ id: p.id, name: p.name, light: parse(p.light), dark: parse(p.dark), is_active: p.is_active, is_default: p.id === row.palette_id })),
        components: parse(row.components),
    };
};

const importZip = async (file, { token, accept, licence }, userId, companyId) => {
    const plan = await makePlan(file, companyId);
    const { row, zip, items, fonts, palettes, icons, removed, view } = plan;
    if (view.problems.length) throw ApiError.badRequest(`This ZIP cannot be used: ${view.problems[0]}`);
    if (token !== view.token) throw ApiError.conflict('Something changed after you checked this ZIP (another upload, or a theme). Check it again.');
    if (view.confirm.length && !accept) throw ApiError.badRequest(`Please confirm first: ${view.confirm[0]}`);
    if (!licence) throw ApiError.badRequest('Please confirm that you may use these fonts and icons inside a mobile app.');

    // Files first, outside the transaction: storage can be slow. They are removed again if anything fails.
    const stored = [];
    let written = false; // everything is in the transaction; only its commit can still fail
    const store = async (f, folder) => {
        const { url } = await mediaService.upload(f, { folder }, companyId);
        stored.push(url);
        return url;
    };
    try {
        const jobs = [];
        for (const f of fonts.filter((x) => !x.twin && x.status !== 'same')) {
            for (const w of f.weights) jobs.push(async () => { f.files[w].url = await store(f.files[w], 'app-studio-fonts'); });
        }
        if (icons.status !== 'same') jobs.push(async () => { icons.url = await store(zip.icons.file, 'app-studio-icons'); });
        // Every one is waited for, so a late one is not left behind by the clean-up.
        const failed = (await Promise.allSettled(jobs.map((job) => job()))).find((r) => r.status === 'rejected');
        if (failed) throw failed.reason;

        await sequelize.transaction(async (transaction) => {
            // One upload at a time; the unique key does the same for the very first one.
            const locked = await AppStudioLibrary.findOne({ where: { company_id: companyId }, transaction, lock: transaction.LOCK.UPDATE });
            if ((locked?.revision || 0) !== (row?.revision || 0)) throw ApiError.conflict('Someone uploaded another library just now. Check your ZIP again.');
            /** The row, if it is still the one the check showed. */
            const load = async (Model, { id, version }) => {
                const r = await Model.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
                if (!r || r.version !== version) throw ApiError.conflict('The library was changed just now. Check your ZIP again.');
                return r;
            };
            const mine = { company_id: companyId, created_by: userId, updated_by: userId };
            /** On again when an earlier version had dropped it. */
            const back = (entry) => (entry && !entry.current ? { is_active: 1 } : {});
            const next = {
                fonts: Object.fromEntries(Object.entries(items.fonts).map(([k, x]) => [k, { ...x, current: false }])),
                palettes: Object.fromEntries(Object.entries(items.palettes).map(([k, x]) => [k, { ...x, current: false }])),
                icons: items.icons,
            };

            const fontIds = {};
            for (const f of fonts) {
                if (f.twin) { fontIds[f.slot] = next.fonts[f.family].id; continue; }
                const files = (version) => Object.fromEntries(f.weights.map((w) => [w, { url: f.files[w].url, name: f.files[w].originalname.slice(0, 200), size: f.files[w].size, version, sha1: f.files[w].sha1 }]));
                const agreed = { license_confirmed_at: new Date(), license_confirmed_by: userId };
                let id = f.id;
                if (!id) id = (await AppStudioFont.create({ name: f.name, files: files(1), version: 1, ...agreed, ...mine }, { transaction })).id;
                else {
                    const old = await load(AppStudioFont, f);
                    const patch = { ...back(items.fonts[f.family]), ...(f.status === 'changed' ? { files: files(old.version + 1), version: old.version + 1, ...agreed } : {}) };
                    if (Object.keys(patch).length) await old.update({ ...patch, updated_by: userId }, { transaction });
                }
                next.fonts[f.family] = { id, current: true };
                fontIds[f.slot] = id;
            }

            for (const p of palettes) {
                let { id } = p;
                if (!id) id = (await AppStudioPalette.create({ name: p.name, light: p.light, dark: p.dark, version: 1, ...mine }, { transaction })).id;
                else {
                    const old = await load(AppStudioPalette, p);
                    const patch = { ...back(items.palettes[p.key]), ...(p.status === 'changed' ? { light: p.light, dark: p.dark, version: old.version + 1 } : {}) };
                    if (Object.keys(patch).length) await old.update({ ...patch, updated_by: userId }, { transaction });
                }
                next.palettes[p.key] = { id, current: true };
            }

            const oldIcons = icons.id ? await load(AppStudioIconSet, icons) : null;
            if (icons.status !== 'same') {
                // A theme may have taken a dropped icon since the check.
                const lost = await lostIcons(icons.removed, icons.id, companyId, plan.components, { transaction, lock: transaction.LOCK.SHARE });
                if (JSON.stringify(lost) !== JSON.stringify(icons.lost)) throw ApiError.conflict('A theme started to use an icon that this ZIP drops. Check your ZIP again.');
                const values = { font_url: icons.url, font_name: zip.icons.file.originalname.slice(0, 200), config_format: zip.icons.format, glyphs: zip.icons.glyphs, icon_count: icons.count };
                const old = oldIcons;
                let version = 1;
                let id = old?.id;
                if (old && !icons.keptAs) {
                    version = old.version + 1;
                    await old.update({ ...values, version, updated_by: userId }, { transaction });
                } else {
                    // Only its name changes: the themes that use it keep their icons.
                    if (old) await old.update({ name: icons.keptAs, updated_by: userId }, { transaction });
                    ({ id } = await AppStudioIconSet.create({ ...values, name: icons.name, version, ...mine }, { transaction }));
                }
                next.icons = { id, sha1: zip.icons.sha1, version };
            }

            for (const r of removed.filter((x) => !x.used_by.length)) {
                await (r.kind === 'font' ? AppStudioFont : AppStudioPalette).update({ is_active: 0, updated_by: userId }, { where: { id: r.id }, transaction });
            }

            const values = {
                name: zip.library.name,
                project: zip.library.project,
                version: zip.library.version,
                file_name: view.file_name,
                file_sha1: zip.sha1,
                heading_font_id: fontIds.heading,
                body_font_id: fontIds.body,
                icon_set_id: next.icons.id,
                palette_id: next.palettes[zip.defaultPalette].id,
                items: next,
                components: plan.parts,
                uploaded_at: new Date(),
                uploaded_by: userId,
            };
            if (locked) await locked.update({ ...values, revision: locked.revision + 1 }, { transaction });
            else await AppStudioLibrary.create({ ...values, company_id: companyId }, { transaction });
            written = true;
        });
    } catch (e) {
        // The connection can break while MySQL commits: then the save may have worked, and the
        // saved rows need these files. Look first; when even that fails, the files stay.
        let saved = false;
        if (written) {
            try {
                const now = await AppStudioLibrary.findOne({ where: { company_id: companyId } });
                saved = !!now && now.revision === (row?.revision || 0) + 1 && now.file_sha1 === zip.sha1;
            } catch (readError) {
                logger.logError(readError);
                throw e;
            }
        }
        if (saved) {
            logger.logError(e);
            return present(companyId);
        }
        await Promise.allSettled(stored.map((url) => mediaService.deleteByUrl(url, companyId)));
        if (e.name === 'SequelizeUniqueConstraintError' || e.original?.code === 'ER_LOCK_DEADLOCK') throw ApiError.conflict('Someone uploaded a library at the same moment. Check your ZIP again.');
        throw e;
    }
    await logger.logActivity(userId, row ? 'update' : 'create', 'AppStudioLibrary', `Uploaded project library ${zip.library.name} ${zip.library.version}`, {
        companyId, oldValues: row ? { version: row.version } : null, newValues: { version: zip.library.version },
    });
    return present(companyId);
};

module.exports = {
    get: present,
    check: async (file, companyId) => (await makePlan(file, companyId)).view,
    importZip,
};
