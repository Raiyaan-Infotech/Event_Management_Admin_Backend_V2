/**
 * Project library ZIP (2026-12-23): check, import, newer versions, bad ZIPs, permissions.
 * Local database, no server needed. Works in a company number nobody uses, and deletes
 * every row and file it makes; the real project library is never touched.
 *
 *   node tests/app-studio-library.test.js "<path of the library ZIP>"
 */
require('dotenv').config();
const fs = require('fs');
const http = require('http');
const path = require('path');
const app = require('../src/app');
const m = require('../src/models');
const media = require('../src/services/media.service');
const lib = require('../src/services/appStudioLibrary.service');
const assets = require('../src/services/appStudioAssets.service');
const themes = require('../src/services/appStudioTheme.service');
const { openZip } = require('../src/utils/zipFile');
const { glyphLookup } = require('../src/utils/fontFile');
const { makeZip } = require('./helpers/makeZip');
const { generateAccessToken } = require('../src/utils/jwt');
const { ensureAppStudio } = require('../src/database/ensureAppStudio');

const CO = 990001;
const ZIP = process.argv[2] || path.join(require('os').homedir(), 'Downloads/EventInvit_UI_Library_v2.0.0.zip');
let passed = 0;
const say = console.log;
const ok = (label, cond, extra) => {
    if (cond) passed += 1;
    say(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)?.slice(0, 600)}`);
    if (!cond) process.exitCode = 1;
};
const refused = async (label, promise, words, status = 400) => {
    try { await promise; ok(label, false, 'was accepted'); } catch (e) { ok(`${label} → "${e.message.slice(0, 90)}"`, e.statusCode === status && words.test(e.message), { status: e.statusCode, m: e.message }); }
};
const asFile = (buffer, originalname = 'lib.zip') => ({ buffer, size: buffer.length, originalname, mimetype: 'application/zip' });

(async () => {
    if (!/localhost|127\.0\.0\.1/.test(process.env.DB_HOST)) throw new Error('Local database only.');
    m.sequelize.options.logging = false;
    await ensureAppStudio();
    ok('second start changes nothing', (await ensureAppStudio()) === false);
    const base = fs.readFileSync(ZIP);
    const src = openZip(base);
    const root = 'eventinvit_ui/';
    /** The real ZIP with files changed (content), removed (null) or added. */
    const variant = (change = {}, version) => {
        const all = new Map(src.names.filter((n) => !n.endsWith('.dart')).map((n) => [n.slice(root.length), src.read(n)]));
        const info = JSON.parse(all.get('library.json'));
        delete info.files;
        if (version) info.version = version;
        all.set('library.json', JSON.stringify(info));
        for (const [n, v] of Object.entries(change)) if (v === null) all.delete(n); else all.set(n, typeof v === 'function' ? v(all.get(n)) : v);
        return makeZip([...all].map(([n, v]) => [root + n, v]));
    };
    const edit = (fn) => (b) => { const j = JSON.parse(b); return JSON.stringify(fn(j) ?? j); };
    const count = async () => Promise.all([m.AppStudioFont, m.AppStudioIconSet, m.AppStudioPalette, m.AppStudioLibrary].map((M) => M.count({ where: { company_id: CO } })));
    const filesOnDisk = () => ['app-studio-fonts', 'app-studio-icons'].map((d) => { const p = path.join(__dirname, '../uploads', d); return fs.existsSync(p) ? fs.readdirSync(p) : []; }).flat();
    const outside = async () => JSON.stringify(await Promise.all(['fonts', 'icon_sets', 'palettes', 'themes', 'libraries'].map(async (t) => (await m.sequelize.query(`SELECT * FROM app_studio_${t} WHERE company_id <> ${CO} OR company_id IS NULL ORDER BY id`))[0])));
    const before = await outside(), filesBefore = new Set(filesOnDisk());
    const put = async (buf, extra = {}) => { const c = await lib.check(asFile(buf), CO); return lib.importZip(asFile(buf), { token: c.token, accept: true, licence: true, ...extra }, 1, CO); };
    const made = [];
    const users = [], roles = [];
    let server;
    try {
        say('\n— first upload');
        ok('no library at first', await lib.get(CO) === null);
        await m.AppStudioFont.create({ company_id: CO, name: 'Figtree', files: { 400: { url: 'x' } }, license_confirmed_at: new Date() });
        const c1 = await lib.check(asFile(base), CO);
        ok('check: version, first, no problems', c1.library.version === '2.0.0' && c1.change === 'first' && c1.can_import && !c1.confirm.length, c1);
        ok('check: Poppins + Figtree, three weights', c1.fonts.map((f) => `${f.slot}:${f.name}:${f.weights.length}`).join() === 'heading:Poppins:3,body:EventInvit Figtree:3', c1.fonts);
        ok('check: 138 icons, 6 colour sets, elegant default', c1.icons.count === 138 && c1.palettes.length === 6 && c1.palettes.find((p) => p.is_default).key === 'elegant', c1.palettes.map((p) => p.key));
        ok('check: all 31 components match', c1.components.match.length === 31 && !c1.components.unknown.length && !c1.components.different.length && !c1.components.missing.length, c1.components);
        ok('check says the Tamil font is not saved', c1.notes.some((n) => /tamil/.test(n)), c1.notes);
        ok('check saved nothing', (await count()).join() === '1,0,0,0' && filesOnDisk().every((f) => filesBefore.has(f)));
        await refused('import without the licence tick', lib.importZip(asFile(base), { token: c1.token, licence: false }, 1, CO), /confirm that you may use/);
        await refused('import with a wrong token', lib.importZip(asFile(base), { token: 'x', licence: true }, 1, CO), /changed after you checked/, 409);

        say('\n— a failure midway saves nothing');
        const realCreate = m.AppStudioLibrary.create;
        m.AppStudioLibrary.create = async () => { throw new Error('database gone'); };
        await put(base).then(() => ok('failing save', false), (e) => ok('the error comes through', e.message === 'database gone'));
        m.AppStudioLibrary.create = realCreate;
        ok('no rows, no files left', (await count()).join() === '1,0,0,0' && filesOnDisk().every((f) => filesBefore.has(f)), await count());
        const realUpload = media.upload; let n = 0;
        media.upload = async (...a) => { n += 1; if (n === 4) throw new Error('storage gone'); return realUpload(...a); };
        await put(base).then(() => ok('failing upload', false), (e) => ok('the storage error comes through', e.message === 'storage gone'));
        media.upload = realUpload;
        ok('no rows, no files left after a storage error', (await count()).join() === '1,0,0,0' && filesOnDisk().every((f) => filesBefore.has(f)));

        const [a, b] = await Promise.allSettled([lib.importZip(asFile(base), { token: c1.token, licence: true }, 1, CO), lib.importZip(asFile(base), { token: c1.token, licence: true }, 1, CO)]);
        ok('two first uploads at once: one saves, one is told', [a, b].filter((r) => r.status === 'fulfilled').length === 1 && [a, b].find((r) => r.status === 'rejected').reason.statusCode === 409, [a.reason?.message, b.reason?.message]);
        ok('one of everything', (await count()).join() === '3,1,6,1', await count());
        const l1 = await lib.get(CO);
        ok('get: names, date, person', l1.version === '2.0.0' && l1.heading_font.name === 'Poppins' && l1.body_font.name === 'EventInvit Figtree' && l1.icons.icon_count === 138 && l1.palettes.length === 6 && !!l1.uploaded_at, l1);
        ok('font bytes can be read back', (await assets.fonts.readFile(l1.heading_font.id, '700')).equals(src.read(`${root}fonts/heading/Poppins-Bold.ttf`)));
        await refused('a library font cannot be deleted', assets.fonts.deleteById(l1.heading_font.id, 1, CO), /belongs to the project library/);
        const listed = (await assets.fonts.getAll({ page: 1, limit: 50 }, CO)).data;
        ok('lists mark library rows', listed.find((f) => f.name === 'Poppins').in_library && !listed.find((f) => f.name === 'Figtree').in_library);

        say('\n— new themes and Import JSON');
        const cat = await themes.getCatalog(CO);
        const def = l1.palettes.find((p) => p.is_default).id;
        ok('catalogue names the library look', cat.library.headingFontId === l1.heading_font.id && cat.library.bodyFontId === l1.body_font.id && cat.library.iconSetId === l1.icons.id && cat.library.paletteId === def, cat.library);
        const screens = [{ id: 'home', name: 'Home', widgets: [
            { id: 'b', type: 'button', properties: { text: 'Go', icon: 'invitation_filled' } },
            { id: 'v', type: 'venue', properties: { style: 'photo_card', icon: 'location_filled' } },
            { id: 'bar', type: 'bottom', properties: { items: [{ icon: 'home', label: 'Home', action: { type: 'navigate', target: 'home' } }, { icon: 'bell', label: 'News', action: { type: 'open_app_page', target: 'notifications' } }] } },
        ] }];
        for (const [what, d] of [['no theme block', { schemaVersion: 1, screens }], ['an empty theme block', { schemaVersion: 1, theme: {}, screens }], ['theme: null', { theme: null, screens }], ['JSON text', JSON.stringify({ screens })]]) {
            const v = await themes.validate(d, CO);
            ok(`JSON with ${what} gets the library`, v.valid && v.design.theme.iconSetId === l1.icons.id && v.design.theme.paletteId === def && v.design.theme.headingFontFamily === 'Poppins' && v.design.screens[0].background === 'background', v);
        }
        const none = await themes.validate({ theme: { headingFontId: null, bodyFontId: null, iconSetId: null, paletteId: null }, screens: [{ id: 'h', name: 'H', widgets: [{ id: 'b', type: 'button', properties: { icon: 'heart' } }] }] }, CO);
        ok('ids given as null stay "none"', none.valid && !none.design.theme.iconSetId && !none.design.theme.paletteId, none);
        const fmt = await themes.getFormat({}, CO);
        ok('format shows the library', fmt.theme.use.iconSetId === l1.icons.id && fmt.icons.names.length === 138 && fmt.theme.fonts.heading.name === 'Poppins' && fmt.theme.palette.name === 'Elegant', fmt.theme);
        const other = l1.palettes.find((p) => p.name === 'Royal').id;
        ok('format with another colour set', (await themes.getFormat({ palette_id: other }, CO)).theme.palette.name === 'Royal');

        const theme = await themes.create({ name: 'QA lib theme' }, 1, CO); made.push(theme.id);
        const design = (await themes.validate({ screens }, CO)).design;
        await themes.saveDraft(theme.id, { schema: design }, 1, CO);
        const live = (await themes.publish(theme.id, 1, CO)).published;
        ok('publish has real files and codes', live.theme.fonts.heading.files['700'].url && live.theme.icons.glyphs.home && live.theme.palette.light.primary === '#65458B', live.theme);

        say('\n— same version again');
        const s1 = await lib.check(asFile(base), CO);
        ok('says it is already in use, nothing different', s1.change === 'same' && /already in use.*Nothing/.test(s1.confirm[0]) && s1.confirm.length === 1, s1.confirm);
        await refused('not without an explicit yes', lib.importZip(asFile(base), { token: s1.token, licence: true }, 1, CO), /Please confirm first/);
        await put(base);
        const l2 = await lib.get(CO);
        ok('same rows, same versions', l2.icons.id === l1.icons.id && l2.icons.version === 1 && l2.heading_font.version === 1 && (await count()).join() === '3,1,6,1', l2);

        say('\n— a newer version');
        const fontBold = src.read(`${root}fonts/body/Figtree-Bold.ttf`);
        const v21 = variant({
            'tokens/palettes/royal.json': edit((j) => { j.light.primary = '#112233'; }),
            'tokens/palettes/modern.json': null,
            'tokens/palettes/ocean.json': JSON.stringify({ ...JSON.parse(src.read(`${root}tokens/palettes/classic.json`)), name: 'ocean' }),
            'icons/config.json': edit((j) => { j.glyphs = j.glyphs.filter((g) => g.css !== 'music'); }),
            'fonts/heading/Poppins-Bold.ttf': fontBold,
            'schema/components.json': edit((j) => { j.push({ type: 'poll', label: 'Poll', properties: [] }); j.splice(j.findIndex((x) => x.type === 'video'), 1); j[0].properties.push({ key: 'glow', kind: 'toggle' }); }),
        }, '2.1.0');
        const c2 = await lib.check(asFile(v21), CO);
        ok('newer, nothing to confirm', c2.change === 'newer' && c2.can_import && !c2.confirm.length, c2);
        ok('what changed is listed', c2.fonts[0].status === 'changed' && c2.fonts[1].status === 'same' && c2.icons.status === 'changed' && c2.icons.removed === 1 && c2.palettes.find((p) => p.key === 'royal').status === 'changed' && c2.palettes.find((p) => p.key === 'ocean').status === 'new' && c2.removed.length === 1 && c2.removed[0].name === 'Modern', c2);
        ok('unknown / missing / different components', c2.components.unknown.join() === 'poll' && c2.components.missing.join() === 'video' && c2.components.different[0]?.type === 'text', c2.components);
        await put(v21);
        const l3 = await lib.get(CO);
        ok('same ids, new versions', l3.version === '2.1.0' && l3.icons.id === l1.icons.id && l3.icons.version === 2 && l3.heading_font.id === l1.heading_font.id && l3.heading_font.version === 2 && l3.body_font.version === 1, l3);
        ok('unused dropped set is hidden, not deleted', (await m.AppStudioPalette.findOne({ where: { company_id: CO, name: 'Modern' } })).is_active === 0);
        ok('poll is not offered', !(await themes.getCatalog(CO)).components.some((x) => x.type_key === 'poll'));
        const after = await themes.getDesign(theme.id, CO);
        ok('the published theme is unchanged, its files are still there', JSON.stringify(after.published) === JSON.stringify(live) && after.library_changed === true
            && [live.theme.icons.url, ...Object.values(live.theme.fonts.heading.files).map((f) => f.url)].every((u) => fs.existsSync(path.join(__dirname, '../uploads', u.split('/uploads/')[1]))));

        say('\n— a version that drops what a theme uses');
        const v22 = variant({
            'tokens/palettes/elegant.json': null, 'tokens/palette.json': src.read(`${root}tokens/palettes/royal.json`), 'library.json': (x) => { const j = JSON.parse(x); j.defaultPreset = 'royal'; return JSON.stringify(j); },
            'icons/config.json': edit((j) => { j.glyphs = j.glyphs.filter((g) => !['bell', 'music'].includes(g.css)); }),
            'fonts/heading/Poppins-Regular.ttf': src.read(`${root}fonts/tamil/NotoSansTamil-Regular.ttf`), 'fonts/heading/Poppins-Medium.ttf': null, 'fonts/heading/Poppins-Bold.ttf': null,
        }, '2.2.0');
        const c3 = await lib.check(asFile(v22), CO);
        ok('warns: colours, font and icon in use', c3.confirm.length === 3 && c3.confirm.every((x) => /QA lib theme/.test(x)) && /bell/.test(c3.confirm.join()), c3.confirm);
        await refused('needs the yes', lib.importZip(asFile(v22), { token: c3.token, licence: true }, 1, CO), /Please confirm first/);
        await put(v22);
        const l4 = await lib.get(CO);
        const oldIcons = await m.AppStudioIconSet.scope('full').findByPk(l1.icons.id);
        ok('old icons kept for the theme, new ones are the library', l4.icons.id !== l1.icons.id && /old$/.test(oldIcons.name) && oldIcons.glyphs.bell && l4.icons.name === l1.icons.name, [oldIcons.name, l4.icons]);
        ok('used font and colours kept, on', (await m.AppStudioFont.findByPk(l1.heading_font.id)).is_active === 1 && (await m.AppStudioPalette.findByPk(def)).is_active === 1 && l4.palettes.find((p) => p.is_default).name === 'Royal');
        const d4 = await themes.getDesign(theme.id, CO);
        await themes.saveDraft(theme.id, { schema: d4.draft, revision: d4.draft_revision }, 1, CO);
        ok('the theme still saves and publishes', (await themes.publish(theme.id, 1, CO)).version === 2);

        say('\n— back to 2.0.0');
        const c4 = await lib.check(asFile(base), CO);
        ok('older version is said', c4.change === 'older' && /older/.test(c4.confirm[0]), c4.confirm);
        await put(base);
        const l5 = await lib.get(CO);
        ok('earlier rows are taken again', l5.heading_font.id === l1.heading_font.id && l5.palettes.find((p) => p.is_default).id === def && (await m.AppStudioPalette.findOne({ where: { company_id: CO, name: 'Modern' } })).is_active === 1, l5);

        say('\n— changes between check and save');
        const v3 = variant({ 'tokens/palettes/classic.json': edit((j) => { j.light.primary = '#445566'; }), 'icons/config.json': edit((j) => { j.glyphs = j.glyphs.filter((g) => g.css !== 'wallet'); }) }, '2.4.0');
        const agreed = (c) => ({ token: c.token, accept: true, licence: true });
        const royal = await m.AppStudioPalette.findOne({ where: { company_id: CO, name: 'Royal' } });
        const c6 = await lib.check(asFile(v3), CO);
        await assets.palettes.update(royal.id, { light: { ...JSON.parse(src.read(`${root}tokens/palettes/royal.json`)).light, primary: '#778899' } }, 1, CO);
        await refused('a colour set edited after the check: 409', lib.importZip(asFile(v3), agreed(c6), 1, CO), /Something changed/, 409);
        const upload = media.upload;
        /** Something happens while the files are being stored. */
        const during = (fn) => { let once; media.upload = async (...x) => { once = once || fn(); await once; return upload(...x); }; };
        const c7 = await lib.check(asFile(v3), CO);
        during(() => assets.palettes.update(royal.id, { light: { ...JSON.parse(src.read(`${root}tokens/palettes/royal.json`)).light, primary: '#99AABB' } }, 1, CO));
        await refused('…edited while the files are stored: 409', lib.importZip(asFile(v3), agreed(c7), 1, CO), /changed just now/, 409);
        media.upload = upload;
        const c8 = await lib.check(asFile(v3), CO);
        ok('wallet is dropped and unused', c8.icons.removed === 1 && !c8.confirm.length, c8);
        const late = await themes.create({ name: 'QA late theme' }, 1, CO); made.push(late.id);
        const design2 = (await themes.validate({ screens: [{ id: 'h', name: 'H', widgets: [{ id: 'b', type: 'button', properties: { icon: 'wallet' } }] }] }, CO)).design;
        const disk = filesOnDisk().length;
        during(() => themes.saveDraft(late.id, { schema: design2 }, 1, CO));
        await refused('a theme takes a dropped icon while the files are stored: 409', lib.importZip(asFile(v3), agreed(c8), 1, CO), /started to use an icon/, 409);
        media.upload = upload;
        ok('…and the new files are removed again', filesOnDisk().length === disk);
        await m.AppStudioTheme.destroy({ where: { id: late.id }, force: true });
        const realTx = m.sequelize.transaction;
        m.sequelize.transaction = async function lost(...x) { await realTx.apply(this, x); throw new Error('connection lost during commit'); };
        const after3 = await put(v3).catch((e) => e);
        m.sequelize.transaction = realTx;
        const iconRow = await m.AppStudioIconSet.scope('full').findByPk(after3.icons?.id);
        ok('connection lost after the save worked: counts as saved, files kept', after3.version === '2.4.0' && fs.existsSync(path.join(__dirname, '../uploads', iconRow.font_url.split('/uploads/')[1])), after3.message || after3);
        m.sequelize.transaction = async function failed(...x) { return realTx.call(this, async (t) => { await x[0](t); throw new Error('commit failed'); }); };
        const disk2 = filesOnDisk().length;
        ok('a commit that did fail: the error comes through', 'commit failed' === await put(variant({ 'icons/config.json': edit((j) => { j.glyphs = j.glyphs.slice(1); }) }, '2.5.0')).then(() => 'saved', (e) => e.message));
        m.sequelize.transaction = realTx;
        ok('…its files are removed, the version stays', filesOnDisk().length === disk2 && (await lib.get(CO)).version === '2.4.0');
        await put(base);

        say('\n— a version that adds a colour set and makes it the default');
        const own = JSON.stringify({ ...JSON.parse(src.read(`${root}tokens/palettes/classic.json`)), name: 'eventinvit' });
        const plus = variant({ 'tokens/palettes/eventinvit.json': own, 'tokens/palette.json': own, 'library.json': (x) => { const j = JSON.parse(x); j.defaultPreset = 'eventinvit'; return JSON.stringify(j); } }, '2.3.0');
        const c5 = await lib.check(asFile(plus), CO);
        ok('one new default set, the six others the same, said in words', c5.palettes.length === 7 && c5.palettes.find((p) => p.is_default).key === 'eventinvit' && c5.palettes.filter((p) => p.status === 'same').length === 6 && !c5.removed.length && c5.notes.some((n) => /will start with/.test(n)), c5);
        const themeRow = async () => JSON.stringify((await m.sequelize.query(`SELECT * FROM app_studio_themes WHERE id = ${theme.id}`))[0]);
        const themeWas = await themeRow();
        await put(plus);
        const l6 = await lib.get(CO), start = l6.palettes.find((p) => p.is_default);
        ok('new themes start with it, ids of the six are kept', l6.palettes.length === 7 && start.id !== def && l5.palettes.every((p) => l6.palettes.some((q) => q.id === p.id && q.name === p.name)) && (await themes.getCatalog(CO)).library.paletteId === start.id, l6.palettes);
        ok('the existing theme is untouched', (await themeRow()) === themeWas);
        await put(base);

        say('\n— bad ZIPs');
        const bad = (label, buf, words) => refused(label, lib.check(asFile(buf), CO), words);
        const problem = async (label, buf, words) => {
            const c = await lib.check(asFile(buf), CO);
            ok(`${label} → "${(c.problems[0] || '').slice(0, 90)}"`, !c.can_import && c.problems.some((p) => words.test(p)), c.problems);
            await refused(`  and import refuses it`, lib.importZip(asFile(buf), { token: c.token, accept: true, licence: true }, 1, CO), /cannot be used/);
        };
        await bad('not a ZIP', Buffer.from('hello, this is not a zip file at all'), /damaged/);
        await bad('cut-off ZIP', base.subarray(0, 900000), /damaged/);
        await bad('no library.json', makeZip([['a/readme.md', 'x']]), /no library\.json/);
        await bad('../ path', makeZip([['library.json', '{}'], ['../../evil.js', 'x']]), /unsafe path/);
        await bad('absolute path', makeZip([['library.json', '{}'], ['C:/evil.js', 'x']]), /unsafe path/);
        await bad('backslash path', makeZip([['library.json', '{}'], ['..\\evil.js', 'x']]), /unsafe path/);
        await bad('link', makeZip([['library.json', '{}'], ['link', '/etc/passwd', { mode: 0o120777 }]]), /link/);
        await bad('password', makeZip([['library.json', '{}', { flags: 1 }]]), /password/);
        await bad('two files with one name', makeZip([['library.json', '{}'], ['A.txt', 'x'], ['a.txt', 'y']]), /two files named/);
        await bad('too many files', makeZip(Array.from({ length: 501 }, (_, i) => [`f${i}`, ''])), /at most 500/);
        await bad('one huge file', makeZip([['library.json', '{}'], ['big', Buffer.alloc(11 * 1024 * 1024)]]), /too large unpacked/);
        await bad('huge in all', makeZip([['library.json', '{}'], ...Array.from({ length: 6 }, (_, i) => [`big${i}`, Buffer.alloc(9 * 1024 * 1024)])]), /too large unpacked/);
        await bad('a file larger than it says', makeZip([['library.json', JSON.stringify({ a: 'x'.repeat(5000) }), { bytes: 10 }]]), /damaged/);
        await bad('wrong checksum', makeZip([['library.json', '{}', { crc: 1 }]]), /damaged/);
        await bad('library.json not JSON', makeZip([['library.json', '{oops']]), /not valid JSON/);
        await bad('two libraries', makeZip([['a/library.json', '{}'], ['b/library.json', '{}']]), /more than one library/);
        // Made-up icon fonts: `r` entries for one character table of `g` ranges.
        const madeUp = (r, g, group = (i) => [i * 2, i * 2, 1]) => {
            const head = 60, cm = 4 + r * 8, sub = 16 + g * 12, f = Buffer.alloc(head + cm + sub + 8);
            f.writeUInt32BE(0x10000, 0); f.writeUInt16BE(3, 4);
            [['cmap', cm + sub], ['head', 4], ['glyf', 4]].forEach(([t, l], i) => { f.write(t, 12 + i * 16, 'latin1'); f.writeUInt32BE(head, 20 + i * 16); f.writeUInt32BE(l, 24 + i * 16); });
            f.writeUInt16BE(r, head + 2);
            for (let i = 0; i < r; i += 1) f.writeUInt32BE(cm, head + 8 + i * 8);
            f.writeUInt16BE(12, head + cm); f.writeUInt32BE(g, head + cm + 12);
            for (let i = 0; i < g; i += 1) group(i).forEach((v, k) => f.writeUInt32BE(v, head + cm + 16 + i * 12 + k * 4));
            return f;
        };
        const config = JSON.stringify({ glyphs: Array.from({ length: 3000 }, (_, i) => ({ css: `i${i}`, code: 57344 + i })) });
        for (const [what, f] of [['100,000 ranges', madeUp(3, 100000)], ['the same table 65,535 times', madeUp(65535, 10)], ['50,000 ranges, every icon missing', madeUp(20, 50000, (i) => [i, i, i])], ['ranges out of order', madeUp(1, 1000, (i) => [1000 - i, 1000 - i, 1])], ['ranges cut off', madeUp(1, 10).subarray(0, 150)]]) {
            for (const [where, run] of [['library', async () => { const c = await lib.check(asFile(variant({ 'icons/EventInvitIcons.ttf': f, 'icons/config.json': config })), CO); if (c.can_import) return null; return c.problems.join(); }], ['icon upload', () => assets.iconSets.create({ name: 'QA evil' }, { font: [{ buffer: f, size: f.length, originalname: 'a.ttf' }], config: [{ buffer: Buffer.from(config), size: config.length, originalname: 'c.json' }] }, 1, CO).then(() => null, (e) => (e.statusCode === 400 ? e.message : null))]]) {
                const t = Date.now(), said = await run(), ms = Date.now() - t;
                ok(`icon font with ${what} (${where}): refused in ${ms} ms`, said && /character table|do not belong|not a working/.test(said) && ms < 2000, said);
            }
        }
        const same = glyphLookup(madeUp(20, 5000));
        ok('one table named 20 times still works', same(9998) && !same(9999) && !same(10001));
        for (const set of (await m.sequelize.query('SELECT id, name, font_url, glyphs FROM app_studio_icon_sets WHERE company_id <> :co', { replacements: { co: CO } }))[0]) {
            const f = path.join(__dirname, '../uploads', set.font_url.split('/uploads/')[1] || '-');
            if (fs.existsSync(f)) { const has = glyphLookup(fs.readFileSync(f)); const codes = Object.values(typeof set.glyphs === 'string' ? JSON.parse(set.glyphs) : set.glyphs); ok(`the icon library in use, "${set.name}", still passes (${codes.length} icons)`, codes.every(has)); }
        }
        const odd = { toString: 1, valueOf: 1 };
        await problem('version is an object', variant({ 'library.json': edit((j) => { j.version = odd; j.schemaVersion = odd; j.components = [odd]; }) }), /version/);
        await problem('component type is an object', variant({ 'schema/components.json': JSON.stringify([{ type: odd }]) }), /not a usable component type/);
        await problem('a colour is an object', variant({ 'tokens/palettes/royal.json': edit((j) => { j.light.primary = odd; }) }), /#RRGGBB/);
        await problem('a colour set is null', variant({ 'tokens/palettes/royal.json': 'null' }), /must hold one colour set/);
        await problem('an icon is an object', variant({ 'icons/config.json': JSON.stringify({ glyphs: [{ css: odd, code: odd }, null] }) }), /./);
        const deep = await lib.check(asFile(variant({ 'schema/components.json': `[{"type":"text","properties":[{"key":"a","options":[${'['.repeat(20000)}${']'.repeat(20000)}]}]}]` })), CO).catch((e) => e);
        ok('a 20,000-deep list does not break it', deep.token || deep.statusCode === 400, deep.message);
        await problem('too many colour sets', variant(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`tokens/palettes/p${i}.json`, JSON.stringify({ ...JSON.parse(src.read(`${root}tokens/palettes/classic.json`)), name: `Set ${i}` })]))), /At most 30/);
        await problem('no version', variant({ 'library.json': edit((j) => { j.version = 'two'; }) }), /version/);
        await problem('another project\'s library', variant({ 'library.json': edit((j) => { j.name = 'cafe_ui'; }) }, '9.0.0'), /one library/);
        await problem('damaged font', variant({ 'fonts/body/Figtree-Regular.ttf': Buffer.concat([src.read(`${root}fonts/body/Figtree-Regular.ttf`).subarray(0, 900)]) }), /not a working/);
        await problem('a text file named .ttf', variant({ 'fonts/body/Figtree-Regular.ttf': 'hello' }), /not a working/);
        await problem('no heading font', variant(Object.fromEntries(['Regular', 'Medium', 'Bold'].map((w) => [`fonts/heading/Poppins-${w}.ttf`, null]))), /no heading font/);
        await problem('icon name without a glyph', variant({ 'icons/config.json': edit((j) => { j.glyphs.push({ css: 'ghost', code: 70000 }); }) }), /do not belong together/);
        await problem('missing colour', variant({ 'tokens/palettes/royal.json': edit((j) => { delete j.dark.text; }) }), /royal\.json: Dark text/);
        await problem('bad colour JSON', variant({ 'tokens/palettes/royal.json': '{' }), /royal\.json is not valid JSON/);
        await problem('no component list', variant({ 'schema/components.json': null }), /components\.json is missing/);
        await problem('a listed file is missing', variant({ 'library.json': edit((j) => { j.files = ['gone.txt']; }) }), /not in the ZIP: gone\.txt/);
        const many = await lib.check(asFile(variant({ 'schema/components.json': null, 'icons/config.json': null, 'tokens/palettes/royal.json': '{' })), CO);
        ok('several problems are listed together', many.problems.length === 3, many.problems);
        ok('ZIP without a folder of its own works', (await lib.check(asFile(makeZip(src.names.map((x) => [x.slice(root.length), src.read(x)]))), CO)).can_import);

        say('\n— permissions over HTTP (company 1, check only)');
        const tail = String(Date.now()).slice(-6);
        const person = async (key, slugs) => {
            const role = await m.Role.create({ name: `QA ${key} ${tail}`, slug: `qa_${key}_${tail}`, level: 1, is_active: 1, company_id: 1 }); roles.push(role.id);
            for (const p of await m.Permission.findAll({ where: { slug: slugs.map((s) => `home_screen_templates.${s}`) } })) await m.RolePermission.create({ role_id: role.id, permission_id: p.id, company_id: 1, requires_approval: false });
            const user = await m.User.create({ full_name: `QA ${key}`, email: `qa.${key}.${tail}@eventinvite-test.com`, password: `Qa!${tail}aA9`, role_id: role.id, company_id: 1, is_active: 1, login_access: 1 });
            users.push(user.id); user.role = role;
            return generateAccessToken(user);
        };
        server = http.createServer(app).listen(0);
        const url = `http://127.0.0.1:${server.address().port}/api/v1/app-studio-library`;
        const call = async (token, method, p, buf, name = 'lib.zip') => {
            const body = buf ? new FormData() : undefined;
            if (body) body.append('file', new Blob([buf], { type: 'application/x-zip-compressed' }), name);
            const r = await fetch(url + p, { method, body, headers: { 'x-company-id': '1', ...(token ? { cookie: `access_token=${token}` } : {}) } });
            return { status: r.status, json: await r.json().catch(() => null) };
        };
        const [viewer, editor, full, nobody] = [await person('v', ['view']), await person('e', ['view', 'edit']), await person('f', ['view', 'create', 'edit']), await person('n', [])];
        ok('no login: 401', (await call(null, 'GET', '/')).status === 401 && (await call(null, 'POST', '/check', base)).status === 401);
        ok('no permission: 403', (await call(nobody, 'GET', '/')).status === 403);
        ok('view only: sees it, cannot check or upload', (await call(viewer, 'GET', '/')).status === 200 && (await call(viewer, 'POST', '/check', base)).status === 403 && (await call(viewer, 'POST', '/import', base)).status === 403);
        ok('edit without create: 403', (await call(editor, 'POST', '/import', base)).status === 403);
        const web = await call(full, 'POST', '/check', base);
        ok('create + edit: check works', web.status === 200 && web.json.data.check.can_import, web);
        ok('…and marks nothing saved', (await call(full, 'GET', '/')).status === 200);
        ok('no file: 400', (await call(full, 'POST', '/check')).status === 400);
        ok('.txt: 400', /not a \.zip/.test((await call(full, 'POST', '/check', Buffer.from('x'), 'a.txt')).json.message));
        ok('text named .zip: 400', (await call(full, 'POST', '/check', Buffer.from('hello'))).status === 400);
        const big = await call(full, 'POST', '/check', Buffer.concat([base.subarray(0, 4), Buffer.alloc(5 * 1024 * 1024)]));
        ok('over 4 MB: 400', big.status === 400 && /at most 4 MB/.test(big.json.message), big);
    } catch (e) { ok(`crashed: ${e.stack}`, false); } finally {
        if (server) server.close();
        for (const M of [m.AppStudioTheme, m.AppStudioFont, m.AppStudioIconSet, m.AppStudioPalette, m.AppStudioComponent]) await M.destroy({ where: { company_id: CO }, force: true });
        await m.AppStudioLibrary.destroy({ where: { company_id: CO } });
        await m.RolePermission.destroy({ where: { role_id: roles }, force: true });
        await m.User.destroy({ where: { id: users }, force: true });
        await m.Role.destroy({ where: { id: roles }, force: true });
        await m.sequelize.query('DELETE FROM activity_logs WHERE company_id = :co', { replacements: { co: CO } }).catch(() => {});
        for (const d of ['app-studio-fonts', 'app-studio-icons']) {
            const dir = path.join(__dirname, '../uploads', d);
            if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) if (!filesBefore.has(f)) fs.unlinkSync(path.join(dir, f));
        }
    }
    ok('every other company\'s fonts, icons, colours, themes are byte-for-byte unchanged', before === await outside());
    say(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
    setTimeout(() => process.exit(), 200);
})();
