# Event Management — Admin Backend

## Stack
- Node.js + Express + Sequelize ORM (MySQL)
- Runs on **AWS EC2** (ap-south-1, Mumbai): Nginx → PM2 `eventinvit-backend` (cluster, 2 processes).
  Every push to `main` deploys (GitHub Actions → SSM → `~/deploy-backend.sh`). Treat a push as a production deploy.
- Live API: https://api.eventinvit.in/api/v1 — DB is its own EC2 MySQL 8.4 (private network, no public address).
- Render (event-management-admin-backend.onrender.com) and the Aiven DB are retired; never test against them.
- Server env lives on EC2 (`~/apps/backend/.env`); a new env var must be added there, then `pm2 restart --update-env`.
- Shared backend — admin panel AND vendor portal both hit this same server

## Structure
```
src/
  controllers/   — one file per module
  services/      — business logic (controllers call services)
  models/        — Sequelize models
  routes/        — Express routers
  middleware/    — auth, permissions, approval, company context
  utils/         — apiResponse, apiError, jwt, helpers, logger
  database/      — seeders, migrations SQL
    seeders/     — re-runnable sample/demo data (*.seeder.js)
    tools/       — schema audit + reports, run by hand, read-only
tests/           — node scripts run against a live local server
```

## Common CRUD (V2, 2026-11-19)
- Admin master modules are built from one kit, not hand-written:
  `services/crud.service.js` (build: Model, writable whitelist, search / sort, name required + unique,
  `beforeSave`, `extend`), `controllers/crud.controller.js`, `routes/crud.router.js` (login → company →
  permission → approval). Example: `services/notificationCategory.service.js` (+ its controller / routes).
- New admin CRUD module = these three files, a few lines each. Custom rules go in `beforeSave` / `extend`
  / the router's `routes` callback — do not copy a hand-written module.
- Stay on Sequelize. Direct SQL only for heavy report queries. Round trips still matter (the DB
  was ~374 ms per query on Aiven; ~1 ms on the own EC2 MySQL since 2026-12-02), so keep FEWEST ROUND TRIPS: parallel independent queries, includes instead of loops,
  bulkCreate / one `UPDATE … WHERE id IN`, never one query per row (`tests/orm-vs-sql.bench.js`).
- Before / after refactoring a module, run `node tests/crud-contract.test.js` (in-process, local DB);
  `--save` records a new baseline after an intended change.

## Auth Middleware
- `isAuthenticated` — admin JWT (cookie: `access_token`)
- `isVendorAuthenticated` — vendor JWT (cookie: `vendor_access_token`)
- `isStaffAuthenticated` — staff JWT (cookie: `staff_access_token`)
- `hasPermission('slug')` — admin RBAC
- `hasStaffPermission('slug')` — staff portal RBAC

## Key Route Files
- `vendor.routes.js` — all vendor + staff portal + admin vendor CRUD routes
- All staff portal routes prefixed `/staff/portal/` under `isStaffAuthenticated`
- All vendor portal routes under `isVendorAuthenticated`
- Admin routes at the bottom of each file under `isAuthenticated`

## RBAC Design
- Modules & Permissions = global (`vendor_id = NULL`)
- Roles = vendor-scoped (`vendor_id = X`)
- Vendor owner = SuperAdmin (bypasses permission checks)
- Staff role level hardcoded to 10 (custom) — never allow level changes
- Role assignment = vendor-only (`PUT /vendors/staff/:id/role`)

## Security Rules (DO NOT break these)
- `STAFF_EDITABLE_FIELDS` in `vendorStaff.service.js` — whitelist for staff portal updates
- `STAFF_CREATABLE_FIELDS` — whitelist for staff portal creates (no `role_id`)
- `CLIENT_EDITABLE_FIELDS` / `CLIENT_CREATABLE_FIELDS` in `vendorClient.service.js`
- Staff cannot assign permissions they don't own to other roles
- Staff cannot create staff with a `role_id` — checked in `staffPortal.controller.js`
- Self-delete and self-deactivate guards in `staffPortal.controller.js`
- Self-role-edit guard in `staffPortal.controller.js`

## DB
- MySQL on port 3306 locally
- Migrations run manually — SQL files in `src/database/`
- `initial_setup.sql` is the ONLY definition of the client-portal and
  `event_templates` tables; the standalone migrate_*.js scripts were deleted
  after production was verified. Do not add new one-off scripts in a `scratch/`
  folder — seeders go in `src/database/seeders/`, diagnostics in
  `src/database/tools/`, checks in `tests/`.
- `node src/database/tools/schema-audit.js` compares local against production and
  names every missing table and column. Run it before assuming they match.
- `initial_setup.sql` = full schema + seed data

## Test Credentials
- Vendor: jamal@vendor.com / 123456
- Staff: jamal@jamal.com / 123456

## graphify

This project has a graphify knowledge graph at graphify-out/.

Rules:
- Before answering architecture or codebase questions, read graphify-out/GRAPH_REPORT.md for god nodes and community structure
- If graphify-out/wiki/index.md exists, navigate it instead of reading raw files
- After modifying code files in this session, run `graphify update .` to keep the graph current (AST-only, no API cost)
