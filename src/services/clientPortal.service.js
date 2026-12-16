const {
    sequelize,
    Sequelize,
    WebsiteClient,
    SubscriptionPlan,
    SubscriptionPlanMenu,
    EventMenu,
    EventCategory,
    EventTemplate,
    Event,
    FrameStyle,
    Decoration,
    TemplateCategory,
} = require('../models');
const profileVisibility = require('../utils/profileVisibility');
const { Op } = Sequelize;
const bcrypt = require('bcryptjs');
const ApiError = require('../utils/apiError');
const mediaService = require('./media.service');
const { TtlCache } = require('../utils/ttlCache');

/**
 * Plan gating is read on EVERY event open and every options call, is identical
 * for every guest of the same host, and changes only when an admin saves the
 * plan. One minute of staleness against two saved round trips per request — and
 * a save busts it outright, so the only window is another process's copy.
 */
const PLAN_CACHE_TTL_MS = 60 * 1000;
/** planId:platform -> menu ids the plan grants. */
const planGrantsCache = new TtlCache(PLAN_CACHE_TTL_MS);
/** clientId -> their ACTIVE plan id, or 0 when they have none. */
const ownerPlanCache = new TtlCache(PLAN_CACHE_TTL_MS);

/**
 * What a signed-in website client is allowed to see and do in the portal.
 *
 * ── THE RULE ─────────────────────────────────────────────────────────────────
 * The client's SUBSCRIPTION PLAN is the gatekeeper, not the raw catalogue:
 *
 *   subscription_plans        scoped by event_category_id only — NULL means
 *                             "all"
 *   subscription_plan_menus   the exact menus that plan grants
 *
 * So the Create Event wizard must offer the plan's scope, not every taxonomy
 * row, and the plan's menus, not the whole event_menus catalogue. Otherwise a
 * client on a 2-menu Basic plan is offered all 16.
 *
 * A client with NO plan gets nothing to choose from and an explicit reason,
 * rather than silently falling back to everything.
 * ─────────────────────────────────────────────────────────────────────────────
 */

const PLAN_ATTRS = [
    'id', 'name', 'plan_code', 'billing_cycle', 'short_description',
    'event_category_id',
    'currency_code', 'price', 'trial_days', 'is_active',
    // The limits travel with the plan the wizard already asks for, so a screen
    // that needs to say "you have used 5 of 1" does not depend on the billing
    // endpoint answering as well.
    'max_events', 'max_guests_per_event', 'max_rsvp_per_event', 'max_photos', 'max_videos',
    'storage_limit', 'storage_unit',
];

/**
 * The time-zone labels an event may carry (`events.timezone`). Served in
 * event-options so the mobile app offers exactly what the portal's wizard does
 * instead of keeping its own copy. The portal still has the same list in
 * event-wizard.tsx `TIME_ZONES` — keep the two identical until it reads this.
 */
const EVENT_TIME_ZONES = [
    '(GMT -11:00) Midway Island, Samoa',
    '(GMT -10:00) Hawaii, Honolulu',
    '(GMT -09:00) Alaska, Anchorage',
    '(GMT -08:00) Pacific Time - US & Canada (Los Angeles)',
    '(GMT -07:00) Mountain Time - US & Canada (Denver, Phoenix)',
    '(GMT -06:00) Central Time - US & Canada (Chicago, Mexico City)',
    '(GMT -05:00) Eastern Time - US & Canada (New York, Toronto)',
    '(GMT -04:30) Caracas',
    '(GMT -04:00) Atlantic Time - Canada (Halifax), Santiago',
    '(GMT -03:30) Newfoundland',
    '(GMT -03:00) Brasilia, Buenos Aires, São Paulo',
    '(GMT -02:00) Mid-Atlantic',
    '(GMT -01:00) Azores, Cape Verde',
    '(GMT +00:00) Greenwich Mean Time, London, Dublin, Lisbon, UTC',
    '(GMT +01:00) Central European Time (Paris, Berlin, Rome, Madrid, Lagos)',
    '(GMT +02:00) Eastern European Time (Athens, Cairo, Johannesburg, Jerusalem)',
    '(GMT +03:00) Moscow, Riyadh, Kuwait, Nairobi, Baghdad',
    '(GMT +03:30) Tehran',
    '(GMT +04:00) Dubai, Abu Dhabi, Baku, Muscat',
    '(GMT +04:30) Kabul',
    '(GMT +05:00) Karachi, Islamabad, Tashkent, Yekaterinburg',
    '(GMT +05:30) India Standard Time (Mumbai, Kolkata, New Delhi, Colombo)',
    '(GMT +05:45) Kathmandu',
    '(GMT +06:00) Dhaka, Almaty, Astana',
    '(GMT +06:30) Yangon',
    '(GMT +07:00) Bangkok, Jakarta, Hanoi, Ho Chi Minh',
    '(GMT +08:00) Singapore, Beijing, Shanghai, Hong Kong, Taipei, Perth',
    '(GMT +09:00) Tokyo, Osaka, Seoul',
    '(GMT +09:30) Adelaide, Darwin',
    '(GMT +10:00) Sydney, Melbourne, Brisbane, Vladivostok, Guam',
    '(GMT +11:00) Solomon Islands, New Caledonia',
    '(GMT +12:00) Auckland, Wellington, Fiji',
    '(GMT +13:00) Nuku\'alofa, Tonga',
];

const TAXONOMY_ATTRS = ['id', 'name', 'description', 'icon', 'color', 'sort_order', 'is_active'];

/** Only live, active rows — a client must never be offered a disabled option. */
const activeWhere = (companyId, extra = {}) => ({
    is_active: 1,
    ...(companyId ? { company_id: companyId } : {}),
    ...extra,
});

/**
 * The invitation-template columns the wizard's theme picker needs.
 *
 * Deliberately NOT the whole row: `permissions`, `custom_css` and the audit
 * columns are the admin's business, and shipping them to every client on every
 * wizard load is bytes nobody reads.
 */
const TEMPLATE_ATTRS = [
    'id', 'name', 'code', 'description', 'style', 'layout_style', 'thumbnail',
    'background_type', 'background_color', 'secondary_color', 'background_image',
    'gradient_from', 'gradient_via', 'gradient_to', 'gradient_type', 'gradient_direction',
    'overlay_enabled', 'overlay_color', 'overlay_opacity',
    'image_position', 'image_scale', 'image_shape', 'corner_radius',
    'background_position', 'image_size',
    'orientation', 'dimension',
    'primary_font', 'secondary_font', 'border_style',
    'primary_font_size', 'secondary_font_size', 'frame_color', 'decoration_color',
    // The template's sample Event Logo and where it sits (2026-11-17).
    'logo_image', 'logo_position', 'logo_size',
    // Without these two the portal cannot draw the frame or the decorations at
    // all — it was rendering a bare colour where the admin's own preview showed
    // an arch, a toran and a mosque silhouette, and the two previews of the SAME
    // template disagreed completely.
    'frame_style_id', 'decoration_ids',
    'components', 'component_order',
    'event_category_id',
    'template_category_id',
    'is_featured', 'sort_order',
];

/**
 * Read to decide entitlement, then STRIPPED before the row is returned.
 *
 * They have to be selected or the filter below reads `undefined` on every row
 * and quietly passes everything — a gate that is present in the code and absent
 * at runtime. They must not be RETURNED, because which plans a template is
 * restricted to is the admin's business, not a browsable list for the client.
 */
const TEMPLATE_GATE_ATTRS = ['available_for', 'plan_availability', 'plan_ids'];

/**
 * Which admin-authored templates this client's PLAN entitles them to.
 *
 * Same rule as the taxonomy above: the plan is the gatekeeper. On top of that a
 * template must be BOTH published and active — those are two separate questions
 * (see the event_templates migration), and a draft must never reach a client
 * however active it is.
 *
 * ── TWO GATES THAT CANNOT BE FULLY ENFORCED YET, AND WHY ─────────────────────
 *
 * 1. `available_for` (Individual Clients / Event Management Companies).
 *    `website_clients` has NO account-type column, so there is nothing to
 *    compare against. A template naming EITHER audience is therefore offered.
 *    What IS enforced is the honest half: `available_for: []` means the admin
 *    said nobody, so it is offered to nobody. Per-audience gating needs a
 *    column on website_clients first — adding a guess here would silently hide
 *    templates from half the accounts on a rule nobody set.
 *
 * 2. `plan_availability: 'trial'`.
 *    There is no `trial_ends_at` on website_clients, so "is this client in
 *    their trial right now" is unanswerable. Evaluated at PLAN level instead —
 *    offered when the plan grants a trial at all. Excluding it outright would
 *    make the admin's third radio button do nothing at all, which is worse.
 */
/**
 * Turn `frame_style_id` and `decoration_ids` into the artwork URLs a preview
 * can actually draw, for the WHOLE page in two queries.
 *
 * Neither is a foreign key Sequelize can join on — `decoration_ids` is a JSON
 * array — so this batches by hand. Per row it would be two queries per
 * template: ten templates, twenty round trips, ~374ms each against production.
 *
 * Decoration order comes from the stored array, not the query, because the
 * array IS the display order. Ids that no longer resolve simply do not appear,
 * which is why a deleted decoration degrades to "no artwork" rather than an
 * error. Mirrors `attachDecorations` in eventTemplate.service.js.
 */
const attachArtwork = async (rows, companyId) => {
    const frameIds = [...new Set(rows.map((r) => r.frame_style_id).filter(Boolean))];
    const decoIds = [...new Set(rows.flatMap((r) => r.decoration_ids ?? []))];

    const [frames, decos] = await Promise.all([
        frameIds.length
            ? FrameStyle.findAll({
                where: { id: frameIds, is_active: 1 },
                attributes: ['id', 'name', 'file_url'],
                raw: true,
            })
            : [],
        decoIds.length
            ? Decoration.findAll({
                where: {
                    id: decoIds,
                    is_active: 1,
                    ...(companyId ? { company_id: companyId } : {}),
                },
                attributes: ['id', 'name', 'type', 'file_url'],
                raw: true,
            })
            : [],
    ]);

    const frameById = new Map(frames.map((f) => [f.id, f]));
    const decoById = new Map(decos.map((d) => [d.id, d]));

    for (const row of rows) {
        // Named `frame_url` and `decorationItems` to match what the preview
        // components already expect, so nothing has to re-map them client-side.
        row.frame_url = frameById.get(row.frame_style_id)?.file_url ?? null;
        row.decorationItems = (row.decoration_ids ?? [])
            .map((id) => decoById.get(id))
            .filter(Boolean);
    }

    return rows;
};

const templatesForPlan = async (companyId, plan) => {
    const where = {
        is_active: 1,
        status: 'published',
        ...(companyId ? { company_id: companyId } : {}),
    };

    // A plan is scoped by category only (NULL = all). A NULL category on the
    // TEMPLATE also means "all", which is why this is an OR against NULL rather
    // than a plain equals: a general template must not be filtered out by a
    // plan that names a category.
    if (plan.event_category_id) {
        where[Op.or] = [{ event_category_id: null }, { event_category_id: plan.event_category_id }];
    }

    const rows = await EventTemplate.findAll({
        where,
        attributes: [...TEMPLATE_ATTRS, ...TEMPLATE_GATE_ATTRS],
        // The design family, so a picker can group templates into tabs. An
        // inactive category reads as none rather than hiding the template.
        include: [{
            model: TemplateCategory,
            as: 'templateCategory',
            attributes: ['id', 'name', 'sort_order'],
            where: { is_active: 1 },
            required: false,
        }],
        order: [['is_featured', 'DESC'], ['sort_order', 'ASC'], ['id', 'ASC']],
    });

    const hasTrial = Number(plan.trial_days) > 0;

    const entitled = rows
        .map((r) => r.toJSON())
        .filter((t) => {
            // available_for: [] is the admin saying nobody. See the note above.
            const audiences = Array.isArray(t.available_for) ? t.available_for : null;
            if (audiences && audiences.length === 0) return false;

            if (t.plan_availability === 'selected') {
                const ids = Array.isArray(t.plan_ids) ? t.plan_ids.map(Number) : [];
                return ids.includes(Number(plan.id));
            }
            if (t.plan_availability === 'trial') return hasTrial;
            return true; // 'all'
        })
        .map((t) => {
            for (const key of TEMPLATE_GATE_ATTRS) delete t[key];
            return t;
        });

    // Only for the templates that SURVIVED the gating — resolving artwork for
    // rows the client will never see would be work done to be thrown away.
    return attachArtwork(entitled, companyId);
};

/**
 * The signed-in client, with the plan joined.
 *
 * `defaultScope` on the model already drops the password and OTP columns, so
 * this is safe to return to the browser as-is.
 */
const getMe = async (clientId) => {
    const client = await WebsiteClient.findByPk(clientId);
    if (!client) return null;

    const plain = client.toJSON();
    plain.plan = null;

    /*
      Both of these depend only on the client row that is already loaded, not on
      each other, so they go TOGETHER. They used to be awaited one after the
      other, which made the app's first call after launch three round trips deep
      (~1s in production) when it needed two.
    */
    const [pwRows, plan] = await Promise.all([
        /*
          Whether this account can sign in with a password at all.

          The HASH is never returned — `defaultScope` drops it and this reports
          only whether one is set. The Settings page needs the distinction: an
          account created by Google or Facebook has no password, and asking it
          for a "current password" that never existed is a dead end with no way
          out.

          Queried separately rather than via the default scope, which excludes
          the column entirely, so `client.password` here would be undefined
          either way.
        */
        WebsiteClient.scope('withPassword').findAll({
            where: { id: clientId },
            attributes: ['id', 'password'],
            limit: 1,
        }),
        client.subscription_plan_id
            ? SubscriptionPlan.findByPk(client.subscription_plan_id, { attributes: PLAN_ATTRS })
            : null,
    ]);

    const pw = pwRows[0];
    plain.has_password = pw && pw.password ? 1 : 0;
    // A plan that has since been deactivated is reported rather than hidden:
    // the client needs to know why their options vanished.
    if (plan) plain.plan = plan.toJSON();

    return plain;
};

/**
 * Everything the Create Event wizard needs, derived from the client's plan.
 *
 * Returns the taxonomy narrowed to the plan's scope and only the menus the
 * plan grants. One request rather than four, because every part of it comes
 * from the same plan lookup and the wizard needs all of it at once.
 */
/**
 * Which platform a request comes from, for plan menu gating.
 *
 * The mobile app's ApiClient stamps every request `X-Client: flutter`; the web
 * portal sends nothing. Anything that is not the app is treated as the website,
 * so an unknown caller gets the portal's menus rather than none.
 */
const platformFromHeader = (value) =>
    String(value || '').trim().toLowerCase() === 'flutter' ? 'mobile' : 'website';

/**
 * The menu ids a plan grants.
 *
 * No platform anywhere in this answer (session §520, §544, §546, §552): a plan
 * grants its menus everywhere, and a menu is either Active or it is not. Every
 * granted menu is offered to every event; `is_default` decides only whether the
 * event may switch it off.
 */
const grantedMenuIds = async (planId) => {
    // Cached: the same answer for every guest of every event on this plan, and
    // it only changes when an admin saves the plan or a menu — which busts it
    // explicitly (see `invalidatePlanGrants`, called from subscriptionPlan.service
    // and eventMenu.service).
    return planGrantsCache.wrap(String(planId), async () => {
        const grants = await SubscriptionPlanMenu.findAll({
            where: { plan_id: planId },
            attributes: ['menu_id'],
            include: [{
                model: EventMenu, as: 'menu', attributes: [], required: true,
                where: { is_active: 1 },
            }],
        });
        return grants.map((g) => Number(g.menu_id));
    });
};

/**
 * Drop a plan's cached grants — call after WRITING the plan's menus.
 *
 * Without this, turning a menu on in the admin panel would appear to do nothing
 * for up to [PLAN_CACHE_TTL_MS], which is exactly the kind of "did my save
 * work?" that makes people save twice.
 */
const invalidatePlanGrants = (planId) => {
    if (planId === undefined || planId === null) planGrantsCache.invalidate();
    else planGrantsCache.invalidate(String(planId));
    ownerPlanCache.invalidate();
};

/**
 * The menus an EXISTING event may show right now: what its OWNER's plan grants
 * today on this platform.
 *
 * Owner, not viewer — a guest sees the host's event under the host's plan.
 * A missing or inactive plan grants nothing, the same answer `getEventOptions`
 * gives, so a lapsed plan cannot keep features visible on old events.
 */
const ownerGrantedMenuIds = async (ownerClientId) => {
    /*
      ONE query for the owner's ACTIVE plan id, not two.
      This used to be `WebsiteClient.findByPk` followed by
      `SubscriptionPlan.findByPk` — two round trips, one after the other, on the
      path that every event open goes through. Joined here instead, and the
      result cached for a minute: a client's plan is changed by an admin, not by
      the guest who is waiting for the screen to paint. With the grants cache
      below it, a warm event open spends ZERO queries on plan gating where it
      used to spend three.

      `sequelize.query` rather than an `include` because there is no
      WebsiteClient → SubscriptionPlan association defined, and adding one to
      satisfy this would touch every other read of that model.
    */
    const planId = await ownerPlanCache.wrap(String(ownerClientId), async () => {
        const [row] = await sequelize.query(
            `SELECT p.id AS plan_id
               FROM website_clients c
               JOIN subscription_plans p ON p.id = c.subscription_plan_id
              WHERE c.id = :id AND p.is_active = 1
              LIMIT 1`,
            { replacements: { id: ownerClientId }, type: Sequelize.QueryTypes.SELECT },
        );
        // 0, not undefined: "no active plan" is an answer worth caching, and
        // `wrap` treats undefined as a miss.
        return Number(row?.plan_id) || 0;
    });
    if (!planId) return [];
    return grantedMenuIds(planId);
};

/** planId when that plan is active, else 0 — cached with the owner plans. */
const activePlanId = (planId) => ownerPlanCache.wrap(`plan:${planId}`, async () => {
    const p = await SubscriptionPlan.findByPk(planId, { attributes: ['id', 'is_active'], raw: true });
    return Number(p?.is_active) === 1 ? Number(p.id) : 0;
});

/**
 * The menus an existing EVENT may show: what ITS OWN plan grants (per-event plans, 2026-11-19 —
 * an event is booked with its plan; Jamal 2026-12-16: new hosts have no account plan at all).
 * An older event saved without a plan falls back to its owner's account plan, as before.
 * [event] needs `subscription_plan_id` and `website_client_id`.
 */
const eventGrantedMenuIds = async (event) => {
    const planId = Number(event?.subscription_plan_id) || 0;
    if (planId) {
        const active = await activePlanId(planId);
        return active ? grantedMenuIds(active) : [];
    }
    return event?.website_client_id ? ownerGrantedMenuIds(event.website_client_id) : [];
};

/** Everything a client's plans grant: their account plan (older accounts) + every plan their own events carry. */
const clientGrantedMenuIds = async (clientId) => {
    const [own, plans] = await Promise.all([
        ownerGrantedMenuIds(clientId),
        Event.findAll({
            where: { website_client_id: clientId, subscription_plan_id: { [Op.ne]: null } },
            attributes: [[Sequelize.fn('DISTINCT', Sequelize.col('subscription_plan_id')), 'subscription_plan_id']],
            raw: true,
        }),
    ]);
    const perEvent = await Promise.all(plans.map(async (p) => {
        const active = await activePlanId(Number(p.subscription_plan_id));
        return active ? grantedMenuIds(active) : [];
    }));
    return [...new Set([...own, ...perEvent.flat()].map(Number))];
};

/**
 * `platform` decides which GROUPS of the granted menus are returned — app
 * features on mobile, portal sections in the portal — not which menus the plan
 * grants, which is the same everywhere.
 */
const getEventOptions = async (clientId, { platform = 'website', bookingId = null, eventId = null } = {}) => {
    // Per-event plans (2026-11-19): an event made from a booked date uses THAT booking's plan,
    // whatever (or whether any) plan the account has.
    if (bookingId) {
        const booking = await require('./clientBooking.service').getReservedBooking(clientId, bookingId);
        return getEventOptionsForPlan(clientId, booking.subscription_plan_id, { platform });
    }
    // Inside an existing event (2026-12-03): the event's own plan, so a client with no
    // account plan is not locked out of an event they booked (Guests / RSVP showed
    // "not included in your plan"). Only the client's own event; else the account plan.
    if (eventId) {
        const ev = await Event.findOne({
            where: { id: Number(eventId) || 0, website_client_id: clientId },
            attributes: ['id', 'subscription_plan_id'],
        });
        if (ev?.subscription_plan_id) return getEventOptionsForPlan(clientId, ev.subscription_plan_id, { platform });
    }
    return getEventOptionsForPlan(clientId, null, { platform });
};

const getEventOptionsForPlan = async (clientId, forcedPlanId, { platform = 'website' } = {}) => {
    // What the client has already spent against `max_events`, counted the same
    // way createEvent counts it — deleted events included. Sent here so the
    // wizard can refuse before the first field instead of after the last one,
    // and so it cannot disagree with the answer the create will give.
    // Started alongside the client read: it needs nothing else, and production
    // pays ~370ms for every round trip that waits on another.
    const eventsUsedP = Event.count({
        where: { website_client_id: clientId },
        paranoid: false,
    });
    // Not awaited on the early returns below — never leave it unhandled.
    eventsUsedP.catch(() => {});

    // The plan is reached through the client row inside its own query, so the
    // two reads go together instead of one after the other.
    const [client, clientPlan] = await Promise.all([
        WebsiteClient.findByPk(clientId),
        forcedPlanId
            ? SubscriptionPlan.findByPk(forcedPlanId, { attributes: PLAN_ATTRS })
            : SubscriptionPlan.findOne({
                where: {
                    // Op.eq is required: a bare literal as the value is rendered as
                    // a condition of its own (matching every plan), not `id = (…)`.
                    id: {
                        [Op.eq]: Sequelize.literal(
                            `(SELECT subscription_plan_id FROM website_clients WHERE id = ${Number(clientId)} AND deleted_at IS NULL)`
                        ),
                    },
                },
                attributes: PLAN_ATTRS,
            }),
    ]);
    if (!client) {
        return { plan: null, reason: 'Account not found.', categories: [], menus: [], portal_sections: [], app_features: [], templates: [] };
    }

    const companyId = client.company_id ?? null;

    if (!forcedPlanId && !client.subscription_plan_id) {
        return {
            plan: null,
            // Plans are per event (2026-12-16): the plan comes with the booked date.
            reason: 'Book your event date first — you choose the plan for each event when you book its date.',
            categories: [], menus: [], portal_sections: [], app_features: [], templates: [],
        };
    }

    const plan = clientPlan;
    if (!plan) {
        return {
            plan: null,
            reason: 'Your subscription plan is no longer available. Please contact us.',
            categories: [], menus: [], portal_sections: [], app_features: [], templates: [],
        };
    }
    if (Number(plan.is_active) !== 1) {
        return {
            plan: plan.toJSON(),
            reason: 'Your subscription plan is inactive. Please contact us.',
            categories: [], menus: [], portal_sections: [], app_features: [], templates: [],
        };
    }

    // A plan is scoped by category only; NULL means "all categories".
    const catWhere = activeWhere(companyId);
    if (plan.event_category_id) catWhere.id = plan.event_category_id;

    // Everything below depends only on the plan, so it is read in ONE round
    // trip rather than five in a row (2.9s on production before).
    const [categories, granted, templates, fonts, eventsUsed] = await Promise.all([
        EventCategory.findAll({
            where: catWhere, attributes: TAXONOMY_ATTRS, order: [['sort_order', 'ASC'], ['id', 'ASC']],
        }),
        // The menus the PLAN grants — not the catalogue. Read through the join so
        // a menu the admin later deselects from the plan disappears here too.
        grantedMenuIds(plan.id).then((menuIds) => (menuIds.length
            ? EventMenu.findAll({
                where: activeWhere(companyId, { id: { [Op.in]: menuIds } }),
                // A menu is scoped by category only (NULL = every category), so
                // the wizard offers just the menus that suit the category picked
                // in step 1.
                attributes: [...TAXONOMY_ATTRS, 'slug', 'menu_group', 'is_default', 'event_category_id'],
                order: [['sort_order', 'ASC'], ['id', 'ASC']],
            })
            : [])),
        // The admin-authored invitation templates this plan entitles them to.
        // The wizard narrows these further by the category actually chosen in
        // step 1 — done there rather than here so changing the category does
        // not cost a round trip mid-wizard.
        templatesForPlan(companyId, plan),
        // Fonts the admin added (Templates → Fonts). A template names its fonts;
        // the portal needs to know where to load an added one from, or the
        // invitation falls back to a default face. Guarded inside: never throws.
        require('./templateFont.service').listForRender(companyId),
        eventsUsedP,
    ]);

    // EVERY menu the plan grants is an event menu (Jamal, 2026-09-25): no slug
    // lists deciding what the wizard may offer. What the admin ticks on the plan
    // is what the client sees. `is_default` decides the switch — a Default menu
    // is always on and cannot be turned off, an Add-on can.
    // ...except Home Quick Action menus (QR Code, My Plan, ...), which are
    // not event features — Home's Quick Actions read them on their own.
    const menus = granted.filter((m) => m.menu_group !== 'quick_action');

    return {
        plan: plan.toJSON(),
        /** Events created on this account, deleted ones included. */
        events_used: eventsUsed,
        reason: menus.length ? null : 'Your plan does not include any menus yet. Please contact us.',
        categories: categories.map((r) => r.toJSON()),
        menus: menus.map((r) => r.toJSON()),
        /** Slugs of every menu the plan grants — the portal sidebar reads these. */
        portal_sections: granted.map((m) => m.slug),
        /**
         * Always empty now: app features are ordinary menus in `menus`. Kept so
         * an older portal build renders an empty section instead of crashing.
         */
        app_features: [],
        templates,
        /** Added fonts: `{ id, name, source, link_url, link_kind }`. */
        fonts,
        timezones: EVENT_TIME_ZONES,
    };
};

/**
 * Replace the client's favourite templates.
 *
 * Takes the whole list rather than a toggle: the caller already knows the
 * resulting set, and a toggle endpoint races itself when two hearts are clicked
 * quickly — both requests read the same starting list and the second overwrites
 * the first.
 *
 * Ids are validated only for SHAPE. The template catalogue lives in the
 * frontend (nothing in the DB references it), so checking membership here would
 * mean a backend deploy every time a template is added.
 */
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/i;

const setFavouriteTemplates = async (clientId, ids) => {
    const client = await WebsiteClient.findByPk(clientId);
    if (!client) return null;

    const clean = [...new Set(
        (Array.isArray(ids) ? ids : [])
            .filter((id) => typeof id === 'string' && SLUG.test(id))
    )].slice(0, 100); // a bounded list cannot be used to stuff the row

    await client.update({ favourite_templates: clean });
    return clean;
};


// ── Self-service account management ──────────────────────────────────────────
//
// Everything here acts on the SIGNED-IN client and takes its id from the
// session, never from the body. There is no client id parameter anywhere in
// this section, which is what makes it impossible to aim at somebody else.

/**
 * What a client may change about themselves.
 *
 * Narrower than the admin whitelist on purpose. Absent, and absent
 * deliberately: `is_active` (an admin's decision), `subscription_plan_id` (a
 * commercial fact — a client granting themselves a plan is the whole reason
 * this is a whitelist), `vendor_id`, `email_verified`, `mobile_verified`.
 *
 * `email` is handled separately below, because changing it changes how they
 * sign in.
 */
const SELF_EDITABLE_FIELDS = [
    'name', 'company_name', 'bio', 'dial_code', 'mobile', 'avatar_url',
    // Participant Edit Profile (2026-10-29). date_of_birth / gender are checked below.
    'profession', 'country', 'state', 'city', 'postal_code', 'address',
];

/** Trim, and map '' to null so a cleared box is stored as empty, not as ''. */
const selfStr = (value, max) => {
    if (value === undefined) return undefined;
    if (value === null) return null;
    const trimmed = String(value).trim();
    return trimmed ? trimmed.slice(0, max) : null;
};

const LIMITS = {
    name: 200, company_name: 150, bio: 2000, dial_code: 8, avatar_url: 500,
    profession: 100, country: 100, state: 100, city: 100, postal_code: 20, address: 500,
};
const GENDERS = ['male', 'female', 'other'];

/**
 * The four FIXED social links (Jamal, 2026-10-29): WhatsApp number, Instagram,
 * Facebook, X. Empty = cleared. A link typed without a scheme gets https://.
 */
const SOCIAL_KEYS = { instagram: 'Instagram', facebook: 'Facebook', x: 'X' };
const socialLinksFrom = (raw) => {
    if (raw === null) return null;
    if (typeof raw !== 'object' || Array.isArray(raw)) {
        throw ApiError.badRequest('Please check your social links.');
    }
    const out = {};
    const wa = String(raw.whatsapp ?? '').trim();
    if (wa) {
        if (!/^\+?[\d\s-]{7,20}$/.test(wa)) {
            throw ApiError.badRequest('Please enter a valid WhatsApp number.');
        }
        out.whatsapp = wa;
    }
    for (const [key, label] of Object.entries(SOCIAL_KEYS)) {
        let v = String(raw[key] ?? '').trim();
        if (!v) continue;
        if (!/^https?:\/\//i.test(v)) v = `https://${v}`;
        if (v.length > 300 || !/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(v)) {
            throw ApiError.badRequest(`Please enter a valid ${label} link.`);
        }
        out[key] = v;
    }
    return Object.keys(out).length ? out : null;
};

/**
 * Update the signed-in client's own profile.
 *
 * ── EMAIL IS THE LOGIN, SO IT GETS EXTRA CARE ───────────────────────────────
 * The web portal signs in with email + password, so changing it changes the
 * credential. Two things follow: it must stay unique within the tenant (the
 * `uniq_website_client_email` index would otherwise reject the save with the
 * bare string "Validation error"), and `email_verified` resets to 0 — a newly
 * typed address has not been proven to belong to anyone.
 */
const updateMe = async (clientId, data = {}) => {
    const client = await WebsiteClient.findByPk(clientId);
    if (!client) throw ApiError.notFound('Account not found.');

    const patch = {};
    for (const field of SELF_EDITABLE_FIELDS) {
        if (data[field] === undefined) continue;
        patch[field] = field === 'mobile'
            ? String(data[field] ?? '').replace(/\D/g, '').slice(0, 15) || null
            : selfStr(data[field], LIMITS[field] ?? 255);
    }

    if (patch.name !== undefined && !patch.name) {
        throw ApiError.badRequest('Your name cannot be empty.');
    }

    // '' / null clears. A date must be a real past day, YYYY-MM-DD.
    if (data.date_of_birth !== undefined) {
        const dob = String(data.date_of_birth ?? '').trim();
        if (!dob) {
            patch.date_of_birth = null;
        } else {
            const d = new Date(`${dob}T00:00:00Z`);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || Number.isNaN(d.getTime())
                || d.toISOString().slice(0, 10) !== dob || d > new Date()) {
                throw ApiError.badRequest('Please enter a valid date of birth.');
            }
            patch.date_of_birth = dob;
        }
    }
    // Additional Details (2026-10-29): the four fixed social links.
    if (data.social_links !== undefined) {
        patch.social_links = socialLinksFrom(data.social_links);
    }
    // Public Visibility (2026-10-29).
    Object.assign(patch, profileVisibility.patchFrom(data, (m) => {
        throw ApiError.badRequest(m);
    }));
    if (data.gender !== undefined) {
        const g = String(data.gender ?? '').trim().toLowerCase();
        if (g && !GENDERS.includes(g)) throw ApiError.badRequest('Please choose a gender.');
        patch.gender = g || null;
    }

    if (data.email !== undefined) {
        const email = String(data.email || '').trim().toLowerCase();
        if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
            throw ApiError.badRequest('Please enter a valid email address.');
        }
        if (email !== client.email) {
            const taken = await WebsiteClient.findOne({
                where: { vendor_id: client.vendor_id, email, id: { [Op.ne]: client.id } },
                attributes: ['id'],
                paranoid: false,
            });
            if (taken) throw ApiError.badRequest('That email address is already in use.');
            patch.email = email;
            patch.email_verified = 0;
        }
    }

    const before = { email: client.email, mobile: client.mobile };
    // `hooks: false` would skip the password hook, but there is no password in
    // this patch and leaving hooks on keeps beforeValidate's email normalising.
    await client.update(patch);

    // Email / mobile changed -> security notice, to the OLD and the new address.
    const emailChanged = patch.email !== undefined && patch.email !== before.email;
    const mobileChanged = patch.mobile !== undefined && (patch.mobile || null) !== (before.mobile || null);
    if (emailChanged || mobileChanged) {
        const mail = require('./notificationEmail.service');
        mail.notifyClient('contact_details_changed', { id: client.id, name: client.name, email: client.email }, {
            to: [...new Set([before.email, client.email].filter(Boolean))],
            values: {
                ...mail.requestValues(null),
                old_email: emailChanged ? before.email || '—' : before.mobile || '—',
                new_email: emailChanged ? client.email : patch.mobile || '—',
            },
        });
    }
    return getMe(clientId);
};

/**
 * Change the signed-in client's password.
 *
 * The current password is required even though the session already proves who
 * they are: a session can be a borrowed laptop, and this is the credential that
 * outlives it.
 *
 * ⚠ A social-only client has NO password (nullable column, by design — see the
 * OAuth flow). They are told that rather than being asked for a current
 * password they never had.
 */
const changeMyPassword = async (clientId, { current_password: current, new_password: next } = {}) => {
    const client = await WebsiteClient.scope('withPassword').findByPk(clientId);
    if (!client) throw ApiError.notFound('Account not found.');

    if (!client.password) {
        throw ApiError.badRequest(
            'This account signs in with Google or Facebook and has no password to change.'
        );
    }
    if (!current || !next) {
        throw ApiError.badRequest('Both your current and new password are required.');
    }
    if (!(await bcrypt.compare(String(current), client.password))) {
        throw ApiError.unauthorized('Your current password is not correct.');
    }
    if (String(next).length < 8) {
        throw ApiError.badRequest('Your new password must be at least 8 characters.');
    }
    if (await bcrypt.compare(String(next), client.password)) {
        throw ApiError.badRequest('Your new password must be different from the current one.');
    }

    // Assigned and saved so the model's beforeUpdate hook hashes it. Writing a
    // pre-hashed value here would double-hash and lock the account silently.
    client.password = String(next);
    await client.save();
    return true;
};

/**
 * The client closes their own account.
 *
 * ── IDENTITY IS RE-CONFIRMED, EVEN THOUGH THE SESSION ALREADY PROVES IT ─────
 * Same reasoning as changeMyPassword above, and it matters more here: a session
 * can be a borrowed laptop or a tab left open, and this is the one action in
 * the portal that cannot be undone from the portal. A single click behind a
 * cookie is also all an XSS or a CSRF would need.
 *
 * ⚠ A social-only client has NO password (nullable column, by design — see the
 * OAuth flow), so a password prompt would be unanswerable for them. They
 * re-type their own email address instead. The check is deliberately NOT
 * skipped for those accounts: skipping it would make the accounts that cannot
 * prove themselves the easiest ones to delete.
 *
 * ── WHAT IS AND IS NOT REMOVED ───────────────────────────────────
 * ONLY the client row, and only softly. Their events, guests, RSVPs, invoices
 * and billing history are all left exactly where they are — nothing here
 * cascades. The screen says so rather than promising an erasure that does not
 * happen.
 *
 * Soft delete, and the email is FREED at the same time. `website_clients` has a
 * plain unique index on (vendor_id, email) which knows nothing about
 * `deleted_at`, so without stamping the address a deleted row holds it hostage
 * and the same person can never sign up again — the §172 bug, in the one place
 * a client can trigger it themselves.
 */
const deleteMyAccount = async (clientId, { password, confirm_email: confirmEmail } = {}) => {
    const client = await WebsiteClient.scope('withPassword').findByPk(clientId);
    if (!client) throw ApiError.notFound('Account not found.');

    if (client.password) {
        if (!password) {
            throw ApiError.badRequest('Please enter your password to confirm.');
        }
        if (!(await bcrypt.compare(String(password), client.password))) {
            throw ApiError.unauthorized('That password is not correct.');
        }
    } else {
        // normalizeEmail is what the model's beforeValidate hook already applied
        // to the stored address, so comparing lowercased+trimmed on both sides
        // compares like with like.
        /**
         * An account registered by QR + OTP has neither a password NOR an email,
         * so there is nothing here to confirm against. Say that plainly instead
         * of asking for an email address that does not exist — the check below
         * would otherwise reject every possible answer, including the right one.
         */
        if (!client.email) {
            throw ApiError.badRequest(
                'This account has no password or email address to confirm with. '
                + 'Please set one in your profile first, or contact us.',
            );
        }

        const typed = String(confirmEmail || '').trim().toLowerCase();
        if (!typed) {
            throw ApiError.badRequest('Please type your email address to confirm.');
        }
        if (typed !== String(client.email || '').trim().toLowerCase()) {
            throw ApiError.badRequest('That does not match the email address on this account.');
        }
    }

    // Captured before the address is freed below — the goodbye mail needs the real one.
    const goodbye = { id: client.id, name: client.name, email: client.email };
    await client.update({
        // Only stamp an address that exists. A NULL email does not hold the
        // unique index hostage — MySQL permits many NULLs — so freeing it is
        // unnecessary, and `${null}.deleted.…` would write the literal "null".
        ...(client.email ? { email: `${client.email}.deleted.${Date.now()}` } : {}),
        is_active: 0,
    });
    await client.destroy();
    require('./notificationEmail.service').notifyClient('account_deleted', goodbye);
    return true;
};


/**
 * Replace the signed-in client's own avatar.
 *
 * ── WHY THIS EXISTS RATHER THAN REUSING /media/upload ───────────────────────
 * That route is triple-gated for admins: `isAuthenticated` (admin JWT),
 * `hasPermission('media.upload')` and `checkApprovalRequired`. A website client
 * satisfies none of the three, so it answers 401 for them. Same shape as the
 * §285 problem with `/media/proxy`, and the same fix: a client-scoped route.
 *
 * ── WHY IT IS NOT A GENERAL UPLOAD ENDPOINT ─────────────────────────────────
 * It does exactly one thing and writes exactly one column. The folder is fixed
 * here, server-side, so the caller cannot choose where the file lands; the
 * result goes straight onto `avatar_url` rather than being handed back for the
 * client to put wherever it likes. A general "upload anything anywhere"
 * endpoint reachable with a client session is a much larger thing to secure,
 * and nothing needs it.
 */
const updateMyAvatar = async (clientId, file) => {
    if (!file || !file.buffer) throw ApiError.badRequest('Please choose an image to upload.');

    const client = await WebsiteClient.findByPk(clientId);
    if (!client) throw ApiError.notFound('Account not found.');

    // Folder is a literal, never derived from the request.
    const result = await mediaService.upload(
        file,
        { folder: 'client-avatars' },
        client.company_id || 1
    );
    if (!result || !result.url) throw ApiError.badRequest('That image could not be stored.');

    await client.update({ avatar_url: result.url });
    return getMe(clientId);
};

/** Additional Details (2026-10-29): the profile's cover image. Same storage as the avatar. */
const updateMyCover = async (clientId, file) => {
    if (!file || !file.buffer) throw ApiError.badRequest('Please choose an image to upload.');
    const client = await WebsiteClient.findByPk(clientId);
    if (!client) throw ApiError.notFound('Account not found.');
    const result = await mediaService.upload(
        file,
        { folder: 'client-covers' },
        client.company_id || 1
    );
    if (!result || !result.url) throw ApiError.badRequest('That image could not be stored.');
    await client.update({ cover_image_url: result.url });
    return getMe(clientId);
};

/** Clear it (the stored file stays — see removeMyAvatar). */
const removeMyCover = async (clientId) => {
    const client = await WebsiteClient.findByPk(clientId);
    if (!client) throw ApiError.notFound('Account not found.');
    await client.update({ cover_image_url: null });
    return getMe(clientId);
};

/**
 * Remove it again.
 *
 * The stored FILE is deliberately left in place. Somebody else's row may point
 * at the same URL after a copy, and this codebase has no reference counting to
 * know — deleting on the strength of one row clearing its pointer is how a live
 * image disappears from somewhere else.
 */
const removeMyAvatar = async (clientId) => {
    const client = await WebsiteClient.findByPk(clientId);
    if (!client) throw ApiError.notFound('Account not found.');
    await client.update({ avatar_url: null });
    return getMe(clientId);
};

module.exports = {
    updateMyAvatar,
    removeMyAvatar,
    updateMyCover,
    removeMyCover,
    updateMe,
    changeMyPassword,
    deleteMyAccount, getMe, getEventOptions, setFavouriteTemplates,
    platformFromHeader, grantedMenuIds, ownerGrantedMenuIds, eventGrantedMenuIds, clientGrantedMenuIds, invalidatePlanGrants };
