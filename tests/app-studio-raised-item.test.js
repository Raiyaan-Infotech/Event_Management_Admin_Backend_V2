// The raised button of a bottom bar (Scan QR). No database: node tests/app-studio-raised-item.test.js
const { checkSchema } = require('../src/services/appStudioSchema');
const { BUILTIN_COMPONENTS } = require('../src/services/appStudioCatalog');

const ctx = { components: new Map(BUILTIN_COMPONENTS.map((c) => [c.type_key, c])), palette: null, iconSet: null, fonts: {} };
const page = (target) => ({ type: 'open_app_page', target });
const design = (items) => ({
    schemaVersion: 1,
    screens: [{ id: 'home', name: 'Home', widgets: [{ id: 'bar', type: 'bottom', properties: { items } }] }],
});
const check = (items) => {
    try {
        const r = checkSchema(design(items), { id: 1, name: 'T', category: 'Wedding', version: 0 }, ctx);
        return { errors: r.errors || [], text: JSON.stringify(r) };
    } catch (e) { return { errors: [...(e.errors || []), e.message], text: '' }; }
};
const item = (label, extra) => ({ icon: 'home', label, action: page('home'), ...extra });
let bad = 0;
const ok = (name, pass, more) => { if (!pass) bad += 1; console.log(pass ? 'PASS ' : 'FAIL ', name, pass ? '' : more); };

const one = check([item('A'), item('Scan', { raised: true, action: page('scan_qr') }), item('B')]);
ok('one raised item is accepted and kept', !one.errors.length && one.text.includes('"raised":true'), one);
const two = check([item('A', { raised: true }), item('B', { raised: true })]);
ok('two raised items are refused', two.errors.some((e) => /only one item/.test(e)), two);
const none = check([item('A'), item('B', { raised: false })]);
ok('a bar without one is saved as before', !none.errors.length && !none.text.includes('raised'), none);
process.exit(bad ? 1 : 0);
