const { AppStudioTheme, EventCategory } = require('../models');
const crud = require('./crud.service');
const ApiError = require('../utils/apiError');
const { cleanSchema } = require('./appStudioSchema');

/**
 * App Studio themes (admin → App Studio, 2026-12-18). The list / create / rename /
 * status / delete come from the common CRUD kit; the design itself has its own calls:
 *
 *   getDesign(id)                  the draft (and published) design for the builder
 *   saveDraft(id, schema, rev)     Save: stored as the draft; refused (409) when the
 *                                  draft changed since the builder loaded it
 *   publish(id)                    Publish: the draft becomes the published design, version +1
 *
 * Only stored for now; the mobile app reads `published_schema` later (Jamal, 2026-12-18).
 */

const INCLUDE = [{ model: EventCategory, as: 'eventCategory', attributes: ['id', 'name', 'icon'], required: false }];
const NOT_FOUND = 'App Studio theme not found';

const toId = (raw) => {
    const n = parseInt(raw, 10);
    return Number.isInteger(n) && n > 0 ? n : null;
};

const parse = (v) => {
    if (v === null || v === undefined) return null;
    if (typeof v === 'object') return v;
    try { return JSON.parse(v); } catch { return null; }
};

/** The row with its design columns, company-checked. */
const loadWithSchema = async (id, companyId) => {
    const n = toId(id);
    if (!n) throw ApiError.notFound(NOT_FOUND);
    const row = await AppStudioTheme.scope('withSchema').findByPk(n, { include: INCLUDE });
    if (!row) throw ApiError.notFound(NOT_FOUND);
    if (companyId !== undefined && companyId !== null && row.company_id && row.company_id !== companyId) {
        throw ApiError.notFound(NOT_FOUND);
    }
    return row;
};

const presentDesign = (row) => {
    const plain = row.toJSON();
    const draft = parse(plain.draft_schema);
    const published = parse(plain.published_schema);
    return {
        id: plain.id,
        name: plain.name,
        event_category_id: plain.event_category_id,
        eventCategory: plain.eventCategory || null,
        is_active: plain.is_active,
        draft,
        draft_revision: Number(plain.draft_revision) || 1,
        published,
        version: Number(plain.version) || 0,
        published_at: plain.published_at,
        has_unpublished_changes: !!draft && JSON.stringify(draft) !== JSON.stringify(published),
        updated_at: plain.updated_at,
    };
};

const metaFor = (row, version) => ({
    id: row.id,
    name: row.name,
    version,
    category: row.eventCategory ? row.eventCategory.name : null,
});

module.exports = crud.build({
    Model: AppStudioTheme,
    modelName: 'AppStudioTheme',
    moduleSlug: 'home_screen_templates',
    writable: ['name', 'event_category_id', 'is_active'],
    searchFields: ['name'],
    sortableFields: ['name', 'version', 'created_at', 'updated_at'],
    defaultSort: { sort_by: 'updated_at', sort_order: 'DESC' },
    include: INCLUDE,
    notFound: NOT_FOUND,
    reload: true,
    name: {
        required: 'Theme name is required',
        duplicate: (n) => `An App Studio theme named "${n}" already exists.`,
    },
    listWhere: (q) => {
        const where = {};
        const cat = toId(q.event_category_id);
        if (cat) where.event_category_id = cat;
        if (q.status === 'active') where.is_active = 1;
        else if (q.status === 'inactive') where.is_active = 0;
        return where;
    },
    prepareList: (query, where) => {
        const { status, event_category_id: _c, ...rest } = query;
        return { query: rest, where };
    },
    beforeSave: async (payload) => {
        if (payload.name !== undefined) payload.name = String(payload.name ?? '').trim().slice(0, 120);
        if (payload.event_category_id !== undefined) {
            payload.event_category_id = toId(payload.event_category_id);
            if (payload.event_category_id) {
                const cat = await EventCategory.findByPk(payload.event_category_id, { attributes: ['id'] });
                if (!cat) throw ApiError.badRequest('Pick an event category that exists.');
            }
        }
        if (payload.is_active !== undefined) payload.is_active = Number(payload.is_active) === 0 ? 0 : 1;
    },
    extend: () => ({
        getDesign: async (id, companyId) => presentDesign(await loadWithSchema(id, companyId)),

        saveDraft: async (id, { schema, revision } = {}, userId = null, companyId = undefined) => {
            const row = await loadWithSchema(id, companyId);
            const current = Number(row.draft_revision) || 1;
            if (revision !== undefined && revision !== null && Number(revision) !== current) {
                throw ApiError.conflict('Someone saved this theme after you opened it. Reload to get the latest design.');
            }
            const clean = cleanSchema(schema, metaFor(row, Number(row.version) || 0));
            // Only the row it was loaded at: a save racing another one changes nothing (409).
            const [n] = await AppStudioTheme.update(
                { draft_schema: clean, draft_revision: current + 1, updated_by: userId },
                { where: { id: row.id, draft_revision: current } },
            );
            if (!n) throw ApiError.conflict('Someone saved this theme after you opened it. Reload to get the latest design.');
            return presentDesign(await loadWithSchema(row.id, companyId));
        },

        publish: async (id, userId = null, companyId = undefined) => {
            const row = await loadWithSchema(id, companyId);
            const draft = parse(row.draft_schema);
            if (!draft) throw ApiError.badRequest('Save the design before publishing it.');
            const version = (Number(row.version) || 0) + 1;
            const clean = cleanSchema(draft, metaFor(row, version));
            await AppStudioTheme.update(
                { published_schema: clean, draft_schema: clean, version, published_at: new Date(), updated_by: userId },
                { where: { id: row.id } },
            );
            return presentDesign(await loadWithSchema(row.id, companyId));
        },
    }),
});
