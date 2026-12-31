# Event Invit V2 â€” Session Log

Started 2026-10-30. This is the V2 log. Everything before V2 (Sessions 1â€“58 and the
Oct 2026 app work) is in [docs/session_V1_history.md](docs/session_V1_history.md) â€” grep
that file for "why was X built this way" questions about code that came from V1.

**Rule for this file:** no passwords, tokens or keys. The repo is on GitHub. Secret values live
only in Render / Vercel and in each project's local `.env` files.

---

## 1. What V2 is

A second version of Event Invit, split by role:

- **Mobile app = participants only.** Organizers and contact persons use the **Client Portal** on the web.
- **Own database, own backend, own repos, own hosting.** V1 is untouched and keeps running.
- **Same behaviour as V1 everywhere else** â€” V2 was copied from V1 on 2026-10-29.

V1 stays the full app. Never push V2 code to a V1 repo, and never point a V2 service at a V1 database.

---

## 2. The six V2 projects

| # | Project | Local folder (`D:\Jamal\Eveninvit_2\`) | GitHub repo (`Raiyaan-Infotech/`) | Live address |
|---|---|---|---|---|
| 1 | Backend | `Event_Management_Admin_Backend` | `Event_Management_Admin_Backend_V2` | https://event-management-admin-backend-v2.onrender.com |
| 2 | Admin portal | `Event_Management_Admin_Frontend` | `Event_Management_Admin_Frontend_V2` | https://event-management-admin-frontend-v2.vercel.app |
| 3 | Client portal | `event_client_single` | `Event_Management_Client_V2` | https://eventmanagementclientv2.vercel.app |
| 4 | Website Builder | `Event_Managment_Website_Builder` | `Event_Managment_Website_Builder_V2` | https://websitebuilder.eventinvit.in |
| 5 | Public Website | `Event_Management_Public_Site` | `Event_Management_Public_Site_V2` | https://eventmanagementpublicsitev2.vercel.app |
| 6 | Mobile app | `Event_Invite_Mobile_App` | `Event_Invite_Mobile_App_V2` | (Android build, not a website) |

All six `origin` remotes point at the V2 repos above (checked 2026-10-30). Branch is `main`
everywhere. Each repo also carries the one-line LICENSE commit GitHub created.

**Not in V2:** the Vendor Portal, the Staff portal, and (since 2026-10-31) the Website Builder and Public Website â€” see section 7b.

---

## 3. Databases

| | Name | Where |
|---|---|---|
| Local | `event_v2` | MySQL on localhost:3306 â€” full copy of local `event_` made 2026-10-30 |
| Live | `event_v2` | Same Aiven MySQL server as V1 â€” full copy of live `event_`, 179 tables, 390,279 rows, verified identical at copy time |

- V2 `.env` and `.env.production` both have `DB_NAME=event_v2`.
- V1's `event_` databases were only read. The one change made there was removing the Home Screen
  Templates table and permissions from local V1 (it is a V2-only feature).
- `initial_setup.sql` in this repo includes the `home_screen_templates` table.
- Aiven is ~374 ms per query: batch writes, never loop row by row.

### Live `event_v2` rows changed after the copy

- `company_websites` id 5 â†’ `custom_domain = eventmanagementpublicsitev2.vercel.app`
  (the copy still held the V1 site address, which made the V2 public site answer "site not found").
  V1's own row is unchanged.

---

## 4. V2-only features

### Home Screen Templates (admin portal, 2026-10-30)

Admin sidebar: **Template â†’ Home Screen Templates**, route `/admin/home-screen-templates`.
The mobile app's event home screen design, per event category.

- Fields: name, description, event category, template style (a `template_categories` row â€” Royal,
  Floralâ€¦), home screen image (PNG/JPG â‰¤ 2 MB, 9:16), colour palette (2â€“5 colours: primary,
  secondary, accent, background, text; "extract from image" works on a newly picked file only),
  notes. Live phone preview. List with stats, filters, switch, edit, delete.
- Backend: table `home_screen_templates`; `/api/v1/home-screen-templates` (list, stats, by id,
  create, update, status, delete); approval-aware; permissions `home_screen_templates.*`.
- Migration `src/database/migrations/sql/20261030-home-screen-templates.sql`, tool
  `src/database/tools/apply-home-screen-templates.js`, permissions through
  `src/database/seeders/guest-option-permissions.seeder.js`.
- Applied to local and live `event_v2`. Service tests 10/10 on local.
- **Not wired to the mobile app yet** (no app endpoint or picker).

### Admin menu rename

The old invitation "Templates" group is now **Invitation** (child "All Invitations", list heading
"Invitation Templates", breadcrumb "Invitation"). Routes still `/admin/templates/...`.

### Website login card (also in V1)

Public Website and the admin's website preview: **Mobile | Email** tabs.
Mobile = real one-time code through `POST /public/website-clients/login/otp/request|verify`.
Email = email + password. "Login with Google" only. `/login/otp/verify` is in
`COOKIE_BEARING_PUBLIC_PATHS` in `src/app.js` so the browser keeps the session cookies.
"Keep me logged in" was not built (sessions are 7 days).

### Mobile app (participant-only)

- My Events uses V1's organizer design: Current / Upcoming / Past tabs, search, organizer-style
  card, the guest's own RSVP answer instead of host counts, no wishlist heart.
- Login phone field: every country, per-country number check, Google "choose your number" fills
  country + number, OTP boxes take focus after Send OTP.
- **Still calls the V1 backend** â€” see open item 2.

---

## 5. Settings per service (names only)

Values are in Render / Vercel. Vercel variables are all type **Config** (not Secret) â€” they are
web addresses and the browser sees them anyway. Redeploy after any change; they are read at build time.

**Backend â€” Render:** `NODE_ENV`, `PORT`, `DB_HOST`, `DB_PORT`, `DB_NAME=event_v2`, `DB_USER`,
`DB_PASSWORD`, `ACCESS_TOKEN_SECRET`, `REFRESH_TOKEN_SECRET`, `SESSION_SECRET`,
`ACCESS_TOKEN_EXPIRY`, `REFRESH_TOKEN_EXPIRY`, `FRONTEND_URL`, `UPLOAD_PATH`, `MAX_FILE_SIZE`,
`OTP_ACCEPT_ANY`, `WEBSITE_CLIENT_DEFAULT_VENDOR_ID`, `EVENT_QR_SECRET`, `MYMEMORY_EMAIL`,
`PUBLIC_SITE_ROOT_DOMAINS`, `OAUTH_CALLBACK_BASE_URL`, `GOOGLE_CLIENT_ID/SECRET`,
`FACEBOOK_APP_ID/SECRET`, plus `MSG91_*` and `AWS_*` copied from the V1 Render service.

- `FRONTEND_URL` = the four V2 website addresses (admin, client, builder, public site), comma
  separated, **no spaces, value must start with `https://`** (a value that starts with the variable
  name `FRONTEND_URL=` blocked the admin site once).
- `EVENT_QR_SECRET` **must equal V1's**. The V2 database holds QR codes encrypted with it.
- `OAUTH_CALLBACK_BASE_URL` = the V2 backend address.

**Admin portal:** `NEXT_PUBLIC_API_URL` (â€¦/api/v1), `NEXT_PUBLIC_SOCKET_URL` (backend address),
`NEXT_PUBLIC_APP_URL` (its own address), `NEXT_PUBLIC_CLIENT_PORTAL_URL` (client portal + `/dashboard`).

**Client portal:** `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SOCKET_URL`, `NEXT_PUBLIC_SITE_URL`
(= the V2 Public Website â€” the portal has no login page, signed-out visitors go there).

**Website Builder:** `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_CLIENT_PORTAL_URL`,
`NEXT_PUBLIC_VENDOR_PORTAL_URL` (currently set to the client portal as a stand-in â€” wrong, see item 1).

**Public Website:** `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_CLIENT_PORTAL_URL`, `PUBLIC_SITE_REVALIDATE=60`.
Never set `PUBLIC_SITE_DEV_HOST` in production: it pins every visitor to one company.

Google sign-in needs `<backend>/api/v1/public/website-clients/oauth/google/callback` added to the
Google console's authorised redirect URIs.

---

## 6. Logins (V2 database = copy of V1, so the accounts are the same)

No passwords here. Use the V1 passwords; the project's test files use the shared test password.

| Where | Account |
|---|---|
| Admin portal | `developer@admin.com` (full access), `superadmin@admin.com`, `admin@admin.com` (writes go to approval) |
| Client login (Public Website â†’ Mobile tab, any code while `OTP_ACCEPT_ANY=true`) | `7010051951` Ismail, `9884699436` Jamal, `9000000028` Arsath, `9000000029` Najeeb |
| Mobile app (any code) | participants `9884699435`, `9884699439`; contact person `8220348702` |
| Vendor (Website Builder, via the vendor portal login) | `jamal@vendor.com` â€” **no vendor portal in V2 yet** |

---

## 7. Verification log

**2026-10-30/31, all checked from the outside with real requests:**

- Backend answers and reads `event_v2` (site lookup for the V2 public address returns the V2 site).
- All four V2 websites open. Client portal, Website Builder and Public Website call the V2 backend
  (checked in their built code). The admin goes through its own server proxy.
- Cross-site access: after `FRONTEND_URL` was corrected, all four V2 addresses are allowed (HTTP 204)
  and an unknown address is refused (HTTP 500). Before the fix the admin address was refused.
- Not yet tested in a browser by us: the login flows themselves.

---

## 7b. Decision 2026-10-31: V2 has NO Website Builder and NO Public Website

Jamal dropped both from V2. Client sign-in now lives in the **Client Portal itself**:

- New page `/login` in `event_client_single` (`src/app/login/page.tsx`, `src/components/auth/*`,
  `src/lib/auth-client.ts`): the same card as the Public Website â€” **Mobile | Email** tabs,
  Send OTP -> six code boxes -> Verify & Log In, email + password (with the authenticator-code step
  for 2FA accounts), **Login with Google** (returns to `/login`, with the "add your phone number"
  step when the Google account has none). Portal theme colours, not the website's pink.
- Signed-out visitors, the auth gate, the "Sign in" button and Log out all go to `/login`
  (`src/lib/site.ts` -> `loginUrl()`; `?next=` is validated to a same-origin path).
- `NEXT_PUBLIC_SITE_URL` on the portal is now OPTIONAL (footer links only). Remove it from Vercel.
- Backend: `src/app.js` â€” `/login/otp/verify` added to `COOKIE_BEARING_PUBLIC_PATHS`
  (the V2 copy predated that fix; without it the OTP is accepted but the cookie is dropped).
- No sign-up link: V2 has no sign-up page; accounts come from Admin -> Clients.
- Type-check of the portal passes. Not yet tried in a browser.
- The V2 Website Builder / Public Website repos and Vercel projects are now unused (nothing deleted).
  `FRONTEND_URL` on Render only needs the **admin** and **client portal** addresses.
- The V2 Website Builder login question (open item 1 below) is closed by this decision.

---

## 7b-2. 2026-11-02: Website Builder + Public Website RESTORED (reverses 7b)

The two Vercel projects had been deleted (`DEPLOYMENT_NOT_FOUND`); the local folders were gone too.

- Local folders re-cloned from the V2 repos (they already held V1's latest code: builder `8c9c56a`,
  public site `0f5dfcb`). Each has `.env.local` (localhost) and `.env.production.local` (the live values) â€”
  both gitignored.
- Vercel projects recreated in `jamal2426s-projects` with the SAME names, so the addresses in section 2
  are back; both connected to their V2 GitHub repo (push to `main` = deploy). Framework set to
  **Next.js** by hand â€” a project made with `vercel project add` has none and the build fails with
  "No Output Directory named public".
- Production variables as in section 5 (builder's `NEXT_PUBLIC_VENDOR_PORTAL_URL` = client portal stand-in).
  âš  `printf | vercel env add` saved them EMPTY; use `vercel env add K production --value V`.
- Verified live: builder `/login` 200 and its code calls the V2 backend; public site renders the V2
  company site (hero "Make Every Moment Memorableâ€¦"); backend CORS allows both (204).
  The "This site isn't available" text in the page source is the bundled not-found view, not shown.

## 7c. Create Event â†’ Step 1 home template picker (2026-10-31)

Client Portal wizard, Step 1 "Event Basics": after the Event Category, **"Choose <Category> Mobile App
Home Template"** â€” style chips, template cards (phone preview, name, description, colour dots,
Preview / Select, check + "Selected"), and a **Mobile Home Preview** side panel. Optional; choosable later.

- **Style chips are dynamic:** the backend builds them from the **Template Categories master table**
  (`template_categories`, admin Invitation â†’ Template Categories) â€” only styles that active templates of
  that event category use, in the master table's sort order. No style list in the frontend.
- Backend: `GET /client/home-screen-templates?event_category_id=` (`homeScreenTemplate.service.listForClient`,
  `controllers/clientHomeScreenTemplate.controller.js`) â€” active templates only.
- Saved on the event: new column **`events.home_screen_template_id`** (FK home_screen_templates, SET NULL).
  Migration `migrations/sql/20261031-event-home-screen-template.sql`, applied by
  `tools/apply-home-screen-templates.js` (now does both steps). Event model, `initial_setup.sql`,
  `clientEvent.service` WRITABLE_FIELDS + check (must exist and be active; '' / null clears).
- A selection that is not in the category's list (category changed, template switched off) is cleared.
- **Sample data:** `seeders/home-screen-templates.seeder.js` â€” 5 Wedding templates, one per style
  (Classic Romance, Royal Celebration, Modern Elegance, Traditional Charm, Graceful Ivory) with generated
  placeholder SVG artwork (no text; names/countdown/menus are drawn over it), uploaded via media.service.
  Skips a style that does not exist and a name that already exists. Dry run by default, `--apply` to write.
- Portal: `components/common/home-screen-preview.tsx` (same drawing as the admin preview),
  `hooks/use-home-screen-templates.ts`, `events/_components/home-template-picker.tsx`.
- LOCAL `event_v2`: column added, 5 samples seeded; listing test OK (5 templates, chips Classic, Royal,
  Minimal, Elegant, Traditional; switched-off template hidden; other category -> none). Portal type-check passes.
  Not yet seen in a browser.
- Not built (mockup extras): "Popular" badge, Preview All, Compare Templates. The mobile app does not read the
  chosen template yet.
- **PRODUCTION ORDER (live event_v2):** `apply-client-personal-address.js --prod --apply` (item 1 below) ->
  `tools/apply-home-screen-templates.js --prod --apply` -> `seeders/home-screen-templates.seeder.js --prod --apply`
  -> push backend -> push client portal.

---

## 7d. Home Screen Categories â€” own master table (2026-10-31)

Jamal: home screen templates need their OWN category master, not the invitation Template Categories.

- Admin: **Template â†’ Home Screen Categories** (`/admin/home-screen-templates/categories`) â€” same screen as
  Invitation â†’ Template Categories (inline add/edit, name + slug, active switch, display order, drag reorder,
  search, delete), count column = templates. Hook `use-home-screen-categories.ts`. Permission
  `home_screen_categories.*` (guest-option-permissions.seeder.js). Breadcrumb "Home Screen Categories".
- Backend: table `home_screen_categories` (`migrations/sql/20261031-home-screen-categories.sql`), model
  `HomeScreenCategory`, `homeScreenCategory.service/controller/routes`, `/api/v1/home-screen-categories`,
  registered in both approval maps. Soft delete keeps templates (they show without a style).
- `home_screen_templates.template_category_id` (-> template_categories) is REPLACED by
  **`home_screen_category_id`** (-> home_screen_categories, FK `fk_home_tpl_category`, SET NULL).
  `tools/apply-home-screen-templates.js` step 3 does it: copies each style in use across BY NAME, re-points the
  rows, drops the old FK/index/column. `initial_setup.sql` has the final shape.
- The Home Screen Template form's "Template Style" dropdown and the portal's Step 1 style chips now read this
  table. The sample seeder creates the 5 default styles (Classic, Royal, Minimal, Elegant, Traditional) when missing.
- LOCAL `event_v2`: applied; 5 styles copied, templates re-pointed; test 7/7 (list counts, chips follow the master's
  order, a new category appears as a chip once used, bad id refused, delete keeps the template). Both frontends type-check.

**PRODUCTION ORDER (live event_v2), replaces the one in 7c:**
1. `node src/database/tools/apply-client-personal-address.js --prod --apply`  (fixes client sign-in, item 1 below)
2. `node src/database/tools/apply-home-screen-templates.js --prod --apply`  (categories table, column switch, events column)
3. `node src/database/seeders/guest-option-permissions.seeder.js --prod`  (home_screen_categories permissions)
4. `node src/database/seeders/home-screen-templates.seeder.js --prod --apply`  (5 styles + 5 sample templates)
5. push backend, then admin frontend and client portal.

---

## 7e. My Events redesign (Client Portal, 2026-10-31)

Jamal's My Events mockup: full-width stat tiles (no right rail any more), tabs with counts (All / Upcoming /
Live / Completed / Drafts from `/client/events/stats`), "Sort by" (Latest = created_desc), search + "All Events"
category select, and one card per event: invitation art, name + status badge, date, venue,
"N Guests (M Confirmed)", category + privacy chips, **Pre-Event Setup** ring "X of 10" + bar + "View Setup
Details" popover, and View Event / Edit Event / Duplicate / Share / Delete. The mockup's empty box after the
progress panel is NOT reproduced â€” the details column takes that width.

- **Setup progress is derived** from the event row (no table): category, name+date+time, venue, home template,
  app menus, invitation design, cover image, contact person, guests added, published. `SETUP_STEPS` in
  `events/page.tsx`.
- **Duplicate:** no backend endpoint â€” `useDuplicateEvent` reads the event and creates a copy through the normal
  create (status draft, name + " (Copy)"), then opens its edit page. Plan limits and validation apply.
- **Share:** the event QR dialog ("Share Event").
- Backend `getDashboardStats`: `total_guests`, `rsvp_going/pending/declined`, `rsvps_received` (yes + no) now
  counted from `event_participants` (one grouped query); `guests_available: true`. Local check matches a direct
  count (client 23: 121 guests, 42 yes). The Dashboard's RSVP tile caption now reads "N accepted".
- Removed from My Events: the Quick Actions / Upcoming / Event Performance rail and the privacy filter (not in
  the design). Portal type-check passes; not yet seen in a browser.

---

## 7f. Create Event wizard = the mobile app's steps, no invitation (2026-10-31)

Jamal: the portal's Create Event must follow the mobile app's form; the invitation design is OUT of Create
Event (it returns later as its own module).

Steps now (`event-wizard.tsx`, constants S_TYPE..S_CREATED): **1 Event Type** (category + home template picker),
**2 Basic Details** (title, Groom/Bride or hosts, tagline, short description, Event Status Public/Private cards
with the participant-count note, event photo), **3 Date & Time** (time zone, start/end date + time),
**4 Venue** (name, address, landmark, map link, lat/lng, venue image), **5 Menus**, **6 Settings** (Guest
Registration switches shown disabled "Soon" â€” the app does not save them either), **7 Organizer Settings**
(hosted by, contact number, email, footer note), **8 Review** (summary per section with Edit links; Create /
Save here), **9 Event Created** (summary, QR, Download QR, share tiles).

- Removed from the form: Design & Theme, Preview Invitation, the ceremony fields, the Event Status (draft /
  cancelled) select and the Unlisted privacy option. Their values are still sent as loaded, so editing an old
  event does not wipe them; new events still get the plan's first invitation template as `theme_id` silently.
- Event Created no longer shows / downloads the invitation card, so `invitation_image` is not re-rendered on
  save (the app falls back to its drawn card) â€” until the invitation module returns.
- Validation per step: Type -> category; Basic -> title + photo; Date -> 4 date/time fields; Organizer -> phone /
  email format. Portal type-check passes; not yet seen in a browser.

---

## 7g. Edit Event hub + Guests / RSVP / Agenda per event (Client Portal, 2026-10-31)

**Edit Event = the app's hub.** `/dashboard/events/:id/edit` (`events/[id]/_components/edit-event-hub.tsx`):
Splash Screen, Invitation Card, Basic Details, Event QR (dialog), Date & Time, Venue, Agenda, Family,
Participants, RSVP, Photo Gallery, Wed Wishes (Soon), Live Streaming (Soon), Social Links (Soon), Contact Person,
Organizer Settings (web extra), Event App Menu. Form rows open `?section=basic|date|venue|menus|organizer|invitation`
-> the wizard in SECTION MODE (no stepper, Cancel / Save, save = the same full update, back to the hub).
**Invitation Card** = the old Design & Theme + Preview pages (restored from git) as pages 1-2 of that section.
`?section=all` = the full Create Event steps (drafts: "Continue Create Event" banner; My Events "Continue setup" and
Duplicate go there). Module rows open the event page with `?tab=` (event-detail reads it). Portal has no Wishes /
Live Streaming / Social Links modules yet -> "Soon".

**Guests per event (as the app):** event picker on Guests; tabs + tiles All / Not Invited / Invited / Pending /
Confirmed / Declined with counts (`/client/guests?event_id=&status=`, `/client/guests/stats?event_id=` -> `statuses`);
Status column; bulk **Mark as Invited** (`action: invite`); Add Guest and Import carry `?event=` and send `event_id`.
No backend change (the 2026-10-28 event-based guest API).

**RSVPs per event:** no "All Events"; always one event (`?event=` or the first); Clear filters keeps the event.

**Agenda:** new sidebar page `/dashboard/agenda` â€” event picker + the same AgendaPanel as the Schedule tab.

Portal type-check passes; none of this seen in a browser yet.

---

## 7h. Venue map in Create / Edit Event (2026-10-31)

`components/common/venue-map-picker.tsx` on the Venue step: Google map, click / drag the pin, Use My Current Location,
Remove Pin, search box (Places API New, optional). Fills venue_lat / venue_lng; name, address and map link only when
empty. Key = the mobile app's Google Maps key via `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` (set in the portal's local
.env.local; documented in .env.example; must be added on Vercel).

**Blocker found (tested in headless Chromium):** that key's Google project does NOT have the Maps JavaScript API
enabled -> `ApiNotActivatedMapError` ("This page didn't load Google Maps correctly"). Places API (New) is blocked
by the key's API restrictions; Geocoding not enabled. The key has no app restriction (server calls are refused only
for "not activated"). To make the map work: enable Maps JavaScript API (+ Places API (New) for search) in Google
Cloud and allow them in the key's API restrictions â€” or use a separate web key with an HTTP-referrer restriction.
Until then the Venue step still takes typed latitude / longitude.

---

## 7i. Splash Screen off the web; Invitation Card pages like the app (2026-10-31)

- **Splash Screen removed from the Client Portal:** sidebar entry, Edit Event hub row, the `/dashboard/splash-screens`
  pages and `hooks/use-splash-screens.ts` deleted. It stays in the mobile app; the backend API is untouched.
- **Edit Event â†’ Invitation Card** now follows the app's Design pages: 1 Choose a Template Category (style tiles with
  counts) -> 2 Choose a Template (All / Color / Image / Gradient / Custom tabs, grid, Change Category) -> 3 Your Image
  (custom templates only; skipped otherwise, both directions; required picture checked here) -> Preview (components +
  live card, Save). **Card Settings** (primary / secondary colour, QR style) opens from a button on the Preview and
  returns with Done / Back to Preview. Page constants S_DESIGN, S_TEMPLATES, S_CUSTOM_IMG, S_CARD_SETTINGS, S_PREVIEW.
- Portal type-check passes; not yet seen in a browser.

---

## 7j. Create Event order + fit view (2026-10-31)

Steps now: 1 Event Type, 2 Basic Details, 3 Date & Time, 4 Venue, **5 Mobile Splash Screen (EMPTY placeholder â€”
Jamal: "just an empty screen"; nothing saved)**, 6 Menus, 7 **Organizer Details** (renamed from Organizer
Settings), 8 Review, 9 Event Created. **Settings step removed.** Fit view: Basic / Date / Venue / Organizer use
the full card width in two columns (Venue: map left, fields right); the stepper no longer forces a 680px minimum.
Edit hub: "Mobile Splash Screen" row shows Soon; "Organizer Details" renamed. The venue pin also fills venue name /
address / landmark like the app (Google geocoder, OpenStreetMap fallback).

## 7k. Live check + Create Event screenshots (2026-10-31)

- Pushed (no Co-Authored-By): portal `5a0aa72`, backend `aed9eef`. Pushes go out under the GitHub login
  saved in Windows Credential Manager (`Jamal2426`), so no sign-in window appears.
- Live V2 portal (`eventmanagementclientv2.vercel.app`) checked in a headless browser: `/login` Mobile OTP
  sign-in works end to end (so the 4 missing `website_clients` columns are now on live `event_v2`).
- Screenshots of every Create Event page are in `D:\Jamal\Eveninvit_2\screenshots\create-event\`
  (01 Event Type ... 08 Review, 10 Edit Event hub, 11-14 Invitation Card: category, template, preview,
  card settings). Taken through Edit Event -> all steps on Ismail's event #34 without saving, because
  Ismail's Basic plan is at its limit (2 events allowed, 6 created) and `/events/create` shows
  "Event limit reached". Step 9 "Event Created" needs a real create on an account under its limit.

---

## 7l. Create / Edit Event â€” Jamal's review fixes (2026-11-02, portal only, no backend change)

- Title "New Event" / "Edit Event"; header **New Event** button hidden on `/events/create` and `/events/:id/edit`.
- Step description now sits under the active step in the stepper (no "Step N" block in the card).
- **Exit** asks on new AND edit: Save as Draft (new / draft events; toast "Draft saved successfully.") or
  **Save Changes** when editing a live event (never unpublishes it), Exit, Keep Editing.
- Step 1: home templates in a slider with left / right arrows.
- Step 2: order Title, Tagline, Short Description, Groom/Bride, Event Status; photo in its own column + size note.
  ALL mandatory now (tagline, description, first host; second host for wedding-type).
- Step 3: red "* The event date cannot be changed after it is created."; a saved time zone not in the list
  (e.g. the app's long India name) is now offered, so the box no longer shows empty.
- Step 4: "Step 1 (Search on Map)" / "Step 2 (Want to Edit)"; own search box + Search button (Google geocoder,
  OpenStreetMap fallback â€” the Places autocomplete was dropped, Places is blocked for the key); taller map;
  "(Optional)" labels removed.
- **Step 5 Splash Screen built** (`_components/splash-step.tsx`, `hooks/use-event-splash.ts`): background
  Image / Gradient (linear|radial, 5 directions, start/end) / Color (presets), invitation parts with switches,
  animation Fade / Zoom / Slide / Particle, music (MP3 â‰¤ 5 MB, play), live phone preview. Saved to the existing
  `/client/splash-screens` row of the event AFTER the event save, only if touched or already existing.
  Web-only values live in `background_config` (gradient_*, animation, music_*). âš  The mobile app does not yet
  play animation / music or draw the web gradient/image â€” it renders its splash from the invitation design.
  Edit hub row "Splash Screen" now opens `?section=splash`.
- Step 6 "App Menus": panel descriptions (Additional = switchable, Default = can't be disabled).
- Step 7: **Organizer Photo** (required, square crop) â†’ `events.organizer_image` (already accepted by the API).
- Review: cards in step order â€” Event Type, Basic, Date & Time, Venue, Splash, App Menus, Organizer.
- **Mandatory fields = the mobile app's rules** (Jamal): Basic = title, tagline, description, photo, and
  Groom + Bride on wedding-type only (other types' hosts optional â€” to be decided later); Date = all four, end
  not before start; Venue = map pin + name, address, landmark, map link (http/https); Organizer = hosted by,
  number, email, footer note (+ organizer photo, from the web design â€” the app has it optional).
- Type-check passes; not yet seen in a browser; not committed.

## 7m. Create / Edit Event â€” round 2 (2026-11-02)

- **Fit view:** tighter card padding, gaps and inputs (h-10); map 340px (400 on xl); smaller splash preview.
- **Time zones from the API:** the wizard uses `/client/event-options` â†’ `timezones` (the app's list);
  default = "(GMT +05:30) India Standard Time (Mumbai, Kolkata, New Delhi, Colombo)".
- **Crop like the app:** `image-crop-dialog.tsx` now has a primary title bar, dark crop area with grid,
  rotate left/right + zoom (rotation-aware export; new `shape` prop, avatars stay round). Shapes as in the
  app: event photo **1:1** (was 16:9), organizer 1:1, venue 16:9.
- **Landmark â†’ "City"** (same column `venue_landmark`); the map pin now fills the town/city.
- **Venue photo â€” REMOVED (Jamal, 2026-11-02).** The auto photo needed Google Places photos, which need a
  billing account (card) on the key's Google project â€” not available. Removed: the Venue Image field and the
  auto-fetch in the wizard, `GET /client/venue-photo`, `services/venuePhoto.service.js`. The `venue_image`
  column stays (old events keep their photo; the wizard still re-sends the loaded value on edit). Same removal in
  the V1 app's Create Event (Venue Image section). Backend change â†’ needs a V2 backend push.
- **Guests module: spacing tightened** (all guest pages: page gaps, card padding, 20px title, table rows).
- **Add Guest = the app's form** (`guests/_components/guest-form.tsx`): Full Name * (kept whole as first_name),
  Mobile Number * (country code + per-country check), Group * ("Create a group first" when none), Email (Optional),
  Note (Optional), "x / y guests used" line, hint "More details â€¦ with Edit Guest". Toasts: "Please fill all
  mandatory fields." â†’ mobile check â†’ "Please enter a valid email address.". Edit Guest keeps the full form
  (First Name *, Phone *, rest optional) like the app's Edit. The list's group filter is pre-chosen (?group=).
  Portal only, no backend change.
- **RSVP Edit = the app's Edit Response** (`rsvps/[id]/edit/rsvp-edit.tsx`): Response Status * (Attending / Not
  Attending / Maybe), Number of Guests 1-50 (hidden for Not Attending; sent as 1), Special Requests, Participant Name
  (read-only), Phone Number * (country code + check; sent as dial_code + mobile â€” the server already accepts it and
  refuses a number another participant has), Internal Note. Meal preference + Reset removed (the app has neither).
  Toasts: "Please select an RSVP response." / "Please enter a valid mobile number.". RSVP list/detail: 20px titles,
  doubled page padding removed.
- **NEW web Participants module** (`/dashboard/participants`, sidebar entry gated by plan menu slug `participants`):
  event picker, "x / y participants" plan line, tabs All / Active (has_joined) / Pending with counts, search, rows
  (photo, name, phone, relation â€¢ side, members, status), â‹® View Details (â†’ /dashboard/rsvps/:id) / Edit / Change Photo
  (crop 1:1) / Remove. Add Participant â†’ Add from Guest (this event's guests, "Added" when already a participant) or
  Add Manually. Form = the app's (`participants/_components/participant-form.tsx`): Photo, Title *, First Name *,
  Last Name, DOB, Email, Phone *; RSVP: Number of Guests (Add only), Food Preference, Groom/Bride Side *, Relation *;
  Company; Add More Details (address + location pickers, Table Number, Notes, Special Requirements). Toast "Please
  complete all required fields.". Hooks: `hooks/use-event-participants.ts` (existing /client/participants API, no
  backend change). NOT built (not saved on the server in the app either): Block, Show in Participant List.
- **Guests / RSVPs / Participants moved INSIDE the event** (Jamal, 2026-11-02): event view tabs = â€¦ Family, Guests,
  RSVPs, Participants, Settings â€¦; each opens its own page `/dashboard/events/:id/{guests,rsvps,participants}` with
  `EventMiniCard` (thumbnail, status, name, date/time, venue, Back to event). Guests page = Jamal's screenshot: title +
  Add Guest + Manage Group, event card, 5 tiles in one row, All Groups / search / Filters / **Import** / Export, status
  tabs, table full width (right rail removed). List code moved to `guests/_components/guests-view.tsx`,
  `rsvps/_components/rsvps-view.tsx`, `participants/_components/participants-view.tsx` (event fixed; event pickers gone).
  Old `/dashboard/{guests,rsvps,participants}` forward to the event page (`?event=`) or My Events. Sidebar entries
  removed; plan gate kept via `EVENT_SECTIONS` in lib/navigation.ts (sectionForPath + event tabs hidden when the plan
  lacks guests / rsvp / participants). Save / Cancel / Back on guest, participant, RSVP and import pages return to the
  event page. Also: Edit Venue map now moves to the saved pin when the event loads; RSVP filters on one row;
  breadcrumb "RSVPs". Portal only.
- **Event view tab "Schedule" renamed "Agenda"** (value `agenda`; old `?tab=schedule` links still open it; Edit Event hub
  Agenda card â†’ `?tab=agenda`). Data note: event 34 agenda rows are dated 2026-10-25/26 while the event is now
  2026-11-25/26 (event dates moved after the agenda was made) â€” old rows sit outside the event; new ones are refused.
- **Music â‰¤ 1 minute** (checked in the browser before upload) and < 5 MB.
- **"Always included"** text removed from Default menus.
- **Phone = the app's rules everywhere** (`lib/phone.ts` + `components/common/phone-input.tsx`, libphonenumber-js
  added): all countries (India first, searchable), per-country digit limit, mobile-number check, trunk 0 dropped.
  Used in: wizard Contact Number, Guest form, Settings â†’ Profile, Family member, Event Settings contact.
  Event contact numbers stay one string "+91 98â€¦" (as stored before).
- Type-check passes; not seen in a browser; nothing committed.
- **Fit view, round 2 (laptop ~1366 px):** smaller header + stepper; Basic = 3 columns on xl (text | hosts +
  status | 230px photo, size note folded into the hint); Venue = map | 2-column fields; Organizer = 2Ã—2 fields |
  220px photo; Splash = Background, then Invitation Menu | Animation + Music; menu rows py-2; Review 3 per row;
  dashboard layout padding pt-4/pb-4 (all pages).

## 7n. Venue search finds the place NEAR you (Jamal, 2026-11-03, portal only, no backend change)

- Bug: searching "JK Mahal" pinned the one in Chennai, not the one nearby. The search sent only the text (Google
  geocoder / OpenStreetMap, no location) â†’ the best-known match won; the map also opens on Chennai.
- `venue-map-picker.tsx`: every search is biased to the person's location (asked once on the first search;
  quietly read on load when already allowed; also set by Use My Current Location), else to the map's centre.
  Order: Google Places (New) text search (50 km bias, gives the venue name) â†’ Google geocoder (bounds) â†’
  OpenStreetMap (viewbox around you first, then anywhere). Without Places it also searches "<text>, <your town>"
  (town read from your location) â€” OSM only knows the Chennai JK Mahal, so the bare name alone can't find a
  nearby one. Results sorted nearest first; several â†’ a pick list
  with name, address, distance; one â†’ pinned straight away. With location already allowed and no pin, the map
  opens on you instead of Chennai.
- Type-check + lint pass; not seen in a browser; nothing committed.

## 7o. Review step + breadcrumb + V2 APK (Jamal, 2026-11-03)

- **Review â†’ Event Type:** "Home Template" shows the template's name, and the card draws the chosen home
  template (`HomeScreenPreview` sm: image, colours, names, date, the menus that are on).
- **Review â†’ App Menus:** under "Menus on N", every menu that is on, numbered, in the app's order (2 columns).
- **Breadcrumb:** an event id in the path (`/events/36/â€¦`, `/messages/notification-templates/36`) shows the
  event's NAME (`useClientEvent`, same cached query as the pages); the id shows only until it loads.
- **V2 app â†’ V2 backend** (open item 2 done): `AppConfig` default + `.env.prod` =
  `https://event-management-admin-backend-v2.onrender.com/api/v1`.
- **V2 APK:** release arm64 â†’ `Documents\EventInvite_Mobile_Build\V2\20261103_Event_Invite_V2.apk` (51.2 MB, V2 backend).
- **Every participant is also a guest** (same change as V1, files copied): `clientGuest.ensureEventGuest` used by
  `guestRegistration.join` + `clientParticipant.createParticipant` â€” the event's guest with that mobile is linked
  (host's name kept), else one is created under the name given. Max Guests full â†’ join / Add Participant REFUSED
  (Jamal's choice). No DB change; old participants not back-filled. Needs a V2 backend push.

## 8. Open items

1. ~~Live `event_v2` missing 4 `website_clients` columns~~ â€” fixed (OTP login works on live, 2026-10-31).
   **V1's live DB still has the gap** â€” run `apply-client-personal-address.js --prod --apply` in the V1
   folder before V1's next deploy.
2. **Mobile app â†’ V2 backend.** `AppConfig` still defaults to the V1 Render address
   (`event-management-admin-backend.onrender.com`). Switch it to the V2 backend, then build.
3. **OTP delivery for V2.** `OTP_ACCEPT_ANY=true` means anyone who knows a registered mobile
   number can sign in. Needs `MSG91_*` set on the V2 Render service, then switch it to `false`.
4. **Render free plan sleeps.** First request after a quiet spell takes ~30 s.
5. **Client login end-to-end in a browser** (Public Website â†’ Mobile/Email tab â†’ Client Portal)
   with the V2 settings above.
6. **Google redirect URI** for the V2 backend (if V2 keeps Google login).
7. **Home Screen Templates â†’ mobile app** wiring.
8. **Re-run the fixed Home Screen seeder on live** (first run skipped every template):
   `NODE_PATH=D:/Jamal/Event_Management_Admin_Backend/node_modules node src/database/seeders/home-screen-templates.seeder.js --prod --apply`
9. **Venue map key:** set `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` on Vercel (V2 portal) to the new web key
   "Web Maps (Client Portal)" (Maps JavaScript API; Places API (New) + Geocoding API optional) and
   replace the app key in local `.env.local`.
10. V2 folders have **no `node_modules`**. To run scripts there before `npm install`:
   `NODE_PATH=D:/Jamal/Event_Management_Admin_Backend/node_modules`. V2's backend also uses
   port 5001, same as V1 â€” stop V1 before running V2 locally.

---

## 9. Working rules for this repo

- Commit messages: the message only, no Co-Authored-By line.
- Production order for any migration: run the tool with `--prod --apply` **before** pushing the backend.
- Don't start dev servers or delete `.next` while they run.
- Don't change `EVENT_QR_SECRET`.

## 7p. Guest limit full â†’ waiting list (Jamal, 2026-11-03) - DB CHANGE
- Same as V1 session.md "Guest limit full â†’ WAITING LIST": QR joiner waits on `event_participant_waitlist`,
  host gets in-app + push "N participants are waiting â€¦ please upgrade your plan", a 5-minute job lets them in
  oldest first when there is room; app shows `WaitingListScreen`. Organizer Add Participant still refused when full.
- ORDER: `node src/database/tools/apply-participant-waitlist.js --prod --apply` (V2 DB) BEFORE pushing the V2 backend.

## Guest status: only RSVP Yes = Confirmed (Jamal, 2026-11-03) - backend only, no DB change
- `clientGuest.statusSql` for a guest who JOINED: RSVP Yes (or accepted) -> Confirmed; No -> Declined; Maybe or
  not answered yet -> Pending (was: anything but No/Maybe -> Confirmed). Event with RSVP OFF (join writes
  rsvp_status invited + no answer, nobody is asked) -> joined = Confirmed. Not joined: Added / Invited / Pending
  unchanged. Guest list + stats queries run locally. Push backend (V1 + V2).
- **Waiting list table APPLIED (2026-11-03):** V1 local + V1 live (event_) + V2 live (event_v2). Local end-to-end test passed (full -> waiting #1 + host notice; re-join keeps place; room -> job admits, participant + guest made, Welcome sent; test rows removed). Next: push backend.
- **Event list: Duplicate â†’ Add Guest (Jamal, 2026-11-03):** each event card's Duplicate button is now **Add Guest** â†’ `/dashboard/guests/add?event=<id>` (Add Guest for that event, guest-limit gate as usual). Portal only.
- **Event Details hero compact (Jamal, 2026-11-03):** landscape invitation 230Ã—130 on the left; status badge + #EVT code on one line, name 20px, fact chips (date/time, venue + CITY, category) one line each with full text on hover (was a square 206Ã—200 tile and three tall boxes with the full address). Portal only.

## 7q. V2 app = its own Android app (Jamal, 2026-11-03)
- applicationId com.eventinvite.app -> **com.eventinvite.app.v2** (namespace / Kotlin package unchanged), launcher
  name **Event Invite V2** -> installs NEXT TO V1. FileProvider authority already ${applicationId}-based.
- google-services.json: a 2nd client for com.eventinvite.app.v2 COPIED from V1's (same Firebase app id) so the build
  passes. TODO: register com.eventinvite.app.v2 in Firebase (project eventinvite-61656) + add release SHA-1, put the
  new google-services.json here and update lib/firebase_options.dart android appId â€” until then V2 push may fail.
  iOS bundle id unchanged.
- Portal Edit Event hub: still NO page for **Wed Wishes, Live Streaming, Social Links** (app has them).

## 7r. Wed Wishes, Live Streaming, Social Links in the portal â€” like V1 app (Jamal, 2026-11-03) - portal only
- New tabs on the event page (+ Edit Event hub cards now link to them): **Wed Wishes** (`wishes-panel.tsx`),
  **Live Streaming** (`live-panel.tsx`), **Social Links** (`social-links-panel.tsx`); hooks `use-event-engagement.ts`.
  Same endpoints as the app (/client/events/:id/wishes, wish-settings, wish-filter, /client/wishes/:id[/block];
  live-stream-types[/reorder], live-streams[/cover], /client/live-streams/:id; social-links[/reorder|/icon]).
- Wed Wishes: tiles Total / Visible / Hidden / Blocked participants / Flagged (click = filter), All/Visible/Hidden,
  search, cards (avatar, audience, Organizer Post, Hidden/Blocked/Flagged pills, text, image/video, likes), â‹® Hide /
  Hide all from participant / Show / Mark as Reviewed / Message participant / Block-Unblock / Edit / Delete, New Post
  (name, Wish To, message, photo/video), Settings (6 switches + Content Filter words, auto-hide, notify).
- Live Streaming: Show in Event App, tiles Total / Live Enabled / Disabled, search + category filter, streams grouped
  by category (cover, platform badge, date, time, Watch, enable switch, edit, delete), Add Category dialog (add,
  rename, delete with stream count, move up/down), Add/Edit Live Stream (cover upload 2MB, category, platform, title,
  link, date within event, time, description, enabled).
- Social Links: Show in Event App, presets Instagram/Facebook/X/YouTube (Not added yet / remove link) + custom links
  (icon upload 1MB), per-link show switch, move up/down, add/edit (Open in External App, Show in Event App).
- tsc + eslint clean; backend list responses checked (fields match). Not yet clicked through in a browser.
- V2 APK with new package: Documents\EventInvite_Mobile_Build\V2\20261103_Event_Invite_V2_pkg.apk (51.2 MB).

## 7s. Portal Agenda rebuilt to match the V1 app exactly (Jamal, 2026-11-03: "like the other modules, nothing special")
- `agenda-panel.tsx` rewritten (used by the event's Agenda tab AND the sidebar Agenda page): + Add, pills All + one per
  event day (d MMM), numbered cards (primary circle, title, "date, time", edit, delete). REMOVED the "Show in Event App"
  switch (the app removed it 2026-10-13) and the extra Date & Time box on the Agenda tab.
- Card tap -> Agenda Details (date, time, location, description, Gallery images; Edit / Delete; Actions: Duplicate
  Agenda, Move to Another Day = Day 1..n, multi-day keeps its length).
- Add / Edit ("Add" / "Edit"): Agenda Title * 100, Description 200, Date = an event day (Start/End Date only when
  editing a multi-day item), Start / End Time, "Ends after midnight", Location (Main Hall), Agenda Image up to 10
  (2MB, /agenda/media). Same checks + "Session Time Overlap" / "Possible Duplicate Session" (Create Anyway / Change
  Time / Cancel). Add ends on "Agenda Added Successfully!" (Add Another / Back to Agenda List).
- Hooks: useDuplicateAgendaItem, uploadAgendaImage; useSaveAgendaItem takes `done` toast. tsc + eslint clean.

## 7t. Portal modules made the SAME as the V1 app (Jamal, 2026-11-03) - portal only, no backend change
Jamal: "just like the app, nothing special". Module by module:
- **Live Streaming**: removed the extra "Show in Event App" switch. Added Live Stream Details (cover + LIVE, title,
  category, platform, date, time, link + copy, description, Watch Live, Edit / Share / Disable-Enable) and Share Live
  Stream (QR code, Copy Link, WhatsApp, Email, Share QR Code = PNG download). Categories list shows each cover.
- **Social Links**: removed the "Show in Event App" switch and the per-row Show switch (the app has it only in the form);
  a hidden link is marked "Hidden". Added Social Link Details (URL + copy, description, Display Order, Open in External
  App, Show in App, Created On, Last Updated, Edit / Delete).
- **Family**: removed "Show in Event App"; Family Settings moved behind the âš™ icon; header "Manage family members for
  your event"; â‹® = Edit / Change Photo (straight to the picker) / Delete; order by DRAGGING a card (arrows removed);
  Family Details (Relation, Side, Phone, Email, Date of Birth, Added On, Notes, Edit / Delete); "Family Member Added /
  Updated Successfully!" (Add Another / Back to Family List).
- **Gallery** (rebuilt): Gallery Categories (search, list / cards switch, cover + name + item count, â‹® Edit / Delete,
  none on Gallery; Add Category: Name *, Description, Cover Image, Display Order; result page) â†’ a category's media
  (back, name + count, grid / list; tap = View Full Screen, Edit Media [Show in Event App; video Title, Description,
  Change Cover], Move to Another Category, Reorder Media [drag + Save Order], Select, Download, Remove from Gallery;
  select mode: Cancel Â· N items selected Â· Select All Â· Remove). Upload Media (several, Crop for photos = frame starts
  around the whole photo, "Modified" mark, plan counts checked first, one by one) and Upload Short (â‰¤ 1 min / 10 MB
  checked in the browser, Remove Audio, background music file + start second, cover, album, Title *, Description â†’
  POST /gallery/shorts; "Upload Successful": View Gallery / Upload More). REMOVED the "Plan limits" card and captions.
  Not possible in a browser without a backend change: TRIMMING a longer video to 1 minute (the app cuts it on the phone).
- **RSVP Settings**: removed "Enable RSVP" (always on, sent as true); added "Allow Food Preference"; switches renamed and
  ordered as the app (Allow Number of Guests, Allow Food Preference, Allow to Specify the Relationship, Allow Special
  Requests); Response Options + Response Deadline kept (the app has them); Save + Preview (the guest form as set).
- **Participants Settings**: Attendance Status removed (server forces it off); Mobile and Email added.
- **Contact Person** (was "Organizer Contact"): Full Name *, Designation / Role *, Mobile *, WhatsApp (+ Same as
  mobile number), Email *, Address / Base Location, Preferred Contact Time * (from / to), Languages (12, as the app),
  About * (300). Sent as the app does (designation, whatsapp, time_from, time_to, languages, about).
- Hooks: types updated (allow_food_preference, participant mobile/email, contact fields, gallery item title /
  description / is_short, category sort_order/position); new useReplaceGalleryCover, useUploadShort; family save
  takes a partial body + `done` toast.
- tsc clean; eslint: no new warnings (6 old ones in event-detail.tsx). Not yet clicked through in a browser.

## Upload Short TRIM (web) + full browser test (Jamal, 2026-11-03)
- Backend (V1 + V2, same files): `utils/videoProcess.trimVideo(buffer, start, end)` (ffmpeg, re-encode H.264/AAC MP4,
  throws on failure); `clientGallery.uploadItem` cuts a short first when `trim_start`/`trim_end` are sent (â‰¤ 60 s kept),
  then every check sees the cut clip; shorts upload limit raised to MAX_SHORT_SOURCE_BYTES = 50 MB (the cut must still
  fit 10 MB). Local test: 90 s portrait â†’ 30 s in ~2 s, still portrait. No DB change. Needs a backend push.
- V2 portal Upload Short: trim bar (two handles, â‰¤ 1 min, preview loops the kept part), landscape refused (server rule),
  sources up to 50 MB; `useUploadShort` sends trim_start / trim_end. Needs a portal push.
- Full live browser test of the V2 portal (test client #53 qa.portal@eventinvite-test.com, Basic): every module form
  filled â†’ saved, real uploads (photos + crop, short with music), wishes content filter, Create Event 9 steps. All pass,
  0 page errors; saved values checked via the API. Screenshots: Documents\EventInvite_Portal_Test\2026-11-03.
  Tool: V2 backend src/database/tools/create-test-client.js.

## 7u. Agenda = Jamal's web design (2026-11-04) - portal only
- `agenda-panel.tsx` rebuilt to the mockup ONLY: Event Agenda + Export Agenda (CSV) + View Agenda (Guest); day cards
  ("Mon, 10 Nov 2026 Â· N Sessions") + Add Date (another event day); the day: Total Sessions / Total Overlap Groups,
  timeline (time Â· dot Â· card with Edit / Delete), overlapping sessions wrapped in a purple "Overlap Sessions (n)" box;
  right: Add / Edit Agenda Session (Date, Start, End, Title 100, Description 200 = DB column; Clear / Save Session).
  Location / images / details / duplicate / move / overlap popup / success page not in the design â†’ not shown
  (an item's location and images are kept as they are). Checked in a browser (local portal + live V2 data).

## 7v. Family = Jamal's web design (2026-11-04) - DB CHANGE (V2 only)
- Portal `family-panel.tsx` rebuilt to the mockup: "Event Family"; Family Overview tiles (Total, Bride Side, Groom Side,
  Visible Groups = sides with a visible member); tabs All Members / Bride Side / Groom Side / Close Family (relation is
  father, mother, brother, sister, son, daughter, husband, wife, grandparent) / Hidden; search; Sort by Display Order / Name /
  Relationship / Recently Added; collapsible "Bride Side Family (n)" / "Groom Side Family (n)" cards; row = photo, name
  (+ "Key" badge), relation, side pill, "#n Display Order" (place WITHIN the side), Visible / Hidden, app note, Edit / Delete;
  10 per page. Right: Add / Edit Family Member â€” Family Side *, Member Name * (one field -> `name`), Relationship *, Photo
  (drag-drop, PNG/JPG/WEBP â‰¤ 5 MB, square crop 500 px), Mobile (optional), Display Order * (moves the member to that place
  in its side via /reorder), Notes, Visibility * (Show in App / Hide from App), Highlight as Key Family Member; Clear /
  Save. Family Settings kept behind a âš™ button. Removed (not in the design): drag reorder, Family Details, Change Photo
  menu, success page, Title / Last Name / Email / DOB fields (an edited member keeps them).
- Backend (V2): `event_family_members.is_visible` (default 1) + `is_key` (default 0). Model, `clientFamily.service`
  (owner gets both; participant gets is_key, list leaves hidden members out, hidden profile = 404; body accepts both).
  Migration `migrations/sql/20261104-family-visibility.sql`, tool `tools/apply-family-visibility.js`, `initial_setup.sql`.
  LOCAL event_v2 applied; service test 7/7. Portal treats a missing is_visible as visible (safe if the portal ships first).
  The V1 app / V2 app do not show the Key badge yet.
- ORDER: `node src/database/tools/apply-family-visibility.js --prod --apply` (live event_v2) BEFORE pushing the V2 backend;
  then push the portal. tsc + eslint clean; not yet seen in a browser.

## 7w. Module kit + Guests = Jamal's web design (2026-11-04) - DB CHANGE (V2 only)
- Designs: `Downloads\20261103 Wedding Organizer Mobile App UI` (Agenda, Family, Guests 2 + 7 actions, Participants,
  RSVP, Wishes, Gallery). Rule (Jamal): build repeated parts ONCE as shared components and reuse them.
- **Portal module kit** `src/components/module-kit/` (index.ts): tones (one colour table for pills / icons),
  layout (ModuleHeader, OverviewCard + StatTile, ListCard [collapsible], FormPanel, SplitLayout, Notice), filters
  (CountTabs, SearchBox, SortSelect, Toolbar, Pager + pageWindow), people (PersonAvatar, PersonCell, PersonSummary,
  StatusPill, StarBadge), form (FormField, FieldNote, SideNote, CharCount, NumberStepper, ChoiceRadio, SwitchField,
  CheckChoices, PhotoDropzone = drag-drop + square crop + upload), sheets (ActionSheet = slide-in panel, DetailSection /
  DetailRow, InfoGrid, DeleteSheet = cannot-be-undone + affected data + reason + "I understand", RowActions = â‹¯ menu).
  Family and Agenda now use it (same look as 7u / 7v).
- **Guests page** (`guests/_components/guests-view.tsx`, `guest-fields.tsx`, `guest-actions.tsx`): Event Guests +
  Guest Overview (Total, Invited = not "added", Confirmed, Pending RSVP = invited + pending), tabs All / Bride Side /
  Groom Side / VIP / Hidden, search (name, email, mobile, company, relationship), Sort (name Aâ€“Z / Zâ€“A, recent, oldest,
  invite count), Guest List table (photo + VIP, relationship, side, invite count, RSVP status, app visibility, â‹¯), 10 per
  page. Right: Add Guest (Guest Type, Name, Mobile, Email, Relationship, Family Side, Invite Count stepper, Address ->
  address_line1, Notes, Photo, RSVP Required, Visibility, Mark as VIP, Send Invitation via WhatsApp / Email / In-App).
  Save with channels = invite (invited_at + channels) and a toast button opens WhatsApp (wa.me) / Email (mailto) with the
  message. â‹¯ panels: View Guest, Edit Guest, Send Invitation (channels, message template presets, Send Now; Schedule
  Later shown "soon"), View RSVP Response (the participant's answer; "No response yet" when not joined), Mark as VIP
  (enable, category, label, where to highlight), Hide Guest (reason + internal note; Show Guest = straight back), Delete
  Guest (DeleteSheet; the reason is not stored). Header keeps Import / Export / Manage Groups. Removed: group filter,
  bulk checkboxes. The name is saved whole in first_name (last_name cleared), like the app's form.
- **Backend (V2):** `guests` + guest_type, side, invite_count, rsvp_required, is_visible, hidden_reason, hidden_note,
  is_vip, vip_category, vip_label, vip_highlight (JSON), invite_channels (JSON), invite_message. Migration
  `migrations/sql/20261104-guest-design-fields.sql`, tool `tools/apply-guest-design-fields.js`, model, initial_setup.sql.
  `clientGuest.service`: designFields() on create/update (optional â€” the app's form keeps defaults), list filters
  side / vip / visibility + sort, stats bride / groom / vip / hidden, getGuestById adds `rsvp`, bulk `invite` keeps
  { channels, message }. `guestRegistration.participantsDirectory`: a participant whose guest is hidden is left out for
  OTHER participants (host and the person still see it); VIP with "app directory" ticked carries is_vip + vip_label.
  LOCAL event_v2 applied; tests 19/19 (create, VIP, hide/show, tabs, search, stats, invite, rsvp, directory).
- tsc + eslint clean on everything changed; not seen in a browser (no dev server per repo rule).
- ORDER: `apply-family-visibility.js --prod --apply` + `apply-guest-design-fields.js --prod --apply` (live event_v2)
  BEFORE pushing the V2 backend; then push the portal.
- Next (same kit): Participants, RSVP, Wishes, Gallery.
- **APPLIED to live event_v2 (2026-11-04):** apply-family-visibility + apply-guest-design-fields (`--prod --apply`, re-check
  shows all columns). Run from the V2 backend folder with `$env:NODE_PATH = "D:/Jamal/Event_Management_Admin_Backend/node_modules"`
  (PowerShell) â€” V2 has no node_modules. Next: push V2 backend, then the portal.

## 7x. Agenda fixes (Jamal, 2026-11-04) - portal only
- Session card = the mockup's speech-bubble card (rounded, small pointer towards the timeline dot).
- Date field opens a CALENDAR (kit `DatePickerField` / `DayCalendar` in module-kit/date-field.tsx; only the event's days
  can be picked). "+ Add Date" opens the same calendar with the event days that have no session yet.
- "Unable to add another session on the same date": the backend allows it (tested: 3 sessions, same date, 2 at the same
  time). The page now has "+ Add Session" on the day header, keeps the form on that day after a save (empty, title
  focused), and a day card click moves an unsaved new session to that day. Live V2 portal still has the OLD agenda
  until the portal is pushed.

## 7y. Guests / RSVPs / Participants inside the event page + RSVP & Participants = web design (2026-11-04) - DB CHANGE (V2)
- **Event page tabs:** Guests, RSVPs and Participants now open IN the event page like Family (`?tab=guests|rsvps|participants`,
  kept in the URL). `/dashboard/events/:id/{guests,rsvps,participants}` forward there, so every old link / Save / Back still
  works. Tab bar = `events/[id]/_components/scroll-tabs.tsx`: one row, scrolls sideways (wheel / swipe / â€¹ â€º buttons).
  The three views no longer draw their own event card.
- **RSVP Responses** (`rsvps/_components/rsvps-view.tsx`, `rsvp-actions.tsx`, hook `use-rsvp-board.ts`): 6 tiles (Total
  Invited, Responded + rate, Confirmed / Pending / Declined / Maybe % of invited), Export (CSV of the current filters), Send
  Reminder (pending guests, one WhatsApp tap each), "Show guests not invited yet", search + Status / Side / Source / Sort /
  Date range, tabs All / Confirmed / Pending / Declined / Bride / Groom / VIP / Hidden, Response List (guest + VIP,
  relationship, side, invite count, RSVP status, response type, attending count, meal, response date, source + app
  visibility, View or Send Reminder + â‹¯), right rail: RSVP Summary donut, Invitation Channel Breakdown, Recent Activity,
  Guest Response Notes. â‹¯ = View Response (RSVP Details / Guest Information / Activity), View Guest + Edit Guest (the Guests
  panels), Send Reminder, Mark as Confirmed / Pending / Declined (= Update RSVP Status: decline reason, attendance count, meal,
  response note, admin note -> guest note), Add Note (type, priority, previous notes; guest_notes), Hide Response, Delete.
  Backend: `clientRsvpBoard.service/controller`, `GET /client/events/:id/rsvp-board`, `PUT /client/rsvp-board/:guestId`,
  `PUT .../:guestId/hide`, `DELETE .../:guestId`. One row per event GUEST; the answer = their participant row when joined
  (written there), else the organizer's answer on the guest (new `guests.rsvp_*` columns). Delete Response clears the
  answer only (guest + participant kept). Test 17/17.
- **Participants** (`participants/_components/participants-view.tsx`, `participant-actions.tsx`): tiles Total / Active /
  Pending Access / Blocked, tabs All / Active / Pending / Blocked / Hidden, search, Sort (joined, name), list (photo,
  relationship, linked guest = VIP or side, mobile, invite / RSVP / access status, joined on, â‹¯). Panels: View, Edit (name,
  mobile, email, relationship, side, RSVP status, access Active/Blocked, notes, Visible in App, Send Invitation -> WhatsApp),
  Send Invitation, View RSVP Response, Block (reason, note, hide too) / Unblock, Hide (reason, note) / Show, Delete. Add
  Participant (from Guest / Manually) unchanged.
  Backend: `event_participants` + is_blocked, block_reason, block_note, blocked_at, is_hidden, hide_reason, hide_note
  (`migrations/sql/20261104-participant-access.sql`, `tools/apply-participant-access.js`). BLOCKED = every participant access
  check now has `is_blocked: false` (agenda, family, gallery, wishes, live, social, splash, contact chat, nearby, my events,
  event details, my RSVP, participant settings, check-in, QR profile scan) + join refuses ("You cannot join this event");
  blocked / hidden rows are left out of the app's participant directory for others. List: `access` (active/pending/blocked/
  hidden; with `access` sent and none matching, hidden rows are left out), `sort`, search on relationship; stats.access.
  Test 13/13.
- LOCAL event_v2 applied (guest rsvp_* + participant access columns). tsc + eslint clean; not seen in a browser.
- **PRODUCTION ORDER:** `apply-guest-design-fields.js --prod --apply` (adds the 8 rsvp_* columns) +
  `apply-participant-access.js --prod --apply` BEFORE pushing the V2 backend; then push the portal.
- **APPLIED to live event_v2 (2026-11-04):** apply-guest-design-fields (8 rsvp_* columns) + apply-participant-access
  (7 columns); re-check shows nothing missing. Next: push V2 backend, then the portal.

## 7z. Gallery = web design, PHASE 1 (2026-11-04) - DB CHANGE (V2)
- Designs: `Web Gallery Flow` (00 overview, 00 default view, 01 Create Folder, 02 Upload Media, 03 Edit Video/Shorts,
  04 Move files, 05 Create Album). Phase 1 built; Phase 2 = Create Album (slideshow: new table + builder + preview + app
  playback); Phase 3 = Edit Video / Shorts editor (animated text overlays need server-side ffmpeg rendering).
- Portal `events/[id]/_components/gallery-board.tsx` (event page Gallery tab now uses it; the old `gallery-panel.tsx` only
  lends MediaViewer, EditMediaDialog, ShortDialog): Gallery Overview (Create Folder / Upload Media / Create Album = "coming
  next" toast; tiles Images / Videos / Shorts / Folders / Albums + Storage Usage bar; drop zone -> upload page; folder cards
  with stacked cover, Default badge, counts per kind, â‹® Open / Upload Here / Edit / Delete; grid / list; Recent Uploads
  strip + View All). Folder view (breadcrumb, All / Images / Videos / Shorts, search, sort, grid / list, Multi-select +
  Move / Copy to Folder / Download / Delete, per-file â‹¯, Details panel: preview, details, Edit / Download / Move / View /
  Delete, 24 per page). Upload Media (folder select, Images / Videos / Shorts, queue with status / retry / remove /
  clear completed, one-by-one upload; Shorts = the existing trim + music Upload Short). Create / Edit Folder (name,
  description, cover via the gallery cover upload, Folder Type, Sort Order, Notes). Move / Copy Files sheet.
  Kit: PhotoDropzone takes an `uploader`.
- Backend: `event_gallery_categories.folder_type` (images|videos|shorts|mixed, default mixed) + `notes`
  (`migrations/sql/20261104-gallery-folders.sql`, `tools/apply-gallery-folders.js`). Folder list returns `counts`
  {images, videos, shorts}; uploads into a typed folder of another kind are refused; `POST /client/events/:id/gallery/bulk`
  {ids, action: move|copy|delete, category_id} (wrong-kind files skipped; copy = same stored file, counted against the
  plan's photo / video limits); deleting a copy keeps the file while another row uses it. LOCAL applied; test 7/7.
- **APPLIED to live event_v2 (2026-11-04):** apply-gallery-folders (folder_type + notes); re-check shows both there.
- **Create Album (Phase 2) built (2026-11-04):** table `event_gallery_albums` (name, description, cover, intro on/text/
  animation fade_slide_up|fade|zoom|typewriter, intro_seconds, music on/url/name, slide_seconds, slides JSON
  [{item_id, seconds}], show_in_app, sort_order) â€” `migrations/sql/20261104-gallery-albums.sql`,
  `tools/apply-gallery-albums.js`, model `EventGalleryAlbum`, `clientGalleryAlbum.service/controller`:
  `GET/POST /client/events/:id/gallery/albums`, `PUT/DELETE /client/gallery/albums/:albumId`,
  `POST /client/events/:id/gallery/albums/music` (MP3 â‰¤ 10 MB). Slides must be the event's gallery photos; a deleted photo
  drops out on read; participants (not blocked) read albums shown in the app. Portal: `album-builder.tsx` (Album Slides
  with Add Images picker / drag reorder / per-slide seconds / use as cover / remove; Album Settings; live Slideshow
  Preview with timeline + Album Summary; Preview Album full screen) + album cards (Play / Edit / Delete) on the Overview;
  hook `use-gallery-albums.ts`. The mobile app does not show albums yet.
- **Tested (2026-11-04):** backend service test 30/30 on LOCAL (folders, real image + ffmpeg video uploads, type refusal,
  counts, hide, bulk move / copy / delete with shared file, albums create / validate / music / participant read / delete,
  folder delete moves files to Gallery). Browser test (local backend :5001 + portal :3005, event #68, client 23) 12/12,
  0 console errors: sign in, Overview, Create Folder, Upload 2 photos, folder view + details, multi-select Move, Create
  Album with preview, save, play. Test data removed; servers stopped.
- Albums table on LOCAL and **live event_v2 (applied 2026-11-04, re-check OK)**.

## 8a. Event WORKSPACE â€” View Event opens in its own tab (Jamal's mockup, 2026-11-04) - portal only
- New route `/event/:id?tab=â€¦` (`src/app/event/[id]/layout.tsx` + `page.tsx`): same auth / plan / theme gates as the
  dashboard; its own sidebar = the event's sections (`components/layout/EventWorkspace/EventWorkspace.tsx` â†’ EventSidebar:
  Dashboard, Event Information, Agenda, Venue, Gallery, Family, Wed Wishes, Live Streaming, Social Links, Guests, RSVPs,
  Participants, Settings, Messages, Activity Log â€” plan-gated as before; Edit Event + Back to My Events at the bottom); the
  top bar (`Header left=`) shows the event (thumbnail, name + status, date, venue + city, category) and no New Event.
- Sections list + icons + status moved to `events/[id]/_components/event-tabs.ts`. `EventDetail` reads the section from
  `?tab=` (router.replace on change) and, with `workspace`, draws no header card / tab bar.
- **Overview renamed "Dashboard"** and redesigned to the mockup's 6 cards: Basic Information, Event Status, Quick Links,
  Date & Time, RSVP Summary (donut + Accepted / Pending / Declined), Region (Venue, Location, City, Map link â€” the event
  has no State / Country fields). The old Design card is gone from it.
- View Event (My Events) and the Dashboard home's event links open `/event/:id` in a NEW TAB. The old
  `/dashboard/events/:id` now forwards to `/event/:id` keeping `?tab=`, so every other link / Save / Back still works.
- tsc clean; eslint: no new warnings. Not yet seen in a browser.

## 8b. Every event page stays INSIDE the event workspace (Jamal, 2026-11-05) - portal only
- Bug: in View Event (`/event/:id`) â†’ Guests â†’ Manage Groups (also Add Guest, Import, RSVP details / edit, Add / Edit
  Participant, Send Message, Edit Event) opened the normal dashboard (`/dashboard/...`) and left the event tab.
- Copies under the workspace: `/event/:id/{edit, guests/add, guests/import, guests/groups[/add|/:groupId],
  guests/:guestId[/profile], rsvps/:rsvpId[/edit], participants/add, participants/:id/edit, messages/send}` â€” each
  file just reuses the dashboard page (`src/app/event/[id]/**/page.tsx`).
- `src/lib/event-workspace.ts` â†’ `useEventHref()`: inside `/event/:id` it turns a `/dashboard/...` link into its
  `/event/:id/...` copy (+ `event=<id>`); the lists (`/dashboard/guests|rsvps|participants|messages`) become
  `?tab=`. Outside the workspace links are unchanged. Billing, My Events, Create Event, Templates stay in the dashboard.
  Shared pages call `wsHref(...)` on every such Link / router.push.
- Workspace sidebar: links always go to `/event/:id?tab=â€¦` and a sub-page lights up its section (Guests for Manage
  Groups). The workspace now has the plan section gate too (`PlanSectionGate path=`).
- tsc clean; eslint no new errors. Not yet clicked through in a browser.
- Workspace sidebar footer REMOVED (Jamal, 2026-11-05): no "Edit Event" / "Back to My Events" at the bottom. Leave the
  event with **Exit Event** (top bar); Edit Event stays reachable from the event pages (Dashboard / Event Information).
- **Manage Groups rows (Jamal, 2026-11-05):** the â‹® menu is gone; **Edit** and **Delete** are buttons on the row (same
  style as the Guests table). Dropped with the menu: "View members" (the Guests page no longer filters by group) and
  "Send message to group" (Messages â†’ Send still does it).
- **Menu Settings in the workspace sidebar (Jamal, 2026-11-05):** "Settings" renamed **Menu Settings**; under it (chevron,
  open on its own page) RSVP Settings Â· Participants Settings Â· Family Settings Â· Wish Settings Â· Contact Person, each
  `?tab=settings&set=<key>`; Menu Settings alone shows all of them. RSVP / Participants follow the plan. Family and Wish
  Settings were dialogs inside their modules â€” now `SettingsShell` (module-ui.tsx) shows them as a dialog (âš™ still works)
  or inline (`FamilySettingsCard`, `WishSettingsCard`). List: `SETTINGS_PAGES` in event-tabs.ts. **Guests have no
  settings** (nothing on the server either) â€” asked Jamal what they should hold.
- **Edit / Delete out of the â‹¯ menu on RSVPs + Participants too (Jamal, 2026-11-05):** each row has Edit + Delete buttons
  (RSVP: Edit Guest / Delete Response; Participants: Edit / Delete Participant), â‹¯ keeps the rest. Guests table already
  had this (pushed in 897a46d).
- RSVP rows: the View / Send Reminder button removed from the row (Jamal, 2026-11-05) â€” both are in â‹¯ (View Response,
  Send Reminder). Row = Edit Â· Delete Â· â‹¯.
- **Loader covers the main content only (Jamal, 2026-11-05):** `PageLoader` now fills `#main-content` (the content box
  of the dashboard layout and of the event workspace layout, `relative`), spinner sticky in view; sidebar + top bar stay
  usable. GlobalLoader (queries / saves) portals into `#main-content` when the page has one, else full screen.
  `fullScreen` only for `app/dashboard/loading.tsx` (before the layout exists). New `app/event/[id]/loading.tsx` so a
  page change inside the workspace (Add Guest, Manage Groupsâ€¦) also covers the content only. Overlay z-40 = under
  dialogs / slide-in sheets.
- **REVERSED (Jamal, 2026-11-05): Edit + Delete live ONLY in the â‹¯ menu** on every list â€” Guests, RSVPs, Participants
  and Manage Groups (â‹¯ = Edit Group / Send Message to Group / Delete Group). No separate Edit / Delete row buttons.
- **RSVP Response List fits the card (Jamal, 2026-11-05):** `min-w-[1080px]` removed; body 11.5px, headings 10.5px and
  short (Guest, Relation, Side, Invites, RSVP, Response, Attending, Meal, Responded, Source / App â€” full name on hover),
  pills 10.5px, cells py-1.5 / pr-2, compact â‹¯. Horizontal scroll only as a fallback on narrow screens.
- **Workspace sidebar "needs 3 clicks" (Jamal, 2026-11-05) â€” cause:** opening a section starts its first data load; the
  GlobalLoader then laid a FULL-SCREEN overlay (fixed, z-9999) over the page INCLUDING the sidebar, so clicks during the
  load hit the overlay and did nothing; once the data arrived the next click worked. Fixed by the content-only loader
  above (the overlay now sits inside #main-content; the sidebar is never covered). Slow first loads on Render's free
  plan (~30 s after a quiet spell) made it worse.
- **Gallery photo limit 2 MB â†’ 5 MB (Jamal, 2026-11-05):** `MAX_IMAGE_BYTES` in `services/clientGallery.service.js`
  (the one place; upload route + portal Upload Media + app read it via usage `max_image_bytes`). Old portal
  gallery-panel check updated to 5 MB too. Video stays 5 MB, shorts 10 MB. No DB change â€” needs a V2 backend push.
  Covers (folder cover) follow the same constant. Wishes / agenda / live images have their OWN limits (unchanged).
- **Create Album: name not in the video (Jamal, 2026-11-05):** the player plays the intro only when Intro Text has
  text; it was empty (the text was typed in Album Name), so the video skipped the intro while the timeline / summary
  still showed "Intro 0:00 â€“ 0:05". Now the intro shows Intro Text, or the **Album Name when Intro Text is empty**
  (preview + saved `intro_text`); Intro Text no longer required; its placeholder says so. Portal only.
- **Album intro text OVER the cover image (Jamal's mockup, 2026-11-05):** the intro was white-pink text on a pink
  gradient; now the cover image fills the frame (slow zoom, dark gradient) with the intro text in white on top.
  No cover â†’ first slide; neither â†’ the old pink card. `PlayerAlbum.cover_image`; preview, Preview Album and Play
  (saved albums carry cover_image). Portal only.
- **Album slideshow: no lag / black gap between cover and the next image (Jamal, 2026-11-05):** the player mounted a
  slide's <img> only when its turn came (download + fade from black). Now every layer (intro/cover + each slide) is
  mounted up front (all images load at once) and the next one cross-fades (700 ms) over the last; the outgoing layer
  keeps its zoom so it does not jump. Controls bar z-10 above the layers. Portal only.

## 8c. Live browser test â€” Gallery / Album / Upload Short (2026-11-05)
Headless Chromium against the LIVE V2 portal + Render backend, account qa.portal (Basic), event #37 "QA Test Wedding".
Screenshots: `Documents\EventInvite_Portal_Test\2026-11-05_album_live` (+ `_run2`). Test data removed afterwards.
- PASS: Gallery Overview; Create Folder (Images); Upload 3 photos incl. a 3.5 MB one (5 MB limit live); a 5.6 MB photo
  refused; folder view + details; multi-select Move; Create Album (3 slides, Move Up, Use as Cover, intro with EMPTY
  text â†’ album name, MP3 upload, durations); preview intro over the cover (white text); music plays; Preview Album;
  Save; Play saved album; Edit (intro text + remove slide); Delete; no page errors.
- **FAIL â†’ FIXED (backend, not pushed): Upload Short with TRIM always failed on Render** â€” 400 "This video could not be
  trimmed. ffmpeg timed out": the trim re-encoded the kept part (libx264 veryfast) and Render's free CPU passed the
  60 s ffmpeg limit (local: 2 s). The 11-03 live test never reached "Upload Successful" either. `trimVideo` now COPIES
  an H.264/yuv420p picture (â‰ˆ1 s, sound re-encoded) and checks the result's length â€” a video with few key frames
  (copy would start too early) falls back to a re-encode; re-encode = ultrafast, â‰¤ 1280 px, 170 s limit. Local:
  phone-like 1.1 s â†’ 50.02 s; sparse key frames 3.9 s â†’ 50.02 s; HEVC 2.5 s â†’ 50.02 s; music on the cut 1.2 s.
  The error toast does show (4 s) â€” easy to miss.
- Expected FAIL: cross-fade between intro and first slide â€” fix is local only (album-builder.tsx), not pushed.
- Music trim on SHORTS = "Music starts at (seconds)" (works in the form; checked once the trim fix is live).
  ALBUM music has no trim (upload, plays + loops with the slideshow).
- **Re-test after deploy (backend 6d777b8, portal c3195da), 2026-11-05: 25 / 26 PASS** (`..._album_live_run3`).
  Upload Short with trim + music now works on Render: 90 s video, kept 10â€“60 s â†’ stored 50 s, 2.98 MB, "Upload
  Successful". Cross-fade: all 4 layers loaded before their turn (no gap). The 1 "FAIL" (saved: NOT FOUND) is the test
  script reading the list before the save finished â€” the next steps (Play / Edit / Delete the saved album) pass.

## 8d. Album intro TEXT STYLE (Jamal, 2026-11-05) - DB CHANGE (V2)
- Create / Edit Album â†’ under Intro Text + Text Animation: **Text Style** â€” Font (Playfair Display, Great Vibes,
  Dancing Script, Cormorant Garamond, Montserrat, Poppins; Google Fonts, one stylesheet hoisted by the player), Size
  S/M/L/XL, Colour (6 presets + custom picker, hex shown), Alignment left/centre/right, Position top/middle/bottom,
  Bold / Italic / Shadow, Reset style. The preview, Preview Album and Play draw the intro with it.
- Backend: `event_gallery_albums.intro_style` JSON NULL (`migrations/sql/20261105-album-intro-style.sql`,
  `tools/apply-album-intro-style.js`, model, initial_setup.sql). `clientGalleryAlbum.service.introStyle()` cleans the
  body (unknown font/size/align/position â†’ default, colour must be #RRGGBB) and every read returns a full style
  (NULL = defaults: Playfair, #FFFFFF, L, centre, middle, italic, shadow â€” same look as before).
- LOCAL event_v2 applied. tsc + eslint clean. The mobile app does not show albums yet.
- **ORDER: `node src/database/tools/apply-album-intro-style.js --prod --apply` (live event_v2) BEFORE pushing the V2
  backend** â€” the model reads the column; without it every album request fails. Then push the portal.

## 8e. RSVP Summary card moved to the event Dashboard (Jamal, 2026-11-06) - portal only
- The RSVP Responses page's "RSVP Summary" card (donut Confirmed / Pending / Declined / Maybe with % of invited,
  Responded in the middle, Total Invited + Responded tiles) now replaces the Dashboard's old 3-slice RSVP Summary
  (which read participant stats). Shared component `rsvps/_components/rsvp-summary.tsx` (reads the rsvp-board stats).
- Removed from the RSVPs page: that row now has 3 cards (Channels, Recent Activity, Notes). tsc clean; not seen in a browser.
- Same day: **Invitation Channel Breakdown, Recent Activity, Guest Response Notes** moved to the Dashboard too
  (`RsvpChannels`, `RsvpRecent`, `RsvpNotes` in rsvp-summary.tsx; Dashboard = 9 cards, 3 per row on xl). A Recent
  Activity line opens the RSVPs section. The RSVPs page no longer has that row at all.
- **Gallery Overview: drag & drop upload box removed (Jamal, 2026-11-06)** (`gallery-board.tsx`). Upload Media (header) and
  a folder's â‹® Upload Here still upload. Portal only.
- **Loader over a loader on first open (Jamal, 2026-11-06):** opening `/event/:id` showed "Checking your sessionâ€¦"
  (ClientAuthGate) with GlobalLoader's full-screen "Loading..." on top â€” both reacted to the `/client/me` request.
  GlobalLoader now ignores `['client','me']`; the gate shows the standard `PageLoader fullScreen` ("Loading...").
  Also fixed the old set-state-in-effect lint error in global-loader.tsx. Portal only.
- **Gallery folder Multi-select = Jamal's design (2026-11-06)** (`gallery-board.tsx` FolderView): a click in multi-select
  ticks the file AND opens it in the Details panel (un-ticking the shown file moves the panel to the last ticked one);
  the pink "N items selected" bar is replaced by a **Bulk Actions (n)** dropdown next to Multi-select (Move / Copy to
  Folder, Download, Delete) and **Select All** at the right of "N Media Items"; grid = fixed small cards
  (auto-fill, min 150 px) so one file no longer fills a quarter of the page. Portal only.
- **Loader hidden behind dialogs (Jamal, 2026-11-06):** saving from a dialog / slide-in sheet (Delete Folder, Create
  Folder, every page) showed the content-only loader (z-40) UNDER the dialog (z-50). GlobalLoader now checks for an open
  `[role=dialog|alertdialog][data-state=open]` (Radix Dialog + Sheet, so every ActionSheet too) and then shows the
  FULL-SCREEN loader (z-9999) on top; with no dialog open it stays content-only. Portal only.
- **Upload Media page: back navigation (Jamal, 2026-11-06):** back arrow + breadcrumb "Gallery â€º <folder> â€º Upload Media"
  (same as the folder page). Back = where Upload was opened from (that folder, or the Gallery Overview). Portal only.
- **Upload Media: Video Only folder stuck on Images (Jamal, 2026-11-06):** the Images / Videos / Shorts choice was set
  once from the folder the page opened with; changing "Upload to Folder" kept it, so a Video Only folder showed
  "Drag & drop images", the picker offered images only and the folder refused them. Changing the folder now switches
  the choice to the folder's type (mixed folders keep the current one). Portal only.
- **Upload queue: folder-type check in the browser (Jamal, 2026-11-06):** queue a video in a Video folder, switch to an
  Images folder, Upload â†’ the backend refused it. Now changing the folder re-checks the waiting files at once: a file the
  folder does not take shows **"Wrong folder"** + the message (new status `wrong_folder`, no request sent, not counted in
  Upload Media (n) / Retry Failed); switching back to a folder that takes it returns it to "Ready to upload". The upload
  itself checks again before sending. Backend check unchanged (still the safety net). Portal only.
- **After upload â†’ the folder's list (Jamal, 2026-11-06):** when Upload Media (n) finishes with every file uploaded, a
  toast "N files uploaded to <folder>" shows and the page opens that folder's list. Any failed / wrong-folder file keeps
  the Upload page open (queue + Retry). Portal only.

## 8f. Gallery = the design's missing parts (Jamal, 2026-11-06) - backend list fields + portal, NO DB change
Compared with `Web Gallery Flow` 00 / 00 default view / 01 / 02; built what was missing (`gallery-board.tsx`):
- **Overview (00):** Select All + checkbox per folder card (the default folder has none â€” non-deletable), **Bulk Actions**
  (one folder: Open / Upload Here / Edit; any: Clear Selection, Delete Folders â†’ one confirm, files move to Gallery;
  hook `useDeleteGalleryCategories`), **Filter** by folder type, Sort "Recent Activity" (latest upload in the folder),
  search also matches the description. Drop box stays removed (Jamal's earlier request).
- **Folder view (00 default view):** labelled **Grid View / List View** buttons; **List View (Preview)** under the grid
  (first 3 files + "Switch to List View"); list table + **Uploaded By** column + row icons Rename / Download / Move /
  Delete (+ â‹¯). **Details panel:** tabs **Details / Actions / Activity / Metadata**; Details adds copy-file-name,
  **Resolution** (read from the loaded image / video â€” not stored), **Uploaded By**, icons; Actions = full list incl.
  Show/Hide in Event App + Copy Link; Activity = Uploaded (by, folder, when) + Last updated; Metadata = id, MIME,
  extension, bytes, resolution, aspect, duration, short, title, caption. Bottom buttons Rename / Download / Move / Edit /
  Delete. **Rename** dialog = the item's `title` (the name shown everywhere; stored file keeps its name).
- **Upload Media (02):** queue **Move Up / Move Down** (ticked rows) + drag handle; **Pause** (row + footer â€” stops after
  the file now uploading; Upload Media carries on); **Preview** (eye) on uploaded rows; **Save as Draft** (queue + folder
  kept in GalleryBoard state while the page is open â€” files cannot survive a reload); per-VIDEO **Trim** (mm:ss
  popover), **Mute original audio**, **background Music (MP3)**, **Cover** picture. A video with any option goes through
  `POST /gallery/shorts` with `kind=video` (server already trims / mixes / covers; video limits, not a short); a
  too-large video (> 5 MB) can be queued up to 50 MB and must be trimmed (checked in the browser). Status `invalid`
  ("Cannot upload" + reason) replaces `wrong_folder`.
- **Backend (V2):** `clientGallery.service.present()` now also returns `uploaded_by` + `updated_at` (columns exist). No DB
  change â€” needs a V2 backend push (portal works without it: Uploaded By shows "â€”").
- tsc + eslint clean; `node --check` OK. Not seen in a browser.
- NOT built: **03 Edit Video / Shorts** editor (text overlays need server-side rendering); upload % progress (the API
  client has no progress events â€” bar stays animated).

## 8g. Upload % + Edit Video / Shorts (design 03) â€” BUILT, SWITCHED OFF until a paid server (Jamal, 2026-11-06)
**Upload % (live now, portal only):** `api.upload(path, form, onProgress)` in `lib/api-client.ts` (XMLHttpRequest â€” fetch
has no upload progress; same base URL / cookie / envelope / ApiError). `useUploadGalleryItem` + `useUploadShort` take
`onProgress`; the Upload Media queue shows "48% â€¢ Uploadingâ€¦ (1.2 MB / 3.0 MB)", then "100% â€¢ Savingâ€¦" /
"Processing on the serverâ€¦" while the server stores / trims it.

**Edit Video / Shorts â€” OFF.** Jamal: build it now, switch it on when the backend moves to a paid server; while off
NOTHING of it shows in the portal (no menu item, no "soon"). Off = the route is not mounted and the UI is not rendered.
- Portal: `events/[id]/_components/video-editor.tsx` (design 03: tools Add Text / Trim & Cut / Music & Audio / Volume;
  player with live text preview â€” select a text â†’ edit / duplicate / delete; Timeline & Clip Trimming = frame strip
  (needs CORS on the media files, else plain), drag handles, Start / End boxes, Reset, max 1:00 for shorts; Music
  (MP3 â‰¤ 10 MB, waveform, "song starts at", Mute Original Audio, length hint); Volume Controls (video / music %);
  Add Text panel = content 100, Fade / Slide / Zoom / Typewriter, duration, direction, 6 fonts, colour, B / I / U,
  3Ã—3 position, show fromâ€“to, Add Another Text; Preview, Save Draft (localStorage per file; the MP3 must be picked
  again), Export with send % then "Renderingâ€¦"). Entry: a video's â‹¯ â†’ **Edit Video** and Details â†’ Actions â†’ Edit Video,
  both only when `VIDEO_EDITOR_ENABLED` (`src/lib/features.ts`). Hook `useExportVideoEdit`.
- Backend: `POST /client/gallery/:itemId/edit` (multipart `spec` JSON + optional `music` + `title`) â€” mounted in
  `clientPortal.routes.js` ONLY when `VIDEO_EDITOR_ENABLED=true`. `services/galleryVideoEditor.service.js` (owner check,
  videos only, spec cleaned, reads the stored file from /uploads or its URL) â†’ `utils/videoProcess.renderEdit` (ffmpeg:
  trim, scale â‰¤ 1280, drawtext per layer with fade / slide / zoom / typewriter expressions, underline box, own sound
  volume / mute + looped music mix + fade-out, bitrate fitted to the 5 MB video / 10 MB short cap, timeout
  VIDEO_EDITOR_TIMEOUT_MS default 10 min) â†’ stored as a NEW file in the same folder via `uploadItem` (plan limits,
  storage, poster; a short stays a short). The original is kept. No DB change.
- Local render test (ffmpeg 6.1, generated 12 s 720p clip): 4 text layers (all animations, underline) + music + volumes
  â†’ 8 s, 1.8 MB in 5 s; muted cut â†’ 0.5 MB in 0.7 s. Frame checked: every layer drawn. Not run on Render.

**TO SWITCH IT ON (paid server):**
1. Add the font files to the backend `assets/fonts/` (list in `assets/fonts/README.md`) â€” without them the text uses a
   plain fallback font (Render has no Poppins etc.).
2. Render (backend): `VIDEO_EDITOR_ENABLED=true` (optional `VIDEO_EDITOR_TIMEOUT_MS`), redeploy.
3. Vercel (portal): `NEXT_PUBLIC_VIDEO_EDITOR_ENABLED=true`, redeploy (read at build time).
4. Test: export a 30â€“60 s video with 2 texts + music; check the time it takes and the result on a phone.
Known limits: underline width is estimated from the character count; Zoom needs ffmpeg â‰¥ 5 (bundled 6.1 OK);
the timeline frame strip needs CORS on the media bucket.
- **Correction (Jamal, 2026-11-06):** the mockup's "List View (Preview)" block only SHOWS what List View looks like â€” it is
  not a section of the page. Removed from the folder view: Grid View = grid only, List View = list only.
- **Upload queue: Trim & Music = the editor's design (Jamal, 2026-11-06):** the cramped inline row controls (Trim popover,
  Mute checkbox, music link, cover box) are gone. A video row now shows one **Trim & Music** button + chips of what is
  set (trim range, song, Muted, cover thumbnail). The button opens a slide-in panel: player (plays the kept part with
  the song), **Timeline & Clip Trimming** (ticks, frame strip, drag handles, Start / End â–²â–¼, Duration, Reset â€” warns when
  the kept part is still over the 5 MB video cap), **Music (Background MP3)** (song card, Upload MP3 â‰¤ 10 MB, Mute
  Original Audio â€” on + locked with a song, because the upload REPLACES the video's sound; waveform Music Timeline,
  "Song starts at" â†’ sent as music_start) and **Cover**. Apply / Cancel. No backend change (same /gallery/shorts kind=video).
- Built ONCE in `events/[id]/_components/media-edit-parts.tsx` (`useClipPlayer`, `TrimTimeline`, `MusicSection`,
  `TimeInput`, `clampTrim`, `loadMusic`) and used by the Upload panel AND the (switched-off) `video-editor.tsx`.
  tsc + eslint clean; not seen in a browser.
- **Trim & Music in the PAGE, not a slide-in (Jamal, 2026-11-06):** the panel (`VideoEditPanel`) now opens in place, right
  under its video's row in the Upload Queue (row highlighted), laid out like the mockup: player + Cover card side by side,
  then Timeline & Clip Trimming, then Music (Background MP3), Cancel / Apply at the bottom; âœ• closes it.
- **Trim & Music: smaller player (Jamal, 2026-11-06):** the full-width 16:9 player took too much space â†’ fixed height
  220 px (250 px from sm), video fitted inside; cover box 110 px; tighter panel spacing.
- **Trim & Music checked LIVE (2026-11-06, headless Chromium 1366Ã—768, Jamal's account, event 36, nothing uploaded):** live
  (`b08e770`) player was ~810Ã—455 (full column, 16:9) â€” it filled the laptop screen and pushed Timeline / Music below
  the fold; Cover card tall with an empty box. Fix (not pushed): player = 16:9 box 230 px high (â‰ˆ410 px wide, full width
  on phones), Cover card beside it at the same height (picture 160 px + text + buttons side by side). Previewed on
  the live page with the same sizes: the whole panel (title â†’ Apply) fits one screen; page 1433 â†’ 1207 px.
- **Event workspace sidebar grouped + rename (Jamal, 2026-11-06), portal only:** "Event Information" â†’ **Event Info**
  (sidebar + event tab bar; `EVENT_TABS`). Sidebar (`EventWorkspace.tsx`) now: Dashboard, Event Info (no heading) â†’
  **DEFAULT MENU** â†’ **ADDITIONAL MENU** â†’ **SETTINGS** (Menu Settings, Activity Log). A section's group = its app menu's
  `is_default` (`TAB_MENU_SLUG` in event-tabs.ts: agenda, venue, gallery, family, wishes, live-streaming, social-links,
  guests, rsvp, participants, messages), read from the event's menus, else the plan's `/client/event-options` menus.
  Event 36 today: Default = Agenda, Venue, Guests, RSVPs, Participants, Messages; Additional = Gallery, Family,
  Wed Wishes, Live Streaming, Social Links. Collapsed sidebar: a thin line instead of each heading.
- **Participants: plan limit as a 5th tile (Jamal, 2026-11-06):** the "2 / 100 participants on this event" line above the
  tiles is now a **Plan Limit** tile in the same row ("2 / 100", caption "98 places left"; red + "Limit reached â€”
  upgrade your plan" when full). Shown only when the plan has a limit. Portal only.
- **Venue tab = the real Edit Venue page (Jamal, 2026-11-06), portal only:** the event workspace's Venue section showed two
  read-only rows (+ an old "wizard does not collect a venue" note). It now renders `EventWizard section="venue" embedded`
  â€” the same page as Edit Event â†’ Venue (Step 1 Search on Map / Step 2 Want to Edit, map pin, name, address, city, map
  link, lat / lng) with Save. New wizard prop `embedded`: no page title / Exit, no Cancel, and Save stays on the page
  (toast "Event updated successfully") instead of going to the Edit Event hub.

## 8h. Family = DEFAULT menu + admin Menu Type field (Jamal, 2026-11-06)
- New tool `src/database/tools/set-menu-default.js --slug <slug> --default 1|0 [--prod] [--apply]` â€” same as the admin's
  Default switch: sets `event_menus.is_default` and (Default) grants the menu to every live plan that lacks it. Events
  need nothing (a Default menu is on for every event of its category); the portal's grant cache clears within 60 s.
- **Family (#7): LOCAL event_v2 applied** (is_default 0 â†’ 1; all 9 plans already granted it).
  **LIVE event_v2: APPLIED 2026-11-06** (run at Jamal's request; #7 is_default=1, 4 plans already granted it; the live
  API now returns Family default=true for event 36). Earlier note, kept for the command: Dry run on live:
  `#7 Family is_default 0 -> 1`, 4 live plans, all already grant it. To apply (from the V2 backend folder):
  `$env:NODE_PATH = "D:/Jamal/Event_Management_Admin_Backend/node_modules"; node src/database/tools/set-menu-default.js --slug family --default 1 --prod --apply`
  (or V2 admin â†’ Menu Management â†’ Family â†’ Edit â†’ Menu Type = Default Menu â†’ Update, signed in as developer@admin.com â€”
  admin@admin.com's saves go to approval). After it: the portal's event sidebar shows Family under DEFAULT MENU.
- **Admin "unable to change Default / Add-on" â€” checked LIVE:** the V2 Edit Menu form HAS it (a small "Plan Default"
  switch, Family = Add-on, switch enabled for developer@admin.com). It read as missing (list calls it "Menu Type").
  Fix (V2 admin frontend, not pushed): the switch is now **Menu Type \*** with two choice cards **Default Menu** /
  **Add-on Menu** (`menu-form-content.tsx`); the view page says "Menu Type: Default Menu / Add-on Menu". Same field
  (`is_default`), no backend change. Syntax-checked only â€” the V2 admin folder has no node_modules for tsc / eslint.
  V1 admin unchanged.
- **Event workspace top bar + sidebar bottom (Jamal, 2026-11-06), portal only:** top bar shows the venue's **City** only
  (venue_landmark; was "venue name - city"). "Menu Settings" â†’ **App Menu**. Sidebar bottom: **SETTING** â†’ App Menu (its
  RSVP / Participants / Family / Wish Settings / Contact Person sub-list unchanged); **REPORT** â†’ Activity Log
  (`SETTING_TABS` / `REPORT_TABS` in event-tabs.ts). Jamal also listed "Website" under SETTING â€” no such section or page
  exists in the portal, so it is NOT added (Jamal: "reorder side bar only"); waiting for which item that means.
- **Family + Agenda tidy (Jamal, 2026-11-06), portal only:** Family tabs = All Members / Bride Side / Groom Side
  (**Close Family** and **Hidden** tabs removed; a hidden member still shows its Hidden pill). Agenda: the day header's
  "+ Add Session" removed (header Add Session stays); **Add Date** is now an outline button in the header row (Export
  Agenda Â· View Agenda (Guest) Â· Add Date Â· Add Session) with the same calendar popover â€” no longer a dashed card after
  the day cards.
- **Guests = the mobile app's flow (Jamal, 2026-11-06), portal only, no backend change** (reverses most of 7w on the web):
  list tabs = **All + one tab per guest group** (the app's pills; `group_id` filter) â€” Bride Side / Groom Side / VIP /
  Hidden tabs gone; table = Guest Name (+ email) Â· Mobile Number Â· Group Â· Status Â· â‹¯ â€” Relationship, Side, Invite Count
  and App Visibility columns gone; Sort "Invite Count" gone; â‹¯ = View / Edit / Send Invitation / View RSVP Response /
  Delete (Mark as VIP, Hide / Show removed). **Add Guest** = the app's form page (Full Name *, Mobile *, Group *,
  Email (Optional), Note (Optional); group pre-chosen from the open tab) â€” the design's slide-in panel (Guest Type,
  Relationship, Family Side, Invite Count, Address, Photo, RSVP Required, Visibility, VIP, Send via) removed.
  **Edit Guest** = the app's Edit Guest page (GuestForm). View Guest shows Group + Status instead of Relationship /
  Side / Invite Count / Visibility. The stored columns (side, is_vip, â€¦) stay untouched.
- **Guest Import:** a **Download Sample File** card is now FIRST (above Upload CSV File), as the app. Text corrected to
  the server's rule: required **First Name + Mobile Number** (was "First Name, Email"); duplicates are by mobile number.
- Still on the RSVPs page (not asked): Bride / Groom tabs and Relation / Side columns.
- **RSVPs + Participants (Jamal, 2026-11-06), portal only:** RSVPs â€” "Show guests not invited yet (n)" switch removed
  (`show_uninvited` no longer sent); **Export** + **Send Reminder** moved into the heading row (ModuleHeader actions).
  Participants â€” tile "Pending Access" â†’ **Pending**; new **Download CSV** button beside Add Participant: the list as
  shown (tab, search, sort, all pages) â†’ Name, Mobile, Email, Relationship, Side, Members, RSVP Status, Access, Linked
  Guest, Joined On (UTF-8 BOM so Excel shows Tamil etc.); file `participants-<event-name>.csv`. Built in the browser
  from the already-loaded list â€” no backend change.
- **Guests Add / Edit back in the SLIDE-IN panel (Jamal, 2026-11-06 â€” "uniform with the other modules"):** the move to the
  GuestForm page is undone. New `guests/_components/guest-sheet.tsx` (FormPanel sheet) for BOTH Add Guest (header
  button) and Edit Guest (â‹¯ on Guests and on RSVPs): the app's fields only â€” Full Name *, Mobile Number * (country +
  per-country check), Group * ("Create a group first" when none; the open group tab is pre-chosen on Add), Email
  (Optional), Note (Optional, 300); "x / y guests used" line + Save blocked when the plan is full. Name saved whole in
  first_name (last_name cleared) as the app; Edit sends only these fields. The /guests/add and /guests/:id pages still
  exist (old links) but nothing in the Guests list opens them now.
- **Guest Import page tidy (Jamal, 2026-11-07), portal only:** right sidebar removed (Import Summary, Pro Tip, Need Help);
  page is one column. **CSV File Guidelines + Required / Recommended Columns** now sit in their own card ABOVE Upload CSV
  File (order: Download Sample File â†’ Guidelines â†’ Upload). The Excel "format phone as Text" tip is a guideline line now.
  **Back arrow** beside the "Import Guests" title â†’ the event's Guests list (`wsHref`, so it stays in the event workspace).
- **Manage Groups: right sidebar removed (Jamal, 2026-11-07), portal only:** About Groups, Quick Actions and Pro Tip cards
  gone; the groups table uses the full width. Add Group stays in the header; Send Message to Group stays in each row's â‹¯.
- **Manage Groups header (Jamal, 2026-11-07), portal only:** back arrow beside the title â†’ Guests list (`wsHref`); button
  renamed **Add Guest Group**; **Export** moved from the filter row into the header, left of Add Guest Group.
- **Agenda: Add Date moved (Jamal, 2026-11-07), portal only:** the Add Date button now sits right AFTER the day cards
  (same row/grid, same calendar popover), not in the header. Header = Export Agenda Â· View Agenda (Guest) Â· Add Session.
- **Agenda: View Agenda (Guest) removed (Jamal, 2026-11-07), portal only:** the header button and its "what your guests see"
  dialog are gone. Header = Export Agenda Â· Add Session.
- **Guests list (Jamal, 2026-11-07), portal only:** header **Add Group** button removed (Manage Groups stays; Add Guest's
  "Create a group first" still opens the group panel). New **Plan Limit** tile in Guest Overview ("4 / 50", "46 places
  left"; red when full), same as Participants; Add Guest is disabled when full. The "x / y guests used on your plan" line
  is gone from the Add Guest panel â€” it only shows a red "Guest limit reached" note when full.
- **Guest Import: "Create missing groups" switch + "Important" note removed (Jamal, 2026-11-07), portal only.** Missing
  Guest Group names in the file are now ALWAYS created (`create_groups: true`, the switch's old default).
- **Guest import SAMPLE CSV = the app's form (Jamal, 2026-11-07) - BACKEND change, no DB change:** `clientGuestExport.service
  .sampleCsv` now writes only **First Name\*, Mobile Number\*, Guest Group, Email, Notes** (own `SAMPLE_COLUMNS`; was all 17
  export columns). Sample rows "Amit Sharma" / "Priya Mehta", group = the client's first group. Export unchanged (all columns,
  round trip). Import still reads every header. Portal Import page: "Recommended Columns" â†’ **Optional Columns** = Guest Group,
  Email, Notes. Needs a V2 backend push (portal works either way).
- **Manage Groups â‹¯ (Jamal, 2026-11-07), portal only:** "Send Message to Group" removed; â‹¯ = Edit Group / Delete Group.
- **Export button named the same everywhere (Jamal, 2026-11-07), portal only:** Participants "Download CSV" â†’ **Export**,
  Agenda "Export Agenda" â†’ **Export**. Guests, RSVPs, Manage Groups already said Export (all outline + download icon).
- **Gallery sidebar child menu + Upload Image (Jamal, 2026-11-07), portal only:** workspace sidebar Gallery children =
  **Upload Image** Â· Create Video Â· Create Shorts (`?tab=gallery&create=image|video|short`). Upload Image opens the Upload
  Media panel on Images, in the default folder (or the first folder that takes images).
  Each child has an icon: Upload Image = ImagePlus, Create Video = Clapperboard, Create Shorts = Zap (same as the gallery's Shorts).
- **Agenda Add Date = a day-card-sized FILLED primary button (Jamal, 2026-11-07):** fills its grid cell (same width / height
  as a day card), icon box + "Add Date".
- **Family Export + Participants âš™ (Jamal, 2026-11-07), portal only:**
  - Family header: **Export** (CSV of the list as shown â€” tab, search, sort, all pages: Name, Family Side, Relationship, Mobile,
    Display Order, Visibility, Key Family Member, Notes; UTF-8 BOM; `family-<event>.csv`). Order: Export Â· âš™ Â· Add Family Member.
  - Participants header: **âš™ Participants Settings** button (same as Family's), opens the settings as a dialog. `ParticipantsForm`
    (settings-panel.tsx) now uses `SettingsShell` â€” dialog (Cancel / Save, closes on save) or inline card on App Menu â†’ Participants
    Settings (gains a one-line description + footer, like Family / Wish settings). Order: Export Â· âš™ Â· Add Participant.
- **Add Participant = slide-in panel ("canvas"), uniform with Guests / Family (Jamal, 2026-11-07), portal only:** the header
  button opens the panel straight away (the "Add from Guest / Add Manually" chooser dialog and the jump to the
  /participants/add page are gone). Same fields as before (`ParticipantForm` gained a `sheet` mode: FormPanel, 2 columns,
  Cancel / Add Participant footer, closes on save). "Fill from an event guest" at the top opens the guest picker; the picked
  guest fills the form ("Pick another guest" to change). The /participants/add page still works for old links.

## Gallery renamed to MEDIA everywhere (Jamal, 2026-11-07) - portal + backend + app + DB (names only)
- Portal: sidebar "Media" (children Upload Image / Create Video / Create Shorts), Media Overview, breadcrumbs, Edit Event
  hub tile, album builder, video editor, dialogs, toasts, home-screen preview. URLs stay `?tab=gallery`.
- Portal also this day: Upload Media = right-side panel (Select Folder â†’ File Type â†’ drop zone â†’ Selected Files â†’ Upload N
  Files); Add/Edit Group = slide-in panel (`groups/_components/group-sheet.tsx`); Venue tab = heading outside + one overall
  card with Step 1 / Step 2 cards inside.
- Backend: `clientGallery.service` DEFAULT_CATEGORY_NAME 'Media' (new events' default folder); messages say "Media";
  `rebuild-event-menus.js` names the gallery menu "Media". Slug stays `gallery`.
- DB tool `src/database/tools/apply-media-rename.js`: event_menus "Gallery" (slug gallery*) â†’ "Media"; every default folder
  still named "Gallery" â†’ "Media". Only exact "Gallery" rows change; re-run = no-op.
  **Applied LOCAL event_v2 (1 menu, 19 folders) AND PRODUCTION event_v2 (11 folders; prod menu #4 was already
  name 'Media' with slug 'media' â€” renamed in the admin).**
- Slug `media` accepted alongside `gallery`: portal sidebar (SLUG_ALIASES), app tile route/icon + offline prefetch,
  backend clientQuickActions DEFAULT_SLUGS. Local DB still has slug `gallery`.
- Sidebar Media = parent only (click = open/close, no page; collapsed icon still opens it). Children:
  Gallery (`?tab=gallery&create=gallery` â†’ Gallery view, Upload Media inside), Create Album (`create=album` â†’ album
  builder), Create Video (`create=video` â†’ Upload Media on Video), Create Short (`create=short` â†’ Upload Short).
  (V2 backend has no node_modules: prefix `NODE_PATH=d:/Jamal/Event_Management_Admin_Backend/node_modules`.)
- App: participant Media screen title + "Media Categories", Edit Event description, downloads + permission texts.
  Phone-gallery texts ("Save to Gallery", "Upload QR from Gallery", create-post picker) left as they are. Tiles read the
  menu name from the DB, so they show "Media" after the DB step. `dart analyze`: clean.
- Not done: V1 (d:\Jamal\...) projects, website-builder "Our Gallery" (public site, unrelated).

## Wed Wishes Monitor â€” Jamal's web design (Wishes_Monitor_Action_Flows, 2026-11-07) - portal only, no backend change
- `wishes-panel.tsx` rebuilt from the module kit: header (Wishes Settings Â· Post Wish), tiles (Total Â· Published Â· Pending
  Review Â· Hidden Â· Total Likes), search + Wish Type / Recipient / Date, tabs (All Â· Published Â· Pending Â· Hidden Â· Blocked),
  Wishes List table (Participant Â· Wish/Message + To Â· Type Â· Status Â· Likes Â· Posted On Â· â‹¯), 10 per page.
- â‹¯ actions open a panel on the RIGHT of the table (InlineSheets): View, Edit (organizer posts only â€” the server refuses
  edits to a participant's wish), Approve / Publish (Moderate: approve / keep pending / hide / reject = delete), Hide/Show
  (instant), Send In-App Message (templates), Block / Unblock (+ "Hide their existing wishes" = all_from_writer), Delete.
  Post a Wish (Post As, Recipient, Message, Upload Image / Video, Publish Immediately off = saved hidden), Blocked Words.
- Wishes Settings = own page, two cards (Visibility & Publishing = wish-settings fields; Moderation = filter enabled /
  auto_hide / notify + Manage Blocked Words). Menu Settings' WishSettingsCard unchanged.
- "Pending" = flagged by the word filter (server has no other approval state). New hook `useReplaceWishMedia`
  (POST /wishes/:id/media) for Edit â†’ Replace.
- NOT built (no server support): Manage Comments, Reported tab, block reason / internal note, per-word action
  (Hold / Hide per word â€” the server has one global "auto_hide").

## Wishes Monitor BACKEND â€” comments, reports, block reason, per-word actions (Jamal, 2026-11-09) - backend + portal, DB CHANGE
- DB (`migrations/sql/20261109-wish-comments-reports.sql`, tool `apply-wish-comments-reports.js`, initial_setup.sql):
  new `event_wish_comments`, new `event_wish_reports` (one per person per wish), `event_wish_blocks.reason` + `.note`.
  **Applied LOCAL and PRODUCTION (event_v2, 2026-11-09).** Next: push backend, then portal.
- Models EventWishComment, EventWishReport (index.js); EventWishBlock reason/note; eventOrganizerAccess pins /wish-comments/:id.
- clientWish.service: settings `allow_comments`, `show_likes` (participants see like_count 0 when off); filter words get
  `action` replace | hold | hide (old words without action keep the old flag + auto_hide rule); comments (list / add /
  edit own / hide-show-review / delete, filter applies, blocked or comments-off â†’ 403); reports (participant only, not own
  wish, notifies organizer `wish_reported`, organizer lists them, `dismiss_reports` on PUT /wishes/:id clears);
  block takes `reason` + `note`; list adds comment_count, report_count, author_block, counts.reported.
- Routes: GET/POST /wishes/:id/comments, PUT/DELETE /wish-comments/:id, POST /wishes/:id/report, GET /wishes/:id/reports.
- Portal: Reported tab + pill, Manage Comments panel (reply as organizer, edit own, hide/show, delete, Allow New Comments +
  filter toggle), View â†’ Reports (Dismiss) + Latest Comments, Approve also dismisses reports, Block Reason + Internal Note,
  Blocked Words "Action When Detected", Settings â†’ Allow Comments + Show Likes.
- Tests (local): API 29/29, browser 8/8. Test accounts LOCAL only: browser.test@ (#145, event 86), browser.participant@ (#146).
- Not done: the participant APP screens to comment / report (backend is ready for them).

## Wishes full test + V2 API load check + Billing race fix (Jamal, 2026-11-09) - backend, no DB change
- Wishes browser test (local): 20/20 â€” post (text / image / hidden), edit (text, recipient, add + remove photo), hide/show,
  filter hold â†’ Pending â†’ approve, reject, in-app message reaches participant, comments (reply / edit own / hide / show /
  delete / comments-off enforced), reports + dismiss, block reason + note + unblock, blocked words per action, settings,
  delete, filters. Every action checked as SAVED via the API (and reload where it matters).
- Load test (local, 200 req Ã— 28 endpoints, 20 at once): single request 5â€“13 ms; under load p95 44â€“190 ms; gzip on.
  Pages make 8â€“11 API calls, no duplicates.
- **BUG FIXED â€” Billing first visit made duplicate subscriptions + invoices.** `clientBilling.getCurrentSubscription`
  creates the subscription on read for clients whose plan was set from the admin Clients screen (pointer only). The
  Billing page fires several requests at once â†’ 30 simultaneous made 30 subscriptions / 17 invoices / 13 deadlock 400s.
  Now: lock the client row, re-check, create once. `clientInvoice.raiseInvoiceForTerm`: re-checks the term under the
  numbering lock + on deadlock returns the winner (no 2nd invoice for one term). `clientSocialLink.ensurePresets`:
  a deadlock on the first-read preset insert is ignored (rows exist). After: 30/30 OK, 1 sub, 1 invoice, 0 deadlocks.
- **PRODUCTION checked 2026-11-09: 0 clients with >1 subscription, 0 terms with >1 invoice â€” no damage.** Tool:
  `node src/database/tools/report-duplicate-subscriptions.js --prod` â€” lists clients with >1 subscription and terms with
  >1 invoice. Local test accounts were cleaned (#145, #147).
- Not pushed yet: wishes backend + these fixes (backend), wishes portal.

## Post Wish = slide-in panel ("canvas") (Jamal, 2026-11-09) - portal only, no backend change
- Wishes header **Post Wish** now opens the right-side slide-in panel (`FormPanel sheet`, same as Add Guest / Add
  Participant) over the page, instead of the card beside the Wishes table (`InlineSheets`). Same fields and save.
  The other â‹¯ panels (View, Edit, Moderate, â€¦) still open beside the table. `wishes-panel.tsx`; tsc + eslint clean.
- **All Wishes panels slide in too (Jamal, 2026-11-09):** View, Edit, Manage Comments, Moderate, Send In-App Message,
  Block, Delete and Blocked Words now open as the right-side slide-in (`ActionSheet` default) like Post Wish â€” the
  `SplitLayout` + `InlineSheets` beside the table is gone; the list always uses the full width. Wishes was the only
  module still opening panels beside the table (Agenda / Family / Guests / Groups / Participants already slide in).
- **Delete Wish = centred confirm pop-up (Jamal, 2026-11-09):** "Delete Wish?" Dialog (Cancel / Delete), the same as
  Delete in Family / Agenda / Media / Live / Social Links â€” no longer a slide-in. Portal only; tsc + eslint clean.

## Wed Wishes = CHAT view per participant (Jamal's design, 2026-11-09) - backend + portal, DB CHANGE
- Organizer web view only (the participant app keeps its own view). Replaces the Wishes List table.
- Jamal's choices: organizer reply = PUBLIC comment on the wish (everyone sees it); build Unread + Online now;
  composer = text + photo + emoji (no voice); old table removed. NOT built: emoji reactions, About / Notes, voice.
- **Portal** (`events/[id]/_components/wishes-chat.tsx`, used by `wishes-panel.tsx`): tiles unchanged (Total â†’ all,
  Pending â†’ filter, Hidden â†’ Hidden tab). Left "Conversations (n)": search, filter (All / Pending review / Reported /
  Blocked), tabs All / Unread / Hidden, rows = avatar + Online dot, name, last message ("You: â€¦" for own reply), time,
  unread badge. "Event Organizer" = the organizer's own posts (composer there = Post a Wish). Middle: wishes oldest
  first as bubbles (media, To Bride/Groom, Pending / Hidden / Reported pills, likes, comment count, Reply), day pills,
  organizer replies on the right (crown, âœ“âœ“), the participant's own replies on the left; â‹¯ per wish = View / Edit /
  Approve-Publish / Hide-Show / Send In-App Message / Manage Comments / Delete (panels unchanged); â‹¯ per reply =
  Hide/Show, Delete (pop-up). Header: â“˜ Participant Details, Block / Unblock, â‹¯ (Participant Details, Send In-App
  Message, Remove Participant = pop-up). Participant Details slide-in: Profile (Basic Details, Event Participation,
  Activity Summary) / Wishes / Media / Comments â€” data from `/client/participants` (no new endpoint). Phones: list
  OR conversation with a back arrow. Header also gained a **Blocked Words** button.
- **Backend** (`clientWish.service`): owner list adds `wish.thread_key` (`c:<writer client id>` | `org`),
  `wish.replies` (organizer + that writer's comments, oldest first) and `threads[key] = { unread, online, last_read_at }`.
  Unread = the writer's wishes + their own comments newer than the organizer's last read (never opened = all).
  Online = used the app in the last 3 min (same per-number presence as the Contact Person chat).
  `POST /client/events/:id/wish-threads/read { thread }` (owner only). `POST /wishes/:id/comments` takes an optional
  image `file` (organizer only; JPG/PNG/WEBP; same caps as wish photos) â†’ comment `photo`; reply photos count in Max
  Photos + storage (clientGallery photosUsedFor / storageUsedFor); photos removed with the comment / wish / event.
- **DB:** `event_wish_reads` (event, reader, thread_key, last_read_at; unique) + `event_wish_comments.photo`,
  `.size_bytes`. Migration `20261109-wish-threads.sql`, tool `apply-wish-threads.js`, initial_setup.sql, model
  EventWishRead. **Applied LOCAL event_v2 only.** PRODUCTION ORDER: `apply-wish-threads.js --prod` (dry run) â†’
  `--prod --apply` â†’ push backend â†’ push portal.
- Tests: service 12/12 local (threads, unread, mark read, reply in thread, participant view has no thread data,
  refusals). tsc + eslint clean. **Not yet tried in a browser** (servers were not running).
- **LIVE (2026-11-09, Jamal's request):** `apply-wish-threads.js --prod --apply` done (event_wish_reads + comment
  photo / size_bytes on live event_v2; re-check = all "already there").
- **Sample conversations on LIVE event #36 "Jamal And Fahmi" (owner Jamal #26):** new tool
  `src/database/tools/seed-sample-wish-threads.js --event <id> [--prod] [--apply] [--remove]`. Uses the five
  "(Sample)" accounts (#40 Rahul, #45 Aditi, #46 Rohan, #47 Neha, #48 Karan â€” mobiles 9000000001 / 9000000011â€“14):
  each added as a participant of the event (notes = "Sample data (seed-sample-wish-threads)"), 10 text wishes over
  the last ~2 days, 4 organizer replies (as "Afzar"), 1 participant reply, likes, 1 hidden (Rohan), 1 pending review
  (Neha). Nothing marked read â†’ all Unread. Checked through the service as the organizer: 5 participant threads +
  the Organizer thread. Re-run = skipped. Take it out: `... --event 36 --prod --apply --remove`.
  The 5 sample participants count toward the event's participant numbers while they are there.
- **Chat fits the screen (Jamal, 2026-11-09), portal only:** the chat box's height = window height minus its top
  (`useFitHeight` in wishes-chat.tsx, on load + resize, min 420 px) â€” was a fixed calc(100vh-200px) that pushed the
  message box below the fold. Conversation rows / thread header a little tighter (avatar 38, py-2.5). tsc + eslint clean.
- **Header â‹¯ (Jamal, 2026-11-09):** "Send In-App Message" removed from the conversation header's â‹¯ (now Participant Details Â· Remove Participant). Still on each wish's â‹¯ and in Participant Details.

## Wed Wishes panels = Jamal's designs + Hide Chat + per-wish comments (2026-11-09) - backend + portal, DB CHANGE
- **Panel look** (module-kit `ActionSheet` new props `eyebrow` / `large`; `FormPanel` passes `eyebrow`): floating rounded
  slide-in, pink "<EVENT> Â· WED WISHES" line above a large title, Cancel/Close + main button. Other modules unchanged.
- New `events/[id]/_components/wish-panels.tsx` (+ `WishPanelsProvider`: event name + participants for "Bride Side"):
  **View Wish** (person card + status, Wish Details, Attached Media with type â€¢ size â€¢ ext, Engagement & Status, reports,
  latest comments), **Edit Wish** (Wish Type Text / Text with Image / Text with Video, Wishes To, message, current media
  with Replace, or upload), **Approve & Publish** (green check, wish card, "What happens when you publish?", Recipient,
  Pending â†’ Published), **Manage Comments** (wish card + "N Comments", chips All / Published / Pending (/ Hidden),
  Approve / Hide-Show / Delete per comment, amber "Allow new comments on this wish" â†’ Save Settings),
  **Send In-App Notification** (Recipient, Channel In-App, Subject 100, Message 500 prefilled, Live Preview).
  Block Participant, Blocked Words, Post Wish, Participant Details got the same header.
  NOT built from the Edit design: "Reason for Editing" + "recorded in the event activity log" â€” there is no event
  activity log yet. Notification message max is 500 (server MESSAGE_MAX), the design showed 1,000.
- **Hide Chat** (conversation â‹¯ â†’ Hide Chat / Move to Inbox): note â‰¤ 250; organizer's inbox only, wishes unchanged.
  Tabs now: All = main inbox, Unread (inbox), Hidden = hidden chats. "Has hidden wishes" moved to the filter
  (Hidden Wishes tile â†’ that filter).
- **Backend:** `POST /client/events/:id/wish-threads/hide { thread, hidden, note }` (owner only); `threads[key].hidden /
  hide_note`; wish `allow_comments` (PUT /wishes/:id `allow_comments`; participants refused "The organizer has closed
  comments on this wish."; organizer can still reply); wish `size_bytes` for owner / writer.
- **DB:** `20261109-wish-chat-hide.sql` â€” event_wish_reads.last_read_at NULL-able + is_hidden, hide_note, hidden_at;
  event_wishes.allow_comments. Same tool `apply-wish-threads.js` (now also runs round 2). initial_setup.sql + models.
  **Applied LOCAL only.** âš  PRODUCTION: `apply-wish-threads.js --prod --apply` BEFORE pushing the backend (the model
  reads event_wishes.allow_comments â€” without it the wishes list fails).
- Tests: service 18/18 local (+ hide / show chat, participant can't hide, comments closed per wish). tsc + eslint clean.
- **Participant Details = Jamal's design (2026-11-09), portal only, no backend change** (wishes-chat.tsx): header (big photo
  + Online dot, name, Active pill, side; Send Message, call, mail, â‹¯ = Hide Chat / Block / Remove Participant),
  underlined tabs. **Profile:** Basic Details (Edit â†’ /participants/:id/edit in the workspace; name, mobile + copy, email
  + copy, relationship, city), Event Participation (Invitation, RSVP, Joined), Activity Summary tiles. **Wishes:** filter
  by type, "N Published", one card per wish (type, status, â‹¯ = the bubble actions, text box or thumbnail + likes / length /
  To, View â†’ View Wish). **Media:** Grid / List view, chips All / Images / Videos, big preview, Uploaded date, likes, View
  Media / Watch Video. **Comments:** EVERY comment on this person's wishes (new hook `useWishCommentsMany`, one request per
  wish, shared cache), chips All / Visible / Hidden, "On <name>'s photo wish", Visible / Hidden pill, Actions = Edit
  (own) / Hide-Show / Delete. About / Notes NOT built (Jamal: skip). tsc + eslint clean.

## LIVE browser test of the Wed Wishes chat (Jamal, 2026-11-09)
- LIVE DB: `apply-wish-threads.js --prod --apply` round 2 applied (event_wish_reads hide columns, last_read_at NULL-able,
  event_wishes.allow_comments) â€” re-check all "already there".
- QA account: **QA Tester #53** (qa.portal@eventinvite-test.com), event **#37 "QA Test Wedding"** â€” sample conversations
  seeded there (`seed-sample-wish-threads.js --event 37`). Password was unknown (bcrypt) â†’ reset with new tool
  `src/database/tools/set-test-client-password.js --email <x>@eventinvite-test.com --prod --apply` (only
  @eventinvite-test.com). **The login is in `Event_Management_Admin_Backend/.env.qa-test` (git-ignored) â€” never in this
  file; the repo is on GitHub.**
- **Bug fixed in the seed tool:** mysql2 wrote the PC's local time (IST) â†’ sample wishes were 5Â½ h in the future and
  stayed Unread. Now `timezone: 'Z'`. Sample data on #36 and #37 removed and re-seeded with correct times.
- Test = Playwright on https://eventmanagementclientv2.vercel.app, signed in through the login API in the same browser
  context; every step checked against the live API. Script + screenshots + report.json:
  `Documents\EventInvite_Portal_Test\2026-11-09_wishes_chat\` (`live_wishes_test.cjs`, run from a folder with playwright:
  `NODE_PATH=D:/Jamal/event_client_single/node_modules node live_wishes_test.cjs`; `cleanup_stamps.cjs` removes any
  "QA-xxxx " test item left on #37).
- **Result: 15 / 17 pass** â€” chat view, fits screen, unread clears on open, text reply, photo + emoji reply, View Wish,
  Hide / Show wish, Send In-App Notification, Participant Details 4 tabs, Block / Unblock, Approve & Publish, organizer
  post â†’ Edit Wish â†’ Delete pop-up, search + filter, Delete Reply pop-up. 0 page errors.
  **2 fail only because the live backend on Render is still the PREVIOUS build:** Manage Comments "Allow new comments"
  (list has no allow_comments) and Hide Chat (`POST /wish-threads/hide` â†’ 404). Commit d7e0fc2 is on GitHub but not
  deployed â€” redeploy the V2 backend on Render, then re-run the script.
- Everything the runs created was deleted (replies, organizer posts); in-app test notifications went to sample account #45.
- **Wishes panels smaller (Jamal, 2026-11-09), portal only:** design-style ActionSheet header 18 px title / 10.5 px eyebrow / tighter padding, buttons 36 px, body 12.5 px; wish-panels cards p-3, avatar 36, message 13.5 px; View / Edit / Approve / Manage Comments 520 px wide (was 600). tsc + eslint clean.
- **Other Wishes panels smaller too (Jamal, 2026-11-09), portal only:** Participant Details (photo 60, name 17 px, small header buttons, tabs 12 px, cards p-3, rows 12 px, activity numbers 17 px), Hide Chat, Send In-App Notification (inputs 36 px, 5-row message), Block, Blocked Words â€” all 520 px wide. tsc + eslint clean.

## Organizer can EDIT a participant's wish (Jamal, 2026-11-09) - backend + portal, DB CHANGE
- Reverses the V1 rule "the organizer never rewords a participant's wish". `assertCanEdit`: the event owner may change
  any wish (message, recipient, type, media); a participant still only their own. `can_edit` = owner always.
- The wish keeps the participant's name; `event_wishes.edited_by_organizer_at` is set â†’ `edited_by_organizer: true` for
  everyone (organizer + participants in the list). The writer editing it again clears the mark.
- Portal: Edit Wish now on every wish's â‹¯ (chat bubble + Participant Details â†’ Wishes); Edit panel note "This is X's
  wish. It keeps their name, and everyone sees an 'Edited by organizer' label"; label in the chat bubble + View Wish.
  The participant APP does not show the label yet (field is in the API).
- DB: `20261109-wish-edited.sql`, round 3 of `apply-wish-threads.js`, initial_setup.sql, model. **LOCAL applied.**
  âš  PRODUCTION: `node src/database/tools/apply-wish-threads.js --prod --apply` BEFORE pushing the backend â€” the model
  reads `edited_by_organizer_at`; without it the wishes list fails. (Dry run on live: "+ event_wishes.edited_by_organizer_at
  WOULD ADD".)
- Tests: service 22/22 local (+ organizer edits participant wish â†’ saved / marked / name kept, participant sees the mark,
  writer edit clears it). Portal tsc + eslint clean.
- Pushed and checked live. The change-plan reply now says "Plan changed" (was "Plan change scheduled"). Live API test on a temp account: paid booking (Basic) -> payment_status paid, transaction successful; change plan -> applied at once, current plan switched, no pending change (8/8). Browser test per-event-booking on a fresh temp account: 11/11. Both temp accounts and every row they made (events, bookings, payments, invoices) deleted, 0 left.
- Note: a script slip emptied initial_setup.sql locally during this change; restored from the last commit (d7e0fc2) at
  once and the one new line re-added â€” diff vs commit = 1 line.
- **LIVE applied (2026-11-09, Jamal's request):** `apply-wish-threads.js --prod --apply` â€” edited_by_organizer_at on live event_v2 (re-check: already there). Backend + portal can be pushed.
- **Wishes: standard canvas + smaller text (Jamal, 2026-11-09), portal only:** every Wishes panel (View / Edit / Approve / Manage Comments / Send Notification / Hide Chat / Participant Details / Block / Blocked Words / Post Wish) is back to the STANDARD module slide-in (round icon, title, subtitle, âœ• â€” like Guests / Family); the mockup header (eyebrow) is no longer used. Chat text one step smaller (list 12.5 / 11.5, bubbles 12.5, header 14, avatars 34 / 36 / 30, tighter bubbles). tsc + eslint clean.
- **Design reference (Jamal, 2026-11-10):** `C:\Users\LK MEDIA\Downloads\20261109_Wed Wishes updated\Wed Wishes updated\` â€” dashboards, 01_1 per-wish panels (View / Edit / Approve / Hide / Send In-App / Manage Comments / Delete), 02_1 Participant Details tabs, View Full Profile, Block Participant.

## Wed Wishes chat: Online / last seen from the backend (Jamal, 2026-11-10) - backend + portal, no DB change
- Backend `clientWish.lastSeenOf` (was onlineClients): per participant the latest `contact_person_logins.last_seen_at`
  for their number (written by eventOrganizer.touchPresence on EVERY signed-in request, max once a minute â€” app and web).
  `threads[key].online` = seen in the last 3 min; new `threads[key].last_seen_at` (null = never used the app).
- Portal: chat header + Participant Details show green "Online", grey "Offline Â· last seen 5 min ago / today at â€¦ /
  yesterday at â€¦ / 02 Nov", or "Not on the app yet"; list keeps the green dot for online. `useEventWishes` refetches
  every 30 s while the tab is open (new wishes, unread, presence without reload).
- Tests: service 22/22 + presence local (just used â†’ Online + last_seen; 10 min ago â†’ Offline, last_seen kept).
  tsc + eslint clean. Needs backend push (Render) + portal push (Vercel) â€” both were BEHIND on 2026-11-10.
- **Block Participant = Jamal's design (2026-11-10), portal only, no backend change:** standard slide-in (Ban icon) â†’ person
  card + Active pill, pink warning "This participant will no longer be able to post wishes or interact in this event.",
  **Reason for Block \*** dropdown (no default; button off until chosen), **Note (Optional)** 0/300, Cancel / Block
  Participant. REMOVED: reason radio list, "Hide their existing wishes" switch (blocking no longer hides their wishes),
  bottom info note. Unblock: person card (Blocked pill) + "Why they were blocked" + Unblock. tsc + eslint clean.
- **Participant Details â†’ Comments = Jamal's mockup (2026-11-10) - backend + portal, no DB change:** **Filter** button on the
  Comments card (Written by: Everyone / Participants / Event Organizer; On wish type: All / Text / Image / Video; "Filter (n)",
  Clear filter) - the All / Visible / Hidden chips + counts follow it. Time shown as "02 Nov â€¢ 10:30 AM". **Edit Message on
  EVERY comment** (was only the organizer's own). Backend `clientWish.updateComment`: the event owner may reword any comment
  (name kept), `can_edit` = owner always - same rule as wishes (no "edited by organizer" label on comments; would need a DB
  column). Portal shows Edit on all rows; on the OLD backend a participant comment edit gets 403 -> push backend first.
  `node --check` + tsc + eslint clean; not seen in a browser.
- **Slide-in panels smaller (Jamal, 2026-11-10), portal only:** the STANDARD module-kit `ActionSheet` (every module: Wishes,
  Guests, Family, Participants, RSVPs, Groups, Agenda, Post Wish / FormPanel sheets) - title 19 -> 16 px, subtitle 12 px,
  round icon 44 -> 36 px, header px-4 py-3, body p-4 with base text 12.5 px (was browser 14 px), footer px-4 py-3 with
  36 px / 13 px buttons (were 40 px). Wishes panels (`wish-panels.tsx`) text one step down too (14 -> 13.5, 13.5 -> 13,
  13 -> 12.5). tsc + eslint clean; not seen in a browser.

## Wishes Settings = Jamal's mockup + Participant Display (2026-11-10) - backend + portal, NO DB change
- Page (`wishes-panel.tsx` WishesSettingsPage): **Wish Visibility & Publishing** = Enable Wed Wishes Menu (the event's
  `menu_ids` via useSetMenuShown, saved with Save; locked on for a Default menu, off when the plan lacks it), Allow Text /
  Image / Video Wishes, Show Likes. **Moderation & Privacy** = Filter Blocked Words, Notify Organizer of New Wishes, Hide
  Wishes for Blocked Participants; pink "Participant video uploading is disabledâ€¦" note when Allow Video is off.
  **Participant Display** (new, full width) = Show Profile Photo, Name, Relationship, Bride / Groom Side, Wish To, Time.
  Jamal chose "mockup only": Allow New Wishes, Wish Details Screen, Show Wish Photo / Video, Allow Comments, Hold Flagged,
  Notify of Flagged and the Manage Blocked Words button are OFF the page (saved values kept; Blocked Words = header button).
- Backend `clientWish.service` (settings live in `events.wish_settings` JSON - no migration): new keys allow_text,
  allow_video (unset = follows allow_photo, the old single switch), relationship, side, audience, notify_new (default
  off), hide_blocked (default off); `name` is now a real switch (off -> other participants see "Guest" on wishes AND
  comments). Participant posts refused per kind (`assertKindAllowed`: text / image / video, also on media replace).
  Wishes carry `relationship` + `side` (participant row; hidden from others when off). notify_new -> in-app `wish_new`
  to the owner (not for a flagged wish, which already notifies). hide_blocked -> other participants' list + detail drop a
  blocked writer's wishes. `audience` / relationship / side: the API sends the setting; the V2 APP does not read the new
  ones yet (needs app work to hide the Wish To badge / show relationship + side).
- Same day: conversation header â“˜ + Block icon buttons REMOVED - Participant Details and Block / Unblock are in the â‹¯
  menu (with Hide Chat, Remove Participant). GlobalLoader: with a dialog / slide-in open the loader now sits INSIDE that
  panel (top-most) instead of full screen - every module.
- node --check, settings unit check, tsc + eslint clean. Not seen in a browser.
- **Wishes Settings â†’ Blocked Participants card (Jamal, 2026-11-10):** full-width card under Participant Display - count pill,
  search (name / note / relationship), reason filter (All / Inappropriate / Spam / Harassment / Other), one row per blocked
  writer (photo, name, side â€¢ relationship Â· "Blocked 10 Nov 2026", note, reason pill, **Unblock** -> the usual Unblock panel).
  Built from the wish list (one row per blocked writer's latest wish); someone whose wishes were ALL deleted is not listed.
  Backend: `author_block` now also has `blocked_at` (event_wish_blocks.created_at; no DB change). tsc + eslint + node --check clean.
- **Blocked Participants = a TILE, not a settings card (Jamal, 2026-11-10):** the Settings-page card is REMOVED. Wed Wishes
  overview row now has a 6th tile **Blocked Participants** (count = counts.blocked_users); click = Conversations filtered to
  blocked people (status "blocked", hidden chats included so the list matches the count). Unblock from the chat â‹¯.

## Contact = new event sidebar section, chat like Wed Wishes (Jamal, 2026-11-10) - PORTAL ONLY, SAMPLE DATA, backend later
- `events/[id]/_components/contact-chat.tsx` (`ContactPanel`), tab `contact` in event-tabs.ts (TOP group: Dashboard Â· Event
  Info Â· Contact; no app menu for it in V2), rendered in event-detail.tsx. Header "Contact" + "Sample data" pill + Preview
  notice; tiles Conversations / Unread Messages / Awaiting Reply / Resolved / Online Now (click = filter); Conversations
  (search, filter All / Awaiting your reply / Online now, tabs All / Unread / Resolved, unread badge, clock = awaiting,
  check = resolved); conversation = participant left, organizer right (âœ“âœ“), day pills, â‹¯ Mark as Resolved / Reopen, Mark as
  Unread, Call; composer = quick replies, photo, emoji, Enter to send. Reuses Wishes chat parts (ChatAvatar, Presence,
  DayPill, useFitHeight, listTime now exported from wishes-chat.tsx).
- 5 sample conversations (Aditi, Rohan, Neha, Karan, Rahul) live in browser state: replies / resolve / unread work on screen,
  NOT saved, gone on reload. Backend TODO (to discuss): list / send / read / resolve; probably the existing Contact Person
  chat (contact_person_logins presence) - replace sampleThreads() + useState with a hook.
- tsc + eslint clean; not seen in a browser.

### 2026-11-10 - My Events card matches mockup (portal)
- events/page.tsx EventRow: status pill gets an icon (check Published/Completed, page Draft, broadcast Live, ban Cancelled); category tag gets a heart, privacy tag a lock (Private) / globe (Public).
- New line under the tags: 'RSVP: n Confirmed â€¢ n Pending' (or 'No responses yet') | 'Last updated: 10 Jan 2026, 10:24 AM' from pending_count/confirmed_count/updated_at (already sent by GET /client/events). Frontend only.


### 2026-11-10 - Social Links rebuilt to mockup; platforms dynamic (backend + portal)
- New table `social_platforms` (key, name, Iconify icon, color, url_placeholder, is_custom, sort_order, is_active) seeded with 9: Instagram, YouTube, Facebook, WhatsApp, X (Twitter), Telegram, LinkedIn, Website, Others. Migration sql/20261110-social-platforms.sql + tools/apply-social-platforms.js. APPLIED on local AND production (2026-11-10).
- Model SocialPlatform. clientSocialLink.service: catalog() (60 s TtlCache, falls back to a built-in list if the table is missing); list returns `platforms`; every link gets platform_icon / platform_color; isPreset = only the 4 auto rows.
- create accepts platform_key: empty preset row -> filled (same row); other platform -> new row with its key (one per platform per event, "already added" error); Others -> custom row (platform_name = display name, optional icon). Controller pick() passes platform_key. Tested on local DB.
- Portal social-links-panel.tsx rebuilt: header + Add Social Link, tiles Total / Visible / Hidden (filter), search, status select, list (table) / grid view, row menu (View, Edit, Show/Hide, Move up/down, Delete). Add/Edit = ActionSheet: platform grid from the API (already-added greyed), Display Name, Profile/Page URL, Visibility switch. Platform locked on edit. Only links with a URL are listed.
- Not done: admin screen to manage platforms; V2 app shows the new platforms (WhatsApp, Telegram...) with its generic link icon until it reads platform_icon.

### 2026-11-10 - Downloads module (backend + portal)
- Tables `download_categories` (seeded Invitation/Travel/Stay/Agenda/Info/Other, colour per chip) + `event_downloads` (title, category_key, file_url/name/type/size, description, visibility all|bride|groom, download_access all|confirmed, expires_at, show_in_app, download_count, sort_order). sql/20261110-event-downloads.sql + tools/apply-event-downloads.js. Menu `downloads` (#14) already existed local + prod.
- APPLIED LOCAL and PRODUCTION (2026-11-10).
- Models EventDownload, DownloadCategory; clientDownload.service/controller; routes GET/POST /events/:id/downloads, POST /events/:id/downloads/file (multer 25 MB, by extension), GET/PUT/DELETE /downloads/:id, POST /downloads/:id/hit (+1 for participants; host not counted). eventOrganizerAccess ITEM_ROUTES + event delete purge. Participants get only visible, unexpired files for their side; confirmed-only files come without file_url unless RSVP yes. Tested on local DB.
- Portal downloads-panel.tsx to the mockup: tiles Total/Visible/Hidden/Total Downloads, notice, search + category + status filters, list/grid, row menu (View, Open, Edit, Show/Hide, Delete), Add/Edit ActionSheet (title, category chips from API, auto file type, drag-drop upload, description, visibility, download access, expiry date, show in app), details sheet, DeleteSheet. Tab `downloads` in event-tabs (menu slug downloads, Download icon) + event-detail.
- V2 mobile app does not have the Downloads screen yet.

### 2026-11-10 - Loader over main content; Social Link view as panel (portal)
- global-loader.tsx: with a dialog/panel open, the loader no longer goes inside the panel; it is drawn fixed over #main-content's visible area, inserted just before the panel (above its backdrop, below the panel).
- social-links-panel.tsx: View Details is now an ActionSheet (slide-in) with URL / Description / Settings sections; Delete uses DeleteSheet.


### 2026-11-10 - Near By places (backend + portal)
- Tables `nearby_categories` (10 tiles: Hotel, Restaurant, Hospital, Parking, ATM/Bank, Fuel Station, Temple, Shopping, Tourist Spot, Other; Iconify icon, colour, Google place types) + `event_nearby_places` (saved place: google_place_id unique per event, name, description, category, address, lat/lng, distance_km, rating, map_url, photo_url, show_in_app, sort_order). sql/20261110-event-nearby-places.sql + tools/apply-event-nearby-places.js. Menu `near-by` (#10) already existed. APPLIED LOCAL and PRODUCTION (2026-11-10).
- clientNearbyPlace.service/controller; routes GET/POST /events/:id/nearby-places, GET /events/:id/nearby-places/suggestions (?categories=&q=&radius_km=&sort=), PUT /events/:id/nearby-places/reorder, PUT/DELETE /nearby-places/:id. Google Places API (New) called server-side only (same GOOGLE_MAPS_API_KEY as V1; Render reads Places_API too), suggestions cached 10 min; photos copied into storage on save (googleusercontent only). Older auto Near By (nearby_settings/cache) untouched.
- Tested local: suggestions by tile + text search, save, duplicate skipped, list counts. Google returns NO photos for this key (even Taj Mahal) -> places show their category icon; enable Places photos on the Google project to get pictures.
- Portal nearby-panel.tsx to mockup: tiles Total/Visible/Hidden, search + category + status, list/grid, row menu (View Details, Edit, Show/Hide, Move Up/Down, Delete), Add Nearby Place sheet (Google search box, category tiles from API, Near venue, radius, sort, suggestions with Add/Selected, Selected Nearby Places strip, Save Nearby Places (n)), Edit sheet, Details sheet, DeleteSheet. Tab `nearby` (menu near-by, MapPinned icon).

### 2026-11-10 - Loader position fix (portal)
- global-loader.tsx: with a right-side panel open, the loader box now ends at the panel's left edge (was full content width, so the spinner sat half under the panel). Centred dialogs keep the full content width. Applies to every module.


### 2026-11-10 - Near By uses the event location (pin -> map link -> address)
- clientNearbyPlace.service locate(event): venue pin, else coords in the venue map link, else venue name + address looked up on Google (Text Search, cached 24 h). list/suggestions/add use it; venue.source = pin | map_link | address. Tested all three.
- Portal nearby-panel: 'Near <venue name>' pill (tooltip = where the location came from) on the page and in Add Nearby Place; note when it came from the address; 'Event location not found' only when all three fail.


### 2026-11-10 - Loader covers main + panel together (portal)
- global-loader.tsx: with a dialog/panel open, one fixed loader from the content scroll box (under the top bar, right of the sidebar) to the window's right/bottom edge, above the panel (z-60, pointer-events-none so a click can't close the panel). Top bar + sidebar stay uncovered. No panel open: unchanged (covers #main-content).


- global-loader.tsx: panel-open loader now starts at the sticky top bar's bottom edge (the page scrolls as a whole, so after scrolling the content box top went above the window and the loader covered the top bar).


### 2026-11-11 - Loader with a panel open = everything except the sidebar; Near By location line removed (portal)
- global-loader.tsx: with a dialog/panel open, one fixed loader from the sidebar's right edge to the window's right/bottom, top 0 (covers top bar, content and the whole panel; sidebar clear), z-60, pointer-events-none. Panels themselves unchanged (a 'panel below the top bar' try was reverted on request).
- nearby-panel.tsx: the 'Places are found around the event location' line is removed; only the 'Event location not found' warning remains.
- Checked in a real browser (Playwright on local portal + backend, write requests delayed 5 s): Social Links save with the panel open, Near By page. Test links removed afterwards.


### 2026-11-11 - Module testing checklist + /test-module (portal repo)
- docs/MODULE_TESTING.md: the 11 checks every module passes (page loads, loading state, error message, add, saving state = button spinner + loader over all but the sidebar, edit, view slide-in, hide, delete, clean up, no errors).
- e2e/module-check/ (run.cjs, lib.cjs, modules/social-links|downloads|nearby.cjs): npm run test:module -- <module|all> [--local] [--event id]. Live by default (QA account from .env.qa-test, event #37); saves held 4 s to photograph the saving state; screenshots + report.json in Documents\EventInvite_Portal_Test\<date>_<module>.
- .claude/skills/test-module/SKILL.md = the /test-module short command.
- First run on live: social-links 11/11, downloads 12/12, nearby 12/12 pass; all test data cleaned.


### 2026-11-11 - Add Nearby Place panel = mockup; manual Vercel deploy
- nearby-panel.tsx AddNearbySheet rebuilt to Jamal's design: large rounded panel, bold section labels with info icons, all 10 category tiles incl. Other (focuses the search box), 'Near venue' pill, address line with pin, selected suggestion = filled 'Add to Event', Selected Nearby Places box. Follow-up (local, NOT pushed yet): Near venue / Radius / Sort By on one row.
- Vercel did NOT auto-build push f01dd5a (GitHub status stuck 'pending'). Deployed manually: fresh clone of main (no .env.local) -> vercel deploy --prod (project eventmanagementclientv2). Live checked with the QA account: new panel shown.


### 2026-11-11 - Module checks for Agenda, Family, Live Streaming, Media, Wed Wishes (live)
- New e2e/module-check/modules: agenda, family, live, media, wishes. lib: saving state recorded as its own step (flow continues), k.note() for design findings, k.isSlideIn(); run.cjs clears old screenshots per run.
- Live results (event #37, all test data removed): Agenda 10/12, Family 10/12, Live Streaming 11/15, Media 12/15, Wed Wishes 14/15. Every add/edit/hide/delete WORKS.
- Gaps found vs docs/MODULE_TESTING.md (design, not breakage): no spinner on Save (Agenda, Family, Live, Media folder); delete is a small popup, not the DeleteSheet (all five); Live Streaming Add/Edit/View are centre popups, not slide-in panels.

### 2026-11-11 - Module gaps fixed (portal, NOT pushed yet)
- Jamal confirmed: delete = CENTRE POPUP everywhere (his 2026-11-09 choice; my checklist had wrongly said slide-in DeleteSheet).
- module-kit DeletePopup (sheets.tsx): title, one line, Cancel + red Delete with spinner, locked while busy. Used in Agenda, Family, Media (folder / folders / files), Live Streaming, Social Links, Downloads, Near By (the last three were DeleteSheet). Wishes reply / wish / remove participant already popups with spinner.
- Save spinners: Agenda (Save/Update Session), Family (Save/Update Member), Media (Save Folder), Live Streaming (Add/Save).
- Live Streaming Add/Edit + View: centre Dialogs -> ActionSheet slide-in panels.
- Media toasts: "Category added/updated/removed" -> "Folder added / updated / deleted — its files moved to Media".
- Tests: lib.confirmDelete() checks popup + spinner (step 9b); docs/MODULE_TESTING.md rows 7 + 9 updated.

### 2026-11-11 - Guests / RSVPs / Participants tested on live + fixed (portal, fixes NOT pushed yet)
- Re-test after the first batch of fixes: all 8 earlier modules 113/113 pass on live.
- New checks: e2e/module-check/modules/guests.cjs (makes a guest group if none), rsvps.cjs (test guest via API with a first "maybe" answer; Hidden tab for hidden rows), participants.cjs (full form add, block/unblock, hide). lib: api() retries once on ECONNRESET.
- Live results before fixes: Guests 13/16, RSVPs 13/15, Participants 13/15 — everything works; gaps = no Save spinner + slide-in delete.
- BUG fixed: RSVP "Status: Not Invited" filter always empty — rsvps-view now sends show_uninvited when status = not_invited.
- Fixes: DeletePopup for Delete Guest, Delete Response (RSVP), Delete Participant; spinners on Save Guest / Save Changes, RSVP "Mark as …", Participant Add/Update + Edit Save Changes.
- Not a bug (test fix): RSVP Hide tick starts ticked by design.

### 2026-11-11 - Contact Messages = Jamal's 8 screens, REAL backend (backend + portal + app) - DB CHANGE, NOT pushed
- Designs: Downloads\EventInvite_Contact_Person_All_8_Screens (inbox, action menu, reply, resolve, block, remove, contact person details, participant details).
- Flow: participant (app: Event > Contact Person > Chat) -> event_contact_chats -> portal Contact page; the OWNER now replies / resolves / blocks from the portal (Jamal's choice; before only the contact person could reply). Team replies show the contact person's name to the participant.
- INQUIRY = one question round (Jamal chose "A, no titles"): first participant message, or first after Resolved / Removed, opens one; Resolve closes it.
- DB: sql/20261111-contact-inquiries.sql + tools/apply-contact-inquiries.js: table event_contact_inquiries; event_contact_chats + awaiting_since, reply_count, reply_seconds, block_reason/note/duration(event_end|permanent)/blocked_at, remove_reason/removed_at; messages + photo, size_bytes. Back-fills old chats. APPLIED LOCAL ONLY. Prod: run --prod --apply BEFORE pushing the backend.
- Backend clientContactChat.service rewritten: list (stats, contact, performance avg reply time, options), recipients + POST /events/:id/contact-chats (New Message), GET .../:chatId/details (profile, inquiry summary, inquiries, activity), PATCH status with resolve/block/remove forms (+ notify participant = auto note in chat + bell), unblock/reopen, photo on messages (multer `photo`, JPG/PNG/WEBP <= 5 MB), "until event ends" blocks lift by themselves, owner bell contact_chat_message once per waiting spell. Contact Online = contact person OR owner seen recently.
- Tested on local DB: 22/22 service checks + 11/11 HTTP checks (in-process app on :5099); test data removed.
- Portal contact-chat.tsx rebuilt to the screens (sample data gone), hooks in use-event-engagement.ts (inbox polls 15 s, open chat 5 s). Contact Settings button left out (no design). Remove Conversation is the design's slide-in panel (reason + notify), not DeletePopup. tsc + eslint clean; NOT seen in a browser yet.
- App: contact chat bubbles show photos (ContactChatMessage.photo). dart analyze clean. Participants still send text only.
- LIVE (2026-11-11, later): apply-contact-inquiries.js --prod --apply DONE on live event_v2 (12/12 columns, 1 old chat back-filled). Backend 989cadb + portal pushed; Render serves the new routes. Portal fixes a40d762 (photo inputs onChange + e2e/module-check/modules/contact.cjs) and dd7f7fe (0 counts) auto-built on Vercel.
- `npm run test:module -- contact` on live (QA account, event #37): 12/12 pass (New Message, reply + photo, details panels, resolve/reopen, block/unblock, remove). Screenshots: Documents\EventInvite_Portal_Test\2026-11-11_contact. The test chat with "Aditi Sharma" (test participant) stays on live as status removed (no hard delete).
- Not tested on live: a participant writing FROM THE APP (needs a participant login on a phone). That path passed locally. App photo display needs an app build.
- Seeder contact-chats-demo.seeder.js APPLIED on live event #37 (Jamal asked): Aditi (awaiting, 2 unread), Karan (resolved, 2 inquiries), Neha (never answered, 3 unread + auto reply), Rahul (blocked until event ends); Rohan left free for New Message tests. Old removed test chats deleted. Re-run the same command to reset the inbox.
- Live check after seeding: 13/13 pass (new step 2b: tiles = API, opening unread clears it, Awaiting / Blocked filters). Rahul Sharma's avatar shows an empty circle (his participant photo URL does not load — data, not the Contact page).

### 2026-11-11 - Contact: "Replying to" = dropdown + quote (backend + portal + app) - DB CHANGE, LIVE
- Jamal: the Reply panel's "Replying to" was a read-only box; now a dropdown of the participant's messages (newest first, newest picked). The pick is saved as event_contact_chat_messages.reply_to_id (only a participant message of the same chat) and shown as a quote above the team reply in the portal chat AND the app (needs an app build).
- Column added via apply-contact-inquiries.js (same SQL file): applied LOCAL + LIVE, then backend pushed. Message sender names for participants now use the event guest-list name (was the account name).
- Seeder contact-chats-demo: --name "<event>" (must match one) and --skip "a,b" (real accounts). Applied on live #36 "Jamal And Fahmi" (skipped ismail g, Jamal1) and re-applied on #37.
- Live check: 14/14 incl. new step 6b (pick an older message, send, quote saved + shown).

### 2026-11-11 - Contact: sharp corners + multi-select New Message; slide-in scroll fix (portal only, 3142508, LIVE)
- Contact module: cards/boxes rounded-xl/2xl -> rounded-lg (theme 6px); its panels dropped `large` (floating rounded sheet) for the standard docked slide-in like other modules.
- New Message: checkbox list + "Select all (n)" + removable chips; button reads "Send to N". useStartContactChat now takes participantIds[] and posts one request per person (no backend change); one toast, partial failures reported.
- Bug: Upload Media (Create Video) on short screens squashed the "Selected Files" card (overflow-hidden flex child shrank) so the video row + Trim & Music were cut off and nothing scrolled. Fix in module-kit ActionSheet: body children `shrink-0` -> every module's slide-in scrolls instead of squashing. Verified live at 1366x640.
- Live check contact 14/15 (2b only failed because the earlier run had read the unread chats); seeder re-applied on #37 afterwards.

### 2026-11-11 - Live Streaming = "Live Stream Updated" screens (backend + portal + app) - DB CHANGE, LIVE
- Designs: Downloads\Live Stream Updated (8 images). Jamal's corrected flow: 1 Overview, 2 Create Category, 3 Create Live Stream = ONE right-side form (3A platform dropdown, 3B visibility dropdown), 4 Review & Create, 5 View Live Stream, 6 Share Stream.
- Jamal chose "real data only" for the View page: likes / comments / reactions / live chat from the mockup are NOT built (no data source). Viewers are real: POST /client/live-streams/:id/view when a participant taps Watch Live (app), event_live_stream_views + views_count.
- Migration 20261111-live-stream-upgrade.sql via tools/apply-live-stream-upgrade.js: applied LOCAL + LIVE before the backend push. Types: is_active, default_visibility, notes, description 300. Streams: rtmp_url, visibility (6), end_time, status, started_at, ended_at, notes, auto_go_live, notify_participants, views_count, platform enum + teams / custom_rtmp / embedded. New table event_live_stream_views.
- Status shown = statusOf(): organizer's Go Live / End Stream wins; else with auto_go_live the schedule decides in the event's time zone (default Asia/Kolkata). No cron. `set_status` = stored value, `status` = shown.
- Participants: private never visible, unlisted only by id; notes + rtmp_url never sent to them. "Show Stream in Event Page" = is_enabled (old column, the app's switch still works).
- New endpoints: PATCH /live-streams/:id/status, POST /live-streams/:id/duplicate, /share (in-app notification to all app participants), /view. Category save accepts display_order (1 = first). Cover max 5 MB (was 2).
- Notifications: live_stream_scheduled (on create) and live_stream_live (Go Live), only with Notify Participants on.
- Portal live-panel.tsx rebuilt; e2e/module-check/modules/live.cjs rewritten for the new flow.

### 2026-11-11 - Live Streaming: Category active status & "Turn on a category first" fix (backend + portal)
- Cause: When `is_active` was missing/undefined or `null`, the client treated the category as inactive (`!g.type.is_active` was true). This marked newly created/existing categories as "Inactive" and blocked "+ Create Live Stream" with toast "Turn on a category first." Furthermore, there was no quick action to activate the category.
- Backend (`clientLiveStream.service.js`): `presentType` now uses `r.is_active == null ? true : truthy(r.is_active)` so unset/null rows default to active (`true`), and `apply-live-stream-upgrade.js` gained `--activate-all` and backfills NULL `is_active` to 1.
- Portal (`live-panel.tsx`):
  - Added `isTypeActive(t)`: categories are active by default unless explicitly `false`, `0`, or `'0'`.
  - Added "Turn On Category" / "Turn Off Category" toggle button directly in the category's `⋯` actions menu using `saveType`.
  - "+ Create Live Stream" (`addStream`): if no categories are active, it immediately opens the category sheet to turn it on instead of a dead-end toast.
  - Stream sheet (`StreamSheet`): `offered` categories list uses `isTypeActive(t)`.
  - Category sheet (`CategorySheet`): `active` initial state uses `isTypeActive(type)`.

### 2026-11-12 - Live Streaming live test FAILED: Render never deployed 0ecff1d; Visibility = Public / Participants only (portal + backend, NOT pushed)
- `npm run test:module -- live` on live: 1/14. The page crashes ("reading 'tone'"): the live API still returns the OLD stream shape (no status / visibility, categories without is_active) - Render did not deploy 0ecff1d although it is on GitHub. 3e88eef (category is_active fix) still unpushed.
- Portal guard: StatusBadge falls back to Scheduled when status is missing (no more white-screen crash).
- Jamal: keep only Public and Participants Only. LIVE_VISIBILITIES + backend VISIBILITIES cut to those two; old values (guests / invite_link / unlisted / private) open and copy as Participants Only (never widened to Public); participant-side guards for old private / unlisted rows unchanged. No DB change (column keeps its old values). live.cjs expects 2 options. tsc + eslint clean.
- LIVE re-test after Jamal pushed backend d5b295b + portal 1130c95 (Render now serves the new stream shape): `npm run test:module -- live` 16/16 pass (category, error message, saving state, add, edit, view + Go Live / End, share, duplicate, hide, delete popup + spinner, clean-up, no errors). Visibility dropdown shows 2 choices. All QA test data removed. Screenshots: Documents\EventInvite_Portal_Test\2026-11-12_live.

### 2026-11-12 - Settings buttons with a label + Contact Settings (portal only, NOT pushed)
- Contact page header: Contact Person | **Contact Settings** | New Message. Contact Settings = right-side panel with the Contact Person form (same form as event Settings > Contact Person: name, photo, role, mobile, WhatsApp, email, address, preferred time, languages, about). No new backend - there are no contact-chat settings in the backend.
- Icon-only ⚙ buttons replaced with labelled outline buttons: Family -> "Family Settings", Participants -> "Participant Settings" (Wed Wishes already had "Wishes Settings"). No other module had a ⚙ button.
- Contact Person form Save Changes now shows a spinner. tsc + eslint clean.

### 2026-11-12 - Media module check on live
- `npm run test:module -- media` (QA account, event #37): 15/15 pass (empty-name error, saving state, add folder, upload image, file Details panel, delete image + popup spinner, edit folder, delete folder, clean-up, no errors). Test folder + image removed. Screenshots: Documents\EventInvite_Portal_Test\2026-11-12_media.
- Not covered by this check: video / short upload, Create Album / Video / Short, multi-select actions, Move / Rename / Download.

### 2026-11-12 - Media extended check (media-extra.cjs) on live + Rename bug fixed (backend, NOT pushed)
- New e2e/module-check/modules/media-extra.cjs + fixtures/ (qa-video.mp4 640x360 5 s, qa-short.mp4 360x640 5 s, qa-music.mp3, made with ffmpeg-static): 3 images at once, Create Video (sidebar), Create Short (sidebar, empty-submit error), Rename, Download, Move, Multi-select Copy + Select All bulk Delete, Create Album (error, 2 images + MP3, save) -> Play -> Edit -> Delete. Plan limits checked: QA plan = 7 photos / 2 videos (shorts count; copies count) - a full plan shows "reached its limit of 2 videos" / "Copying would go over your plan's 7 photos".
- Live result: 19/20. All test data removed (event #37 back to Media + QA Album folders, 3 photos, 1 short).
- BUG: Rename of an IMAGE said "Renamed" (PUT 200 "Updated.") but nothing was saved - clientGallery.service updateItem only took `title` for videos. Fixed: title saved for every item (empty -> falls back to file name). No DB change (title column exists). Re-run media-extra after the backend push - E4 should pass.
- Backend bdc65da (Rename fix) pushed + live on Render (checked 12:15). media-extra.cjs gained E6b View Full Screen, E6c Edit Details (short title / description / Show in Event App), E6d Hide / Show from the details panel. Live re-run: **23/23 pass**, all test data removed.

### 2026-11-12 - Album intro = only the typed Intro Text; cover survives photo delete (portal + backend, LIVE)
- Jamal: with Intro Text empty the album NAME played as the intro (11-05 fallback in album-builder.tsx). Now the intro shows only the typed text; empty = no intro in preview / timeline / total, summary "Intro: No text yet" + "Intro Text (Not added)", Save asks "Please enter the intro text, or switch the intro off." (the backend already required it). Portal 3c5a12d + a88e013.
- Code review found: deleting a photo from Media deleted its file even when an album used it as the cover ("Use as Cover" / first slide auto-picked) -> broken album cover. dropItemFiles now keeps the file while an album cover points at it. Backend 30f01c8.
- No live album had the name saved as intro (QA account has none; the app does not show slideshow albums).
- media-extra.cjs: E10 checks the preview with empty / typed intro text + the saved intro_text; E12b deletes the cover photo and checks the album cover still loads. Live: **24/24 pass**, test data removed.
- Open (Jamal to decide): Cover Image auto-filled with the first added photo; album card shows "Slideshow album" when there is no description.
- Follow-up (Jamal agreed with my suggestion): album card shows no "Slideshow album" when there is no description; a NEW album's cover is the first slide until the organizer picks one (hint "First photo used as cover — change it any time."), it follows reorder / remove; Change Photo / Use as Cover fixes it. Portal 4b66813. media-extra live: 24/24 (checks the hint, the cover following a Move Down, no card subtitle).

### 2026-11-12 - Dashboard / Event Info / Venue / App Menu / Activity Log tested on live
- New e2e/module-check/modules/event-pages.cjs (`npm run test:module -- event-pages`). Live (event #37): **21/21 pass**. Dashboard ready in ~4-5 s, values = API, View Guests / View RSVPs open their tabs, Download QR Code works. Event Info = API (read-only page). Venue: loads saved venue, empty name -> error. App Menu: RSVP (Food Preference), Participants (Profile Screen), Family (Profile Screen), Wish (Show time) each flipped -> saved -> survives reload -> put back; Contact Person empty name -> error, Save Changes spinner + saved. Activity Log = event record.
- Venue SAVE not tried: the QA event's venue has no City, Google Map Link or map pin (all required; Save correctly refuses with 3 "This field is required"). Needs a complete test event to check a venue save.
- Venue save (Jamal OK'd completing event #37's venue): map search "Palayamkottai, Tirunelveli" -> pin 8.719895, 77.734429, Map Link + City "Palayamkottai" filled by the map, name / address kept; saved. Then name change -> saved -> restored to "QA Hall". event-pages live: **20/20**. Note: Near By on #37 now uses the venue PIN (was the address).

### 2026-11-12 - Venue "My Location + hall name" flow + Contact header icons (LIVE)
- event-pages.cjs V4 now does Jamal's real flow: Use My Current Location (Palayamkottai 8.7164, 77.7366) -> type "JK Mahal" -> pick J.K. MAHAL (8.701603, 77.717902, ~2.5 km) -> save -> venue restored by API. NSK Mahal is 71 km away, so the 50 km rule refuses it (correct).
- Open question to Jamal: on an EXISTING event, picking a new place keeps the typed name / address - should it replace them?
- Contact chat header: Participant details + Block icons removed (both in the ⋯ menu). Portal d6eba3d.
- BUG fixed: blocking "Until Event Ends" on an ENDED event lifted at once. Backend refuses it (29e5d65); BlockSheet offers only Permanent with a note when the event has ended (portal 549230a). contact.cjs live: 14/15 - only 2b fails because earlier runs removed the seeded demo chats (re-run contact-chats-demo.seeder.js --prod --apply on #37 with Jamal's OK).

### 2026-11-13 - Event Availability: backend (NOT pushed, prod tables NOT applied)
- Super Admin designs: Downloads\Create Event Updated\Create Event Updated\Super Admin (Create Config, Daily Event Booking Availability + action sidebars, Special Limits Override + action menu).
- Rules agreed with Jamal: limit shared by ALL clients; a multi-day event takes a slot on EVERY day; a date with no config is blocked ("... is not configured for event booking. Please contact admin."); lowering a limit below the booked count is refused and the error lists those events (Mark Fully Booked / Disable Date keep existing events); one live config per category per date (overlap refused - special days = override); Duplicate removed from both menus; client portal gets a railway-style calendar (Jamal to explain the client part).
- Tables availability_configs (category NULL = all, range, daily_max, single/multi date, auto_full, block_weekends, exclude_holidays + holidays JSON, notes, is_active, publish_status draft|published, paranoid) + availability_overrides (config_id, range, mode limit|full|disabled|removed, daily_limit, reason, is_active). sql/20261112-event-availability.sql + tools/apply-event-availability.js. APPLIED LOCAL ONLY. Prod: run --prod --apply BEFORE pushing the backend.
- Every per-date change is an override row (the Override page AND the daily list's Edit Limit / Increase Limit / Mark Fully Booked / Disable Date / Enable / Delete). Shortest range wins, then newest. Daily list is computed (config + overrides + real event count; cancelled / deleted events free the slot).
- API /api/v1/event-availability (super admin, permission event_availability.view / .edit): GET /daily, GET /daily/:configId/:date, POST /daily/:configId/:date/action {action limit|increase|full|disable|enable|remove}; /overrides CRUD + PATCH /:id/status + POST /overrides/bulk; /configs CRUD + PATCH /:id/status. Client: GET /api/v1/client/availability?from&to&event_category_id.
- Event create / date or category change ALWAYS checks the dates (Jamal: no env switch). After go-live clients cannot create events until the super admin creates configs.
- errorHandler now also returns `errors` when an ApiError carries them (the booked-events list).
- Local rule test (service level, temp events removed): 33/33 pass.
- Next: apply prod tables + push (Jamal's OK), then the 3 Super Admin screens in Event_Management_Admin_Frontend (V2).

### 2026-11-13 - Event Availability LIVE (backend + Super Admin screens)
- Jamal: no env switch - event dates are ALWAYS checked (74222ad). Prod tables applied (apply-event-availability.js --prod --apply) BEFORE the push. Backend 2a0ad71 + 74222ad pushed.
- Super Admin (Event_Management_Admin_Frontend V2, d027fa5): sidebar "Event Availability" -> Daily Booking (/admin/event-availability), Availability Configs (/configs, + /configs/[id] edit), Special Limits Override (/overrides), Create Config (/create). Hook src/hooks/use-event-availability.ts; components in event-availability/_components (shared, day-sheets, daily-content, config-form, configs-content, overrides-content).
  - Daily list: 4 stat cards, filter (from/to/category/status/search), ⋯ menu: View Details, Edit Limit, View Booked Events, Increase Limit, Mark Fully Booked, Disable Date (Enable Date / Open for Booking when set), Delete Config (centre popup). Duplicate removed (both menus). Save Draft / Publish only on the config form.
  - Refusals (limit below booked) show the booked events in the panel (errors[] from the API).
  - Editing an override starts as "Set Custom Limit" (increase / reduce are labels worked out from the number).
  - Not in the designs, added: Availability Configs list (edit / switch off / delete); holiday dates input when Exclude Public Holidays is on. "Minimum Required Slots" and the Organizer filter left out (limit is for all clients).
- Local browser test 22/22. LIVE browser test (superadmin login, temp config "QA LIVE TEST" removed after): 21/22 - the 1 miss was timing (live Save ~4 s, list refresh ~2 s later; traced: row shows the new limit). Screenshots Documents\EventInvite_Portal_Test6-11-13_event-availability(_live).
- ⚠ NOW LIVE: there is NO config on production, so clients cannot create events / change dates until the super admin creates configs.
- Next: client-portal railway-style calendar (GET /api/v1/client/availability is ready) - Jamal to explain the client flow.

### 2026-11-13 - Organizer home dashboard redesign (LIVE)
- Design: Downloads\Create Event Updated\Create Event Updated\Organizer\01.png (02_1 / 02_2 calendar + 03 date-first Create Event NOT built yet - waiting for Jamal's answers 2-7: category picker, not-configured look, slot hold, multi-day end date, 6-step wizard, move-event from the ⋯ menu).
- Agreed: the calendar's "Existing Events" lists only THIS client's events; C / B counts are all clients (shared limit).
- Backend a07a77d: GET /client/events accepts from / to (date range) and returns declined_count + downloads_count per row; GET /client/events/stats?year= adds total_messages (invitations sent), total_downloads, year, events_by_month [{month, events, guests}]. Render did not auto-deploy it - Jamal deployed manually.
- Portal 419c5cc + 5941c8d: /dashboard = header (name + photo, Create New Event, Event Availability - DISABLED until the calendar exists), 7 tiles, Guest Responses + Event Status donuts, Events by Month bars (Events / Guests count), Events Overview table (year range / All Dates, search, status filter, RSVPs C|P|D, messages, downloads, response rate = (confirmed + declined) / guests) + ⋯ menu (View Details, Edit, Manage Guests, View RSVPs, Send Message, Event Availability (disabled), Analytics, Duplicate, Download QR, Publish (drafts), Share, Delete popup).
- e2e/module-check/modules/home-dashboard.cjs (`npm run test:module -- home-dashboard`): live 10/10 (tiles + rows = API).

### 2026-11-13/14 - Client availability calendar, Contact Support, Allocation Requests (LIVE except where noted)
- Client calendar (portal c67a6d2 / 5749d9f): /dashboard/events/check-availability. No category; TOTAL slots across configs; unconfigured dates hidden; no slot hold (re-checked on Save). Event Booking Type = Single / Multi Date Event; Book Event / Continue with N Dates opens /dashboard/events/create?start=&end= and fills the Date & Time step (create form unchanged). The dashboard ⋯ "Event Availability" and the header button just open the calendar. "Existing events" = only the client's own. Dashboard header now has only the Event Availability button.
- Contact Support (call back | email) when a date is unavailable -> availability_requests row, ticket EAR-YYYY-(1000+id). Table via sql/20261113-availability-requests.sql + tools/apply-availability-requests.js (applied local + prod). Server computes the unavailable dates and refuses if all dates are open; optional PDF/JPG/PNG up to 5 MB. Endpoints: POST/GET /client/availability/requests, GET /client/availability/requests/:id (own request + live date-wise availability).
- Super Admin (admin c2f319c): Event Availability -> Allocation Requests (/requests, /requests/[id]): stats + search + filters; Reject (category + reason) or Override & Approve (one-time exception slots, expiry 24/48/72 h, capacity check ticked, reason, review popup). Approved dates are bookable ONLY for that client, are used up by one event (markExceptionsUsed) and expire. Local test 13/13.
- Client Allocation Requests (portal 0922f87, pushed): sidebar "Allocation Requests"; list + /[id] Tracking (pending, 24-48 h), Approved (exception table, Continue Event Creation, timeline) and Rejected (reason, Choose Alternative Dates). "View Support Request" on the submitted card opens it. Not built: bell notification on approve / reject, Export List, real emails, support phone / email on the Rejected page (need Jamal's real contact), 6-step Create Event wizard (skipped).
- UI fixes: compact pages like Subscription Plans; full-screen PageLoader on every save / delete; Increase By / Reduce By ADD to or cut the default; override list nowrap + merged Limit column; dashboard table one line, no side scroll.
- ⚠ Backend commit 80ff66b (client reads one request) is local only - git push needs a GitHub sign-in on this PC. Then Render Manual Deploy (auto-deploy does not work for V2).
- ⚠ Live test config #9 "QA CALENDAR TEST" (1-15 Dec 2026) still on production - Jamal to delete or OK deleting. Real configs: #6 November (1-30 Nov, 3/day, 13 Nov override 5).
- Live checks so far: Multi Date partial, Contact Support panel, validation, Single Date Book Event pass. NOT yet live: submit ticket, admin approve / reject, client booking after approval, client Allocation Requests pages.

### 2026-11-16 - Mockup library organised
- Every November design that was only in Downloads copied into `Documents\Event_Invite_Mobile_Screens\{Client_Portal,Admin_Portal}\<Module>` (dated subfolders where a module already had older designs, e.g. `Guest6-11_Updated`). New zips: file them the same way. QR Code designs (20261116) -> `Client_Portal\QR_Code\{Event_Attendance,File_Downloads}`.

### 2026-11-16 - Event Availability live E2E test + deck
- Live run (QA account + super admin, temp config 04-16 Jan 2027, removed after): 56/56 scenarios (config, every daily action, overrides, calendar single / multi, Contact Support call back + email, existing-request cancel flow, approve + reject, client tracking / approved / rejected). Deck: `Documents\EventInvite_Portal_Test6-11-16_event-availability-e2e\Event_Availability_E2E_Design_vs_Live.pptx` (52 slides, design vs live, findings) + scripts.
- Findings: (1) deleting a config does NOT cancel an approved one-time exception (date stays open for that client until expiry) - NOT fixed; (2) plan limit not checked on the calendar - fixed; (3) popup dates in UTC - fixed; (4) ticket year = requested date year (EAR-2027-...) - Jamal to decide; (5) no retry on load error - fixed; (6) admin theme vs pink design - Jamal: forget it; (7) not built: Export List (admin inbox), support phone / email on client Rejected page (need real contact).
- Test tickets EAR-2027-1010/1011/1012 left on live (QA account). Config #9 "QA CALENDAR TEST" still on live.

### 2026-11-16 - Client portal fixes (LIVE)
- Calendar: plan event limit reached -> banner + "Event Limit Reached" instead of Book Event / Continue / Contact Support (shared `useEventLimit()` with EventLimitGate).
- Support popups: Submitted On / Canceled Date shown in local time (prettyDate converts full timestamps; plain dates unchanged).
- Retry: query-provider retried no ApiError below 500, which included status 0 (dropped connection) - now only 4xx are skipped (APP-WIDE); calendar no longer sets retry:false; Retry button on "Could not load availability".
- Dashboard header Event Availability button removed. Top bar New Event hidden on Check Event Availability (+ Create / Edit as before).
- Sidebar = exactly six (Jamal): Dashboard, My Events, Reports (Analytics page), Subscription (Billing page), Profile, Settings. Other pages stay reachable from their links.
- Vercel missed one push (958fdb4) - an empty commit re-triggered it.

### 2026-11-16 - Super Admin portal (NOT committed)
- Daily Booking redesigned to Jamal's mockup layout in the ADMIN theme colours (Jamal: no pink): 4 stat cards (Configured, Fully Booked, Available, Total Bookings), one filter row (Date Range, Event Category, Applies To = All Organizers only, Status, Search, Reset, Create Config), numbered pager, 8 per page.
- Allocation Requests menu: items one line, left aligned. Special Limits Override: info card removed; row view / edit icons removed (in the menu).
- ⚠ Not committed: the admin repo already had ~182 uncommitted files from before (15 Nov shell work). Jamal to decide: commit that first, or commit only these files.

### 2026-11-16 - QR Code -> Event Attendance (backend + portal, LIVE)
- Flow (from V1 code): the ORGANIZER scans the PARTICIPANT's personal QR (My QR in the app). V1 Mark Present saved checked_in_at; V1 Verify Entry saved NOTHING. V2 app is participants-only, so no organizer scanner in the V2 app today. The portal page is a LIST of what was saved (Jamal: no scanner in the portal - a portal scanner was built and reverted).
- DB (prod applied before push): event_participants.check_in_source (event_qr | manual | self_link), check_in_note, verified_at / verified_by_client_id / verified_by_name / verify_method (qr | manual) / verify_note. sql/20261116-participant-attendance.sql, tools/apply-participant-attendance.js.
- API: GET /client/events/:id/attendance (stats for the whole event; list = only participants verified OR checked in), GET .../:pid (+ history), POST .../:pid/verify, POST .../:pid/mark, POST .../attendance/bulk. Organizer scan check-in now works for every event (was private only), refuses blocked, records source event_qr; lookup returns verified fields - the app's Verify Entry must call POST .../verify to save the time when the scanner exists again.
- Portal: workspace sidebar REPORT -> QR Code -> Event Attendance. Stat tiles, Event Attendance / Verified Participants tabs, filters, Scan Source / Verification / Attendance / Scan Time, bulk Mark as Verified / Mark Attendance / Send Notification / Export, menu View Details / Verify / Mark Attendance / Edit / Send Notification / Remove (no eye icon; Session QR and red-lined items left out).
- Tests: local service 17/17 + scan 7/7; live browser 8/8.

### 2026-11-16 - QR Code -> File Downloads (backend + portal, LIVE)
- New table event_download_logs = one row per download (event, file, participant, device, platform, status completed | failed, failed_reason, source app | sample, downloaded_at). sql/20261116-event-download-logs.sql, tools/apply-event-download-logs.js (prod applied before push).
- POST /client/downloads/:id/hit now logs the participant's download (body.status='failed' + failed_reason = logged, not counted); host opens not logged. The V2 app's Downloads screens are still sample-data only - when they become real they just call /hit and the list fills.
- API: GET /client/events/:id/download-logs (stats total / unique / most downloaded / failed; filters search, date range, file type, status, relationship), GET .../participants/:pid (history), DELETE .../participants/:pid (off the list).
- Portal: QR Code -> File Downloads. Menu (red lines applied): View Details, View Scan History, Block Participant, Remove Participant (centre popup). No Access Source column (no QR points).
- Tests: local 9/9; local browser 8/8; live browser 8/8 (QA event #37).

### 2026-11-16 - Sample data on live (all removable)
- Seeders: `seeders/attendance-sample.seeder.js` (--event, existing participants, marks '[sample]', --add-participants N for an empty event, --clear) and `seeders/download-logs-sample.seeder.js` (existing files + participants, source='sample', --clear). Both dry-run unless --apply.
- Applied: attendance #37 (QA) + #36 (Jamal And Fahmi); downloads #37 (9) + #36 (13). Two QA test PDFs added to #37's Downloads ("QA Event Brochure", "QA Session Agenda").
- #39 "Jamal ANd Fahmi 2" has no participants - adding sample participants on live was blocked pending Jamal's explicit OK.

### Open after 2026-11-16
- Approved exception survives config delete (bug). Ticket year rule. Export List + Rejected-page support contact. jsQR not installed (only needed if a browser scanner comes back). Admin portal commits. Organizer scanner in the V2 app (or not) so verify / attendance get real scans.

### 2026-11-17 - Dashboard: Duplicate Event removed from the row menu (portal only, NOT pushed)
- Home dashboard Events Overview ⋯ menu no longer has "Duplicate Event" (Jamal). `dashboard/(dashboard)/page.tsx`: menu item, `useDuplicateEvent` call, Copy icon and the "Duplicating..." loader text removed. The hook itself stays in use-client-events.ts. tsc clean.

### 2026-11-17 - Event Analytics page = Jamal's mockup structure (portal only, no backend change, NOT pushed)
- New page `/dashboard/events/:id/analytics` (`events/[id]/analytics/page.tsx` + `events/[id]/_components/event-analytics.tsx`). Dashboard ⋯ → Analytics now opens it for that event (was the all-events Reports page; sidebar Reports unchanged).
- Layout as the mockup: Back to Event + title; event card (thumbnail, name, status, date, time, venue; View Event / Manage Guests / Send Message / ⋯); tab row (Analytics = this page; Event Details, Guest List, RSVPs, Messages, Downloads open that section of the event workspace in a new tab); Event Overview 6 tiles; RSVP Trend (By Week / By Day) · Guest Engagement · Response Rate; Message Activity · Downloads · RSVP Breakdown; Useful Insights.
- Data = existing endpoints only: event, rsvp-board (limit all + show_uninvited; trend and "vs. last 7 days" built from guest created_at / responded_at), /client/messages?event_id (campaigns summed, max 100), downloads + download-logs. Pending = total - confirmed - declined (Maybe counts as pending). "Opened Event" = guests who joined in the app.
- NOT recorded on the server, shown as "—": Viewed Details, message Clicked per event. Insights show only lines the figures support (so fewer than 5 on a thin event).
- tsc + eslint clean; not seen in a browser.

### 2026-11-17 - V2 clean-up, step 1: unused audit (REPORT ONLY, nothing removed)
- Jamal's plan: (1) find + remove unused tables / APIs, (2) one structure for every API, (3) test Sequelize vs direct SQL then decide, (4) common CRUD, better organised. Keep: super admin + vendor APIs, Website Builder + Public Website. Remove: staff.
- New read-only tool `src/database/tools/audit-unused.js` -> `docs/audit-unused.md` + `.json`. Walks the live Express router (1,059 routes), matches each against the API paths written in the 5 V2 clients, finds backend files nothing reaches, and lists every LOCAL table with rows / model / code that mentions it (196 tables).
- Result: 835 routes referenced, 107 probably (path built from parts), 117 no reference. Tables with no reachable code: only 7 (pincodes, sequelizemeta, vendor_newsletters, vendor_website_pricing_plans / _settings / _matrix_features; model EventParticipantWaitlist has NO table on local).
- Why so little: the V2 admin frontend is still the full V1 copy, so its pages still call almost every API. Code analysis alone cannot shrink V2 - the features to drop must be chosen first, then page + API + table go together.
- Clear candidates: staff portal + staff auth (26 routes), setup wizard (7 routes, 3 files), vendor client auth (7), vendor newsletter (8), old vendor website features / pricing (11).
- Known false "no reference" (KEEP): POST /client/downloads/:id/hit and /client/wishes/:id/report (app, later), OAuth callback (called by Google), /:id routes of the option masters (admin calls them through a shared hook).
- Which website tables: Public Website reads company_website_* (built in admin -> Website Builder); the Website Builder project reads vendor_website_* through /vendors/website.
- Waiting for Jamal: which FEATURES leave V2 (list given in chat). Next after that: remove on local, then the Sequelize vs SQL test.

### 2026-11-17 - Share Event modal = Jamal's mockup + Guests option + public invitation link (portal only, no backend change, NOT pushed)
- New `components/common/share-event-dialog.tsx` (`ShareEventDialog`), used by the dashboard row menu (Share Event + Download QR) and My Events (Share). Replaces the old QR-only popup on both.
- Modal: invitation on the left (saved `invitation_image`, else the drawn artwork); **Shareable Event Link** + Copy Link; **Event QR Code** + Download QR (PNG); **Share via** WhatsApp · Email · Copy Link · **Guests**.
- **Guests** (the extra option Jamal asked for) opens the event's guest list inside the modal: search, Select all, status per row. WhatsApp = a **Send** button per row (one chat per guest - a browser cannot open many at once), **Email Selected (n)** = one draft with every ticked guest in BCC. Both mark those guests Invited (same bulk `invite` action as Send Invitation). Loads up to 200 guests (server maximum); beyond that, search.
- **The link** = `<portal>/e/<qr_token>` - new PUBLIC page `app/e/[token]/page.tsx` (no login): event photo, name, hosts, date, time, venue and the QR code, with "scan in the Event Invite app to join and RSVP". Reads the existing `POST /public/events/qr/resolve`. The link is long (it carries the QR token); a short link like the mockup's `/e/jamal-fahmi-wedding` would need a backend slug.
- tsc + eslint clean; not seen in a browser.
- **Delete Event popup = same look as Share Event (Jamal, 2026-11-17), portal only, NOT pushed:** new `components/common/delete-event-dialog.tsx` (`DeleteEventDialog`) on the dashboard and My Events - still a CENTRE popup: red icon + "Delete Event" + close, the event in a card (artwork, name, date, venue, guests), a red note (removed from your events; QR code and invitation link stop working), Cancel / Delete Event with a spinner, locked while deleting. tsc + eslint clean; not seen in a browser.

### 2026-11-17 - Event sidebar: Invitation + Splash Screen entries; Event Attendance + File Downloads under ADDITIONAL MENU (portal only, NOT pushed)
- View Event sidebar top group = Dashboard · Event Info · **Invitation** · **Splash Screen** · Contact. Both open IN the event page (`?tab=invitation`, `?tab=splash`) = the same Edit Event pages (Invitation Card: category -> template -> your image -> preview; Splash Screen), embedded like Venue (`EventWizard section=… embedded`, Save stays on the page).
- REPORT -> **QR Code** parent REMOVED. **Event Attendance** and **File Downloads** are plain entries at the end of ADDITIONAL MENU (`ADDITIONAL_EXTRA_TABS` in event-tabs.ts); REPORT = Activity Log only. URLs unchanged (`?tab=attendance`, `?tab=file-downloads`).
- tsc + eslint clean; not seen in a browser.
- **Create Event: Splash Screen step REMOVED (Jamal, 2026-11-17), portal only, NOT pushed:** steps now 1 Event Type, 2 Basic Details, 3 Date & Time, 4 Venue, 5 App Menus, 6 Organizer Details, 7 Review, 8 Event Created (`event-wizard.tsx`: S_MENUS 5 … S_CREATED 8; S_SPLASH = 15, a section-only page). Review has no Splash Screen card. The invitation was already out of Create Event (7f). Both are edited from the event sidebar (Invitation / Splash Screen) or Edit Event -> Invitation Card / Splash Screen - those pages are unchanged. A new event starts with no splash row (the app draws its splash from the design, as before a splash is saved). tsc clean; not seen in a browser.

### 2026-11-17 - Live browser test of today's portal changes (portal aa4889b on Vercel)
- New check `e2e/module-check/modules/share-sidebar.cjs` (`npm run test:module -- share-sidebar`); kit now exposes `OUT` + `PORTAL`. Live, QA account, event #37: **19 / 20 pass**. Screenshots: `Documents\EventInvite_Portal_Test\2026-11-17_share-sidebar`.
- PASS: Share Event modal (link, QR, 4 buttons), Copy Link, Download QR (PNG), WhatsApp target, Guests list = API + search + select all, row Send opens that guest's chat and saves Invited, back / close; Delete Event popup (dashboard + My Events; Cancel keeps the event - never confirmed); sidebar order (Invitation, Splash Screen on top; Event Attendance, File Downloads in ADDITIONAL MENU; no QR Code) and all four pages open; Create Event = 8 steps without Splash Screen. QA guest + group removed.
- **FAIL -> FIXED locally, NOT pushed: the public invitation page `/e/<token>` shows "Invitation not available".** The backend answers `/public/*` with `Access-Control-Allow-Origin: *`, and the portal's api client sends the session cookie (`credentials: include`) - a browser refuses that pair. Fix: `api.postPublic` (no cookie) in `lib/api-client.ts`, used by `app/e/[token]/page.tsx`. Proved in a live browser: the same request with credentials omitted is answered. Re-run the check after the push - S8 should pass. No backend change.
- Not clicked: Email Selected / the Email button (they open the PC's mail program).
- Note: the QR token is only ~88 characters, so the link is shorter than feared.

### 2026-11-17 - Event Logo: admin template sample logo + position, host's own logo, Splash Screen page = Jamal's new design (backend + admin + portal, NOT pushed)
- Designs: `Downloads\20261117_Wedding Organizer Mobile App UI\...\Splash` (3 images: the same Splash Screen Customization page with Image / Gradient / Solid Color).
- **Admin -> Invitation Templates -> Step 2 (Design & Background): new "Event Logo" box.** Upload a SAMPLE logo / monogram (JPG / PNG / WEBP, 5MB), Logo Position (the same 9-arrow grid as Image Position), Logo Size (60-200%). Review shows "Event Logo: Top - 100%" or None. The admin Live Preview draws it.
- **Where the logo sits on the card** (admin preview and portal card, same rule): Top / Centre / Bottom join the column of text, so the logo never covers the names; the 6 corner / side positions pin it there inside the card's safe area. 100% = 18% of the card width.
- **Each event can replace it with its own logo:** portal Invitation -> Preview -> Card Settings -> "Event Logo" (Upload / Change / Remove, no crop so a transparent PNG stays transparent). No own logo = the template's sample is drawn. The saved invitation PNG (what the app shows) includes it.
- **Backend:** new columns `event_templates.logo_image / logo_position (default top) / logo_size (default 100)` and `events.logo_image`. Tool `src/database/tools/apply-template-logo.js` - **applied on LOCAL; production NOT yet**: run `node src/database/tools/apply-template-logo.js --prod --apply` BEFORE pushing the backend (the models select the columns, so every template and event query fails until they exist). initial_setup.sql updated. Template service whitelists + checks the 3 fields; client event create / update accepts `logo_image` (http(s) or /uploads only); the template fields go to the portal and the app (TEMPLATE_ATTRS, TEMPLATE_DESIGN_ATTRS); Duplicate Event copies the logo.
- **Splash Screen page rebuilt to the design** (`splash-step.tsx`, `use-event-splash.ts`): left card = Splash Content (Enable Splash Screen, Splash Title, Subtitle / Tagline, Show Event Date, Show Event Logo / Monogram with Upload / Change / Remove) + Design & Style (Image: picture + overlay colour & opacity; Gradient: Linear / Radial, 2-5 colours with +, Direction / Angle; Solid Color: primary colour, Accent / Border colour + "Use for frame & dividers", Border / Frame Style Arch / Rounded / Ornate / Corners / None; then Text + Accent colour, Animation, Display Duration 2-6 s, Music kept). Middle = live phone; right = 6 Quick Templates (drawn in CSS - no artwork files); bottom = Preview (large phone) + Reset to Default. Save stays the page's own button.
- **Splash logo = the event's logo** (else the template's sample) - the same one the invitation draws; Change / Remove on the splash edits the event. A copy of the resolved URL is stored in the splash row (`background_config.logo_url`) for the app.
- Splash storage: no migration - the new settings live in `background_config`; the old columns the app reads (bg_color, background_url, gradient_from / to, music) are still written. Enable off = row saved as `draft` (the app skips it). Title blank = host names / event name.
- **Backend: `GET /client/splash-screens?event_id=` filter** (clientSplashScreen.service.js) - the portal reads its event's row from it whatever the status, because `/for-event` (the app's read) serves only `active` rows and a switched-off splash would vanish from the editor.
- **Mobile app NOT changed:** it does not draw the logo, overlay, frame or 3-colour gradient yet - it needs `background_config.logo_url / text_color / accent_color / frame / gradient_colors / overlay_*` and `duration`.
- Checks: backend services load and the new columns read on local; admin tsc clean; portal tsc + eslint clean. Not seen in a browser (no local servers running; live needs the push + production migration). `graphify update .` could not run (bun is not installed).
- **LIVE DB done (Jamal gave permission, 2026-11-17):** `apply-template-logo.js --prod --apply` ran - production now has `event_templates.logo_image / logo_position / logo_size` and `events.logo_image` (the backend still running on Render ignores them, so nothing breaks before the push). New seeder `src/database/seeders/event-template-logos.seeder.js` (`--prod` dry run, `--prod --apply`; `--force` also redoes templates that have a logo): every template got a SAMPLE logo = two interlocking rings with rays (SVG, transparent), drawn in the template's own accent colour (frame colour, else secondary colour, else gold), position **Top**, size **100%**. Production: **23 / 23 templates set**, 17 SVGs uploaded to the CDN under `template-logos/` (checked one: 200, image/svg+xml). Local: 20 / 20 set. Change any of them in admin -> template -> Step 2 -> Event Logo (after the backend + admin are pushed - until then the live admin does not show the field).

### 2026-11-17 - Splash Screen page: templates + frames from the ADMIN portal (Jamal's answers) - portal + 1 backend change, NOT pushed
- Jamal chose: Quick Templates = admin **Invitation Templates** (the ones the event's plan + category allow - same list as the Invitation page); Border / Frame Style = admin **Frame Styles**; logo = the template's sample logo from admin, host can Change / Remove (own logo, also on the invitation); a new splash **starts from the event's own invitation template**.
- Picking a Quick Template copies its LOOK only (background: colour / gradient incl. via stop + direction / image; text colour = template secondary colour; accent + border = frame colour; frame; overlay). Title, subtitle, switches, animation, duration and music are kept. The logo sample follows the applied template (else the invitation template).
- Border / Frame Style = tiles of the admin's published, active frames (portrait or any), first 7 + "Show all N frames", + None, shown for all 3 background types. "Use for frame & dividers" draws the frame in the Accent / Border colour (same SVG flood filter as the invitation card); off = the frame's own colours. My hand-drawn frames and the 6 CSS quick templates are gone.
- Reset to Default = the invitation template's look. Saving the Splash page always saves the splash (even untouched).
- Stored in `background_config`: frame_id + frame_url (replaces the old `frame` word), template code, rest as before.
- **Backend (NOT pushed): `GET /client/splash-screens/decorations` now returns `frames`** = admin Frame Styles (published, active, with artwork; id, name, file_url, category, layouts). It returned `frames: []` before. Local: 56 frames. Until this is pushed the live splash page shows "No frame styles have been added in the admin portal yet."
- Portal `TemplateOption` gets `frame_style_id` (already sent by the backend).
- tsc clean; eslint clean on the changed files. Not seen in a browser.
- **Pushed + LIVE-tested (2026-11-17):** backend b8d1e53 (splash frames list) + 29193fb (frames NOT narrowed to the client's company - the first live run returned 0 frames because the admin's 53 frames are company 1 and the QA client is not), portal d12095d (Splash page + event logo). New check `e2e/module-check/modules/splash-logo.cjs` (`npm run test:module -- splash-logo`): live, QA account, event #37 = **16 / 16 pass** - frames API (53), templates carry logo + position, Splash page sections, logo in the phone, Quick Templates = admin templates, 3 background types, admin frame tile draws in the phone, template apply, Preview, Save (template + frame + logo_url stored), reload keeps it, Invitation template tiles draw the logo, original splash restored. Screenshots: `Documents\EventInvite_Portal_Test\2026-11-17_splash-logo`. Seen: light / white frame artwork is hard to see on the light frame tiles - a darker tile backdrop would fix it (not done). The check file itself is not committed yet.

### 2026-11-17 - Splash: Splash Components on/off + drag order (portal only, NOT pushed)
- Jamal: "some wanted old fields are missing ... on off section with drag order". The old Splash page's Invitation Menu switches (Event Title, Host / Couple Names, Venue, Decoration) were dropped by the new design. New section **Splash Components** under Splash Content: switches for Event Logo / Monogram, Event Title, Host / Couple Names, Decoration, Subtitle / Tagline, Date & Time, Venue (defaults: Event Title + Venue off), then **Component Order** chips - drag to reorder (same chip style as the invitation's Component Order; off parts struck through but keep their place). The phone draws the parts in that order; Event Title = the event name, Host / Couple Names = Splash Title, Venue = venue name + address.
- Show Event Date / Show Event Logo switches in Splash Content are the same `date_time` / `logo` parts.
- Stored: `background_config.parts` + `order`, and the app's own `components` (event_title, host_names, date_time, venue, invitation_message, decoration_elements, event_logo) + `component_order` column (backend already accepts it - no backend change). Older rows read their switches from show_date / show_logo / components.
- e2e splash-logo: + C1 (switches present, turning on draws the part) and C2 (drag Event Title first -> chip + phone order), S8 checks the saved order / parts / component_order; clean-up restores component_order too.
- tsc + eslint clean. Push was blocked by the permission check (no push asked this time) - waiting for Jamal.
- **Pushed portal e976c8b + LIVE-tested:** `npm run test:module -- splash-logo` on live, event #37 = **18 / 18 pass** (incl. C1 switches + C2 drag order: chip 1 = Event Title and the phone draws it first; S8 saved parts / order / app component_order). First run had 3 failures from the TEST only (it looked for the switches while the Preview popup was still fading out - the page behind a popup is hidden from it); the check now waits for the popup to close. The original splash of event #37 was restored. The check fix is local (e2e file, not pushed).

### 2026-11-17 - Splash: Display Duration = seconds field, 5 to 30 (portal 7309f4d, pushed + LIVE-tested)
- Jamal: "how long that splash shows, min 5 max 30". Display Duration was a 2-6 s dropdown; now a number box "N seconds" with - / + buttons. Typing is free; leaving the box (or Enter) snaps to 5..30, a red hint shows while out of range, - is disabled at 5 and + at 30. Default 5. Saved as `background_config.duration` (whole seconds, clamped again on save); older rows saved 2-6 s come back as 5. No backend change; the splash table has no duration column - the app must read background_config.duration.
- Live check splash-logo = **19 / 19 pass** (new D1: 3 -> 5, 45 -> 30, + disabled at 30, 11 + 1 = 12; S8 checks duration 12 saved). Original splash of event #37 restored.
- Today status written: `docs/today-status/2026-11-17.md`.

### 2026-11-18 - Invitation page = 4-step Invitations flow (Jamal's "Template" designs) - backend + portal, NOT pushed
- Designs: `Downloads\20261117_Wedding Organizer Mobile App UI\...\Template` (001 Choose Template, 02 Customize, 03_1/03_2/03_3&4 Share, 04_0 Sent, 04 + Response Dashboard 1/2 list + empty). Jamal: no RSVP in the list page or the invitation form; the form keeps only the OLD invitation fields, in the mockup's design.
- Jamal's choices: lives in the event sidebar -> Invitation (replaces the embedded Edit Event invitation pages there; Edit Event hub unchanged); step 2 = old fields only, event title / names / date / time / venue read-only with "Edit in Event Info"; sending = SAVE in the db for now (no WhatsApp / email provider).
- Portal `events/[id]/_components/invitation-flow/`: `invitation-flow.tsx` (header card, step bar, step in the URL `?tab=invitation&step=1..4`; new invitation opens on 1, designed one on 4), `choose-template.tsx` (search, Event Category, Most Popular / Name / Newest, style chips, grid, Selected Template + Customize This Template, How It Works), `customize.tsx` (tabs Content = read-only event details + 7 Display switches + drag Component Order; Design = template, primary + accent colour; Media = own picture (custom templates, 9:16 crop) + Event Logo; QR & Access = QR on/off + style; Reset Changes / Save Draft / Save & Continue; Live Preview + Full Preview; Selected Design; Save Checklist), `share-guests.tsx` (By Group / By Individuals (both combine), search + group filter, WhatsApp / Email, email subject, message with undo/redo, bold/italic/strike, lists, link, emoji, placeholders, 500 chars, Schedule for Later, Preview, Save Draft (this browser), Send; Sent screen), `track-responses.tsx` (cards Invitations Sent / Delivered / Joined in App / Scheduled; table Guest, Channel, Sent On, Delivery + actions View, Resend, Copy Guest Link, Download, Remove (centre popup); Invitation Overview; Delivery Snapshot WhatsApp / Email; empty state). `shared.tsx`, hook `use-invitation-sends.ts`.
- Save now also stores the invitation IMAGE (off-screen card -> PNG -> invitation_image). Found: the old wizard's export ref was never attached, so edits did not refresh that image.
- **Backend:** new table `invitation_sends` (one row per guest per send: channel, subject, message, status recorded | scheduled | sent | delivered | failed, scheduled_at, sent_at, delivered_at, opened_at; soft delete). SQL `migrations/sql/20261118-invitation-sends.sql`, tool `apply-invitation-sends.js` (applied LOCAL; production NOT yet - run `--prod --apply` BEFORE pushing the backend). Model `InvitationSend` (registered in models/index.js - that file also has the uncommitted clean-up, commit only this line). Service + controller `clientInvitationSend`, routes `GET /client/invitation-sends/audience`, `GET /client/invitation-sends`, `POST /client/invitation-sends`, `POST /client/invitation-sends/:id/resend`, `DELETE /client/invitation-sends/:id`. Audience = the event's PHONE-BOOK guests (guests.event_id) - the Messages module targets participants (already joined), so it could not be used. Send now = rows `recorded` + guests stamped invited (as the Share popup does); scheduled = rows `scheduled`, guests not stamped. "Joined" = participant matched by guest_id or mobile.
- Checks: backend smoke test on local with temporary QA guests (send, by-group schedule skipping a guest without mobile, email needs subject, past time refused, list + stats + filter, resend, remove) - all OK, cleaned. Portal tsc + eslint clean. NOT seen in a browser yet (no local servers; live needs the push + production table).
- **Update (same day): production table + push + LIVE-tested.** `invitation_sends` created on production (`apply-invitation-sends.js --prod --apply`) before the backend push. The old Edit Event invitation save now stores the invitation image the same way (off-screen card with the real QR -> PNG -> invitation_image). After the image upload the event is refreshed, so Overview shows the new picture. Pushed backend (e36a24f), portal (2f4c641, 6493bf5). `npm run test:module -- invitation-flow` on live, event #37 = **13 / 13 pass** (open from sidebar, Choose Template, Customize tabs + read-only details, Save & Continue (design + image), send WhatsApp, schedule Email, Track cards + table + channel filter, Resend, Remove (centre popup), clean-up; no RSVP anywhere in the flow). The earlier failures came from the TEST only: the sidebar's "RSVPs" item, and live taking a few seconds per filter change. The checks now look inside the flow only and wait for the table to settle (the e2e file change is local).
- Still open: WhatsApp / email are not connected - invitations are only SAVED (status Recorded / Scheduled); nothing goes out and scheduled rows are not sent later.

### 2026-11-18 - Invitation message placeholders (portal de1d1ed, pushed + LIVE-tested 13 / 13)
- Jamal: some variables were missing from the message's Placeholders list. Added: {groom_name} (= host_one), {bride_name} (= host_two) - Jamal asked for bride / groom names instead of host one / two, {end_date}, {end_time}, {venue_name}, {venue_address}, {venue_landmark}, {map_link}, {organizer}, {contact_phone}, {contact_email}, {event_code} (kept {guest_name}, {event_name}, {couple_names}, {event_date}, {event_time}, {venue}, {invitation_link}). Each row in the list: click = insert at the cursor; copy button = copies the token.
- New default message: greeting, event + couple, date/time line, venue line, map link line, invitation link, contact phone. In the preview, a line whose placeholders are all empty for that event (e.g. no map link) is left out.
- Only the preview fills the values; the message is saved as typed (no backend change). Old drafts saved in the browser keep their old text. tsc + eslint clean.

### 2026-11-18 - Invitation Overview card: Edit button (portal 63f4878, pushed)
- Jamal: an Edit button at the end of the "Invitation Overview" title row that goes to step 1. Added (outline, pencil icon, shown only when an invitation is designed) -> Choose Template. The e2e F1 step now clicks it and checks STEP 1 OF 4. tsc + eslint clean.

### 2026-11-18 - Customize step: removed "Selected Design" + "Save Checklist" cards (portal, NOT pushed)
- Jamal asked to remove both side cards on step 2. The side column is gone; the form and the Live Preview now share the width (2 columns on wide screens). The e2e C1 step now checks both cards are NOT shown. tsc + eslint clean.

### 2026-11-18 - Track list missed invitations sent elsewhere; Return to Dashboard; Export (backend + portal, NOT pushed)
- Jamal: "I sent an invitation and can't see the guest in the track list." Cause: the Share Event popup, Guests -> Send Invitation and RSVPs -> Send Invitation all use `POST /client/guests/bulk` action `invite`, which only stamped `invited_at` - it never wrote `invitation_sends`, so those sends never reached Track. Fix (`clientGuest.service.js` bulkUpdate): the invite also writes one `invitation_sends` row per guest (on an event) per channel, status `recorded`. Only WhatsApp / Email are recorded (In-App alone writes nothing); an old call with no channels counts as WhatsApp. Portal `useBulkGuests` now refreshes the Track list.
- Sent screen: "Return to Dashboard" now opens the invitation list (Track step) instead of the portal dashboard (Jamal: "return to dashboard means the invitation list page").
- Track page: kept every mockup section except RSVP (already no RSVP card / column / breakdown / reminder); added the missing **Export** button = CSV of all rows matching the current search / filters (Guest, Mobile, Email, Group, Channel, Sent On, Scheduled For, Delivery, Joined in App).
- Step 2: "Selected Design" + "Save Checklist" cards removed (entry above) - same commit.
- e2e: R1 uses Return to Dashboard; new B1 = bulk invite via the Guests API (+2 rows WhatsApp + Email, In-App skipped) and the rows + Export show on Track. tsc + eslint clean; backend service loads.
- **Then (same day):** Jamal: the list is not a 4th step - remove the step bar there, list only. The wizard is now 3 steps (Choose Template -> Customize & Save -> Share with Guests, "STEP n OF 3"); the Shared Invitations list (`?step=4`, still the default for a designed event and where Return to Dashboard / View Invitations go) shows only the header + list, with no step bar and no STEP badge. e2e updated (checks the list has no step bar / badge).
- **Pushed + live check (same day):** backend ec2bae4 (only clientGuest.service.js + session.md, via a temporary index; the 62 staged clean-up files still staged, HEAD loads). Portal: Jamal had already committed the UI changes (0db3c00, a7f6309, 6d4e1f3); 3dd6636 = the e2e update. Live invitation-flow = **13 / 14**: wizard 3 steps, list page with no step bar / badge, Return to Dashboard -> list, Export, step 2 without the side cards, send / schedule / filter / resend / remove all pass. **B1 fails: Render still serves the old backend** ~25 min after the push - a live probe (QA guest, cleaned) shows `POST /client/guests/bulk` invite answers 200 and stamps the guest but writes no invitation_sends row = the old code. ec2bae4 is on origin/main. Next: check the Render deploy of the backend, then re-run `npm run test:module -- invitation-flow`.
- Shared Invitations list: "Copy Guest Link" removed from the row ⋯ menu (Jamal). Row menu = View Invitation, Resend Invitation, Download Invitation, Remove Recipient. Pushed (portal), not live-checked (Jamal: push only).

### 2026-11-18 - Settings button on every module that has settings; Profile out of the main sidebar (portal, NOT pushed)
- Jamal: every menu with settings shows a settings button like Wed Wishes. App Menu has settings for RSVP, Participants, Family, Wishes, Contact. Wishes / Family / Participants / Contact already had a button on their page; **RSVPs had none** -> added "RSVP Settings" in the RSVPs header, opening a popup with the same form as App Menu -> RSVP Settings (`RsvpSettingsDialog` in settings-panel.tsx). All five buttons now share the Wed Wishes look (`SETTINGS_BTN` in module-kit/tones.ts: primary outline + ⚙).
- Modules with no settings at all (Agenda, Venue, Media, Live Streaming, Near By, Social Links, Downloads, Guests, Messages) get no button - nothing to set there today.
- Main sidebar: "Profile" removed (Dashboard, My Events, Reports, Subscription, Settings). My Profile stays in the header's avatar menu; /dashboard/profile still works.
- tsc + eslint clean.

### 2026-11-18 - New signup starts on the free plan (backend, NOT pushed)
- Found while tracing the main flow (signup -> login -> create event -> upgrade -> Book Event): a new signup got NO plan, so Check Availability offered Book Event and the create form then refused with "No subscription plan... contact us"; Billing -> Upgrade also refuses a client with no subscription.
- Fix (Jamal: "initial signup assign free plan"): `subscriptionPlan.service.getFreePlanId(companyId)` = active + visible + price 0 plan in the signup's company (or no company), a name with "free" first, then the oldest; `FREE_PLAN_ID` env overrides; null when none (old behaviour). Used by email signup (`websiteClient.service.register`) and Google / Facebook signup (`websiteClientOAuth.service`). Guest / participant accounts are not hosts - unchanged. Existing plan-less clients are NOT changed.
- Local check: a test signup got "Free Trial Plan" (id 8, 1 event); event-options = Free Trial Plan, max 1, used 0, no reason; test account deleted.
- Still open (Jamal to decide): upgrade applies only at term end and there is no payment gateway; the upgrade section before Book Event shows only when the plan's limit is reached.
- **Pushed 8c6f70e + LIVE-checked (Jamal gave permission):** production already has a plan "Free" (id 12, price 0, visible, 10 events) - that is the one picked. Live signup test: `POST /public/website-clients/register` with a QA email -> 201, the new row got subscription_plan_id 12 "Free"; the QA account was hard-deleted. Production: 11 of 17 existing clients still have no plan (not changed).
- Render deployed at last, so ec2bae4 is live too: invitation-flow = **14 / 14** (B1: Send Invitation from Guests / Share popup now shows on Track).
- **Production data (Jamal: "yes update into free plan"):** the 11 existing clients with no plan (ids 39, 40, 41, 43, 45-49, 51, 52; none had events) set to plan 12 "Free". Production now: 17 clients, 0 without a plan. The portal's plan cache is 1 minute, so it shows at once. 8 of them have company_id NULL - fine, a NULL company means no company filter on categories / templates.
- **Upgrade = later (Jamal):** plan upgrades stay as they are (scheduled for the end of the term, no charge) until the payment API is connected; then upgrade -> pay -> plan applies at once -> Book Event.

### 2026-11-18 - Full live module check (all 21 modules, QA account, event #37)
- 14 fully pass: agenda, downloads, family, guests, invitation-flow (14/14), live, media, media-extra, nearby (after a test fix), participants, rsvps, social-links, wishes, zz-shots.
- No new app bug found. The failures are tests that are out of date or QA data:
  - home-dashboard H1 + event-calendar C1-C6: the dashboard "Event Availability" button is gone (the header's "New Event" opens the same calendar). H6: "Duplicate Event" left the ⋯ menu in Jamal's 2339c0a.
  - availability-support S1-S4 (+ event-calendar): the QA account's Basic plan is at its limit (2 of 2 events), so the calendar shows "Event limit reached" + View Plan & Billing instead of Book Event / Contact Support - correct behaviour.
  - event-pages I1: looks for the old "Event Information" heading (page is fine). share-sidebar B2 + splash-logo I1: expect the old Invitation Card page (now the Invitations flow).
  - contact 2b: the seeded participant messages are not on the QA event (data).
  - nearby 9: test bug - two Google suggestions were both "Tirunelveli", so the edited row was not always saved[0]; now checks by the edited name -> 14/14.

### 2026-11-18 - App Menu sub-items open the module's own page with its settings (portal, NOT pushed)
- Jamal: the App Menu sub-items (RSVP / Participants / Family / Wish Settings / Contact Person) opened a separate settings page; they should go to the module's real list page with its settings open. Now each links to `?tab=<module>&settings=1` (RSVPs / Participants / Family / Wed Wishes / Contact) and the module opens its settings popup / page / panel.
- New `useSettingsParam()` (event-tabs.ts): "settings open" lives in the address, so the sidebar link, the module's own settings button and a reload agree; closing drops `settings=1`. Used by rsvps-view, participants-view, family-panel, wishes-panel (Wishes Settings page), contact-chat (Contact Settings panel; its "Edit Contact Person" button also goes there now).
- Sidebar: the sub-item lights up while its settings are open, and the App Menu list stays expanded then. Clicking "App Menu" itself still shows all settings cards on one page (unchanged). tsc + eslint clean.
- **Fix (Jamal, live screenshot):** (1) with a settings popup open the event sidebar could not be clicked (a modal popup switches off clicks outside itself) -> the sidebar is `pointer-events-auto`, so another App Menu item (or any menu) opens straight away; the popup closes and the new page opens. (2) the active sub-item "Participants Settings" wrapped to two lines and spilled out of its highlight -> the label is one line (ellipsis + tooltip when the sidebar is narrow). tsc + eslint clean.

### 2026-11-18 - Event Availability opens with today selected (portal, NOT pushed)
- Jamal: "event availability show current as selected". Check Event Availability now opens with today's date selected (calendar cell highlighted + the right card shows today's availability / Book Event). Set in the browser after load, not in the server render (server UTC "today" differs from India's until 05:30). Picking another date / switching Single / Multi works as before. tsc + eslint clean.

### 2026-11-18 - Book Event -> Select Plan -> Review -> Payment -> Create Event (portal + backend, NOT pushed)
- Jamal's designs "Create Event Updated v3" (Downloads, images 1-5; the Details-form image was deleted by Jamal = not built). No payment API yet, so Pay only SAVES the payment details.
- Check Availability: Book Event / Continue with N Dates now opens `/dashboard/events/book` (Select Plan) instead of Create Event. When the plan's event limit is reached and the dates are free, the button is "Choose a Plan to Book" (goes to Select Plan) instead of a dead "Event Limit Reached".
- New page `/dashboard/events/book?start=&end=` with a 4-step bar (Availability Check, Select Plan, Payment, Create Event):
  - Select Plan: Current Plan card (events / guests / used) + one card per real plan from `/client/billing/plans` (price, "Up to N events", guests, first menus) + Booking Summary (date, single / multi, Available). Current plan with events left = "Continue with <plan>" straight to Create Event; a paid plan = "Select <plan> Plan".
  - Review: selected plan, Current -> Upgrading To, Billing Summary (price, platform fee 0, GST, total), coupon box (says "not available yet"), terms tick box, Back to Plans / Proceed to Payment.
  - Payment: UPI (UPI ID or GPay / PhonePe / Paytm), Card, Net Banking (bank list), Wallet; Order Summary + Billing Contact (name / email / mobile from the account).
  - Saved screen (the design's "Payment Successful", worded honestly): Transaction ID, plan, amount, method, event date, time; "awaiting confirmation"; View Billing / Continue to Create Event; "What happens next?" card.
- Backend: new `POST /client/billing/checkout` (`clientBilling.service.checkout`) writes ONE `client_transactions` row: type payment, status **pending**, amount = -total incl. GST, reference TXNxxxxxxxxxx, method_label ("UPI - name@bank", "Visa ending in 4242", "Net Banking - HDFC Bank", "Wallet - Paytm"). It shows in Billing History. It does NOT charge and does NOT switch the plan (that waits for the payment API). Refuses: card number / CVV keys or card-number values (assertNoRawCard), bad UPI ID, no method, current plan, free plan, unknown / hidden / other-company plan. Card number, expiry and CVV never leave the browser - only brand + last 4 + name. `/billing/plans` also returns `max_events` + `max_guests_per_event` now. No DB change.
- Create Event step 1 = "Category" (was "Event Type"): category picture cards (icon + description) instead of the dropdown, and a "Booking Confirmed" strip (Selected Plan, Reserved Event Date) when opened from Book Event. The plan picked is passed as `?plan=`; while its payment is pending the strip says "(awaiting confirmation)". If the account's limit is still reached, the limit card now also says the payment details are saved and the event can be created once payment is confirmed.
- Local backend check (local DB, client 8): all 4 methods saved as pending; all 6 refusals correct; plan unchanged; the 5 test rows deleted. tsc clean, eslint 0 errors (3 old warnings in event-wizard). Not browser-tested (no dev server running).
- **Skip (Jamal: "free plan click Book Event shows upgrade section but able to skip, like top products"):** Select Plan is now an upgrade OFFER while the current plan has events left: heading "Upgrade Your Plan?" + a "Skip for now - Continue with <plan>" button (top right and bottom) that goes straight to Create Event. Only a plan with no events left must choose a plan (heading "Select Subscription Plan", no Skip). A client on a PAID plan with events left skips the offer entirely - Book Event goes straight to Create Event (no upsell on every booking). tsc + eslint clean.
- **Pushed + LIVE-checked (Jamal: "push and check live"):** backend 51638a7 (checkout route; 62 staged V2 clean-up files left out, HEAD loads), portal e808f7b + 91c47fc (clearer active payment tab; 4 plans in one row). New live test `e2e/module-check/modules/book-event.cjs` = **9 / 9** on the QA account (Basic, 2 of 2 used): plans carry limits; checkout refuses card number / bad UPI / no method / current plan / unknown plan / free plan (400, nothing saved); Book Event -> Select Plan; used-up plan = "Select Subscription Plan" with no Skip; Review needs the tick; Payment stops a bad UPI ID and a missing expiry in the browser (no request sent); Create Event with ?plan= shows the limit card + "payment details saved". Pay with valid details was NOT clicked live: the production DB was unreachable from this PC (connection refused), so a saved test payment could not have been deleted. Skip (free plan with events left) not live-tested: the QA account has no events left.
- Seen live (data, not code): production "Free" plan allows 10 events, more than Basic (2) and Standard (3) - a Basic client would get more events on Free.
- **Live Pay checked (DB reachable again):** with `PAY=1` the test (step B7) saved a real UPI payment on the QA account: "Payment Details Saved" screen with TXN0115056880, plan Standard "awaiting confirmation", Continue to Create Event carries ?plan=; the plan did NOT change. Production row checked (payment, pending, -1178.82 INR, "UPI - qa-test@okaxis", client 53) and then deleted (0 left). book-event = **10 / 10**. Without PAY=1 the test never saves a payment.
- **Free plan + Skip LIVE-checked (Jamal: "free plan Book Event shows upgrade page?"):** a temporary account signed up on live (got plan 12 "Free", 0 of 10 events). New test `book-event-skip.cjs` = **6 / 6**: Check Availability shows "Book Event" (no limit banner); the book page shows "Upgrade Your Plan?" with the plans + 2 "Skip for now - Continue with Free" buttons (Skip -> /dashboard/events/create?start=...) + "Continue with Free"; Skip opens Create Event step 1 with the Booking Confirmed strip (Selected Plan Free, Reserved Event Date) and the category cards (Wedding selected). No event created. The temp account (client 55) was then hard-deleted with its 6 rows (invoice, preferences, session, subscription event, subscription, transaction); 0 left.

### 2026-11-18 - App Menu back to the old behaviour (portal, NOT pushed)
- Jamal: "app menu revert like old functionality". The App Menu sub-items (RSVP / Participants / Family / Wish Settings / Contact Person) open their settings page INSIDE App Menu again (`?tab=settings&set=<key>`), not the module's own page with `&settings=1`. The sub-item is highlighted while its page is open, and the App Menu list opens on App Menu (chevron toggles it elsewhere) - as before.
- Kept: the one-line sub-item labels (tooltip when narrow) and the sidebar staying clickable while a module's settings popup is open. Each module's own settings button still works (`useSettingsParam`). tsc + eslint clean.

### 2026-11-19 - Each event has its own plan; dashboard zero / initial / after states (backend + portal, NOT pushed)
- Jamal (designs "Create Event updated v4", 4 images): every event is paid for with its own plan. Flow: Check Availability -> choose a plan for THIS event (Free is offered too) -> the date is booked -> Create Event. The plan settings per event come later ("plan config we do later").
- Jamal's choices: the date is reserved straight away when Pay is pressed (payment stays "awaiting confirmation" until the payment API arrives); the plan name is removed from the top bar.
- **New table `event_bookings`** (one row per booked date: dates, the plan chosen, amount, payment free / pending / paid, status reserved / used / cancelled, event id). SQL `src/database/migrations/sql/20261119-event-bookings.sql`, applied by `src/database/tools/apply-event-bookings.js` (local: applied; **production: NOT yet - run `--prod --apply` BEFORE the backend push**).
- New API `/client/bookings`: GET list (`?status=reserved`), GET `/summary` (booked dates waiting + total booked dates), GET `/:id`, POST (date + plan; a paid plan also takes the payment fields and saves ONE pending payment row, same checks as the old checkout: no card number, valid UPI, etc.). The date must be open on the availability calendar and not in the past. A reserved booking takes a slot on the calendar like an event (client calendar + the create check; the admin day lists still count real events only).
- Create event with `booking_id`: the event must be on the booked date, gets the booking's plan (its categories / menus / templates via `/client/event-options?booking_id=`), skips the account's max_events check, and the booking turns `used` (locked, so it cannot be used twice). Works for a client with no plan on the account. Without a booking the old rules apply (the mobile app is unchanged).
- Old `POST /billing/checkout` kept; its payment part is now shared (`savePendingPayment`, `findPickablePlan`).
- Portal:
  - Dashboard: "Organizer Dashboard" + a banner + 4 tiles (Total Booked Dates, Draft, Published, Past). Zero state = "No Event Date Booked Yet" + Check Event Availability + Getting Started + Recent Activity (empty). Initial state = "Event Date Allotted - Create Your Event Now" (date, booking type, plan, Reserved) + Next Steps + "Your booking slot is secured" + activity. Returning client with a new booked date = "Pending Setup: Create Your New Event" card per booking. After = "Your event is ready to manage!". View Booking Details opens a popup. The charts + events table show once there is an event (the old 7 tiles replaced by the 4).
  - Book page: "Choose a Plan for This Event" - Free = "Book with Free" (booked at once), paid = Review -> Payment. No Skip / current-plan / upgrade wording. Last screen "Event Date Booked" -> Create Event Now (`/dashboard/events/create?booking=<id>`) / Go to Dashboard.
  - Create Event needs a booking: without one it says "Book your event date first" and lists booked dates still waiting. With one: Booking Confirmed strip (plan, "(payment pending)" for a paid plan), dates filled and locked.
  - Check Availability: the account "Event limit reached" banner / buttons removed. Allocation request "Create Event" now goes to the book page.
  - Top bar: name only, no plan.
- Checked locally (service level, local DB with a temporary availability config, all rows deleted after): free + paid booking saved, calendar slots used 0 -> 2, refusals (past date, paid without method, card number, bad plan), options from the booking plan, wrong date refused, event created with the booking plan + booking used, reuse refused. Portal tsc clean, eslint clean on the changed files.
- Live test written: `e2e/module-check/modules/per-event-booking.cjs` (fresh account: zero state -> book Free -> initial state -> create from booking -> after state). Old `book-event.cjs` / `book-event-skip.cjs` removed (they tested the Skip flow). Not run live yet (needs the push).

### 2026-11-19 - V2 clean-up, step 2: features removed (LOCAL ONLY, nothing pushed / committed, live DB untouched)
- Jamal (2026-11-17): remove admin Mail, admin Chat, e-mail campaigns, Plugins, FAQs (admin list; Website Builder FAQs stay), Departments, Payments, unused location columns, vendor staff / departments / roles / newsletter / subscribers / e-mail templates, vendor's OWN website. Keep super admin + vendor APIs, vendor client login, admin Website Builder (company_website_*) + Public Website.
- BACKEND: 1,059 -> 839 routes (839 includes the separate 7 booking routes in progress). 88 files deleted (controllers / services / routes / middleware / models, chat socket, setup wizard, tests/prod-backend-smoke.js). Edited: app.js, server.js (no socket.io any more - only chat used it), vendor.routes.js, public.routes.js + publicWebsite.controller.js (vendor website / contact / newsletter endpoints gone; register-client + login-client stay), vendor.controller.js (no plugin check in /vendors/auth/me), user.service.js (no department join), approval maps, models/index.js (26 models), content.test.js (FAQ tests).
- DB tool `src/database/tools/apply-v2-cleanup.js` (dry run default; --apply backs up first to D:\Jamal\Eveninvit_2\backups\ OUTSIDE the repo, then drops): 49 tables + permission modules staff / communication / transactions / payment (9 permissions, 27 role grants). KEEPS vendor_website_ui_blocks (admin Website Builder -> UI Blocks uses it), email_configs + email_templates (system e-mails).
  LOCAL event_v2 APPLIED: 49 tables dropped (413 rows), rows deleted; backups v2-cleanup-event_v2-local-2026-11-16T20-18-47.json + ...-2026-11-18T21-40-54.json. Local was also missing event_participant_waitlist -> created with apply-participant-waitlist.js.
- initial_setup.sql: the 49 tables removed; loads cleanly into an empty DB. NOTE: 15 newer tables are still missing from it (availability_*, contact_person_logins, download_categories, event_contact_*, event_download_logs, event_downloads, event_nearby_*, event_responsibilities, nearby_categories, social_platforms) - existed before this work.
- ADMIN FRONTEND (V2): deleted pages Mail, Chat, Plugins, FAQs, FAQ Categories, Payments, Departments, Email Campaigns, Notifications (mail inbox); navbar mail bell; sidebar entries; settings cards; 8 hooks; chat + department components. Plugin gates removed (storage drivers, Google / Facebook login, GTM / GA4 always offered). User form: Department dropdown gone (Designation stays). tsc + eslint clean.
- Checks: re-audit = 149 tables all used, 0 dead route files, 0 unreachable files; in-process HTTP check: removed paths 404 (vendor ones 401 = admin login check first), kept paths answer.
- ⚠ The standalone WEBSITE BUILDER project (Event_Managment_Website_Builder) is the VENDOR's website builder: it only calls /vendors/website + /public/vendors/* -> it no longer works with this backend. Repo + Vercel project NOT touched - Jamal to decide.
- Found, not changed: admin Website Builder writes need only a valid admin login, no permission check (reads open on purpose for the public site).
- Other work in the same folder (NOT mine, not touched): per-event plans / bookings (clientBooking.*, EventBooking, apply-event-bookings.js, edits in clientEvent / clientBilling / eventAvailability / clientPortal services + routes). Commit separately.
- PRODUCTION ORDER (needs Jamal's OK): push backend + admin frontend FIRST (old code reads these tables), then `node src/database/tools/apply-v2-cleanup.js --prod` (dry run) -> `--prod --apply`.

### 2026-11-19 - V2 clean-up, step 3: Sequelize vs direct SQL test
- New `tests/orm-vs-sql.bench.js [--runs N] [--latency ms]` - same work both ways on the same pool, answers compared (all "same"), writes rolled back. `--latency` adds a delay to every query round trip to imitate the live DB.
- LOCAL (no delay, 300 runs): SQL faster by 17-60%, but every read is under 2 ms either way (list 1.05 vs 0.62, detail + 3 joins 1.65 vs 0.66, aggregate 0.63 vs 0.48; write 8.3 vs 6.9; bulk 100 rows 9.2 vs 7.1).
- LIVE-LIKE (+374 ms per query): no difference (0-1%). Time = number of round trips x 374 ms: list 386 vs 384, detail 388 vs 385, insert+update+delete in a transaction 1,930 vs 1,926 (5 statements), bulk 1,176 vs 1,163 (3 statements).
- Decision (proposed): KEEP Sequelize as the one structure; direct SQL only for heavy report queries (dashboard / analytics / RSVP board), written through one helper. The rule that actually matters: fewest round trips - parallel independent queries, joins / includes instead of loops, bulkCreate / one UPDATE ... WHERE id IN, no per-row queries.
- Existing `services/base.service.js` (getAll / getById / create / update / remove / restore + company scoping + redaction) is used by 32 of 103 services; 20 files use raw SQL. Step 4 (common CRUD) builds on it - waiting for Jamal's go-ahead.

### 2026-11-19 - V2 clean-up pushed + step 4 common CRUD, batch 1 (backend, local tested, NOT deployed)
- Clean-up committed + pushed: backend a333020, admin frontend 5fa125f. Live V2 backend still old -> needs Render MANUAL DEPLOY; then `apply-v2-cleanup.js --prod` (dry run) -> `--prod --apply`.
- Common CRUD kit: services/crud.service.js, controllers/crud.controller.js, routes/crud.router.js (on top of base.service.js). Converted: notification categories, event categories, guest relationship / food preference options, event responsibilities (guestOption.* now sit on the kit), plan types, colour palettes.
- tests/crud-contract.test.js (+ tests/snapshots/crud-contract.json): in-process, local DB; create / duplicate / blank name / get / list / update / status / delete per module; cleans up its rows. Before vs after: 5 modules identical; the only differences = bug fixes:
  - PLAN TYPES: create always answered 500 "subscription is not defined" (a log line in the controller) AFTER saving the row -> every "failed" create on live still added a plan type (and retries made duplicates). Now 201; blank / duplicate name refused; only plan-type fields writable (before: any body field, incl. company_id).
  - COLOUR PALETTES: blank and duplicate names were accepted; edit / delete passed `{ companyId }` (an object) as the company id -> "not found" for any palette owned by a company. Fixed by the kit.
- Approval checked through the kit (admin@admin.com create + edit -> request -> developer approves -> row active / renamed).
- Backend CLAUDE.md: "Common CRUD" section (use the kit, Sequelize, fewest round trips, contract test).
- Next batch: home screen categories + template categories (slug, counts, reorder - reorder saves ONE ROW PER QUERY, ~374 ms each on live), currencies, languages, plan badges, then decorations / frame styles / template fonts.
- To check on live after deploy: plan_types rows created by the old 500 bug (duplicates / blank names).
- Batch 2 (same day): template categories + home screen categories (two near-identical copies) -> one shared `services/slugCategory.service.js` + `controllers/slugCategory.controller.js` on the kit. Kit gained: name.unique:false, statusValue, reload, prepareList, decorateList, beforeDelete (+ controller deleteMessage). Contract test (now 9 modules, incl. reorder): identical except `?is_active=all` 400 -> 200 (was meant to mean "no filter"). Reorder = ONE UPDATE (was one query per row). Delete wording checked for 0 / 1 / 3 orphans.
- Batch 3 (same day): currencies + languages -> one shared `services/codedMaster.service.js` + `controllers/codedMaster.controller.js` (global tables, code unique -> 409, default cannot be deleted, set default, public GET /active; languages: delete switches translations off, re-creating a deleted code restores it + its translations). Kit gained: companyScoped:false, unique:[{field,message,conflict}], deleteUniqueFields; router gained publicRoutes + approvalActions. Contract test = 11 modules, all identical. Set default / delete-default refusal / translation off + restore checked on local (real defaults put back). New: blank name refused; only model columns writable (was the whole body).
- Plan badges stay hand-written (m2m to plans in a transaction + settings / summary / recommended - not a kit fit). Fixed: linking plans was one findOrCreate per plan -> one bulk INSERT IGNORE (unique uniq_badge_plan). Checked on local: create / change / same again / apply all.
- Round-trip fixes (same day): scanned every service for a DB query inside a loop (31 found; most are chunked / bounded / background). Fixed the user-facing ones: new `utils/sortOrder.js` applySortOrder = ONE UPDATE … CASE for drag reorder, now used by decorations, app menus (event menus), invitation templates and the slugCategory masters (each was one UPDATE per row). Settings bulk save (admin Settings pages + approval + plan badge settings) = one INSERT … ON DUPLICATE KEY UPDATE + one read (was 2 queries PER KEY; 3 keys 12 -> 2 queries). Checked old vs new on local: existing settings identical; a NEW key now also gets updated_by and its answer lists every column (harmless). Reorders checked on real rows (restored after).
- Still one query per item (next): subscription plan menus sync (3 per menu), client notification preferences save (3 per item), translation stats / bulk import / missing keys, background jobs (notification sendDue, waitlist).
- Plan menus sync (subscription plan create / edit / duplicate) = one INSERT … ON DUPLICATE KEY UPDATE (rows keep their ids); a 22-menu save 51 -> 8 queries. Client notification preferences save = all items checked first, then one upsert (a bad item no longer half-saves); 6 items 17 -> 6 queries. Both compared old vs new on local (identical rows / answers), data restored.

### 2026-11-19 - Render deployed (Jamal) -> live checked
- Live V2 backend runs the new code: removed paths (plugins, mail, faqs, payments, setup, public vendor website) answer 404; users / client 401; currencies + languages /active and public site resolve 200. First request after sleep 26 s (free plan).
- apply-v2-cleanup.js --prod DRY RUN: 49 tables, 602 rows + 4 dead permission modules / 9 permissions / 9 grants; no foreign-key blockers. The --prod --apply run was BLOCKED by Claude Code's permission check (irreversible on production) -> Jamal to run it himself (command below) or allow it.
  `node src/database/tools/apply-v2-cleanup.js --prod --apply`  (from the V2 backend folder; backup goes to D:\Jamal\Eveninvit_2\backups\ first)
- Live plan_types: 6 rows, no duplicates / blank names (the old "500 but saved" bug left no damage). 1 colour palette.
- SLOWNESS MEASURED: this PC -> live Aiven DB = ~42 ms per query; Render -> live DB = ~210-290 ms per query (one-query endpoints 0.2-0.3 s slower than /health); PC -> Render with no DB = ~0.36-0.42 s. The DB is near us; the Render service is far from both (probably Render's default US region vs Aiven in Asia). Biggest fix: move the Render service to the same region as Aiven (e.g. Singapore) — region is fixed per Render service, so that means a new service in that region + the same env vars, then point the frontends' API URLs (or a custom domain) at it.
- LIVE CLEAN-UP DONE (2026-11-19, Jamal gave access): `apply-v2-cleanup.js --prod --apply` -> 48 tables + 4 permission modules / 9 permissions / 9 grants; backup D:\Jamal\Eveninvit_2\backups\v2-cleanup-event_v2-prod-2026-11-18T23-16-35.json (6.5 MB). `SequelizeMeta` (1 row) was missed (Linux = case-sensitive table names) -> tool fixed to use the real names, re-run: dropped (backup ...-23-17-29.json). Live event_v2 = 149 tables, same as local. Smoke test after: QA client login + me / events / stats / billing / rsvp-board / downloads / attendance 200; public site + currencies 200; admin site up.
- **Pushed + LIVE-checked:** production table created first; backend 04df6a6 (only these files; the staged clean-up deletes left out, HEAD loads), portal ace63d1. Render took a while (the clean-up commit a333020 was pushed right after). Live test `per-event-booking` = **11 / 11** on a temporary account (Free): zero state (tiles 0, no plan in the top bar), Create Event without a booking -> "Book your event date first", Choose a Plan page (Book with Free, no Skip), Book with Free -> Event Date Booked (booking reserved, payment free), dashboard initial state + Booking Details popup + Recent Activity, Create Event from the booking (Booking Confirmed strip), event saved with booking_id (wrong date + reuse refused, booking used), dashboard "Your event is ready to manage!" (Draft 1). The temp account (client 57) was then hard-deleted with its 8 rows incl. its event and booking; 0 left.

### 2026-11-19 - No "pending" on plan payments or upgrades (backend + portal, pushed + live)
- Jamal: "upgrade plan don't pending, change that also". Two changes:
  - **Book a date with a paid plan:** the payment row is saved as **successful** (was pending) and the booking is **paid** (was pending). The last screen says "Payment Successful — Slot Reserved"; the "awaiting confirmation" / "(payment pending)" wording is gone (booking screen, Create Event strip, Booking Details popup, payment note). Still no real gateway: nothing is actually charged. `savePendingPayment` renamed `savePayment`.
  - **Billing → Upgrade / Change Plan:** the new plan applies **straight away** (was scheduled for the end of the term): new term starts today, the account's plan (entitlement) switches, a `change_applied` history row and the term's invoice are written - the same steps the end-of-term switch took. Billing pages' wording updated ("applies straight away", no "Nothing is charged today" / "takes effect at the end of your term"); toast "Plan changed".
- Local check: paid booking -> payment_status paid + successful transaction; event from it ok. changePlan on a local client (148, plan 4 -> 3) applied at once, account plan updated, no pending; then the client, subscription, history row, invoice and transaction were put back. Portal tsc + eslint clean.

### 2026-11-19 - Dashboard made more compact, like the mockup (portal, NOT pushed)
- Jamal sent a screenshot next to the zero-state mockup: "reduce that size". Everything on the dashboard top half is smaller: shorter welcome banner (smaller icons, title and text), slimmer count tiles, smaller "No Event Date Booked Yet" picture, title and buttons, tighter Getting Started / Next Steps list and Recent Activity box. The same sizes apply to the booked-date (initial) card. No wording or behaviour changed. tsc + eslint clean.
- Then checked the other three dashboard mockups (date booked, new date booked on a returning account, event created). They share the smaller banner and tiles. Also tightened: the booking facts box and the "slot is secured" strip, the Pending Setup card (title, text, shorter buttons), and the Recent Activity rows.

### 2026-11-23 - Resume Create Event from a booked date (portal only, NOT pushed)
- Jamal: booked a date, left Create Event half way -> no way back; "Create Event Now" started again from step 1 with nothing filled. (The booking + its plan were safe - no new plan is needed; only the typed answers were lost.)
- **Auto-save per booking:** `lib/booking-progress.ts` keeps the form of a booked date in this browser (localStorage `ei.create-event.booking.<id>`: step, form, menus, menu order, invitation overrides) on every change. Opening `/dashboard/events/create?booking=<id>` again restores it on the same step (booked dates always win) + toast "continuing where you left off". Cleared when the event or its draft is saved. Browser-only: another PC / browser starts fresh.
- **Continue Setup button:** `components/common/booking-create-button.tsx` replaces "Create Event Now" on the dashboard (initial card, Pending Setup cards, Booking Details popup): with saved progress it shows "Continue Setup" + "Step N of 7 - <step>" + "Start Over" (centre DeletePopup; clears the answers, booking stays).
- **My Events:** new "Pending Setup (n)" card above the tiles - one row per reserved booking (date, plan, Slot Reserved) with the same button.
- **Exit popup on a booked date:** text says the answers are kept; button "Exit - continue later" goes to the dashboard. **Save as Draft needs only category + title** there (the booking fixes the date); blank times are saved as 10:00-18:00 placeholders.
- tsc clean; eslint 0 errors (3 old warnings in event-wizard). Not seen in a browser yet.
- Committed portal 34c473f. **Push FAILED:** GitHub asked for a sign-in - the saved Windows login (Credential Manager `git:https://github.com`) no longer works (probably revoked in the post-malware credential rotation). Jamal to push or sign in again; then live check.
- **Jamal pushed 34c473f -> LIVE-tested:** new `e2e/module-check/modules/resume-setup.cjs` (`npm run test:module -- resume-setup`, needs a FRESH account via QA_ENV_FILE) = **11 / 11 pass** on a temporary account (client 62, Free): book a date; Create Event Now before anything typed; fill category + title, leave -> dashboard + My Events "Continue Setup" + "Step 2 of 7 – Basic Details"; resume opens step 2 with the title + toast; Exit popup text + Save as Draft without times + "Exit — continue later" -> dashboard; Start Over popup -> Create Event Now, booking still reserved; Save as Draft with category + title only -> draft 10:00-18:00, booking used, Pending Setup gone. Screenshots `Documents\EventInvite_Portal_Test\2026-11-23_resume-setup` (2 caught under the loading overlay). e2e file not committed.
- **Clean-up NOT done:** the temp account (client 62, `qa-resume-...@example.com`) + its booking + draft event "QA Resume Test" are still on production - the delete script was blocked by the permission check. Script: scratchpad `cleanup-client.js 62 qa-resume- [--apply]` (dry run first; refuses any client whose email does not start with the prefix).
### 2026-11-23 - Notification section: plan deck (Email + WhatsApp, transactional vs campaign) - no code change
- Deck `Documents\Event_Invite_Notifications\Notification_Plan_2026-11-23.pptx` (22 slides) + generator `build_deck.py` + 25 V1 organizer-app screenshots taken from Jamal's phone over adb (V1 live, organizer Ismail, event "Syed & Fathima"; nothing saved or sent).
- Found in code: client/guest EMAIL = none (email only for admin/vendor auth); WhatsApp = MSG91 OTP only; push + in-app live (welcome invitation, usage alerts, organizer Send Notification); notification_templates channels = in_app/push only; rsvp_confirmation / rsvp_declined / reminder_24h trigger keys reserved, not built; invitation_sends rows saved (recorded/scheduled) but never delivered, no job for scheduled rows; Messages module reports WhatsApp/Email "not configured".
- 35 touchpoints mapped in 6 stages (account & booking, setup, invite, RSVP, event day, after), each with recipient (organizer / guest / contact person / admin), channels and T/C type.
- Proposal: one dispatcher (trigger -> per-channel template -> rules/opt-out/quota -> deliveries queue -> MSG91 / SMTP-SES / FCM, webhooks back). Phase 1 = make the existing screens deliver + receipts + RSVP confirmation + 1-day reminder.
- Waiting for Jamal: WhatsApp provider (MSG91?) + Meta templates, email domain/SMTP vs SES, who pays WhatsApp (plan quota?), Phase 1 list, mobile app scope.
- PC emulator broken (system image missing kernel-ranchu); phone CPH2717 over USB works for screenshots.
- **Code check (grep V1 + V2 backends, portal, both apps) + catalogue for super admin templates:** `Notification_Points_Catalogue.pptx` + `.pdf` (17 slides) = 52 send points in 11 sections, 50 template keys (39 need email, 37 WhatsApp), each with recipient, T/C type and variables. Found beyond the first deck: Settings → Notifications already stores email choices (instant / daily / weekly digest, reminder 1 h–1 week, consent for product updates / offers) but nothing reads them, no WhatsApp column; already-live in-app: new RSVP to organizer, guest_added, wish new/flagged/reported, contact chat reply/resolved/closed/new message, campaign sent/scheduled, live stream scheduled/live (obeys "notify participants"), waitlist push; GuestReminder saved but no job fires it; security / billing / availability routes notify nobody; V1 had an email queue + worker (emailWorker / emailScheduler, removed in the V2 clean-up) that can come back. Full planning deck updated as `Notification_Plan_2026-11-23_v2.pptx` (26 slides).
- **Transactional-only decision sheet (Jamal: only transactional, two categories, he picks the channel):** `Transactional_Notifications_Decision.pptx` + `.pdf` (15 slides). A = admin / platform → organizer (27: account & security, booking & plan, event status & share flow, contact flow incl. date request received / approved / rejected + contact sales + guest chat message, guest activity). B = organizer → guest / participant (27: before-event share flow incl. invitation send / scheduled / resend / event link / join OTP / welcome, updates & RSVP, contact flow incl. contact person + chat, event day, after-event share flow). Each row: template key, recipient, what exists today, empty Email / In-app / WhatsApp boxes. Campaigns listed separately as left out.
- **Second full code check (V1 + V2 backend client / public / admin routes, schedulers, portal, both apps) -> 14 transactional points added** to the decision sheet (now 68: A 37, B 31; 19 slides, NEW rows yellow, one slide lists each with its route): admin creates client account, mobile verification OTP, forgot-password code (vendor client route returns the code in the response, the portal has no forgot page), admin activate / deactivate client, email / mobile changed, sign out of all devices, admin disables / removes a booked date, payment method added / removed, add-on purchased (V1 app button, no API), guest limit reached, guest put on waiting list, guest let in from waiting list (waitlist job every 5 min), contact person login OTP, live stream link share. Also found: no job for plan term end (plan_expiring needs one).

### 2026-11-24 - Transactional sheet: Jamal's channel ticks - no code change
- Jamal ticked Email / In-app / WhatsApp per section; applied to the ORIGINAL `Documents\Event_Invite_Notifications\Transactional_Notifications_Decision.pdf` + `.pptx` (same 19 slides, chosen box = coloured tick). Choices in `tx_ticks.py`; generator `build_transactional.py` (images in the build scratchpad `shots` / `portal`). A first attempt with Claude-proposed ticks (`_v2`, extra slide) was dropped.
- Gaps to confirm: A1 row 7 account_deleted not in Jamal's list -> ticked Email like the rest of A1. B5 row 3 live_stream_share left EMPTY: Jamal asked if the flow exists - it does (portal Live Streaming "Share to Participants" -> POST /client/live-streams/:id/share -> in-app notice to every app participant, re-using live_stream_scheduled / live_stream_live), so it may be the same as rows 1-2.
- Checked in code for the channel question: organizer email required (signup + admin create), mobile optional; guest mobile required, email optional; contact person number + email required in the portal wizard only.
- **Templates written (same day):** `Documents\Event_Invite_Notifications\Notification_Templates.pdf` (39 pages) = one template per ticked box: 57 email (sender, subject, preview line, heading, body, facts box, one button, "why you got this" footer) + 8 WhatsApp (Meta name, category, header / body with numbered {{n}} / footer / buttons, variable map). Only 5 Meta templates to submit: `eventinvit_login_otp` (AUTHENTICATION, serves login / event join / contact person OTP), `event_invitation` (send + scheduled), `event_invitation_reminder`, `event_link_share`, `event_contact_person`. Page 2 = the writing rules used. Source `templates_data.py` (ready to seed super admin templates later), builder `build_templates.py` (HTML -> Edge headless PDF). Flags: guests added by an organizer have not opted in to WhatsApp (Meta may class invitations as MARKETING / block the number); Jamal ticked Email for mobile_verify_otp, which does not prove the mobile.

### 2026-11-24 - Live portal check (all modules) + lint clean-up + availability range bug (portal, NOT pushed)
- `test:module` on live, event #37, every module except per-event-booking / resume-setup (need a fresh account): 13 fully pass (agenda, downloads, family, guests, invitation-flow, live, media, media-extra, nearby, participants, rsvps, social-links, wishes, zz-shots). Screenshots `Documents\EventInvite_Portal_Test\2026-11-24_*`.
- **REAL BUG fixed:** Check Availability, Multi Date: the page opens with today as start (11-18 change), so the first click became the END of a range from today and the second click started over (pick 9 -> 12 Dec = "12 Dec, no end"). `startIsDefault` flag in `events/check-availability/page.tsx`: the first click always starts the range. tsc + eslint clean; not yet seen in a browser.
- STALE TESTS (pages changed on purpose, tests not updated): home-dashboard (7 tiles + Event Availability button -> 4 tiles; Duplicate removed 11-17), event-calendar (starts from that dashboard button), share-sidebar B2 / splash-logo I1 (sidebar Invitation now opens Shared Invitations, 11-18), share-sidebar C1 (Create Event needs a booking), event-pages I1 (page renders fine, selector old), availability-support (the bug above + cascade), contact 2b (needs contact-chats-demo.seeder.js).
- Lint: 10 errors -> 0 (set-state-in-effect x9, any x1). New `src/lib/client-only.ts` (useMounted, useQueryParam via useSyncExternalStore); filter -> page 1 resets, category reset and edit prefills now adjust state during render. Files: agenda, participants/add, event-categories, guests/groups (page + form), guest-form, home-template-picker, ChartsSection (unused file). next build OK.

### 2026-11-24 - Super Admin Message Templates (designs "20261124_Wedding Organizer Mobile App UI") - backend + admin, NOT committed / NOT pushed
- Jamal approved the trimmed scope: rebuild Notification Templates -> Transactional Templates (now "Message Templates") from the Communication Management designs. Removed vs design: Campaign / Custom tabs, Language, Communication Purpose, Map Trigger page (trigger picked in step 1), Archive, Sender / Reply-To (from Email settings), WhatsApp phone button, in-app Priority / rich content / action label, the whole Configuration step (filters, schedule, quiet hours, retry, tracking, consent), Test Send box on Review, Response Tracking / Created By cards. KEPT on Jamal's word: Send Test Message in the ⋯ menu. All other design screens (dashboard, logs, retry, mapping matrix, providers, Meta approval) left out.
- **DB:** `notification_templates` + description, audience (organizer | guest | participant | contact_person), action_url, email_subject / preheader / heading / body (HTML) / button_label / button_url / footer, whatsapp_template_name / category / header_type (none | text | image = invitation card) / header_text / body (named {{var}}) / footer / buttons JSON (max 2, url | copy_code), sample_values JSON; title + content now NULLable (required only when the channels include in_app). SQL `migrations/sql/20261124-notification-template-channels.sql`, tool `tools/apply-notification-template-channels.js` (also back-fills audience: mapped -> trigger's audience, rest -> guest, keeps updated_at). **Applied LOCAL. Production NOT yet - run `--prod --apply` BEFORE pushing the backend.** (Local updated_at of rows 1-36 was reset to created_at after a first back-fill run touched it.)
- **Trigger catalogue:** `src/config/notificationCatalog.json` (generated by scratchpad gen_catalog.py from Documents\Event_Invite_Notifications tx_data / tx_ticks / templates_data): 13 sections A1-B6, 76 triggers (the sheet's 68 with usage_alert replaced by the 9 live storage / photos / videos keys), each with audience, Jamal's ticked channels, variables, `live` (true = notificationTrigger already fires it: welcome_invitation + the 9 usage keys) and suggested Email / WhatsApp / In-app wording (56 triggers). GET /notification-templates/system-triggers now returns { triggers, sections }.
- **Service:** channels email / whatsapp / in_app / push (push needs in_app); per-channel validation incl. Meta rules (name a-z0-9_, body <= 1024 and not starting / ending with a variable, header / footer <= 60, <= 2 buttons, label <= 25, authentication = copy-code only); variables_used from every channel; list filters channel / audience / trigger; GET /counts (tab numbers); delete refused while active + mapped ("Deactivate it first"), delete stamps trigger_key so the trigger can be reused (unique index includes soft-deleted rows - was a latent bug); POST /:id/test-send = email via sendDirect (base template, [TEST] subject), WhatsApp via new msg91Whatsapp.sendTemplate (positional values from the named placeholders), in-app reported as preview-only; each channel answers sent / failed / skipped with the reason. Triggers still only DELIVER in-app / push - nothing sends email / WhatsApp on a trigger yet (dispatcher = next phase).
- **Admin:** list (channel tabs with counts, filters category / audience / status, columns per design, pencil + ⋯ View Details / Edit / Duplicate / Send Test Message / Activate-Deactivate / Delete), 6-step wizard (Basic -> Email -> WhatsApp -> In-App & Push -> Variables -> Review; unticked channels skipped; picking a trigger sets audience + channels from the tick sheet and fills the suggested wording; live / not-connected banner; variable chips insert at the cursor; live previews; Save Draft = inactive; success screen), View Details page `/admin/notifications/templates/[id]` (tabs per channel + preview), Send Test popup, restricted-delete popup (Deactivate first). Old preview modal removed; `?preview=` + `/[id]/preview` redirect to the view page. Sidebar label "Message Templates", breadcrumb fixed. New `src/lib/client-only.ts` (useQueryParam).
- Checks: backend smoke test (validation refusals, unique trigger, restricted delete, trigger reuse, test-send), admin tsc clean (no ESLint config in the admin repo), browser run on local (backend :5001, admin :3100) with screenshots `Documents\EventInvite_Portal_Test\2026-11-24_admin-message-templates`: list, ⋯ menu, wizard all steps with the Login OTP trigger, create + success, view, send test (local: "No email configuration found" / WhatsApp switched off - correct messages), restricted delete -> deactivate -> delete, edit of the live Welcome Invitation. Fixed after the run: email preview overflow (editor &nbsp; -> normal spaces, also on save). `graphify update .` not run (bun missing).
- **Follow-up (Jamal):** the WhatsApp image header ("Invitation card image"), which Claude had kept against the approved list, is now REMOVED: header = None or Text only (wizard, view page, preview, Send Test popup, backend validation refuses 'image', test-send image branch gone, catalogue suggestions regenerated with no image header, model / SQL comments). No local row used it. tsc clean, backend check passes. msg91Whatsapp.sendTemplate still accepts an optional headerImageUrl (generic helper, unused).
- **Follow-up 2 (Jamal): Basic Details = the mockup only.** Removed Mapped Trigger (field, live / not-connected banner, "Use suggested wording"), Audience, Event Category and the "About Basic Details" help panel; the step-1 form is now full width. Step 1 = Template Name, Category, Description, Status, Channels. Trigger / Mapping is no longer on the review or success screens. Backend: audience always follows the trigger (create + update). Editing an older template keeps its saved trigger / event category unchanged. **Open:** a NEW template now has no way to get a trigger, so it is never sent automatically - Jamal to decide (bring back the mockup's own ⋯ "Map Trigger / Mapping" page, or leave unmapped for now). Screenshot `20_step1_final.png`.
- **Follow-up 3 (Jamal):** Variables step removed (it came from the "Other Screens\3 to 10" folder, which Jamal wants ignored - follow only the main mockup + Action Menu). Wizard = Basic -> Email -> WhatsApp -> In-App & Push -> Review (unticked channels skipped). Sample values: saved ones are kept; previews use defaults; the Send Test popup has its own sample inputs. Review checklist still flags placeholders the system cannot fill. tsc clean; screenshots 22 / 23.
- **Follow-up 4 (Jamal): steps 2-4 + View Details trimmed to the MAIN mockup + Action Menu only** (no Other Screens, no own extras). Email = read-only Template Name, Subject, Body (+ variable chips); removed Preview Text, Heading, Button Label / Link, Footer Note, the Settings note (saved as NULL). WhatsApp = read-only Template Name, Category, Header (None / Text), Body, Footer, Buttons; the Meta template name field is gone - it is now the template name in snake_case, set on save. In-App = Title, Short Message, Image, Deep Link; the push switch is gone (in-app always goes with push, as the mockup preview shows). View Details: tabs Overview / Email / WhatsApp / In-App & Push; removed the Variables tab and the Event Category, Description, Section and Trigger-state rows, the Meta-name row and the Push row. Browser-checked (shots 30-35), tsc clean, test templates deleted. Open: Map Trigger page (mockup ⋯ action) to bring back or not; variable chips now list every variable (~90) because no trigger narrows them.
- **PUSHED + LIVE (2026-11-24):** production DB migrated first (`apply-notification-template-channels.js --prod --apply`: 18 columns + title / content nullable, audience back-filled on the existing rows; re-check = all 20 "already done"). Backend c78241e (+ the staged docs/today-status files), admin b45d346. Live browser run (super admin, script scratchpad live_templates.js): list, ⋯ menu, 5-step wizard with all 3 channels, create + success, list search, View Details (Overview / WhatsApp / In-App), Send Test popup (opened only, nothing sent), delete of the test template "QA Live Template Check" (removed), restricted-delete popup on the live Welcome Invitation (cancelled), edit Welcome Invitation (opened, not saved) = all pass, no API errors. Screenshots `Documents\EventInvite_Portal_Test\2026-11-24_admin-message-templates_live` (01-17). First live attempts mis-reported "deploy not live" - a script wait bug (isVisible does not wait), not Vercel.
- **Follow-up 5 (Jamal): Category = Transactional / Campaign / Custom (the mockup's 3), NOT the notification categories.** New column `template_type` (default transactional) + `notification_category_id` now NULLable; appended to the same SQL file + tool (re-runnable). APPLIED LOCAL ONLY - **production NOT applied (permission check blocked the --prod run); backend + admin NOT pushed** (the new backend reads the column). Service: template_type writable / validated / filter `template_type`, counts add transactional / campaign / custom, the old category no longer required. Admin: wizard Category select = the 3 options; list Category column = coloured pill, Category filter = the 3, tabs back to the mockup's 7 (All, Email, WhatsApp, In-App, Transactional, Campaign, Custom); View Details + success screen show the pill / label. Local browser check OK (shots 40-45), local test templates deleted.
- Jamal's "alignment issue" screenshot (header + sidebar drawn half way down step 4) = a screenshot artifact: the full-page capture was taken during the wizard's smooth scroll-to-top. Real page scrolled = header / sidebar fixed at the top (shot 44). Live screenshot script now waits for scrolling to stop before capturing. A sticky preview column was tried and reverted (the admin layout's scroll container stops sticky).
- **Category follow-up PUSHED + LIVE:** prod DB (template_type + nullable notification_category_id) applied on Jamal's go-ahead, backend 3c7341f, admin 1db94ff. Live run after Render finished (~15 min; sign-in failed once while Render restarted): list with 7 tabs (Transactional 29), category options, 5 steps, create, view, Send Test popup (not sent), delete of the test template, restricted delete (cancelled), edit Welcome Invitation (not saved) = all PASS, no API errors. Screenshots `2026-11-24_admin-message-templates_live` 01-20, taken full height after scrolling stops. Today status `docs/today-status/2026-11-24.md` (simple version) written, not committed.

### 2026-11-25 - Super Admin MSG91 Provider Configuration (designs "20261125_Wedding Organizer Mobile App UI\MSG91 Config") - backend + admin, NOT committed / NOT pushed
- Jamal: MSG91 only (WhatsApp Config set left for later), apply the field review, SAVE TO DB ONLY. Page `/admin/communication/providers/msg91` (sidebar Communication -> "MSG91 Provider"), 10 tabs as in the design, mockup layout (header card, icon tab row, form + right column, Reset / Test Connection / Save Changes bar). Save = the open tab only; unsaved tabs show an amber dot.
- Removed vs design: API Secret Key, editable API Version / Base URL (shown read-only), Environment Production/Test, SSL switch, IP whitelist, webhook HMAC secret + algorithm + retry/backoff, webhook test buttons / recent activity / sample payload, Sync DLT data / Sync templates / Export, recharge history, usage charts, uptime / health %, month spend, "Linked Routes" + "Purpose Mapping" (sender's T/P/S/O + the SMS/OTP sender pickers do this), Sender ID / DLT Entity ID / route repeated on General + API + OTP (each now lives in ONE tab), low-balance alert on the SMS tab (lives on Balance), SMS template preview + email preview (Message Templates owns content), Template Prefix, OTP description / sender type, test-OTP box (Test tab), SMS/OTP/Email test sends (need the sending step).
- Added vs design: MSG91 Template ID per SMS mapping (MSG91 needs its own ID to send, not only the DLT ID), template variables per mapping, MSG91 OTP template ID + OTP variable name + Android app hash (the 3 things msg91Sms.service.js reads from .env today), email domain + MSG91 email template mapping, webhook secret token in the URLs (+ New Token), "Top Up in MSG91" link, setup checklist on the Test tab.
- **DB:** new table `msg91_configs` (one row; JSON column per tab: general, api, sms, otp, dlt, sms_templates, email, webhook, alerts; auth_key_enc + webhook_token_enc encrypted with new `src/utils/secretBox.js` AES-256-GCM, key = CONFIG_SECRET_KEY || EVENT_QR_SECRET || ACCESS_TOKEN_SECRET - must never change, else the saved key reads as unreadable and must be re-typed). SQL `migrations/sql/20261125-msg91-config.sql`, tool `tools/apply-msg91-config.js`. **Applied LOCAL only. Production: run `--prod --apply` BEFORE pushing the backend.**
- **API:** GET /api/v1/msg91-config, PUT /msg91-config/:section (field whitelist + checks per tab: sender IDs 6 capitals, DLT IDs 10-25 digits, route must be switched on, working hours from < to, no duplicate senders / keys, sender email on the email domain, <= 10 alert recipients), POST /msg91-config/test, POST /msg91-config/webhook-token. Auth key never returned (only "•••• last4"). settings.view / settings.edit.
- **Test Connection** = read-only: MSG91 `validate.php` ("Valid" vs error code), then `balance.php?type=4`. NOTE balance.php answers "0" for ANY key (checked with a fake key) so it can't validate; our real key shows balance 0 (likely wallet-credit account) - UI says so. Nothing sent, no credit used.
- NOT wired yet: sending still reads MSG91_* from .env; webhook URLs `/api/v1/webhooks/msg91/<event>?token=` have no receiver (UI says so).
- Checks: service test (validation refusals, encryption, wrong key -> error / real key -> connected); admin tsc clean; local browser run (backend :5001, admin :3100) 13/13 + mapping popup 5/5 pass, no page errors. Screenshots `Documents\EventInvite_Portal_Test\2026-11-25_admin-msg91-config` (01-11 flow, 21-30 every tab, 31 popup). Local DB row holds test values (EVNTIT / EVNTOT / EVNTAD, 3 mappings) + the real MSG91 key (encrypted).
- **PUSHED + LIVE (2026-11-25):** prod DB migrated first (apply-msg91-config.js --prod --apply; re-check = already exists), backend 4cad1e3, admin c1cf210. Live run after Render went live (~12:21): all 10 tabs, live validation error (nothing saved), sidebar item = all PASS, no API / page errors. Screenshots `Documents\EventInvite_Portal_Test\2026-11-25_admin-msg91-config_live` 01-11. Production row holds defaults only (no key, no test data).

### 2026-11-25 - Super Admin WhatsApp (Meta Cloud API) Provider Configuration (designs "20261125_…\WhatsApp Config") - backend + admin, NOT committed / NOT pushed
- Jamal: build the WhatsApp section, remove the unwanted fields, add what the mockup misses, SAVE TO DB ONLY. Page `/admin/communication/providers/whatsapp` (sidebar Communication -> "WhatsApp Provider"), 9 tabs as in the design, mockup layout (WhatsApp header, provider strip with Provider Enabled switch = saves at once, pill tabs, right cards Connection / Messaging Limits / Budget / Quick Actions, Discard Changes / Save Configuration). Lists (senders, templates) use read-only rows + pencil popup.
- Removed vs design: credentials repeated on General + API (now API tab only), webhook URL/token on General (Webhook tab only), Sender Status switch (= Provider Enabled), Environment, API Mode On-Premise (Meta shut it down), Token expiry / Auto refresh / Refresh now (permanent system-user token never expires), System User ID, editable base endpoint, signature / HTTPS / mask switches (always on), API health + quick stats, Rotate secret / Revoke token / logs buttons, linked phone numbers on Business tab (Sender tab), policy status, approval history, account quality bar, Sender Rotation (load balancing), business profile preview, Sync Templates / Pending Approvals (no sync yet), wrong template categories (Event/Reminder/... -> Meta's Marketing / Utility / Authentication), webhook retry settings + sample payload + recent activity + test webhook, "Daily Conversation Limit" + "Per Phone Number Limit" (limits are per business portfolio, unique people / 24 h, since 2025), usage charts, Limit Policies table (duplicate of event caps), budget charts / spend by event / recent cost entries, "conversation-based" billing text, Test "Text message" type (needs the 24 h window), Back to Providers (no providers list page).
- Added vs design: Business Portfolio ID label (Meta's name for the Business Manager ID; limits are per portfolio), Consent & Opt-in switch (default ON), default template language, Meta tier options 250 / 1K / 10K / 100K / Unlimited, throughput 80 / 1000, cost per message for Marketing / Utility / Authentication (per-message pricing since July 2025), body variable count per template, fallback must differ from default, setup checklist.
- **DB:** new table `whatsapp_configs` (one row; JSON per tab general, api, business, senders, templates, webhook, limits, budget; app_secret_enc / access_token_enc / verify_token_enc encrypted with secretBox). SQL `migrations/sql/20261125-whatsapp-config.sql`, tool `tools/apply-whatsapp-config.js`. **Applied LOCAL only. Production: run `--prod --apply` BEFORE pushing the backend.**
- **API:** GET /api/v1/whatsapp-config, PUT /whatsapp-config/:section, POST /test (read-only Graph API GET of the default phone number: proves token + version + phone number ID; nothing sent), POST /verify-token. Field rules shared with MSG91 in new `src/utils/configFields.js` (moved out of msg91Config.service.js; MSG91 re-tested, same results). Admin shared UI moved to `providers/_components/provider-ui.tsx`.
- Bug caught in the service test: the model first reused ONE json attribute object for every JSON column; Sequelize writes into it, so saves silently stored NULL. Now `json()` makes a new object per column.
- Checks: service test (11 rules), admin tsc clean, local browser run 12/12 pass (fake credentials; Meta answers "Malformed access token" = the test really reaches Meta), no page errors. Screenshots `Documents\EventInvite_Portal_Test\2026-11-25_admin-whatsapp-config` (01-10 flow, 21-29 every tab). Local row holds fake test values.
- **PUSHED + LIVE (2026-11-25):** prod DB migrated first (apply-whatsapp-config.js --prod --apply; re-check = already exists), backend 63af542, admin ac37f48 (push waited on a Git Credential Manager sign-in once). Live run after Render went live (~14:17): all 9 tabs, live validation error on Budget (nothing saved), sidebar item = all PASS, no API / page errors. Screenshots `Documents\EventInvite_Portal_Test\2026-11-25_admin-whatsapp-config_live` 01-10. Production row holds defaults only (no credentials, no test data).
- **Live MSG91 row filled (2026-11-25, Jamal):** via the live admin API (server encrypts): auth key from backend .env (hint d0P1), OTP tab = MSG91_SMS_FLOW_ID / MSG91_SMS_VAR / switches as in .env (SMS OTP off, WhatsApp OTP off; app hash not 11 chars in .env so left empty). Live Test Connection = connected (balance 0). Test to 9884699435: SMS NOT possible - MSG91_SMS_FLOW_ID is EMPTY in .env (MSG91 'template id missing'); WhatsApp OTP via MSG91 (msg91Whatsapp.sendOtp, code 482913) = accepted by MSG91. Screenshot `..._msg91-config_live\12_live_connected.png`.
- **Follow-up (Jamal): test from the module itself.** Added to the MSG91 OTP tab a 'WhatsApp OTP (via MSG91)' section (wa_number, wa_template, wa_language, wa_namespace, wa_copy_button - not in the design, approved by Jamal) and on the Test Connection tab a 'Send Test Message' box (WhatsApp / SMS, recipient, sends ONE real OTP with a random code using the SAVED settings, 10 s throttle, code never logged): POST /msg91-config/test-send. Backend 8e46030, admin f973311 (no migration, JSON column). LIVE through the page: API tab key typed + saved, OTP tab 15559914712 / otp_verify_app saved, Run Test = connected, Send Test WhatsApp to 9884699435 = ACCEPTED by MSG91 (code 573904, request a2778133...). First live save hit the old Render instance during the switch-over and dropped the new fields; re-run after deploy saved them. Screenshots ..._msg91-config_live 13-15. SMS still impossible: no SMS template in MSG91.
- **SMS test from the module (live):** Jamal gave the MSG91 SMS template rms_login_otp (ID 6a27acf90ffe97934b07c3a2, ##OTP##). Saved on the OTP tab through the live page; Send Test SMS to 9884699435 = ACCEPTED by MSG91 (code 628985, request 366b796f...). Screenshots 16-17. DLT template ID / sender ID not entered yet (MSG91 keeps them inside the template).
- **DLT saved on the live page (Jamal):** DLT Entity ID 1701178098988034254 (registered), sender RYINFO (Transactional) on the DLT tab; SMS tab transactional sender + OTP tab sender = RYINFO. RMS not added (3 letters: our rule and India DLT need 6-letter headers). SMS still Pending in MSG91 logs: template rms_login_otp has NO DLT Template ID (dlt_verified 0) - needs the DLT template number from the company's DLT portal. Screenshots 18-19.

### 2026-11-26 - Organizer template wording = ChatGPT "Transactional Template Master" + PDF of cases not in V2 (backend, NOT committed / NOT pushed)
- Jamal's ChatGPT chat "Create Event Templates" (share 6b07db09…) read: ~105 transactional cases (REG / AUTH / PRO / BKG / PAY / PLN / EVT / MLS / PUB / INV / LFC / SUP) + 85 campaign cases. Checked against V2: ~40 match our catalogue, the rest = feature not in V2 or screen-only noise.
- **Wording:** `src/config/notificationCatalog.json` suggested Email (subject + heading + first paragraph; fact lines, button, footer kept) and In-App wording replaced for 26 organizer triggers (A1-A7) with ChatGPT's text, our variable names, brand "EventInvit". Guest side (B) and WhatsApp untouched (ChatGPT covers organizer only; Meta templates unchanged). Script: scratchpad `apply_wording.py`.
- **Live usage alerts (ids 28-36, storage / photos / videos):** title + content -> ChatGPT PLN-005 / PLN-006 style ("Storage Usage Alert … Remaining balance: {{storage_left}}", "… Limit Reached"). **LOCAL DB only; production rows NOT changed** (scratchpad `usage_wording.js`, dry run without --apply).
- **PDF:** `Documents\Event_Invite_Notifications\Transactional_Templates_Not_In_V2.pdf` = Part A 39 cases with no feature in V2 (milestones, publishing, payment failures, refunds, credits, login lockout, support tickets / maintenance, deletion request / booking expiry / pre-event windows / archive) + Part B 7 that need only a job or trigger (plan expired, daily RSVP summary, event approaching / started / ended, booking cancelled, event cancelled) - all 4 channels, ChatGPT wording.
- **Payment + refund triggers added for later (Jamal: "use when we get the payment provider API key"):** catalogue A3 + `payment_failed` (PAY-002), `payment_pending` (PAY-003), `payment_received_booking_review` (PAY-004), `refund_initiated` (PAY-006), `refund_completed` (PAY-007), `refund_failed` (PAY-008). Email + In-App, ChatGPT wording, `live: false`, new field `waiting_for: "payment_gateway"`. Catalogue now 82 triggers; nothing fires them yet. PDF re-built: these 6 moved to Part B (Part A 33 / Part B 13). Note: PAY-003 "pending" goes against the 11-19 "no pending" rule - only for a real gateway that answers "pending".
- **Publishing triggers added for later (Jamal: same as PAY):** catalogue A5, after event_published: `event_publish_ready` (PUB-001), `event_publish_blocked_menus` (002), `event_publish_not_open` (003, in-app only), `event_publish_blocked_payment` (004, waiting_for "publish_step + payment_gateway"), `event_publish_failed` (006), `event_publish_scheduled` (007), `event_publish_schedule_failed` (008), `event_unpublished` (009), `event_republished` (010). `waiting_for: "publish_step"`, live false. Catalogue now 91. PDF: PUB moved to Part B (Part A 24 / Part B 22).
- **SUP-001 / 003 / 004 = the existing date-request ticket flow (availability_requests, EAR-YYYY-1xxx), not on hold:** `date_request_received` = SUP-001 (email reply option), NEW `date_request_callback` = SUP-004 (call-back option: contact_mobile + preferred_call_time), `date_request_approved` / `date_request_rejected` = SUP-003 (with "book before {{approval_expiry}}"). All four now carry `{{ticket_no}}`; variables ticket_no, contact_method, contact_mobile, preferred_call_time, approval_expiry added. Catalogue 92. Still open: nothing fires these yet (Allocation Requests has no notify on submit / approve / reject - needs the trigger calls in availabilityRequest.service.js). PDF: Part A support group now only SUP-002 (no admin reply thread) + SUP-005 / 006 (manual notices).
- **SUP-005 added (Jamal: "we need that template"):** `system_maintenance` in A6, Email + In-App, `send_mode: "manual"` (Super Admin sends it to organizers; no automatic event), variables maintenance_start / maintenance_end / affected_services / support_email. Catalogue 93. No "send to all organizers" button exists yet. PDF Part A support group = SUP-002 + SUP-006 only.
- **PAY-005 added (Jamal: PAY 2-8 all needed):** `invoice_generated` (A3, after payment_success), Email + In-App, invoice_number / amount / invoice_link; not on hold (V2 already writes invoices). PAY-002/003/004/006/007/008 were already added earlier today. Catalogue 94.
- **LFC-004 / 005 added:** `event_started` + `event_ended` (A5, after event_reminder_organizer), Email + In-App, ChatGPT wording ("During / Post-Event" -> "event-day / after-event"). They need a timed check on event start / end time to fire (eventNotificationScheduler.service.js already runs timed event jobs - add there). Catalogue 96. PDF Part B small-work group now PLN-004, INV-005, LFC-001, BKG-013, EVT-009.
- **LIVE (2026-11-26, Jamal: "migrate into live"):** production usage alerts ids 21-29 updated (dry run checked first, then applied 9). Backend pushed with the catalogue (94 -> 96 triggers, new wording).
- **Email templates were missing on live (Jamal: "live has not updated email"):** the catalogue is only suggested wording, not rows; live Message Templates had 29 in-app rows and NO email template. New `src/database/seeders/organizer-message-templates.seeder.js` (dry run / --apply / --prod / --clear, re-runnable, skips a trigger that already has a template, goes through notificationTemplate.service create) creates one template per organizer trigger with email wording: 54 rows, channels = Jamal's ticks (email; + in_app/push where ticked; login_otp email + WhatsApp eventinvit_login_otp), on-hold triggers (payment gateway / publish step / manual maintenance) created as DRAFT. Applied LOCAL + PRODUCTION: live now 83 templates, 54 with email, 63 active. Nothing SENDS email yet (dispatcher still the next phase).
- **Per-event Notification Templates list (client portal) fix:** after the seeding, the organizer's per-event list (clientEventNotificationTemplate.service.js) also showed organizer templates (Login OTP, Password changed, usage alerts). Now it lists only templates with audience null / not 'organizer' (guest, participant, contact person) - organizer messages go to the organizer, not per event.
- **INV-005 / LFC-001 / BKG-013 / EVT-009 added (Jamal: "add as template, remove from pdf"):** `booking_cancelled` (A3), `event_approaching` (A5, days_remaining), `event_cancelled_organizer` (A5; `event_cancelled` is the guest one), `rsvp_daily_summary` (A7, confirmed / declined / pending), Email + In-App, ChatGPT wording. Catalogue 100. Seeder applied LOCAL (ids 99-102) + PRODUCTION (ids 86-89), active. Still need a fire point: cancel booking / cancel event actions, and a daily job for event_approaching + rsvp_daily_summary.
- **PDF updated:** Transactional_Templates_Not_In_V2.pdf now only lists what is NOT a template: Part A 20 cases (MLS, credits, lockout, SUP-002/006, extras) + Part B PLN-004. PAY / PUB / SUP / INV-005 / LFC-001/004/005 / BKG-013 / EVT-009 removed (they are templates now).
- **PLN-004, PRO-007, BKG-007, LFC-002 / 006 / 007 / 008 added (Jamal: "add that template, remove from pdf"):** `plan_expired` (A4, active - needs a daily plan-expiry check), and as DRAFT with waiting_for: `account_deletion_requested` (A1, deletion_request_step), `booking_hold_expired` (A3, booking_hold), `pre_event_menus_available` (A5, pre_event_menu_window), `participant_access_expiring` / `participant_access_expired` (A5, participant_access_expiry), `event_archived` (A5, archive_step). Email + In-App, ChatGPT wording. Catalogue 107. Applied LOCAL (ids 103-109) + PRODUCTION (ids 90-96). PAY-002..008 were already on live (ids 50-55, drafts) - nothing to add.
- **PDF now only 14 cases** with no template: MLS-001..007, PLN-007/008 (credits), AUTH-008/009/010 (lockout), SUP-002/006. Part B removed.
- **AUTH-008 / 009 / 010 + PLN-007 / 008 added (Jamal: "add now, remove from pdf"):** `failed_login_attempts`, `account_locked`, `account_unlocked` (A2, Email only like the other security notices, waiting_for login_lockout) and `credits_low`, `credits_purchased` (A4, Email + In-App, waiting_for communication_credits; purchase also payment_gateway). All DRAFT. Catalogue 112. Applied LOCAL (ids 110-114) + PRODUCTION (ids 97-101). PDF now 9 cases: MLS-001..007, SUP-002/006.

### 2026-11-27 - Last 9 "Not in V2" cases added as templates; PDF now empty (backend, pushed)
- **MLS-001..007 + SUP-002 + SUP-006 added (Jamal: "add that, rest of template section will map later"):** A5 after event_created: `setup_milestone_25` (MLS-001, In-App only), `setup_milestone_50` / `_75` / `_100` (MLS-002/003/004), `setup_menus_pending` (MLS-005), `setup_deadline_approaching` (MLS-006), `setup_progress_reduced` (MLS-007, In-App only) - waiting_for `setup_progress`, variables completion_percentage / pending_menu_count / pending_menu_list / setup_deadline / days_remaining / event_link. A6: `support_reply_received` (SUP-002, waiting_for `support_reply_thread`, ticket_no / chat_link) and `services_restored` (SUP-006, `send_mode: "manual"`, affected_services / support_email). Email + In-App unless noted, ChatGPT wording (organizer_name -> client_name, ticket_id -> ticket_no). All DRAFT. Catalogue 121. Script: scratchpad `add_mls_sup.py`.
- **Seeder:** organizer-message-templates.seeder.js now also creates on-hold In-App-only triggers (no email). This also picked up `event_publish_not_open` (PUB-003), skipped before because it had no email. A live In-App-only trigger (contact_chat_message) is still left out.
- Applied LOCAL (ids 115-124) + PRODUCTION (ids 102-111, Jamal: "migrate into live and push"; dry run checked first), all draft.
- **PDF:** Transactional_Templates_Not_In_V2.pdf now says nothing is left (0 cases) and lists what was added. Mapping the drafts to real fire points comes later.

### 2026-11-28 - Message Templates EMAIL channel now really sends, via Amazon SES from env (backend, NOT committed / NOT pushed)
- Jamal: the admin Notification section's email templates must go out through Amazon SES, settings from env only.
- **SES sender** `src/services/sesMailer.service.js` (@aws-sdk/client-sesv2, new dependency): env `SES_REGION`, `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY`, `SES_FROM_EMAIL` (required), `SES_FROM_NAME` (default EventInvit), `SES_REPLY_TO`, `SES_CONFIGURATION_SET` (optional). HTML + auto plain-text part.
- **emailSender.service.js**: when the SES_* vars are set and no specific saved config is asked for, sendDirect / sendEmail go through SES; otherwise the saved Email Configuration as before. So the template "Send Test Message" uses SES too.
- **Dispatcher** `src/services/notificationEmail.service.js`: `notifyEmail(trigger_key, { to, values, eventId?, eventCategoryId? })`, fire-and-forget, never throws. Sends only if an ACTIVE template is mapped to that trigger AND email is ticked AND it has subject + body; obeys the per-event on/off switch; one mail per recipient; missing variables become blank (tests still show [var]). Defaults: app_name, support_email (SUPPORT_EMAIL / SES_REPLY_TO / SES_FROM_EMAIL), login_link / create_event_link / upgrade_link / invoice_link / chat_link from `CLIENT_PORTAL_URL` (optional env, default the V2 client portal address).
- **Fire points connected (batch 1):** account_registered (website signup), account_created_by_admin (with the password the admin set), booking_confirmed + payment_success (Book Event), payment_success (checkout), plan_changed + invoice_generated (change plan), event_created (not for drafts), date_request_received / date_request_callback (client raises request), date_request_approved / date_request_rejected (admin decides).
- welcome_invitation + the 9 usage alerts are in-app / push only in the DB (no email ticked) - nothing to send until the admin adds email to them.
- Checks: node --check all files; script test (scratchpad ses_test.js): not configured -> named missing vars; no template / email not ticked / bad address -> skipped; fake keys -> request reached AWS, refused "security token invalid" (correct); real HTML has no leftover placeholders.
- **Waiting for Jamal:** real SES values in .env (+ Render), SES domain verified (DKIM) and account out of sandbox; then a real send test.
- **Env names changed to Jamal's (same day):** `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `SES_CONFIG_SET`, `SES_ALLOWED_DOMAINS` (verified sending domain; sender must be on it), `SES_RATE_PER_SEC` (sends spaced to this rate). SES_* key / region names still win if set. Sender = `SES_FROM_EMAIL` or, if unset, `no-reply@<first allowed domain>` (= no-reply@raiyaaninfotech.com). Note: media.service.js (S3) also reads AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY, so on Render that one key must be allowed both S3 and SES. Re-tested with fake keys: reaches AWS, 2 sends spaced ~1 s, wrong-domain sender refused.
- **First REAL send (local, 2026-11-28 15:18):** booking_confirmed (template #57) to local client 32 jamaludheen779@gmail.com, from "EventInvit" <no-reply@raiyaaninfotech.com>, SES accepted, MessageId 010901a2218e9228-f897ea70-.... First try failed: IAM user raiyaan-test had no ses:SendEmail - Jamal added an inline policy (SendEmail / SendRawEmail on identity/* + configuration-set/my-first-configuration-set). Sender default now no-reply@raiyaaninfotech.com in code; local .env has the SES block. Script: scratchpad ses_blast.js. Waiting: Jamal to confirm Gmail inbox / spam.

### 2026-11-28 - EC2: real visitor IP behind Nginx (`trust proxy`) (backend, NOT committed / NOT pushed)
- Jamal's EC2 PM2 logs: requests 60-290 ms (fast; DB now close), but every request logged ip ::ffff:127.0.0.1 = Nginx. Express had no `trust proxy`, so the auth / OTP / refresh rate limits were ONE shared bucket for all users and logs / sessions stored 127.0.0.1.
- `src/app.js`: `app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 1))` (one hop; TRUST_PROXY=0 turns it off). Tested in-process: X-Forwarded-For 203.0.113.7 -> req.ip 203.0.113.7, proto https; a forged extra first entry is ignored.
- Nginx must send: `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` + `proxy_set_header X-Forwarded-Proto $scheme;`.

### 2026-11-29 - Message Template Email step: Sender Name + Reply-To per template (mockup), out of env (backend + admin, NOT committed / NOT pushed)
- Jamal: "from email already attached with template, remove from env" -> checked: the built wizard had no sender field; the MAIN mockup's Email step (image 2) has **Sender Name \*** + **Reply-To Email \*** (no From address field). Built those two.
- **DB:** `notification_templates.email_sender_name` varchar(80), `email_reply_to` varchar(150), appended to `20261124-notification-template-channels.sql` (same re-runnable tool). **Applied LOCAL. Production: run `apply-notification-template-channels.js --prod --apply` BEFORE pushing the backend.**
- Backend: writable + required when the email channel is on (reply-to valid email, stored lowercase); test send + trigger emails pass them to SES: From = `"<Sender Name>" <no-reply@<SES_ALLOWED_DOMAINS>>`, Reply-To = template's. Old templates with no sender name send as "EventInvit". From ADDRESS stays the verified domain (not on the template, as in the mockup).
- Admin: Email step = Template Name, Email Subject, Sender Name + Reply-To (2 columns, required, new form default "EventInvit"), Email Body; Review shows Sender / Reply-To; View Details Email tab shows both. tsc clean. Not browser-checked yet.
- Local `.env`: SES_FROM_EMAIL + SES_FROM_NAME removed (env now AWS_* keys, SES_CONFIG_SET, SES_ALLOWED_DOMAINS, SES_RATE_PER_SEC only).
- Checks: service refuses missing sender / missing or bad reply-to, saves a valid pair (test row deleted); stubbed SES call shows From "EventInvit Bookings" <no-reply@raiyaaninfotech.com>, Reply-To from the template, config set attached.
- Note: existing 54 seeded email templates have no Reply-To; editing one now asks for it.

### 2026-11-29 - Message Templates fire on their scenario on EVERY ticked channel (Email + In-App + Push) (backend, NOT committed / NOT pushed)
- Jamal: "all template when scenario happens push that notification". Before: only the email part went out, for 12 triggers.
- **Dispatcher** `notificationEmail.service.js`: `sendTriggerEmail` now also sends In-App (clientNotification.notify, type = trigger key) and Push (FCM to the account's devices) when ticked, to `clientId`. New `notifyClient(key, clientOrId, { values, to?, eventId?, link?, fallback? })` loads name/email itself; `requestValues(req)` gives login_time / device / browser / ip_location. `fallback` = the old built-in bell message, used only while no active template exists (no double notices).
- Existing 12 fire points now pass clientId (so their in-app/push go out too).
- **New fire points:** password_changed, sessions_revoked, two_factor_changed (on/off), contact_details_changed (to old + new address), account_deleted (self + admin), account_status_changed (admin), new_device_login (sign-in from a device+browser never seen; not the first sign-in), login_otp + mobile_verify_otp (email copy of the code), payment_method_changed (add / remove), plan_cancelled (cancel / resume), contact_sales_received, rsvp_received (manual + guest; fallback old feed), guest_limit_reached (first person on waitlist) / registration_pending (later ones; fallback old waitlist notice), event_published (draft -> live), event_cancelled_organizer, booked_date_changed (admin disables / removes a booked date), invitation_delivery_report (immediate message send; fallback old "message sent").
- **New scheduler** `organizerNotificationScheduler.service.js` (started in server.js; env ORGANIZER_NOTIFICATIONS_SCHEDULER=off disables): 09:00 IST event_approaching (7 days), event_reminder_organizer (tomorrow), event_started, event_summary (ended yesterday), booking_unused_reminder (7 / 2 days, no event), plan_expiring (7 days), plan_expired (yesterday); 20:00 IST event_ended, rsvp_daily_summary, guest_added_digest; hourly guest_reminder_due. Exact date windows, no "sent" table.
- **Not connectable yet (feature missing):** password_reset_code (organizer has no forgot-password), addon_purchased (add-ons not built), booking_cancelled (no booking cancel). The 33 inactive templates (payment gateway, publish steps, refunds, credits, milestones, maintenance) are left until their features exist.
- Checks: node --check all; stubbed run (no real sends): all 20 action triggers -> email sent, in-app sent where ticked, push "no device" for client 32; scheduler morning/evening/hourly run clean (1 event_approaching found locally).

### 2026-11-29 - Message Template Email step: Sender Email (From address) per template (backend + admin, NOT committed / NOT pushed)
- Jamal: add a sender email on the Email page; when the scenario happens the mail goes out from it.
- **DB:** `notification_templates.email_sender_email` varchar(150) (after email_sender_name), appended to `20261124-notification-template-channels.sql`. **Applied LOCAL. Production: same tool `--prod --apply` before pushing.**
- Backend: required when email is ticked, valid email, stored lowercase, and must be on `SES_ALLOWED_DOMAINS` (SES only sends from the verified domain). sesMailer.send({ fromAddress }) -> From = `"<Sender Name>" <<Sender Email>>`; empty (old templates) -> no-reply@<domain>. Test send + every trigger send pass it. `/notification-templates/system-triggers` also returns `email_sender_domains` + `default_sender_email`.
- Admin: Email step = Sender Name | Sender Email (helper: must end with @raiyaaninfotech.com, default no-reply@raiyaaninfotech.com), Reply-To below; Review + View Details show it. tsc clean.
- Checks: missing / bad / gmail sender refused with clear messages, Bookings@RaiyaanInfotech.com saved as lowercase (test row deleted); stubbed SES: From "EventInvit Bookings" <bookings@raiyaaninfotech.com>, default no-reply when empty, gmail sender refused at send. Screenshot of the local Email step taken.

### 2026-11-29 - Live check + all scenario emails to Gmail + real values in emails (backend, NOT committed / NOT pushed)
- Prod migrated (email_sender_name / email_sender_email / email_reply_to); backend 98cbf85 + admin 5fc35c5 pushed, EC2 deploy + Vercel succeeded. Live API https://api.eventinvit.in, admin https://admin.eventinvit.in.
- Load test (public read endpoints, up to 50 at once, 1,000 requests): 0 errors, p50 ~90-130 ms, ~330 req/s.
- **Live test send FAILED: "No email configuration found"** -> the EC2 .env has no AWS_* / SES_* values yet (system-triggers shows email_sender_domains []). Needs AWS_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, SES_CONFIG_SET, SES_ALLOWED_DOMAINS=raiyaaninfotech.com, SES_RATE_PER_SEC on EC2 + `pm2 restart eventinv`.
- Sent every active organizer email template (44) as a test from LOCAL (same SES account) to jamaludheen779@gmail.com - 44/44 accepted.
- Jamal: values not filled. Cause: no template has sample_values, so tests showed [Variable]. Fix: `src/config/notificationSampleValues.json` (same examples as the admin preview + the missing keys) + real portal links (defaultValues exported, credits_link / payment_link added) used by test send. Real sends: {{support_email}} = template's Reply-To when set; payment_success now gets {{card_last4}} (method last 4 / label) on checkout + booking. Check: 44/44 templates fully filled (no [var] / {{var}} left); re-sent all 44 to Gmail.

### 2026-11-30 - Live API load test + fix for cities / districts (backend, prod DB indexes applied)
- Load test, live api.eventinvit.in, read-only only (3,752 requests): 162 GET endpoints smoke-tested (103 OK, 53 need organizer login, 4 need params, 2 forbidden for this admin); 103 x 30 at 10 at once: 100 fine (median p50 137 ms / p95 170 ms, 0 errors); burst 500 at 50 at once: 500/500 OK.
- Problems: /locations/cities (p50 8.7 s, 22/30 failed) + /locations/districts (p50 5 s, 21/30 failed): full table scan + filesort on ~227k / ~148k rows, COUNT with 3 joins; under load MySQL errored and the API said "Some values could not be saved". /website-builder/video-tutorials returns 4 MB (videos stored as base64 in the DB) - not fixed yet.
- Fix: indexes `idx_cities_deleted_created` / `idx_districts_deleted_created` (deleted_at, created_at) via `src/database/tools/apply-location-indexes.js` (+ SQL 20261130-location-list-indexes.sql) - **applied LOCAL + PRODUCTION**. base.service getAll `separateCount` option (count without display joins, in parallel with the page query), used by getCities / getDistricts. errorHandler: DB error on a GET -> 500 "Something went wrong while loading this" (writes keep the 400 message).
- Local: 10 parallel cities 1.6 s -> 0.3 s, EXPLAIN uses the index; totals unchanged.
- **Follow-up (same day):** city / district list TOTALS cached 5 min (`cacheCount`, base.service `clearCountCache` on create / update / delete of a city or district): cached page 15 ms vs 200 ms locally. Video tutorials: create / update now upload any data URL in video_file_url / thumbnail_url to media storage (S3) and save only the URL; `src/database/tools/move-video-tutorials-to-storage.js` moved the 2 prod rows (#10, #11, 1.9 MB each) to CloudFront URLs - **applied PRODUCTION**.

### 2026-12-02 - Infra: DB on own EC2, load tests, PM2 cluster, SES on eventinvit.in, no-reply (backend + admin, pushed)
- Infra memory from Jamal (`Downloads\eventinvit-infra-memory.md` + `eventinvit-infra-docs\docs\01-06`): DB moved Aiven -> own EC2 MySQL today (~1 ms/query). Phase docs not yet in repo.
- Live load test from PC (GET only, QA account): 1 user ~40 ms per endpoint (was ~137 ms on Aiven); fork mode capped ~175 req/s; 1k concurrent = ~18% connect timeouts (PC/network limit).
- 13be91e: schedulers (campaign, event notification, waitlist, organizer notification) start only on NODE_APP_INSTANCE 0 / unset. Jamal switched PM2 to cluster `-i 2` + `pm2 save`; Nginx `worker_rlimit_nofile 8192`, `worker_connections 4096` (backup nginx.conf.bak). +15-25% at <=100 concurrent.
- k6 v2.4.0 from temp EC2 `eventinvit-loadtest` (c6i.large, Mumbai), 200->2000 VUs, think 1-3 s, 12 min: 170,256 requests, 0 failed, ~231 req/s, avg 3.6 s, p95 7.0 s. CloudWatch: backend CPU ~100% (credits full 576) = backend CPU is the limit; NODE_ENV=production so pool 25/copy is not it. Next: profile CPU; suspects morgan('dev') logging every request + compression() in Node (move gzip to Nginx).
- SES: out of sandbox (50k/day, 14/s). New identity eventinvit.in (Easy DKIM 2048, MAIL FROM mail.eventinvit.in, auto Route 53), `_dmarc` TXT p=none, verified. 2a7ec9b backend + 045e1b7 admin: default sender no-reply@eventinvit.in. Server .env SES_ALLOWED_DOMAINS=eventinvit.in,raiyaaninfotech.com, SES_RATE_PER_SEC=10 (backup ~/env.backup.before-eventinvit-ses). No template used the old domain. Test mail -> Gmail inbox.
- No-reply: 74b3598 footer "automated email, please do not reply" (baseEmailTemplate); Route 53 apex null MX `0 .` -> replies bounce at once (confirmed).
- Apex eventinvit.in had no A record and was not on the Vercel public project -> added there as 308 to www + Route 53 A 216.198.79.1.
- Open: eventinvit-mysql shows public IP 35.154.22.112 (SG still limits 3306 to backend SG) - remove; OTP_ACCEPT_ANY still true; QA password was pasted in chat - rotate; stop/terminate eventinvit-loadtest.

### 2026-12-03 - Transactional emails module by module: Module 1 Account & Login (backend cfa0b33 pushed + live templates updated)
- 77 email templates (live: 109 templates, 77 with email, 44 active). Worked in the catalogue's 7 organizer sections as "modules" (A1 Account 8, A2 Security 8, A3 Booking & Payment 14, A4 Plan 8, A5 Event Status 26, A6 Contact 8, A7 Guest Activity 5). Jamal: NO module tag / new setting - only work and test them module by module; each template gets its own big-company-style sender; email only (no WhatsApp / SMS OTP sends); after each module, test on live in the browser and give Jamal the scenario steps to check himself.
- **Footer follows the Reply-To (cfa0b33, live):** baseEmailTemplate `replyTo` option; buildEmailHtml passes the template's email_reply_to. Reply-To not no-reply -> "Questions? Just reply to this email or write to <reply-to>"; no-reply / empty -> the old "automated, please do not reply" line.
- **Module 1 senders (live, via admin API):** #32 account_registered = EventInvit <hello@eventinvit.in>; #33 account_created_by_admin, #37 account_status_changed, #38 account_deleted, #90 account_deletion_requested = EventInvit Accounts <accounts@eventinvit.in>; #34 login_otp, #35 mobile_verify_otp, #36 password_reset_code = EventInvit Security <no-reply@eventinvit.in>. Reply-To: support@eventinvit.in (support / accounts ones), no-reply@eventinvit.in (security ones). Local DB not changed.
- **OPEN:** eventinvit.in has a null MX, so replies to support@ / hello@ / accounts@ BOUNCE until a mailbox (Google Workspace / Zoho / SES inbound) is set up and the null MX replaced.
- **Live browser test (scratchpad m1_browser.cjs, screenshots `Documents\EventInvite_Portal_Test\2026-12-03_email-module1-account`):** public signup (201) -> admin Add Client (201) -> status off + on (200/200) -> delete both (200/200), no "QA M1" clients left. Gmail + aliases jamaludheen779+m1signup… / +m1admin…, fake mobiles. Expected mails: welcome, account ready, status Inactive, status Active, 2 x deleted. Test-send (email only) for #34 #35 #36 #90 = sent. Waiting: Jamal to check Gmail.
- Not fireable yet: password_reset_code (no organizer forgot-password), account_deletion_requested (draft). login_otp / mobile_verify_otp real flows skipped (they also send MSG91 WhatsApp / SMS).

### 2026-12-03 - Signup blocked: "An account with this mobile number was removed previously" (backend f79d292, LIVE)
- Jamal's screenshot: new signup refused because a deleted account held the mobile. Deletes stamped the email (re-signup allowed) but not the mobile, and `uniq_website_client_mobile (vendor_id, mobile)` is a DB unique index.
- `assertMobileFree`: a live row -> "already exists"; deleted rows that hold the number -> mobile stamped `d<id>:<number>` (20 chars, unique), signup goes on. `assertEmailFree`: deleted row still holding the email (from before deletes stamped it) -> freed like the OAuth signup does (`<email>-d<ts>`), instead of "contact us to restore". Mobile login / findClientByMobile read live rows only.
- Tests: local in-process 6/6 (create, delete, re-signup, live dup mobile + email refused, old-style unstamped deleted row). Live API: signup 201 -> delete -> re-signup same mobile + email 201 -> cleanup.

### 2026-12-03 - Mobile OTP no longer emailed (backend 4f397c1, LIVE)
- Jamal: mobile login also sent the OTP by email. The 11-29 "email copy of the code" for login_otp (websiteClient requestLoginOtp) and mobile_verify_otp (websiteClientOAuth sendMobileOtp) removed - the code goes to WhatsApp / SMS only. (Emailing a mobile-verify code also let anyone verify a number they do not own.)
- Templates #34 login_otp / #35 mobile_verify_otp stay in the DB but nothing sends them now. Flow-status PDF regenerated: 39 flows / 38 not.

### 2026-12-03 - Signup: Create Account locked until OTP entered (public site 5dca579, LIVE)
- Jamal: Create Account must stay disabled until the OTP step. signup-section.tsx `otpComplete` = Send OTP clicked + 6 digits; button disabled + submit guard. Live browser check: before OTP / empty / 3 digits = disabled, 6 digits = enabled (screenshots `Documents\EventInvite_Portal_Test\2026-12-03_signup-otp-lock`).
- STILL UI-ONLY: Send OTP sends nothing and any 6 digits pass; register does not verify a code. Real MSG91 signup OTP = backend + public site change, not done.

### 2026-12-03 - Forgot password by email code (backend f5846ac + public site 903de32, LIVE)
- Jamal: reset password via a code sent to the registered email; wrong code must show the right error. (Login OTP validation dropped on Jamal's word - "focus on other sections".)
- Backend (public, websiteClient service / controller): POST /public/website-clients/password/forgot {email} (authLimiter) -> 6-digit code, bcrypt in the otp_* columns (shared with mobile login code), 10 min, 1 per 60 s, sent with template #36 password_reset_code (fallback plain email if the template is off; 503 + code cleared if nothing could be sent); POST /password/verify {email, otp} and /password/reset {email, otp, password, confirm_password} (codeLimiter). OTP_ACCEPT_ANY NOT honoured here. Errors: valid email / no account / account not active / wait N s / request first / expired / "not correct, N attempts left" / too many (5) / password rules / mismatch. Reset: hooks hash the password, code cleared, ALL sessions revoked, password_changed email.
- Public site: `/forgot-password` route + ForgotPasswordSection (email -> code with resend countdown + change email -> new password + confirm with rules -> "Password changed" + Back to Log in); login "Forgot password?" link enabled (UNBUILT_ROUTES removed). Public site had no node_modules: `npm ci --ignore-scripts` (lockfile checked: no axios / plain-crypto-js), tsc clean.
- Tests: local service 17/17 (stubbed send). Live browser (screenshots `Documents\EventInvite_Portal_Test\2026-12-03_forgot-password`): login -> Forgot password -> unknown email error -> code sent (toast, resend 60 s) -> wrong code "That code is not correct. 4 attempts left." Steps 3-4 on live need the real code from Gmail (Jamal). Test account jamaludheen779+forgot41233@gmail.com left for that.
- Note: a local test signup sent a welcome mail to an @example.com address (bounce) - use Gmail aliases in local tests.

### 2026-12-03 - Public site: Facebook login removed + brand "Event Invites" -> "Event Invit" (public site f231577, LIVE data)
- Facebook: removed from SocialButtons in auth-shared.tsx (one list, so login + signup both show Google only). tsc clean.
- Name: "Event Invites" was not in code (code fallback is already "Event Invit"); it came from LIVE website-builder data, website 5: Basic Information (#4) + Footer (#3) company_name -> "Event Invit" (admin PUT /website-builder/basic-information + /footer). This also drives page title / og / twitter meta, header, footer copyright, "Log in to your ... account". Public site ISR = 60 s, so each page updates on its next visit after save.

### 2026-12-03 - MSG91 settings from the admin page + real WhatsApp OTP on signup (backend + public site, LIVE)
- Jamal: the correct MSG91 values are in .env; save them in the DB (admin MSG91 page) and send the signup OTP on WhatsApp using that.
- Sending now reads the admin MSG91 row FIRST, .env second, field by field (new msg91Settings.service.js, 60 s cache, refreshed on admin save + at startup). WhatsApp on/off when the page has key + number + template = provider Active AND General "OTP" channel AND OTP tab "WhatsApp OTP" toggle (field whatsapp_fallback); SMS on/off when the page has key + SMS template ID = Active AND OTP channel AND "Enable SMS OTP". Otherwise MSG91_OTP_ENABLED / MSG91_SMS_OTP_ENABLED as before. Applies to every OTP send (signup, mobile login, guest registration).
- Saved .env values in the DB: auth key (same, ...d0P1), number 15559914712, template otp_verify (was otp_verify_app in the DB; both approved in MSG91 - otp_verify = Copy code, otp_verify_app = Android zero-tap autofill), language en, copy button on. LIVE: provider Active + WhatsApp OTP ON, test connection "Connected". LOCAL: Active, WhatsApp OTP OFF (matches MSG91_OTP_ENABLED=false -> dev code shown, no credits used). SMS stays off on both.
- Signup OTP: POST /public/website-clients/signup/otp {dial_code, mobile} (authLimiter) -> 6-digit code on WhatsApp (+SMS if on), bcrypt in new table signup_otps (created on first use, SQL in migrations/sql/20261203-signup-otps.sql), 10 min, resend 60 s, 5 tries; "already exists" for a registered number. register now REQUIRES the code when a mobile is given (errors: tap Send OTP first / 6-digit / expired / "not correct, N attempts left" / too many); success -> mobile_verified = 1, code deleted. Production: not delivered -> 503 "could not send the code on WhatsApp" (code cleared). Off production with WhatsApp off -> dev_code returned and shown in the toast. OTP_ACCEPT_ANY NOT honoured.
- Public site signup: Send OTP calls the API (spinner, server errors inline), "Sent to +91 ... on WhatsApp", Resend OTP with 60 s countdown, changing the number resets the OTP; Create Account sends otp. tsc clean.
- Local tests 10/10 (scratchpad signup_otp_test.js). Note: admin Website Builder preview signup uses the same register endpoint, so it also needs the OTP now.
- LIVE browser test 2026-12-03 (screenshots `Documents\EventInvite_Portal_Test\2026-12-03_signup-whatsapp-otp`): 9884699435 refused "already exists" - held by a HIDDEN account (participant auto-created by mobile login with NO company_id -> not in admin Clients list; open bug). On Jamal's word deleted live client #67 (Ash adullah, ra.ashadhullah@gmail.com, 9025797924; soft delete, account_deleted mail went out), then signup with 9025797924: WhatsApp OTP received by Jamal; existing email jamaludheen779@gmail.com -> "An account with this email already exists."; wrong code -> "That OTP is not correct. 4 attempts left."; right code -> "Account created successfully" + /login. New live client #71 jamaludheen779+signup1203@gmail.com, mobile_verified = 1.

### 2026-12-03 - Hidden client accounts fixed (no company -> invisible in Admin -> Clients)
- Cause: mobile login auto-creates an account for an event participant (findClientByMobile) WITHOUT company_id; every admin read filters by company, so the row was invisible but still held the number (signup "already exists" for 9884699435).
- Fix: that create now sets company_id from the vendor (same as register). Repair: websiteClient.service backfillMissingCompany() = one UPDATE website_clients JOIN vendors SET company_id WHERE NULL; runs at server start on PM2 instance 0 (no-op once done) because the live DB has no public IP. Local proof: temp row hidden (0 in admin list) -> backfill 1 -> listed (1).

### 2026-12-03 - Email Modules 1 + 2 finished, checked in Jamal's Gmail
- Jamal signed in to Gmail in a Chrome window (separate profile, CDP port 9333); emails read there with Playwright connectOverCDP (scratchpad gmail_list.cjs / gmail_open.cjs). Screenshots `Documents\EventInvite_Portal_Test\2026-12-03_module1-2-emails`.
- Live triggers (scratchpad m12_rest.js): #33 admin Add Client (client #72 jamaludheen779+admin1203@gmail.com, temp password) -> "Your EventInvit account is ready" from accounts@; #41 sign-in Windows then iPhone (client #71) -> "New Login Detected"; #43 revoke-all -> "You were signed out of all devices"; #40 PUT /client/me new mobile -> "Contact Details Changed" (old + new shown). All placeholders filled. Repeat sign-in from a known device sends nothing (correct).
- Module 2 senders: #39-#43 = EventInvit Security <no-reply@eventinvit.in>, Reply-To support@eventinvit.in.
- Fix 5a5de16: {{device}} was "iOS · Mobile Safari" and templates print "{{device}} · {{browser}}" -> browser twice; device = OS now.
- PDF: 33/40/41/43 Done ("seen in Gmail") -> 10 / 40. Client #71 mobile is now 8088899226 (fake; 9025797924 free again).

### 2026-12-03 - Email Module 3 (Booking & Payment) - checked in Jamal's Gmail
- Live triggers on client #71 (scratchpad m3_run.js / m3_again.js), QA CALENDAR TEST config 9: paid bookings 6 Dec (Basic, UPI, BK-10) + 7 Dec (Standard, BK-12), free bookings 11 Dec (BK-11) + 8 Dec (BK-13); plan Free -> Basic -> Standard; UPI payment method added + removed; admin disabled 11 Dec / 8 Dec then enabled (own rule only).
- MISTAKE + restore: 14 Dec already had a one-day DISABLED override (reason unknown, made before today); my disable+enable test deleted it (enable destroys the day's override, hard delete, no activity log). Restored as disabled with reason "Disabled (restored 3 Dec - original reason was lost during a QA test)". From now on the script checks override_id is null before touching a day.
- Bugs found + fixed (1069636): (1) same-day plan change returned the previous plan's INR 0 invoice - invoice idempotency key was subscription + period_start (DATE), now + subscription_plan_id; (2) "Card: •••• UPI · x" - receipt/notice now get the readable method label; template #45 line "Paid with: {{card_last4}}"; (3) #49 says which method and "added"/"removed" ({{change}}); (4) #48 subject/heading/body were "Rescheduled... date is now X" - now "Your booked date is no longer available..." (live template + catalogue).
- Senders: #44 #47 #48 = EventInvit Bookings <bookings@eventinvit.in>; #45 #46 #49 #56 = EventInvit Billing <billing@eventinvit.in>; Reply-To support@ ({{support_email}} follows Reply-To, so "write to no-reply@" is gone).
- Verified in Gmail after the fix: #44 #45 #46 #48 #49 (+#56 Module 4). PDF 16 / 40. #47 booking_unused_reminder = daily 09:00 IST; BK-10 (6 Dec) is 2 days away on 4 Dec -> expect it tomorrow 09:00.

### 2026-12-03 - Admin Add/Edit Client: Subscription Plan field removed (admin frontend e5e88ea)
- Jamal: plans are chosen per event when booking, so the account-level "Subscription Plan" dropdown in Admin -> Clients -> Add / Edit Client is unwanted. Removed the field, the plan list it loaded, and subscription_plan_id from the payload (Edit no longer touches an existing plan). Backend unchanged.
- Browser testing switched to the watched Chrome window (CDP 9333): do NOT setViewportSize on it (clicks/typing land in the wrong place); fill() + JS click work. #33 re-done in the admin UI (Admin UI Test, jamaludheen779+adminui1203@gmail.com) and seen in Gmail; #41 sign-in from Chrome then from Edge.
- Client portal ae4fc08 (Jamal): removed ClientPlanGate ("You do not have a subscription plan" full-screen block) from the dashboard and event layouts, component deleted. Flow: sign in + use the portal with NO plan; a plan is only chosen when booking a date (event options already come from the booking's plan). Verified live in the browser: Admin UI Test (no plan) opens the Organizer Dashboard.

### 2026-12-03 - Browser email tests (watched Chrome) M1-M4 redo + A5-A7, per-event plan fixes
- Jamal: test through the browser, not API. All steps driven in the watched Chrome (CDP 9333; restart it with the same profile if Playwright attach hangs - Gmail stays signed in). In-page JS clicks / pointer events for Radix menus (window in background ignores real input).
- Account "Admin UI Test" (#Admin-created, no account plan, jamaludheen779+adminui1203@gmail.com, Temp@1234). Seen in Gmail via browser: #33 #41 (Chrome then Edge; device "Windows · Edge") #43 #40 #44 (BK-16 5 Dec free, BK-17 4 Dec free) #45 (BK-15 15 Dec Basic UPI) #49 (UPI added) #48 (admin Daily Booking -> 04 Dec Disable -> Enable; 04 Dec restored, last updated 13 Nov again) #61 (event #47 QA Arjun weds Priya, wizard 8 steps) #76 #77 (EAR-2026-1015 email / 1014 call back) #78 (1014 Override & Approve = client-only exception) #79 (1015 rejected) #80 (Contact Sales). PDF updated.
- Senders: A5 + A7 = EventInvit Events <events@eventinvit.in>; A6 = EventInvit Support <support@eventinvit.in>; Reply-To support@.
- Bugs found/fixed: (1) resumed draft could never be published - wizard review step said "Save Changes" and kept status draft -> finishingDraft creates/publishes (client a15a305); (2) inside an event the portal used the ACCOUNT plan -> "Guests is not included in your plan" for per-event accounts -> /client/event-options?event_id uses the event's own plan (backend pushed) + useEventOptions reads the event id from the URL (client commit). CLIENT REPO NOT PUSHED: GitHub credential prompt for Event_Management_Client_V2 cannot be answered from here - Jamal must `git push` in event_client_single (2 commits ahead).
- Not reachable from the UI: #88 event cancelled (no cancel action in the portal), #57/#56/#46 account plan cancel/change for a per-event account (Billing shows "No active subscription"), #62 until the client push. Pending: #82 (Guests/RSVP gate, after push), #60/#83 (QR join + per-event guest limit), #71 (messaging paused). Wizard step 8 "Event Created" screen is skipped (shows "This booked date already has an event") - small display bug, not fixed yet. Billing/Profile still say "No plan assigned... contact us" (old account-plan wording).

### 2026-12-03 - #84 guest digest counts fixed (backend)
- 3 Dec 20:00 digest for event #46 said "New guests: 1, RSVPs received: 0" (10 guests added, 1 RSVP changed). Causes: it counted PARTICIPANTS added (the 1 added from QA Guest 10), and RSVPs only from the response LOG (written by the guest's own answer, not by the organizer's RSVP screen).
- Fix (organizerNotificationScheduler evening): New guests = guests table rows created today per event; RSVPs = participants with responded_at today (answer yes/no/maybe) + guests with rsvp_responded_at today (rsvp-board writes exactly one). The same RSVP map decides #89 rsvp_daily_summary, so organizer RSVP changes now count there too.
- Local test (mail stubbed, real evening job): 3 guests + 1 RSVP -> guest_count 3, responses_today 1, rsvp summary sent. Next real check: 4 Dec 20:00 only if guests/RSVPs change that day.

### 2026-12-04 - DB performance: indexes + index-friendly date checks (backend)
- Measured live: client/admin GETs 85-160 ms median, ~85 ms of that is network (server work ~10-120 ms). Fast today; data tiny.
- Indexes (src/database/ensureIndexes.js, run on server start PM2 instance 0, adds only when missing; SQL record migrations/sql/20261204-performance-indexes.sql): guests(created_at), guests(rsvp_responded_at), activity_logs(created_at), events(end_date).
- organizerNotificationScheduler: COALESCE(end_date,start_date)=d -> endsOn(d) = end_date=d OR (end_date IS NULL AND start_date=d); DATE(CONVERT_TZ(current_period_end))=day -> UTC range of the IST day (uses idx_client_subs_period). Local: EXPLAIN events 21 rows -> 2 (idx_events_end_date), subscriptions full index -> range; old vs new results identical over 40 days; morning/evening jobs run clean (mail stubbed).
- Slow query log: steps given to Jamal (MySQL server, SET PERSIST, no restart).
- Verified on LIVE MySQL by Jamal (Session Manager, ip-172-31-8-29): slow_query_log ON, GLOBAL long_query_time 0.300000 (SET PERSIST, file /var/log/mysql/mysql-slow.log); all 4 indexes present (guests x2, activity_logs, events). Check later: sudo tail -n 50 /var/log/mysql/mysql-slow.log

### 2026-12-04 - Full read-API sweep + API design check
- Swept 227 of 272 GET routes on live (admin / client #71 / public; skipped redirects, exports, downloads, proxies, routes without a known id). Median 82 ms, p90 115 ms, slowest /media/files 660 ms (S3 list per call). Slow-query log afterwards (0.3 s): EMPTY - no DB query is slow.
- Good: brotli compression, client dashboard 11 API calls no repeats, ready in 0.7 s; lists paged; indexes in place.
- Suggested (not done, waiting Jamal): 1 Cache-Control for rarely-changing reads (locations, fonts, templates, plans, decorations, event-options 53 KB); 2 translation-keys 348 KB unpaged; 3 auth/me 35 KB (full permission objects) + users/roles 34 KB; 4 notification-templates/system-triggers 109 KB (full bodies); 5 media/files cache 60 s; 6 translation sync runs inside GET. Client portal prefetches 33 pages after dashboard (Next Link prefetch). /client/events/:id/nearby-places/suggestions 503 = Google Maps key not set on server.

### 2026-12-04 - API performance 1-5 (backend + admin frontend)
- 1 Browser caching (app.js): every GET gets "private, no-cache" (browser keeps a copy, asks first; 304 when unchanged). Reference data (locations, template-fonts, decorations, frame-styles, event-templates, home-screen-templates, plan-badges, client splash decorations, client billing plans) asked by the CLIENT PORTAL (client.*) -> "private, max-age=300" + Vary: Origin; admin/dev always revalidate. ETag now hashes the body WITHOUT ApiResponse "timestamp" (it made every ETag unique -> 304 impossible). Local: same data same etag, curl If-None-Match -> 304, 0 bytes.
- 2 translation-keys: controller drops company_id/created_at/updated_at (~12%); no paging on purpose (page searches in-browser; server search re-ran a 23 s scan).
- 3 /auth/me: role.permissions slimmed to id/slug/name/module/module_id/RolePermission.requires_approval (portal checks slug only).
- 4 /notification-templates/system-triggers?summary=1 (no suggested content) 111 KB -> 39 KB; admin list + detail pages use summary, create wizard still full (admin frontend hooks/use-notification-templates + 2 pages).
- 5 media/files: list cached 30 s per company+folder, cleared by upload/delete/rename/move/copy/new folder (other PM2 copy can lag <=30 s). Local: 117 ms -> 0 ms.
- LIVE verified (a06fc29 + b3404e4 auth/me deep-copy fix; admin frontend notification summary): admin GETs "private, no-cache" and /auth/me revalidate -> 304 0 bytes; client portal /locations -> "private, max-age=300"; /auth/me 35 KB -> 11 KB; system-triggers summary 109 -> 38 KB; translation-keys ~284 KB; media/files 242 ms then ~85 ms (each PM2 copy caches separately). Admin UI in browser: templates list (109, Mapped column), template 45, translations page, full sidebar - no page errors.

### 2026-12-04 - Live WhatsApp OTP not arriving: admin MSG91 switch was off
- Jamal: client-portal mobile login with 9884699435 got no OTP. Server log: `[OTP] login code for website_client 49 -> +919884699435 ... (NOT SENT — disabled)`; no row in MSG91 WhatsApp logs. Cause: Admin -> MSG91 -> OTP Configuration "WhatsApp OTP Fallback (Optional)" (= the WhatsApp OTP on/off switch, field whatsapp_fallback) was OFF; SMS OTP was ON instead (MSG91 accepted it, but rms_login_otp has no DLT Template ID -> never reaches the phone). .env has no MSG91_* on/off, so the admin page decides.
- Fix by Jamal: WhatsApp OTP on, SMS OTP off, saved -> OTP received on WhatsApp. Note: settings cache is 60 s per PM2 copy (cluster -i 2), so a login right after a save can still see the old values on the other copy.
- The MSG91 131026 emails (08:41 / 11:12) were sends to a fake 9999999xxx9 number - not a config problem.
- OTP_ACCEPT_ANY: Jamal chose to KEEP it true for now and turn WhatsApp OTP OFF again (testing phase). Server .env confirmed OTP_ACCEPT_ANY=true, pm2 restarted (both copies online, backup ~/env.backup.before-otp-accept-any-true). Effect: mobile login + guest registration accept any 6 digits; website signup with a mobile fails (signup needs a delivered code). To restore real OTP: WhatsApp OTP on in admin + OTP_ACCEPT_ANY=false + pm2 restart.
- Small UI follow-ups (not done): rename "WhatsApp OTP Fallback (Optional)" to "WhatsApp OTP"; General tab Status hint "Saved only for now. Sending still uses the MSG91 keys in the server settings." is outdated.

### 2026-12-04 - Push templates tested on LIVE with Jamal's phone + app fixes (app NOT committed)
- App (Event_Invite_Mobile_App): `.env.prod` + app_config default API -> https://api.eventinvit.in/api/v1 (was the dead Render URL, so no phone had registered for push since 3 Nov). Push icon fixed: new white silhouette `drawable/ic_stat_notify` (all densities, from the logo), FCM meta-data default_notification_icon + default_notification_color (#D6246E, colors.xml notification_accent), local notifications use it + largeIcon = launcher logo. Verified on the Redmi: notification icon = drawable/ic_stat_notify, color 0xffd6246e. Release build installed via `flutter run --release --dart-define-from-file=.env.prod`.
- Tested on live as client #49 (9884699435, phone logged in): 23 PASS read from the phone's notification list (contact sales, date request email/call, booking confirmed, invoice, event created/published/cancelled, rsvp_received, guest_limit_reached, registration_pending, welcome_invitation (guest side), message templates (push campaign #7), invitation_delivery_report, all 9 storage/photos/videos alerts). Triggered through the API the app/portal uses - remote TAPS are blocked on the Xiaomi (needs Developer options > "USB debugging (Security settings)").
- Not connected (no code sends them): rsvp_confirmation, event_reminder, event_updated, event_cancelled (guest), contact_chat_reply (built-in bell only, no push), booking_cancelled. Needs admin: date_request_approved/rejected, booked_date_changed. Scheduled: event_approaching (5 Dec 09:00 for event #51), guest_added_digest + rsvp_daily_summary (4 Dec 20:00), others.
- Findings: booking date printed 2026-12-12; welcome time printed 10:00:00.
- PDF: Documents\Event_Invite_Notifications\Push_Templates_Test_Status_2026-12-04.pdf (scratchpad push_pdf.js + push_results.json). Screenshots Documents\EventInvite_Portal_Test\2026-12-04_push-templates.
- QA data on live (client #49): event #51 QA Push Test Event (12 Dec, booking #20, 4 QA guests + 49 joined as guest) kept for scheduled checks; #52 cancelled; #53 draft; gallery uploads deleted (81); EAR-2026-1016/1017 cancelled; contact-sales enquiry #2; plan back to Free; QA joiner accounts 9000077003/04.

### 2026-12-09 - Client portal Push Notifications live + tested on Jamal's phone (client 81d045e, no backend change)
- Push module client commits (c4277da + 2 earlier) had never been pushed -> pushed; live at client.eventinvit.in (event -> ADDITIONAL MENU -> Push Notifications -> Notifications / Audience).
- Sidebar fix 81d045e: label "Push Notifications" is a link to Notifications and keeps the child list open; only the chevron closes it (was: label toggled, so clicking to open closed it). Label one line (truncate + title) so the highlight fits when the browser zooms / text wraps.
- Live test as client #49 (mobile login, OTP_ACCEPT_ANY), event #51: Send Test -> "sent to your device" (1 device); Send Now -> All Guests -> "sent to 5 participants - push delivered to 1" (notifications #14-#16). Both seen in the Redmi's notification tray (Event Invite V2, app logo icon).
- Why nothing arrived at first: the phone had NO internet (Wi-Fi off, mobile data off; only VoLTE/IMS) -> GMS push "Not connected", app "[push] register failed: You're offline", events shown from offline cache. Turned Wi-Fi on (adb svc wifi enable) -> "[push] device registered" -> pushes delivered.
- Notes: Create form defaults to "Schedule for Later". {{guest_name}} is NOT filled in Push Notifications messages (merge fill f4c1792 covers the Messages module only; the push form offers no merge fields). Test scripts must send Origin https://client.eventinvit.in (the vercel.app origin is not in FRONTEND_URL -> CORS error answered as 500 "Internal server error").
- Release APK rebuilt + installed from Event_Invite_Mobile_App (clean tree, .env.prod -> api.eventinvit.in).

### 2026-12-09 (2) - Push variables filled per guest + minute scheduling + cross-account check (backend 9175464, client 4f27dab / 1da93d7 / 5e502c9, LIVE)
- Bug: "Hello {{guest_name}}" reached the phone as typed. Backend: clientEventNotification deliver() renders title + message per guest with clientMessage render() (push AND bell; identical texts share one send); Send Test fills the organizer's own name; render() knows {guest_name} (= full name); event + participant attrs carry the merge columns (also clientPushAudience). GET /client/events/:id/push-audiences also returns merge_fields (guest_name, first/last name, event name/date/time, venue, venue address, host, table number). Unknown {x} stays as typed (same rule as Messages).
- Portal Create Push Notification: "Insert variable" buttons under Message (insert at cursor); phone preview shows the example values. Schedule: time box to the minute (was 15-minute dropdown), default = now + 2 min (was a fixed 09:00, usually already past -> "That time has already passed").
- LIVE browser test as Jamal (#49), event #51, phone Redmi: Send Test "Hello Jamal, see you at QA Push Test Event." | Send Now #17 "Hi Jamal, ..." | Schedule #18 11:15 arrived 11:14:59 | Schedule #20 11:09 (new time box, default) arrived 11:09:02. All list rows Sent, 5 recipients / 1 delivered (only Jamal has the app).
- Cross-account (QA account #53): 16 calls on Jamal's event / notifications #17-#18 / audience #1 (list, send, test, view, edit, reschedule, cancel, retry, delete, audiences CRUD) all 404; B's browser on /event/51 shows nothing; B's test-devices = only B's (none); B Send Test -> 400 no device; B Send Now on own event #37 -> its 5 guests only, nothing on Jamal's phone.
- V2 repos now commit/push as jamal2426 (local git config + credential username, no account prompt).

### 2026-12-09 (3) - Push variables = real data only; Send Test to a guest with the app; honest preview (backend a1dcf31, client c4bf8bc / f12faf1, LIVE)
- Jamal: first/last name not wanted (a guest has only a full name), variables missing, and "my registered device" means nothing to a new organizer (the app is for guests). Push now has its OWN renderer + PUSH_FIELDS in clientEventNotification.service (Messages module untouched): guest_name, rsvp_status (Attending / Not Attending / Maybe / Awaiting Reply), event_name, hosts (host_one & host_two), event_date, event_time, end_date, end_time, venue_name, venue_address, city (venue_landmark), map_link, contact_number, organizer_name. Served via push-audiences merge_fields.
- Send Test: GET test-devices?event -> { devices (own app), guests (this event's guests who joined the app, is_me flagged) }; POST test {participant_id} -> only that guest's phones, filled with THAT guest's details; guest of another event -> 404. Portal dialog "Send the test to": guests (yours marked "(you)", default) + own app; nobody with the app -> clear steps (add yourself under Guests, install app, join by QR), button disabled.
- Preview uses the event's REAL values (guest/organizer keep the example) and warns "Hosts is not filled in for this event, so guests would see a blank there" - found on live: event #51 has no hosts, phone got "Hi Jamal (Awaiting Reply),  on 12 Dec 2026 10:00 AM at QA Hall."
- Live: test to "Jamal (you)" delivered; QA account (event #37, no app guests) sees the empty-state steps with Send Test disabled.

### 2026-12-09 (4) - Transactional templates: Push ticked = pushed, like Email (backend 9475aa5, LIVE)
- Jamal: every Message Template (admin Notification) with Push ticked must push on its scenario through the saved Firebase config, the same way Email is sent. The client-portal Push Notifications campaign is a separate thing, not part of this.
- Organizer templates: the 2026-12-04 "no push for organizer" block in sendAppChannels and triggerUsageAlert is removed -> push goes to the account's own app devices when ticked.
- Guest templates (were never sent except welcome_invitation): new notificationTrigger.sendGuestTemplate / notifyGuests (template by trigger_key + category, per-event off switch, per-guest {{guest_name}} / event / venue values, joined guests only, in_app + push as ticked). Hooks: rsvp_confirmation (guest answers yes/maybe), event_updated (date/time/venue changed on a live event), event_cancelled (status -> cancelled), contact_chat_reply (team reply; old bell only if no template), event_reminder (09:00 job, event tomorrow). Event delete sends nothing.
- Local (FCM stubbed): all 5 sent, variables filled. LIVE on Jamal's phone: browser Edit Event -> Venue "QA Hall Annex" -> "Important Update for QA Push Test Event" push + bell; app RSVP yes on #51 -> "RSVP Confirmed - QA Push Test Event ... Venue: QA Hall Annex" push.
- Event #51 now has venue "QA Hall Annex", address "12 Anna Salai, Chennai", city Chennai, map link (form needed them to save); Jamal's guest RSVP on #51 = yes.

### 2026-12-09 (5) - Invitation email, guest emails, flow test, 8 open issues (backend 6e52be4 .. b9daae7, client ef645f0 / 51ab82d / daa33db / 4a431b7, app a57dcae) - PAUSED, continue here
- Done + live: invitation "Send by Email" really sends (invitations@eventinvit.in, reply-to contact email, scheduled sends via deliverDue, delivery report); invited guest mobile can sign in and sees the event without QR (invitedGuestFor + joinInvitedEvents); guest templates send email when Email ticked (emailGuest, event_link = client.eventinvit.in/e/<qr_token>, date "15 Dec 2026", time "06:00 PM").
- Reports: docs/test-reports/End_to_End_Flow_Test_2026-12-09.pdf, Follow_up_Invitation_Email_and_Guest_Emails_2026-12-09.pdf, screenshots 2026-12-09_flow_test_screenshots/ (folders 1-7 + README). Generator scripts in scratchpad push/make_flow_pdf.py, make_followup_pdf.py (copy them out if the scratchpad is cleared).
- Jamal's 8 decisions on the open issues:
  1. Guest count per event - FIXED (clientGuest eventGuestUsage = event plan max_guests_per_event, Guest.count for that event; portal useGuestCapacity(eventId)). Live: event #54 shows 4/50.
  2. First QR scan "Something went wrong" - server/network timeout, not a mistake (resolve normally ~0.2 s). App message now "The connection is slow..." (a57dcae, needs next APK build).
  3. Wizard end "This booked date already has an event" - FIXED (event-limit-gate keeps the opening booking in a ref). Live verified: "Event Created" shown.
  4. "Event created" email text - TO DISCUSS LATER with Jamal.
  5. Guests tab Pending for Maybe - BY DESIGN (rule 2026-11-03: only Yes = Confirmed; Guest mockup). Only edit that section of the PDF.
  6. Maybe push wording - NO CHANGE.
  7. Preview countdown fixed "25 days" - FIXED in code (home-screen-preview countdownTo(eventAt), wizard passes start date/time). NOT yet seen live: preview is on the App Menus step (Review shows it only when a home template is picked). Script s34.js was opening event "Wizard Check Event" -> edit -> App Menus; stopped by Jamal.
  8. First join Confirm bounced - same timeout cause; error toast shows ~3 s; nothing else to fix.
- Done 22:15: #7 logic checked (11 Dec 18:00 at 22:03 -> 1 Days 19 Hrs 56 Mins); live screenshot NOT taken - the wizard App Menus step only opens on an unused booking and a client cannot cancel a booking, so no new booking was made. Also the step-1 home template picker preview now gets the date (client 541531d). Screenshots folder 8_open_issue_fixes (4/50 counter, Event Created) + README + zip rebuilt. Both PDFs regenerated with the 8 statuses (FIXED x3, NETWORK x2, LATER, BY DESIGN, NO CHANGE).
- Still next: re-check date/time/footer/"emailed" text fixes and the 4 untested guest templates; check 20:00 digests.
- Live test data to clean up (ask Jamal): booking #22 on 11 Dec 2026 + event "Wizard Check Event" (takes the calendar slot). Invitation was sent twice by mistake at 16:33/16:34 (told Jamal).

## 2026-12-10 — Event home themes (app)
- Theme picked per event by `home_screen_template_id` (app codes each theme; admin keeps id + name + image). Unknown/null id → theme 1.
- Theme 1 = classic layout (55b760f). Theme 2 = Royal Celebration (id 2): cream page, photo in gold arch (event cover, else bundled `assets/images/themes/royal_arch.jpg`, no people), maroon countdown, gold Explore cards (f5161c5, pushed).
- Test data on live (client 27, 7010051951 Ismail): events 56 Classic Theme Wedding (theme 1) + 57 Royal Theme Wedding (theme 2). Made via allocation requests #21/#22 (approved) + Free-plan bookings 23/24; Ismail joined both as guest. Dates moved to 2026-12-12 directly in DB (bookings 23/24 still say 12-10).
- Live APK: Documents\EventInvite_Mobile_Build\V2\20261210_Event_Invite_V2.apk (arm64, 51.4 MB, .env.prod).
- Redmi is signed in as Ismail (Email Test Guest signed out).
- Next: theme 3+ designs when Jamal sends them.

## 2026-12-11 — Home Screen Themes (admin + client portal + app), NOT committed
- Designs: Downloads\20261210_Wedding Organizer Mobile App UI (Super Admin Theme design + Organizer). Jamal: delete = our usual centre popup; Theme ID = THM-001 format; client portal keeps its current wizard steps (the mockup's step bar is a mockup mistake); skip "Theme Assignments" + "App Settings" side items; update the mobile app too.
- Backend: home_screen_templates + theme_code (unique, "THM-001"), is_default (one per category), show_to_organizer. Added on server START by src/database/ensureHomeThemes.js (awaited before listen; record migrations/sql/20261211-home-screen-themes.sql). Existing rows numbered THM-001.. in id order -> live id1 Classic = THM-001, id2 Royal = THM-002 (matches the app). Local applied (ids 4-8 -> THM-001..005).
  Service: Theme ID required + shape + unique (incl. deleted), locked after create; colours/style optional now; list + stats carry assigned_events / default count; PATCH /:id/default; GET /:id/events (derived status Active=live / Upcoming / Completed=past, organizer filter); delete refused while events use the theme (route check runs BEFORE approval). Client list = active + show_to_organizer. createEvent with no theme -> category default. Edit keeps the event's own theme even if since deactivated/hidden. Event detail returns home_theme_code.
- Admin: sidebar "Mobile App -> Home Screen Themes" (route unchanged /admin/home-screen-templates); list table/grid + 5 count cards + filters; Create/Edit (Theme ID, name, category, description, display order, status, default, show to organizer, screenshot PNG/JPG/WebP 5 MB); pages [id] View Details, /preview, /replace-screenshot, /set-default, /events, /status; Delete = DeleteDialog (new confirmDisabled prop, used when the theme is in use). Old home-screen-preview / extract-colors removed. Not built (no data): Event Type everywhere, Total Views / Downloads, Assigned Categories & Types table, Key Highlights.
- Client: Step 1 picker rewritten (search, sort, theme cards, Theme Preview popup, Selected Theme panel, status bar); a theme is required on step 1 when the category has any.
- App: theme picked by home_theme_code (THM-001 classic, THM-002 royal), was home_screen_template_id.
- Verified: backend service tests local (codes, dup/shape errors, set default, assigned events, delete block, event detail code); admin + client tsc clean; app analyze unchanged (47 old infos). NOT browser-tested (no admin login used). Home Screen Categories: Jamal 2026-12-11 — different purpose, do not touch; sidebar restored to its own "Template" group. Theme form has no Template Style — Jamal confirmed "keep it as mockup" (existing values kept in DB).

## 2026-12-12 — Home Screen Themes: Single Day / Multi Day (backend 67c4b14, admin cc5ec02, client 856e539) - DB CHANGE
- Jamal (client portal mockups "Home Screen Theme Type"): a theme is Single Day or Multi Day. Multi Day = a different home screen per event day; a multi-day event is at most 7 days, so the admin uploads Day 1..7 screenshots. Client portal: pick Single / Multi Screen, list shows only that type, card always shows the Day 1 image, preview shows only the event's own days (3-day event = Days 1-3). Day switcher: image 2's date dropdown + arrows (fits 7 days).
- Backend: home_screen_templates.screen_type ('single'|'multi', default single) + day_images JSON [{day,image_url,image_name,image_size}], added on server start by ensureHomeThemes.js (record sql/20261212-home-theme-screen-type.sql). Multi needs >= Day 1+2, days in order no gap, max 7; image_url = Day 1 (lists unchanged). Type locked while events use the theme. ?screen_type= list filter. themeFitError/assertThemeFits: multi theme needs event days >= 2 and day_images >= event days — checked on create (default theme skipped if it does not fit) and on update when the theme changes. Event detail adds home_screen_type.
- Admin: form Theme Type cards; Multi = Day Screenshots panel (big phone + Day 1-7 slots, add next day only, replace any, remove last only); list Theme Type column + filter; details Day Screenshots card; preview Day tabs; ⋮ Replace Screenshot -> Edit for multi.
- Client: picker = Home Screen Theme Type cards (Multi off for a one-day event, default Multi for multi-day), "N Themes Found", right panel phone preview with date dropdown "16/09/2026 (Day 1 of 3)" + arrows + dots; Multi theme with too few days shown but Select disabled ("Has designs for 3 days — your event has 8"). Wizard requires a theme only if one fits the event.
- Local browser test 18/18 (screenshots Documents\EventInvite_Portal_Test\2026-12-12_home-theme-multi-day_local, script scratchpad theme-multi-browser.cjs): local test data theme #10 THM-006 "QA Multi Day Royal" (3 days), event #67 (client 23) now uses it.
- (superseded by the part 2 entry below for the app)

## 2026-12-12 (part 2) — Default theme lock, day BACKGROUND images, Multi Day in the mobile app
- Jamal: the default theme must be impossible to delete or deactivate. Deactivate was already refused (assertDefaultStaysActive). Closed: delete of a default theme with no events (assertNotInUse refuses first) and unticking Default in the edit form (update refuses; admin tick locked with a note "use Set as Default on another theme"). Admin delete popup says "Cannot delete theme" with the button off.
- Jamal: Multi Day uploads are BACKGROUND IMAGES, not theme design previews. Admin wording: "Day Background Images" + hint "Upload plain background art only — not a full home screen design. The app draws the names, date and menu on top." Backend messages say background image too. Single Day still = preview screenshot.
- Event detail now also sends home_day_images [{day,date,image_url}] limited to the event's own days (attachHomeThemeCode).
- Mobile app (MultiDayHomePage): today's day background full screen, picked AUTOMATICALLY from the date (Day 1 before the event, last day after it, switches at midnight). Jamal: the guest cannot change the day — no dropdown, no arrows, no swipe, no day label. Over it: names + event menus (7 + More sheet).
- Verified on the Redmi (local API): event #67 moved to 11-13 Dec, today 12 Dec -> Day 2 background by itself; swipe/tap changes nothing; More sheet shows all 14 tiles. Screenshots Documents\EventInvite_Portal_Test\2026-12-12_multi-day-app_redmi, 2026-12-12_default-theme-guard_local, 2026-12-12_day-background-labels_local.
- Local test data: theme #10 THM-006 (test images have "Day N" text drawn in them — real art will not), default theme THM-005 (id 8), participant 655 (event 67, guest 9000000099, RSVP'd Attending).
- LIVE test (Jamal OK'd each step): created theme #7 THM-007 "Royal Multi Day" (Wedding, 3 plain background images on CloudFront) through admin.eventinvit.in in a browser. Found + fixed: the form suggested THM-006, which a DELETED live theme still holds (uniqueness is paranoid:false) -> new GET /home-screen-templates/next-code counts deleted themes; form uses it (backend 5c91141, admin 5ded466).
- LIVE event 56 "Classic Theme Wedding" (client 27 Ismail 7010051951) was 12 Dec / theme 1 -> now 13-15 Dec on THM-007. 12-15 Dec were full/disabled, so: date request EAR-2026-1023 (#23) by Ismail, approved by Super Admin (exception, 48 h). The update pushed "Important Update for Classic Theme Wedding" to the event's guests. Phone (live APK, Redmi, signed in as Ismail): event opens with the Day 1 rose background (event starts 13 Dec). Cannot go back to 12 Dec without another exception (12 Dec full).
- LIVE availability config #14 "December 16-31 Config" (all categories, daily_max 10, single + multi) so testing has open dates. Live had nothing configured after 15 Dec.
- Home list on the phone still showed event 56 as 12 Dec / Current after the change (joined-events list cached); the event page itself was fresh.

## 2026-12-12 (part 3) — Coded day designs, 7-day themes, day design pick, Theme wizard step - DB CHANGE
- Jamal: Multi Day designs are CODED in the app by Theme ID (like single-day themes); admin day images are only PREVIEWS ("Day Preview Images"). App 1a01fc1: THM-007 coded designs drawn after real Indian wedding cards (Mughal arch panel, jaali lattice, GreatVibes + Cormorant Garamond bundled).
- Jamal: every event runs 1-7 days; every Multi Day theme has ALL 7 day designs (admin form + backend assertComplete require Day 1-7); an event of N days picks WHICH N designs it uses (any order, no repeats).
- New column `events.home_day_order` JSON NULL (tool `apply-event-home-day-order.js`, applied LOCAL; initial_setup.sql + model updated). NULL = designs 1,2,3... `toDayOrder` validates (distinct, 1..7, length = event days); `resolveDayOrder` keeps it in step when the theme or dates change. `attachHomeThemeCode` now sends `home_day_images[]` = { day, design_day, date, image_url } per EVENT day.
- 7-day max: client event create/update (`assertEventLength`), client bookings (`clientBooking.service`), portal Check Availability (range capped, End Date max), portal wizard Date step.
- Client portal: Create Event steps = Category, Basic Details, Date & Time, **Theme** (new step 4), Venue, App Menus, Organizer, Review, Created. Step 1 is category only. Theme step lists the step-1 category's themes that fit the event's days; a Multi Day theme shows "Choose Your Day Designs" (per event day, the 7 designs as phones; picking one used elsewhere swaps). Review shows Theme + Day Designs. Edit Event -> Home Screen Theme uses the same picker.
- App: `HomeDayImage.designDay`; THM-007 Days 4-7 added (saffron marigold Haldi, plum toran Sangeet, teal crescent night, rose Reception).
- Local tests: service script (3-day theme refused, 7-day saved, [2,5,7] -> payload Day1->2, Day2->5, Day3->7; repeats / wrong length / >7 / 8-day event refused); browser: Edit Theme section on event 67, Create step 1 + step bar, Availability "up to 7 days", 9-day booking 400. Local test data: availability config #26 (13 Dec-31 Jan), booking #11 (client 23, 20-23 Dec), theme #10 now has 7 previews, event 67 order [2,5,7].
- PROD: the column is added on server start by `ensureHomeThemes` (awaited before listen), because the live DB has no public address and the AWS CLI session had expired. Live THM-007 has 3 previews: upload Days 4-7 so 4-7 day events can use it.
- LIVE (Jamal OK'd): pushed backend a899e59, admin ec59eca, client bbcd830, app 489fe7b. Column added by the server on start; live event 56 now returns home_day_images with design_day 1,2,3. THM-007 got Day 4-7 previews (renders of the coded designs) through admin.eventinvit.in -> 7 of 7 (screenshots Documents\EventInvite_Portal_Test\2026-12-12_thm007-days4-7_LIVE). New APK on the Redmi: event 56 opens on the emerald Day 1 design. Live THM-007 Days 1-3 previews are still the old plain background art (rose / blue / emerald), not the coded designs.
- LIVE (Jamal OK'd): THM-007 Day 1-3 previews replaced with the coded-design renders too (design1-3.png), so all 7 previews now match what the app draws. Portal picker redesigned to Jamal's mockup (day tabs + design card grid), client 89f211c.

## 2026-12-14 — Theme picker: day preview sync + mockup layout (client eda267a, LIVE)
- Bug (Jamal): on the Theme step, picking Day 3 / a design for it did not change the right-side phone preview — the Day tabs (DayDesignPicker) and the preview (ThemeDays) each kept their own day. Now one shared `eventDay` in HomeTemplatePicker: tab click or design pick moves the preview; preview dropdown / arrows / dots move the tabs. Theme Preview popup still browses all designs on its own.
- Layout to Jamal's "Home Screen Theme Type" mockup: theme list 2 columns (was up to 3); preview panel soft pink (bg-primary/5), bigger phone (280 px), date dropdown "13/12/2026 (Day 3 of 3)" INSIDE the phone at the top, arrows + dots inside at the bottom; theme name/code under the phone removed (mockup has none). Everything else unchanged.
- Verified: local browser on event #67 (Day 3 tab -> dropdown Day 3 of 3; Design 4 pick shows in preview; ← arrow -> Day 2 tab; no page errors). LIVE with QA account event #38 (single screen): 2-col list + new panel present; nothing saved. Multi-day controls not seen on live yet (needs a multi-day event on THM-007).
- Follow-up (client 5d18703, LIVE): "Choose Your Day Designs" made smaller to the mockup — all 7 designs in one row (grid-cols-4 / sm:grid-cols-7, 9:16 cards, smaller text).

## 2026-12-14 (part 2) — Wedding guest templates: invitation from template, event day reminder, RSVP Declined (backend fe6e43a, 40a3f88, LIVE)
- Jamal reviewed the Wedding guest/participant templates (PDFs in Documents\Event_Invite_Notifications: Participant_Email_Push_Status / _List / _Template_Test_Result 2026-12-14).
- #10 Wedding Invitation: the Invitations module email now comes from the template linked to `invitation_send` (clientInvitationSend.service `invitationTemplate` / `buildTemplateEmail`; organizer's message = {{personal_message}}; reply-to = event contact email, else template reply-to). Categories without a template keep the old email. Guests already in the app also get the in-app/push copy (`notifyGuests(..., skipEmail:true)`). Live: template #10 linked, Email+In-app+Push, sender invitations@eventinvit.in, footer "You are receiving this because you were invited to {{event_name}} on EventInvit." (no organizer name on event 56 broke the old footer).
- #11 Wedding Day Reminder: new trigger `event_day_reminder` (catalog B3), new 07:00 IST job `earlyMorning` in organizerNotificationScheduler -> live events starting today. Live #11 linked, In-app+Push (no Email). First run 15 Dec 07:00 — NOT verified yet.
- #4 RSVP Declined: guest answering "No" now gets `rsvp_declined` (guestRegistration.submitMyRsvp). Live #4 now In-app+Push (Push ticked 2026-12-14, Jamal OK).
- #1 OTP Alert (OTP goes via WhatsApp) and #12 Christian Wedding Church Service deleted on live (404).
- Catalog: invitation_send / invitation_scheduled / invitation_resend / rsvp_declined live:true. notificationCatalog.json is 1-space indent + CRLF — keep it.
- LIVE tests: #10 push on the Redmi + Gmail email (from invitations@, template text + note). #4 tested BY TAPPING the phone (V2 app -> Classic Theme Wedding -> Register Event -> Not Attending -> Submit): push "We'll Miss You at Classic Theme Wedding" + in-app (screenshot Documents\Event_Invite_Notifications\RSVP_Declined_push_phone_2026-12-14.png). The old V1 app on the same Redmi also receives every push (still registered) — not a V2 bug.
- Report: Documents\Event_Invite_Notifications\All_Template_Test_Results_2026-12-14.pdf — all guest template live results (6 PASS, 0 FAIL, #11 waiting, #3/#9 not tested, #1/#12 deleted), not-configured list with reasons, phone screenshots of the #4 tap test.
- Left: RSVP rule "before RSVP = Email, after RSVP = In-app" waits for Jamal's manager — patch saved at D:\Jamal\Eveninvit_2\backups\rsvp-rule-2026-12-14.patch, NOT applied. #11 check after 15 Dec 07:00.
- Live test data changed: Ismail's participants #610/#611 + guest #213 email = jamaludheen779+guesttest@gmail.com; event #57 cancelled; Ismail's RSVP on #56 reset twice for tests, then set back to Attending (yes / accepted, 1 guest) via the organizer guest edit — no guest message; #56 venue changed and restored; one test invitation sent on #56.

## 2026-12-14 (part 3) — Tap a notification -> open its page (backend fe137c2, 0f24cc6, app 88dd759, LIVE)
- Jamal: tapping a push (or the item in the app's Notification list) must open the page it is about, e.g. venue changed -> Event Info, agenda changed -> Agenda. Old rule "every tap opens the Notifications list" replaced.
- App: new `lib/core/services/notification_destination.dart` maps type -> page: event_updated -> /event/info, agenda_updated -> /event/agenda (?date= the changed day), rsvp_* -> /event/rsvp, invitation_* -> /event/invitation, contact_chat_* -> /event/contact, live_stream_* -> /event/live-streaming; welcome / reminders / cancelled / push campaigns -> event home; anything else (organizer notices, no event) -> Notifications list. Path `/event/<id>?then=<page>`: splash -> event home -> page, so Back lands on the event home. Push tap (notification_service `_routeFromData`) and list tap (notifications_screen) use the same map. Push tap marks the in-app copy read (`notification_id` in push data, `onOpened` in main.dart). EventAgendaScreen `initialDate`.
- Backend: new "Agenda Updated" notice (`clientAgenda.service` queueAgendaNotice): add / change (title, day, time, place) / duplicate / delete an item -> ONE notice per event 1 minute after the last change, naming the items, date as "14 Dec 2026, 07:00 PM". Catalog agenda_updated live:true, TEMPLATE_TRIGGER_KEYS.AGENDA_UPDATED. sendGuestTemplate takes `data` (extra push data + in-app meta) and sends notification_id.
- BUG FIXED: the app's list whitelist (clientNotification PARTICIPANT_TYPES) lacked rsvp_declined, invitation_send, event_day_reminder -> those in-app notices were stored but hidden in the app (earlier "#4 in-app PASS" was read from the full feed, not the app list). Added with agenda_updated.
- LIVE admin: template #112 "Agenda Updated" (all categories, trigger agenda_updated, In-app + Push).
- Tested on the Redmi (live APK, tapping): venue of #56 changed -> push -> tap -> Event Info with new venue, Back -> event home (PASS). Agenda item "Reception Dinner" (14 Dec 19:00, id 31) added on #56 -> push after 1 min -> tap -> Agenda (PASS); list item tap -> Agenda (PASS) but the red unread dot stayed -> fixed (list reloads right after marking read). Round 2 on the new APK (PASS): item moved to 19:30 -> push "Reception Dinner 14 Dec 2026, 07:30 PM" -> tap -> Agenda opened on 14 Dec; tapped push marked read on server + no dot in app list; list tap on "Important Update" -> Event Info, marked read. Not tap-tested: RSVP / invitation / chat / live-stream pushes (same map). Weak spot: the agenda notice waits 1 min in server memory — a restart (push to main) in that minute loses it.
- App repo: `dart format` also re-wrapped ~20 unrelated files (line wraps only) — left uncommitted, not part of this change.
- Live test data restored (Jamal OK): #56 venue back to "Grand Palace Hall", test agenda item 31 deleted (both sent one more guest push).
- LIVE template #112 text fixed (Jamal OK): the removed-item push read "Reception Dinner (removed) ." (empty {{agenda_time}} left a space before the full stop). Now: "Hi {{guest_name}},\n\nThe schedule of {{event_name}} has changed. Tap to see the full agenda.\n\n{{agenda_item}} {{agenda_time}}" — item on its own last line. Checked by filling the saved template with sample values (changed / removed / several), NOT by a real push.
- Report: Documents\Event_Invite_Notifications\Notification_Tap_Test_Results_2026-12-14.pdf — tap -> page map, 10 checks (10 PASS, 0 FAIL, 1 issue fixed during test), 5 types not tap-tested, known limits, 11 Redmi screenshots (rounds 1 + 2).

## 2026-12-14 (part 4) — Invitation: Choose Template layout + Share with Guests Send To / In App / multi channels (client d02bee3, 48e033d, bc12afb; backend 11bb55b, LIVE)
- **Choose Template (client d02bee3):** 4 templates per row, "How it works" side box removed, larger preview with 3 buttons: Customize | Send Invitation (goes to step 3, saves first if changed) | Preview (popup with the card).
- **Share with Guests — Send To dropdown** above the channels (Jamal): Guests (Not registered) = WhatsApp, Email; Participants (Registered) = Email, In App, WhatsApp; Both = Email, In App, WhatsApp. "Registered" = an active website_clients account whose mobile matches the guest's mobile (last 10 digits). The guest table has a Type column (Participant / Guest) and a counts badge.
- **In App channel (new):** a notification in the guest's EventInvit app (type `invitation_send`, title "You're invited — {event}") + a push to their phones; tap opens the event. Only registered guests; others are skipped. Scheduled In App sends go out with the email scheduler. `invitation_sends.channel` is varchar, so no DB change.
- **Channels are multi-select** (Jamal): tick 1–3 cards, one Send. Backend `POST /client/invitation-sends` takes `channels: [...]` (old `channel` still works), checks each against the Send To (Guests + In App = 400), makes one row per guest per channel under one batch, and returns `channels` + `by_channel` counts. A guest is skipped only if no ticked channel can reach them. Email Subject shows only when Email is ticked; Preview shows one box per channel; Sent screen lists every channel.
- **Send To ticks its guests** (Jamal, client bc12afb): picking Guests / Participants / Both switches the left side to By Individuals and ticks exactly those people. If nobody fits, a popup "There are no guests (not registered) / registered participants in your guest list for this event." with **Okay**, and Send To stays as it was.
- Tested: local browser (all rules, a 3-channel send: WhatsApp recorded x2, In App sent x1, Email failed only because local SES_ALLOWED_DOMAINS blocks eventinvit.in) + LIVE #56 as Ismail (multi-tick works, Guests + In App refused by the API, Guests -> "No guests" popup, Participants ticks 1). No invitation was sent on live. Local test guests/sends/notifications deleted.

## 2026-12-15 — Share with Guests: Send To on top, channels left / guests right, WhatsApp hidden, one editor per channel (backend af5b07b, client 0afdbe7, pushed)
- Jamal: Send To dropdown moved above both cards, starts EMPTY ("Choose who gets this invitation"); the two cards show only after a choice (a saved draft keeps its Send To). Channel + message card LEFT, Select Guests RIGHT (CSS order).
- WhatsApp hidden: client AUDIENCE_CHANNELS = guest [email], participant/both [email, in_app]. Backend still accepts whatsapp (old rows / API).
- Each ticked channel has its own editor in tabs: Email = subject + RichTextEditor (Quill, compact) with the built-in HTML view + Placeholders menu; In App = plain textarea (500 chars, no bold/italic, title shown "You're invited — {event}"). Shared PlaceholderMenu component. Preview shows the email as HTML, In App as text.
- Backend (clientInvitationSend.service): `messages: { email, in_app, whatsapp }` per channel (old `message` still fills missing ones); each row stores its own channel's message. Email may be HTML: isHtmlMessage -> renderInviteHtml (per-paragraph empty-placeholder drop, values escaped) -> sanitizeEmailHtml (allow-list rebuild: p/br/strong/em/u/s/ol/ul/li/a/span/blockquote/h1-3/div; href only http(s)/mailto/tel; styles only color/background-color/text-align/padding-left; ql-align/ql-indent -> inline styles; scripts/iframes/handlers dropped; bare URLs linked). Template path (invitation_send template) swaps the cleaned HTML in for {{personal_message}} via a marker. In App/WhatsApp HTML refused; text limit 1000 per channel, HTML 20000. Guest invite_message stamp = app text, else email as text.
- Quill writes spaces as &nbsp; (no line wrap in mail): cleaned on preview / send and on the server — NOT in onChange (that made Quill drop typed spaces).
- Tested local: browser 13/13 (screenshots Documents\EventInvite_Portal_Test\2026-12-15_invite-share-layout_local, script scratchpad share-test.cjs, POST intercepted — nothing sent); service: in_app HTML refused, empty email refused, email row stores HTML (SES local blocks sender as usual). Local test guests 118/119 + row deleted. tsc clean; eslint only the old Date.now purity error in submit.
- Choose Template: Preview | Send Invitation | Customize now sit on the SELECTED grid card (3 tiles, icon over text); right Selected Template panel has no buttons (Jamal). client 5b1dbde (reorder, superseded) + bf1b22b, pushed.
- Mockup for per-channel timing (When: Now/Schedule on each channel card + Delivery summary + Send & Schedule): https://claude.ai/artifact/HKaVNHSJHeM1NhV1oysTd1 — waiting for Jamal's OK to build.

## 2026-12-15 — Send Invitation redesign Part 1: 5-step one-channel wizard (mockup folder 20261215 "Send Invitation")
- Steps: 1 Select Channel (Email / WhatsApp "Coming soon" / In-App / Push) -> 2 Select Template -> 3 Customize (Message tab per channel + Card Design tab = old customize) -> 4 Select Guests (Send To dropdown on top filters the list; app channels = Participants only) -> 5 Review & Send (Send Immediately / Schedule date + time + time zone). Then Sent / Scheduled success screens; "Not Sent" + server reason when nobody was reached.
- Portal: invitation-flow/{select-channel, choose-template, compose-message, compose.ts, channel-preview, select-guests, review-send}; share-guests.tsx removed. Step in ?step, draft in sessionStorage invite-compose:<eventId>. Row menu: View / Edit / Change Group / Remove from List (deletes guest, DeletePopup).
- Backend: invitation_sends + payload JSON + template_code (ensureInvitationSendPayload on start). New channel `push` (FCM via pushSender; sound off -> Android silent_channel, iOS no sound; badge). In-App = notification only (title, short message, cover image, button, destination) — no phone push any more. Image 'card' = event.invitation_image (https only). Send result by_channel carries failure reasons.
- App: silent_channel in MainActivity; destination (event_details / invitation / rsvp / event_home) routes taps; rich in-app tile (cover, short message, button).
- Tested local browser: email 19/19 (scheduled 10:00 IST = 04:30Z), in_app delivered, push "Not Sent" with reason (no device token locally).
- Part 2 later: Invitation History page + email open/click tracking.
- Pushed: backend e2b1866, client 6d044f1, app 94bd8cb. New release APK (--dart-define-from-file=.env.prod) on the Redmi (signed in as Ismail).
- LIVE test (client.eventinvit.in/event/56 as Ismail, one guest = Ismail): In-App -> sent 1, NO tray notification, app list shows rich tile (title "LIVE In-App test for Ismail", short message, CloudFront card cover, "View Invitation" button) -> tap opens View Invitation. Push (sound) -> tray on high_importance_channel with card thumbnail -> tap opens Event Info. Push (Send Sound off) -> V2 app on silent_channel. Old V1 app on the same Redmi still gets every push (known). Screenshots Documents\EventInvite_Portal_Test\2026-12-15_send-invitation_live.

## 2026-12-15 — Send Invitation Part 2: Invitation History (design 00) + open/click tracking
- Jamal: Campaign Name field on Review (pre-filled "Email Invitation – 15 Dec 2026"); row menu View Details / Resend / Edit & Send Again / Export / Delete (no Metrics, no Duplicate); Opened/Clicked per channel; one "Invitation" menu item, landing = History.
- Backend: invitation_sends + campaign_name + clicked_at (ensureInvitationSendPayload). Campaign = batch_key + channel ("<batch>.<channel>"). GET /client/invitation-sends/campaigns (cards, tabs, filters channel/status/template/range/search, paging), GET/DELETE /campaigns/:key, POST /campaigns/:key/resend (guests not opened yet, in place). Per-guest resend now re-delivers the SAME row (no new batch). list ?campaign=&opened=yes|no&all=1.
- Tracking (invitationTracking.service, token = id + HMAC of ACCESS_TOKEN_SECRET): email = 1x1 gif /public/invite-track/o/<t>.gif + every http(s) link via /public/invite-track/c/<t>?u=&s= (signed, no open redirect); In App = notification markRead (meta.track) opened, button -> POST /public/invite-track click; Push = data.track, tap -> click (= opened). RSVP = recipient answered after the send (guests.rsvp_responded_at or event_participants).
- Portal: invitation-history.tsx (5 cards, tabs, filters, table, View Details slide-in with per-guest Resend/Remove, CSV export, resend confirm, DeletePopup); track-responses.tsx removed; no step = History; Edit & Send Again = composeFromCampaign -> step 3.
- App: AppNotification.track; button tap + push tap report to /public/invite-track.
- Local tests: API 27/27, browser 26/26 (screenshots Documents\EventInvite_Portal_Test\2026-12-15_invitation-history_local), wizard regression PASS.
- Pushed: backend 80bab3a, client 8dbfcf0, app c9f2d9d; new APK on the Redmi (Ismail).
- LIVE test (event 56, Ismail only): History lists the 8 older sends with auto names. Sent "LIVE History email / in_app / push / push tap" -> all delivered. Phone: In-App "View Invitation" tap -> Opened 1 Clicked 1; push tap -> Event Info + Opened 1 Clicked 1. Browser: search, menu, View Details (opened/clicked times), Export CSV all PASS. Email open/click not checked (needs the guest's Gmail opened). Screenshots Documents\EventInvite_Portal_Test\2026-12-15_invitation-history_live.
- Open question for Jamal: an EMAIL send still also fires the admin "invitation_send" template's In-App + Push to guests who joined in the app (deliverEmails, since 2026-12-14) — seen on the Redmi as "Wedding Invitation — Classic Theme Wedding". Keep or stop now that channels are separate?

## 2026-12-15 — Google sign-in: mobile step mandatory + portal redirect; password for Google accounts
- Test assets for Jamal's full manual run: APK in Documents\EventInvite_Mobile_Build\V2\20261215_Event_Invite_V2.apk (moved 2026-12-16 from a wrong EventInvite_Release_APK folder); Downloads\EventInvite_Test_Assets (2 weddings: single-day Arjun & Meera, 3-day Rahul & Ananya; Pexels photos/videos, public-domain music, PDFs, guest CSVs, content txt files).
- Public site: after Google sign-in the "Verify your mobile number" popup has NO Skip (Jamal: mandatory; asked again next Google sign-in while mobile is empty) and Verify now goes to the portal (it only toasted before).
- Jamal kept OTP_ACCEPT_ANY=true on live for now (mobile login + Google phone step accept any 6 digits, no code delivered). Turn off before real customers.
- Google account (no password), the big-app pattern (Notion / Spotify): email login says "This account was created with Google. Use Login with Google, or set a password with Forgot password." (unknown email still generic). Forgot password works and is worded "Set your password" (mode 'set'; new trigger password_set_code, template copied from password_reset_code by seeders/password-set-template.seeder.js, run --prod --apply on live). Portal Settings -> Security: "Set Password" card (code to the account email + password; POST /client/me/password/set-code, /me/password/set), then it becomes Change Password.
- Local test 13/13 + mobile step 4/4 (screenshots Documents\EventInvite_Portal_Test\2026-12-15_google-password_local, _mobile-step_local).
- Fix (Jamal's screenshot, signup Google popup "Duplicate entry"): the Google phone step checked only live accounts, so a number still held by a DELETED account hit uniq_website_client_mobile. It now uses websiteClient.assertMobileFree (same as signup: frees deleted holders, "An account with this mobile number already exists." for live ones), on send and again on verify. Local test 3/3.

## 2026-12-16 — Dashboard booked-date cards (client 0777634, pushed) + Subscription = per-event plans, no account plan + Free plan reset (pushed)
- Dashboard (Jamal): ONE big "Event Date Allotted" card in every state (the small Pending Setup box is gone). Several booked dates = radio cards inside it (date / type / plan / slot status); the selected one drives the card's icon, headline, text, buttons AND the top banner. Setup started and left (wizard progress in localStorage) = "Setup In Progress · Step N of 7" chip, headline "Event Setup Incomplete — Continue Your Event", banner "Event setup in progress — continue where you left off". Local browser tests: clients 98 (draft event + 2 dates) and 99 (no events), screenshots Documents\EventInvite_Portal_Test\2026-12-16_dashboard-*_local. Progress is still browser-only (another device shows Create Event Now).
- Subscription (Jamal: new client saw the old account Free plan; chose "stop assigning it", layout left to me):
  - Backend: signup + Google signup store subscription_plan_id NULL (was the free plan). New GET /client/billing/event-plans (clientBooking.eventPlans): summary + one row per booking (reserved / event / removed) + older events without a booking, with each plan's price, limits, features.
  - "Is a client" no longer needs an account plan: app organizer login also accepts a booking; eventOrganizerAccess lets POST /events with booking_id and /event-options?booking_id through.
  - Menus now come from the EVENT's own plan (clientPortal.eventGrantedMenuIds; older events without a plan fall back to the owner's account plan): event detail, events list menu_slugs, quick actions (own = account plan + own events' plans; organised = per event), QR join RSVP check. Was the owner's account plan for all events (a Basic event under a Free account got Free menus).
  - Limits: guestFields.planLimitFor tries the event plan FIRST; waitlist mail + contact person's Home plan use the event plan when the owner has none. event-options without a booking: "Book your event date first — you choose the plan for each event when you book its date."
  - Portal: Billing page = "Subscription", first tab "Event Plans" (4 tiles, table: event, date, plan, amount, payment, status incl. Setup In Progress, View Plan popup with limits + features, Create Event / Continue Setup, Open Event; empty state -> Check Event Availability). Old account Overview, cancel / resume dialog removed. Profile / Settings / Billing Summary boxes say "Plans: Per event" + View Event Plans; Settings "Next Billing Date" removed; breadcrumb "Subscription".
  - Local test (fresh signup client 176, mobile 9000003397): account plan NULL, Subscription empty state, Profile "Per event", book Free -> wizard options from the booking plan (19 menus), event #124 created with plan 8, event detail 10 menus, list 10 slugs, quick actions filled, app organizer login 200, Event Plans row + popup + History summary; client 23 (has account plan) unchanged (menus 16-17 per event, 16 plan rows). Screenshots Documents\EventInvite_Portal_Test\2026-12-16_subscription-per-event_local.
  - Existing clients on the account Free plan are RESET (Jamal): src/database/ensurePerEventPlans.js runs once on server start (marker data_migrations '20261216-reset-free-account-plans'): their events without a plan get the owner's plan, active/trialing Free subscriptions -> cancelled (+ client_subscription_events row, actor system), website_clients.subscription_plan_id -> NULL. Paid account plans untouched. Local: clients 98 + 146 reset, sub 55 cancelled, event 123 -> plan 8; second start = no-op.
  - Storage with no account plan = the EVENT's plan, counted for that event only (clientGallery.storageFor, used by gallery upload/usage + wish upload); account plan still = whole account. Local: event 123 / 124 usage limit 15 MB, menus 10.
  - Upgrade / Change Plan pages still exist by URL (account-level) but nothing links to them now.
- Local test data added: clients 98 (bookings 12-14, draft event 123), 99 (bookings 15-16), 176 (booking 17, event 124).
- Fix (Jamal's live screenshot): Event Plans row with setup in progress had "Step N of 7 · Start Over" under Continue Setup, so its buttons sat higher. BookingCreateButton `inline` = Continue Setup + outline Start Over on one line (step stays in Status). Client 68d0d75, pushed; screenshots Documents\EventInvite_Portal_Test\2026-12-16_event-plans-align_local.
- Fix (Jamal: dashboard card not like the mockup): card/Next Steps 1.65:1, heading 22px, text 14px, bigger illustration, facts box with dividers, both buttons 240px wide and level (Start Over moved to its own centred line "Want to begin again? Start Over" under them), Next Steps title 19px / steps 15.5px / 36px circles. Same sizes on the zero state. Screenshots Documents\EventInvite_Portal_Test\2026-12-16_dashboard-mockup-size_local. Local test client 176 got booking 20 Jan 2027.

## 2026-12-16 (later) — Guest email now mandatory; review/QR/pending fixes
- Guest EMAIL is MANDATORY (Jamal: with WhatsApp sending off, email is how a guest is invited before the event; the forms said "Email (Optional)" and my tests only checked the forms saved — never whether every guest could actually be invited). Backend: guestFields.normalisePerson `emailRequired` (guests only; participants and QR-join auto-guests unchanged) -> "Please enter the email address." on create, and on update when email is sent blank; import needs an Email column + every row an email ("Email is required."); sample CSV / export header "Email*", sample row 2 has an email. Portal: Add Guest sheet, Add/Edit Guest page form, guest-fields draft = Email required (red star, field turns red); Import page lists Email* as required. Existing guests without email stay; editing one now asks for it. Tests: API 7/7, browser sheet 4/4 + page form 2/2 (screenshots Documents\EventInvite_Portal_Test\2026-12-16_guest-email-required_local).
- Note: /dashboard/guests (old account-wide guest book, not in the sidebar) says "Guests is not included in your plan" for clients with no account plan (per-event plans) — reachable only by URL; guests are managed per event.
- Also today (client): Create Event review = theme / event photo / organizer photo inside their cards, separate Images card removed; Event Info header = Event QR tile (112px, tap = large + Download); My Events Pending Setup + Event Plans show the event name typed so far; step labels fixed to 8 steps (Theme was missing: "Step 4 of 7 – Venue" was really Theme). App f9a56b5: View Invitation fits one screen (not on a device / APK yet).
- LIVE BUG FIX (Jamal, event 59 Send Invitation → Next: "Book your event date first"): editing an existing event (PUT /client/events/:id — card save, Edit Event, app edit) validated against the ACCOUNT plan; the morning's Free-plan reset left reset clients with none, so every edit failed. normalise() now gets eventId → getEventOptions uses the event's own plan. Reproduced locally (client 98 event 123: 400 before, 200 after; client 23 still 200). My per-event pass changed menus/limits/create but missed the update path.
- Invitations (Jamal, live): scheduled email was not sent -> eventNotificationScheduler runs sendDue and deliverDue in separate try/catch (backend e8ac61d). Invitation History preview showed the old photo -> custom templates use the event photo (client ef3466d).
- Invitation email had no actual invitation (Jamal received template text only). An admin "Invitation sent" template with email replaced the whole email, and the built-in email skipped a relative /uploads card link. Now every invitation email has the card picture on top (absolute link, clickable), the composed message when the template has no {{personal_message}}, and an Open your invitation button (backend cac8d5e, pushed). Checked by rendering both versions locally; no test email sent. The card only appears if the event's invitation_image was saved (Customize -> Next).
- Guest login "Duplicate entry" (Jamal, live, guest 9884699430): first login creates the guest's account, but a DELETED account still held the number, so the create hit uniq_website_client_mobile. clientOrNull now calls assertMobileFree first (frees numbers held only by deleted accounts, as signup does). Reproduced locally (Duplicate entry before, login 200 after), test rows removed.
- Admin Clients listed a guest (Jamal1, 9578580439, "Cannot sign in - set a password"): a guest's first app login creates a website_clients row (no password). websiteClient.getAll now hides accounts with source website + no password + no events + no bookings, so Clients = organizers only. Local check: 21 rows -> 14 shown; the 7 hidden are all guest logins.
- Create Event (portal): Theme moved to step 2, right after Category (Category, Theme, Basic Details, Date & Time, Venue, App Menus, Organizer, Review). Safe because create always starts from a booked date, so its days are known. Step subtitles were missing Theme (every later step showed the previous subtitle) - fixed. booking-progress labels follow. Client pushed.
- Free plan once per client: clientBooking.freePlanUsed = any free booking not cancelled. GET /client/billing/plans leaves Free out + free_plan_used; POST /client/bookings with Free refused "You have already used the Free plan...". Booking screen text changes when used. Old free bookings stay. Local: client 8 first Free 200, then Free hidden + second refused; client 176/98 Free hidden. Screenshots Documents\EventInvite_Portal_Test\2026-12-16_theme-step2-free-once_local.

## 2026-12-16 (evening) — LIVE full run: two real weddings from the portal, checked in the app (findings only, nothing fixed)
- Client jamaludheen996 (client 83). Live plan "QA Test Plan" (id 14, copy of Premium, all 24 menus, Rs 1, visible) booked twice (bookings 30, 31; UPI, no real charge). Event 60 Arjun & Meera (20 Dec 2026, Royal theme) and event 61 Rahul & Ananya (25-27 Dec, Royal Multi Day [1,4,7]); every menu filled from Downloads\EventInvite_Test_Assets. Invitation emailed to Jamal Guest (jamaludheen779) only.
- App on the Redmi (live build 2026-12-15): Jamal Guest (9000077901) login + RSVP both; Ra Jamal (9000024261, ra.jamal2426) joined both by Upload QR from Gallery. Screenshots Documents\EventInvite_Portal_Test\2026-12-16_live-full-run (app\ subfolder).
- Correct in the app: theme/home, invitation card, agenda (8 / 14 items, 3 days), family, RSVP, media folders + video, contact person, wishes, live streams, social links, participants, QR join, guest list updated.
- Findings for Jamal (not fixed): Near By guest screen only uses Google search (503, no key) and ignores the hand-added places; Downloads and Chat screens are still sample data; Venue -> Directions map hard-coded to Mumbai with fake time/distance; Album (12 slides + music) not shown anywhere in the app; server video cap 5 MB vs portal 50/25 MB; second QR join does not prefill gender/email and lets Gender (required) stay empty -> event 61 guest has no email; QR-joined guests saved as source "manual"; wishes from the portal show as the Contact Person name; Contact Person overwrites "Hosted By"; Send To ticks all guests by default; multi-day home + invitation card show only the first date; welcome screen has no Event Organizer option in this build.

## 2026-12-16 (night) — Fixing the live-run findings (STOPPED by Jamal mid-way; nothing committed, nothing on a device yet)
- Jamal's calls on the findings: fix 1,2,4,5,6,7,8,10,11,12,15,17; 9 = check portal participant/guest settings; 13 = check video uploader; 14 = explain; 18 = add emails to the asset CSVs, then import guests.
- DONE in code (app, uncommitted, flutter analyze clean on the touched files):
  - 1 Near By: the app reads the organizer's places (GET /client/events/:id/nearby-places, show_in_app only, new cache key nearby_places_v2_) instead of the Google search (503 with no key). More category icons.
  - 2 Downloads: the sample screen is replaced by the real list (new download_repository.dart): All/Photos/Videos/Docs tabs, search, size/category/expiry, a lock when only RSVP'd guests may download, tap = hit + open.
  - 4 Albums: new gallery_album_repository.dart + album_player_screen.dart. An "Albums" shelf on the Media screen; the player shows the intro, the slides with crossfade, music (video_player, no new plugin), pause/mute, Play Again.
  - 5 Venue -> Directions: the Mumbai map and fake time/steps are gone. Map on the event's pin, real distance from the phone (geolocator), travel modes open Google Maps directions, Call, landmark. Share Venue uses the event's link/pin too.
- PARTLY DONE (backend, uncommitted, loads OK; not tested yet):
  - 7 QR source: guests.source enum gets 'qr' (initial_setup.sql, Guest model, new src/database/ensureGuestQrSource.js run on start from server.js). QR joins save source 'qr' (ensureEventGuest takes source).
  - 6 QR join: join() now copies the form's email (only if no other account of the vendor has it) and gender onto the guest's account. The account update can't fail the join.
- LEFT for next time:
  - 6 app: registration_screen prefill gender/email from the account; make Gender required.
  - 7 portal: add 'qr' to the guest source types/labels ("QR Scan").
  - 8 show the event name/date on the registration form. 9 check settings. 10 wish author name. 11 multi-day date range on home + card. 12 Event Organizer option on welcome. 13 video limit 5 MB server vs 50/25 MB portal. 14 explain. 15 Send To not all ticked. 17 tagline/description as typed. 18 CSV emails + import.
  - Release APK build was stopped before it finished. Rebuild (.env.prod), install on the Redmi, check 1/2/4/5 on events 60 + 61, copy to Documents\EventInvite_Mobile_Build\V2.
  - Test the backend change locally (restart the local backend), then commit/push only when Jamal says.

## 2026-12-17 — Live-run findings, round 2 (nothing committed, nothing on a device yet)
- Jamal's answers: 6 gender optional (portal Add Guest has no gender; a QR joiner is a GUEST, also listed as participant); 8 = the app's QR "Join Event" form; 9 check by login; 10/17 fix; 11 explain; 12 later (separate organizer app); 13 backend limit "based on config"; 15 explain; 18 test.
- 6 app: registration_screen Gender label no star (optional); gender prefilled from the account (with email/name) when already signed in. Backend join write-back of email/gender (yesterday) has the (vendor_id,email) guard.
- 8 app: "You are joining" card at the top of the Join Event form: hosts/event name, date range, venue. InviteEvent gets endDate (end_date already sent). New core/utils/date_range.dart eventDateRange() ("25 – 27 Dec 2026"), reusable for 11. flutter analyze clean.
- 10 backend clientWish.service organizerName: hosts ("Arjun & Meera") else the account name — NOT events.organizer (that is the Contact Person). Old wishes keep their stored name.
- 17 portal event-detail.tsx Row: removed `capitalize` (tagline/description/venue as typed). All Row values are user text or dates.
- 9 live (client 83): events 60 + 61 Participant Settings have Mobile OFF + Email OFF -> "No contact details" is the setting, not a bug. Nothing changed.
- 18: CSVs in Downloads\EventInvite_Test_Assets\13_Guests now have Email* (jamaludheen779+name###@gmail.com); errors CSV adds no-email + bad-email rows. Originals backed up in the 149646504958 scratchpad csv_backup. Live preview: files 1/2 all "Already in your guest list" (imported yesterday), errors file = 1 valid + first name / mobile / email required / email not valid + duplicate. Not committed (would only add "Test Good Row"). Event 60: 24 guests all with email; 61: 32, only Ra Jamal (QR, before fix) without.
- 13 waiting on Jamal: which size. Server: gallery video 5 MB (portal media reads it from the API, so they match), wish upload max(5,5)=5 MB but the portal wish forms say/check 25 MB.
- Still left: 11, 15 (after Jamal's answer), 13, 7 portal "QR Scan" label, APK rebuild + Redmi check, local backend test, commit/push when Jamal says.
- (later, same day) Jamal: 11 fix, 13 = max 25 MB, 15 change it. All done in code, nothing committed:
  - 11 app: event_repository _formatDate(start, end) -> multi-day "25 – 27 Dec 2026" (dateLabel + list cards; single day unchanged "20 Dec 2026, Sunday"). Multi Day home page keeps its per-day line. Portal: invitation-card.tsx dateLine() "25–27 · DEC · 2026" (endDate added to InvitationData; invitation-flow shared.tsx, invitation-download, wizard preview pass it). Event 61's SAVED invitation picture only updates after Customize -> Next again.
  - 15 portal select-guests.tsx: choosing Send To ticks nobody (Next stays disabled until a guest is ticked; select-all box still there).
  - 13 backend clientGallery MAX_VIDEO_BYTES = VIDEO_MAX_MB env (default 25) -> Media + Wed Wishes (wish MAX_UPLOAD_BYTES follows). App wish form + gallery fallback 25 MB. Portal media reads the API; wish forms already 25. ⚠ Check Nginx client_max_body_size on EC2 allows 25 MB after deploy (a 16 MB upload reached Node yesterday, so it is >= 16).
  - tsc clean (portal), flutter analyze: no issues in touched files.
- (later) Menu screenshot set for Jamal: Downloads\EventInvite_Menu_Screens\00_Event_Info..18_Messages, event 60. portal_*.png = live portal pages (+settings pages), app_*.png = Redmi. New APK built today (uncommitted app code, .env.prod) -> Documents\EventInvite_Mobile_Build\V2\20261217_Event_Invite_V2.apk, installed on the Redmi, all app shots retaken with it. Ra Jamal RSVP'd Attending on event 60 (live) to get past the RSVP screen; event 61 RSVP left unanswered.
  - Checked on the new build: Near By real categories + places (Hotel -> Hotel Ambica Empire 3.9 km), Downloads 4 real files, Media Albums shelf + player (slides + music), Directions real venue, event 61 shows "25 – 27 Dec 2026".
  - Still wrong in the app: Share It tile does nothing for a guest; Chat = sample chats; Wed Wishes still show "Karthik Iyer" (backend fix not deployed; old wishes keep it anyway). Guests / Messages have no guest tile (portal only).
- (later) Wed Wishes fix pushed alone: backend 7054478 (deploy success). Other backend changes (QR source, join email/gender, 25 MB video) still uncommitted. Event 60's two old organizer wishes still say Karthik Iyer (stored name).
- (later) App: Chat tile (/event/chat) -> EventContactChatRoute = the participant's chat with the contact person (ViewChatScreen.participant), Jamal: guest chats with the contact person only; old sample chat module moved to /event/chat/list for the future organizer app. APK rebuilt + installed (same 20261217 file), checked on the Redmi: Chat tile opens Karthik Iyer's chat. App still uncommitted.
- (later) Committed, NOT pushed: backend 4dae4f6 (QR source, join email/gender, 25 MB video), portal b949b88 (as-typed text, multi-day card, Send To none ticked), app 96fa079 (all app fixes + Chat tile). Latest APK on the Redmi.
- Review of the new build (event 60, Ra Jamal) - open issues: Agenda shows an empty location pin on every session and not the session description; Share It tile does nothing; Participants: Jamal Guest "No contact details" while Ra Jamal shows relationship (text when contact fields are off); Wed Wishes: 2 old organizer wishes "Karthik Iyer", video wish missing (refused at 5 MB yesterday); Media: the 16 MB video missing (same reason) - re-upload after the 25 MB push; Live Streaming: both streams show the same thumbnail (check portal data); Downloads: all 4 files share one description (test data, not a bug).
- (later) Jamal's answers: 1 fix, 2 Share It = organizer feature (leave), 3 fix, 4 delete old wishes + post new, 5/6 check.
  - App c(see git log): Agenda shows session description, pin only with a location; Participants subtitle empty (no "No contact details") when nothing to show. APK rebuilt + installed, screenshots replaced (04_Agenda, 06_Participants, 10_Wed_Wishes).
  - Live: deleted organizer wishes 63/64, posted 67 (text) + 68 (image) -> show "Arjun & Meera". Video wish refused "larger than 5MB": 25 MB is in 4dae4f6, NOT pushed. Same reason for the missing 16 MB Media video (5).
  - 6: both live streams share one thumbnail + link = my test script (one asset), not a bug.
  - QR flow per Jamal: invited guest -> scans invitation QR -> registers as participant (linked to their guest row by mobile) -> RSVP. Direct join (random/leaked QR) -> participant ONLY, not a guest. CONFLICT: since 2026-11-03 (ensureEventGuest) every QR joiner is also created as a guest (Max Guests applies, join refused when full). Asked Jamal to confirm the change.

### 2026-12-17 — QR join = participant only (Jamal's flow)
- Invited guest (added by client, invited by email/WhatsApp) scans → registers → linked to their guest row by mobile (status Confirmed/Declined).
- Direct joiner (random/leaked QR, event day) → PARTICIPANT ONLY: no guest row, not in Guests list, Max Guests does not apply, no guest-limit waitlist. Participant limit still applies.
- Replaces the 2026-11-03 "every joiner is also a guest" rule (guestRegistration.service.js join()).
- Local test event 87: direct → guest_id null, 0 guests added; invited → linked to guest 139. Test rows removed.

## 2026-12-17 (later) — Create Event: category as pill tabs; Baby Shower + Housewarming on live
- Portal event-wizard.tsx step 1: category picture cards -> one pill tab bar (Jamal's "Individual | Team and Enterprise" screenshot), icon + name, selected tab white with shadow, the category's description under it. A plan with only one category picks it for the client (not on Edit). New icons/blurbs for baby/shower and house/home. tsc clean. Portal 006d8b8, pushed (only event-wizard.tsx; another agent's untracked resume-setup.cjs left alone).
- Live had only Wedding (id 2). Created via admin API: Baby Shower (id 21, sort 2, mdi:baby-carriage) and Housewarming (id 22, sort 3, mdi:home-heart). Local already had them (13, 14).
- Jamal's call: SEPARATE plans per category. All live plans (Free, Basic, Standard, Premium, QA Test Plan) stay Wedding-only, so the new tabs show only once Jamal creates Baby Shower / Housewarming plans in the admin. They also have no home themes or invitation templates yet on live.
- Local browser test: booking 16 (plan 8 = all) 18 tabs, Baby Shower / Housewarming click selects; booking 15 temporarily on plan 3 (Wedding only) -> one tab, auto-selected; restored to plan 8. No page errors / 5xx. Screenshots Documents\EventInvite_Portal_Test\2026-12-17_category-tabs_local.
- (later) Jamal: "create like live plans". On LIVE via admin API (Duplicate + rename, menus copied): Baby Shower Free/Basic/Standard/Premium = plans 15-18 (BABYSHOWER-*, category 21, sort 10-13) and Housewarming Free/Basic/Standard/Premium = 19-22 (HOUSEWARMING-*, category 22, sort 20-23). Price, cycle, type, limits, storage, menus, visibility checked equal to Wedding Free 12 / Basic 9 / Standard 10 / Premium 11. Wedding plans not touched (still named just Free/Basic/Standard/Premium).
- Open: No home themes / invitation templates for the new categories yet. Free-once rule counts any Free booking, so a client who used Wedding Free can't take Baby Shower Free.
- (later) Select Plan category tabs (Jamal): GET /client/billing/plans now includes each plan's category {id,name,sort_order}. Book Event -> Select Plan shows "Event Category" pill tabs (category sort order, first selected) when plans span 2+ categories; a plan with NO category (live: "guest plan" 13) shows under every tab. Local: service returns categories; browser test with the plans response shaped like live (Wedding / Baby Shower / Housewarming + one all-category plan) filters correctly, no page errors. Screenshots Documents\EventInvite_Portal_Test\2026-12-17_select-plan-tabs_local. Local backend on 5001 not restarted (not started by me).

### 2026-12-17 — Private event join flow (Jamal)
- Private event: only the client's guest list can join by QR (also the host, and anyone already a participant). Others, after mobile OTP, see "This is a private event" -> Request to join / Leave.
- Request form = portal Add Guest fields (Full Name, verified Mobile, Email) + "Why would you like to attend?". Saved in new table event_join_requests (status pending). Re-scan shows "Your request is pending". No guest is created.
- Approve/decline + any portal list of requests WAIT for the organizer app (Jamal: nothing until then).
- Backend: guestRegistration.join() refuses (403) a non-guest on a private event; POST /client/events/join/access and /join/request; resolve returns is_private. Table via ensureEventJoinRequests.js on start + initial_setup.sql + model.
- Portal: Event Status "Private" enabled in the wizard (was "Coming soon").
- App: /private-event route (session-tolerant), PrivateEventScreen + JoinRequestScreen; check runs after Verify (registration) and on scan when signed in.
- Tested on the Redmi against the LOCAL backend (event 87 made private): stranger -> private screen -> request saved -> rescan shows pending; invited guest -> normal form -> joined. Local test data removed.
- LIVE test 2026-12-17 (event 61 set Private): Ra Jamal (guest) passes; stranger 9000099601 -> private screen -> request sent -> rescan "pending"; stranger not added to guests/participants. Event 61 set back to Public after. App pushed (c0f7de1).
- TODO later (needs DB access, AWS login expired): delete live test data on mysql server:
  DELETE FROM event_join_requests WHERE requester_client_id IN (SELECT id FROM website_clients WHERE mobile='9000099601');
  DELETE FROM website_clients WHERE mobile='9000099601';

- 2026-12-17 LIVE plans: one Free plan for all categories. Plan 12 "Free" set to All Categories (limits/menus unchanged); Baby Shower Free (15) and Housewarming Free (19) soft-deleted (reason "Replaced by another plan"). Free stays once per account (freePlanUsed). No code change. Plan 13 "guest plan" (Rs 0) also soft-deleted -> Free (12) is the only Rs 0 plan.
- 2026-12-17 SKILLS ADDED (not run yet — Jamal: "later we run"): d:\Jamal\Eveninvit_2\.claude\skills = db-review (Mikka), backend-patterns (everything-claude-code), 9 Vercel skills (vercel-react-best-practices, web-design-guidelines, ...). Security checklist saved at d:\Jamal\Eveninvit_2\AI-CHECKLIST.md (vibe-check). Root CLAUDE.md lists when to apply them. TODO later: run db-review on backend DB code, backend-patterns on API routes, vercel-react-best-practices on portal pages, vibe-code-polish-audit on UI, and the AI-CHECKLIST security audit (live URLs: api/admin/client.eventinvit.in).

## 2026-12-18 — Yesterday's open items
- 6 Free plan once per account across ALL categories: Jamal confirmed, keep as is.
- 3 portal "QR Scan" guest source: NOT needed. Since 82ce056 a direct QR joiner is participant only (no guest row, invite status 'direct'); QR joins no longer call ensureEventGuest, so no guest gets source 'qr'.
- 1 Live event 60: 16 MB Media video (#269) and video wish (#69, 7.6 MB, "Arjun & Meera") were already uploaded 2026-12-17 07:10 UTC after the 25 MB push; both files open on CloudFront (200 video/mp4). Live usage reports max_video_bytes 26214400.
- 2 Nginx on EC2: a 24 MB multipart POST reached Node (Node's JSON "Please choose a JPG..." 400, not an Nginx 413) -> client_max_body_size >= 24 MB, fine for the 25 MB cap. Nothing stored. Note: this PC uploads at ~66 KB/s (24 MB = 6.3 min); Node fetch times out at 5 min, use curl for big uploads.
- Not in yesterday's notes: backend 98eb63d "Security fixes: website builder access, page HTML cleaning, reset brute force" is pushed.
- 2026-12-18 react-best-practices (Vercel) audit of the client portal; Jamal: fix 1 + 2. Done in code, NOT committed:
  - 1 event-detail.tsx: the ~20 event tab panels (gallery, wishes, contact, guests, rsvps, wizard, invitation, push, ...) now load with next/dynamic when their tab opens (skeleton meanwhile). Dashboard cards / hero / tab bar unchanged.
  - 2 recharts on demand: new src/components/charts/ kit (donut-ring, month-bars, trend-lines, all.tsx, lazy.tsx = LazyDonutRing / LazyMonthBars / LazyTrendLines). ONE import() for every chart: Turbopack copies recharts into each separately bundled use (~390 KB each). Dashboard home, event Overview RSVP donut, Reports (analytics), Subscription (billing) and event Analytics all use the kit; recharts is no longer imported by any page (only charts/ and ui/chart).
  - Measured on a local prod build (fresh browser per page, uncompressed JS): event page 3.7 MB on every tab -> 1.6-2.1 MB (Venue / Invitation 2.65 MB); Dashboard 2.09 -> 2.13 MB total but recharts out of its first load (331 KB gzip before load, the charts' 106 KB after). All pages: no page errors, charts checked (Reports / Subscription with sample numbers via Playwright route, local DB has none).
  - Fixed on the way: an explicit undefined startAngle/endAngle gave the RSVP donut a NaN path (no ring).
  - Not done (Jamal's choice later): 3 theme colour flash, unused packages (apexcharts, react-apexcharts, @dnd-kit/core, cheerio, bcryptjs, @types/bcryptjs, jose), sample image hosts in next.config.
  - 3 colour flash FIXED (Jamal: "do whatever best"), not committed: new src/lib/theme-css.ts (themeCss() builder shared by server + browser, fetchThemeCss() with 10 min cache, 2.5 s timeout, never throws). Root layout (async) puts <style id="backend-theme-tokens"> in the HTML, so the first paint has the brand colours (live: built-in blue #2457d6 -> brand pink #E13A8A flash before). ThemeTokens now writes a second style (#backend-theme-tokens-live) only to follow a newer theme. Pages stay static, revalidate 10 min (admin colour change shows within 10 min, or at once after the browser fetch). Local check with JavaScript OFF: --primary = backend #7C3AED (not #2457d6); dashboard / reports / event pages no errors.
  - Committed + pushed client d56ead9 (all three fixes), live on client.eventinvit.in ~90 s later. Live check (client 83, event 60): JS-off first paint --primary #E13A8A (brand pink), dashboard / event overview / gallery / wishes / Reports / event Analytics load, charts draw (RSVP donut 2 confirmed), no page errors.
  - (later) Cleanup + logo, NOT committed: removed unused template demo folder components/layout/Content (ChartsSection, StatsCards, TablesSection — the only next/image users of the sample hosts); next.config images.remotePatterns removed (pravatar, clearbit, ui-avatars, google favicons, unsplash; API pictures are plain <img>); npm uninstall apexcharts react-apexcharts @dnd-kit/core cheerio bcryptjs @types/bcryptjs jose (lockfile: 31 removed, 0 added, 0 changed). Sidebar logo: hard-coded faGift box -> new components/layout/brand-mark.tsx (= /icon.png app icon) in AppSidebar + EventWorkspace. tsc + build OK, local pages no errors, logo loads in both sidebars.
  - (later) Event workspace sidebar: Media + Push Notifications child menus were always open (`?? true`); now closed by default, open on their own section or when clicked (EventWorkspace.tsx). Local test: overview closed, click Media opens / closes, ?tab=gallery opens Media, ?tab=push opens Push, no errors.
  - Jamal asked about unsplash + Google fonts: no next/image left in the client portal, so next.config images had no effect. Unsplash links exist only in website-builder tables + splash_screens (local DB, from seeders); live API answers the portal uses (splash screens, events 60/61, home-screen templates, theme) have none. Google fonts load by <link> in album-builder / video-editor; next.config has no setting for that, nothing to add.
  - Committed + pushed client 1c07ae0 (sidebar icon, Media/Push menus closed by default, demo folder + image hosts + 7 packages removed). Live check (client 83, event 61): app icon in both sidebars, menus closed on overview, Media opens on its page, no page errors.

## 2026-12-18 (later) — Skills run: db-review, backend-patterns, react-best-practices (admin + public), AI-CHECKLIST; fixes (NOT committed)
- Polish audit was already done 2026-12-17 (commits 45b1fa9 client, 543ecee admin, 2a8904f public); the 12-17 "not run" line is out of date.
- Jamal: #1 OTP_ACCEPT_ANY = testing, leave. Everything else fixed:
- #2 packages: backend axios 1.22.0, mysql2 3.27, proxy-addr 2.0.8, nodemailer 6 -> 10.6.7 (SMTP only, API same), sharp 0.35.6, qs override ^6.16.3 (left: uuid inside sequelize, v3/v5/v6+buf only, not used). Client Next 16.1.6 -> 16.5.3; admin + public Next 15.5.31; postcss override in all three. Left: admin zod 3 (browser-side forms only), quill low.
- #3 next.config headers in admin / client / public: X-Frame-Options SAMEORIGIN, CSP frame-ancestors 'self', nosniff, Referrer-Policy; X-Powered-By off.
- #5 rate limits shared by both PM2 processes: src/middleware/rateLimitStore.js (MySQL table rate_limit_hits, made on first use + initial_setup.sql; passOnStoreError). Tested with 2 local servers: 10 wrong codes across both, 11th = 429.
- #6 uploads: src/utils/fileSignature.js + safeMulter.js (all 5 route files) — file bytes must match the declared type / extension; SVG with script refused. Fake PNG -> 400.
- #7 checked: clients are soft-deleted (paranoid), no API hard delete; orphans only from hand SQL. Added fk_join_request_host / fk_join_request_requester (CASCADE) — ensureEventJoinRequests adds them on start (removes orphan rows first) + initial_setup.sql.
- #8 Free plan re-checked inside the booking transaction with the client row locked (FOR UPDATE). #9 join request double tap updates the row (no 409). #10 privateAccess: 3 queries in parallel.
- #11 guests.mobile_key (STORED generated, last 10 digits) + idx_guests_mobile_key (mobile_key, website_client_id); ensureGuestMobileKey.js on start + initial_setup.sql. findByMobile, invited-events-by-mobile (guestRegistration) and websiteClient guest lookup use it (the last two scanned all guests).
- #12 CORS refusal = 403 (was 500). #13 admin: removed socket.io-client, @react-oauth/google (@types/leaflet kept, tsc needs it; moved to devDependencies). #14 admin html-to-image loads on export click.
- #15 public site: icons fetched on the server (src/lib/site-icons.ts, cached 1 day) and registered in SiteRoot; <Icon ssr>. Local prod build: home 12 / features 18 / how-it-works 19 icons in the HTML, 0 empty. The 'use client' on sections changes nothing (SiteRoot is client) — not done.
- Checks: backend crud-contract same, routes load; public build + live HTML headers OK; admin + client builds OK. NOT tested end to end: #8 (would send booking emails), #9.
- Deploy note: guests.mobile_key is added by instance 0 at start; for ~1 s after a deploy instance 1 could query it before it exists.
- #4 website builder: ensureFeaturesTable / ensureTemplatesTable (CREATE + 6 / 4 ALTER TABLE before EVERY features/templates request) now run once per server start (oncePerStart; a failed check retries). Local: 3 features + 2 templates requests -> ALTERs only on the first of each, same rows.

## 2026-12-18 — App Studio (admin portal) — saved in DB, app mapping later
Jamal: new admin sidebar option "App Studio" using his App Studio source (Downloads\EventInvit_AppStudio_Full_Source); save in DB only, mobile app maps it later.
- Backend: table `app_studio_themes` (ensureAppStudio.js on start + migrations/sql/20261218-app-studio-themes.sql), model AppStudioTheme (schema JSON columns out of default scope), crud kit service/controller/routes `/api/v1/app-studio-themes` + `GET/PUT /:id/design` (draft, revision check → 409) + `POST /:id/publish` (version +1). Design checked by services/appStudioSchema.js (allow-listed types/data sources/actions/stages, hex colours, https pictures only, parent loops). Permissions = home_screen_templates.* (no new permission rows, no approval).
- Admin: sidebar "App Studio" (/admin/app-studio) list + create dialog (name + event category) + delete popup; builder /admin/app-studio/[id] = his AppStudio.jsx changed to load/save via API, uploads via /media/upload (folder app-studio), admin menu folds while building.
- Local test (browser): create, add component, save, upload picture, publish, reload keeps it, stale save 409, bad designs refused. next build OK. NOT committed/pushed yet.

## 2026-12-19 — Charts (dataviz) + view transitions, client portal (NOT committed)
Jamal: "1.fix 2.fix 3.tell me (dead code) / product name as the domain shows = EventInvit".
- Charts: one palette for every chart (globals.css --viz-*, light + dark values checked with the dataviz validator; components/charts/palette.ts + chrome.tsx). Same colour per RSVP answer (green / magenta / violet / grey) and per event status everywhere: Dashboard, Reports, event Analytics, RSVP summary, Billing. Light-only pastel tiles (bg-*-50) replaced by tints that work in dark mode.
- Charts: themed tooltip, solid hairline grid, no negative margins, en-IN number format, Reports zero change = "No change" (no green arrow), down trend uses the down icon, Top Events rates no longer always green, month bars say "No events in <year>." when empty, Guest Engagement donut centre = % opened. Trend lines name each line at its end (names pushed apart when they meet).
- Backend: Reports rate changes (open / response / click) are now percentage POINTS (pointDelta), shown "+5 pts"; counts stay %. Only the Reports page reads `deltas`.
- Backend bug found by the screenshots: open rate 108% (WhatsApp 117%). WhatsApp "read" arrives without "delivered", so 14 local rows were status 'sent' with opened_at. Opened/clicked now counts as delivered in clientAnalytics.service.js and clientMessage.service.js (DELIVERED_SQL, 3 places). Local: 90.7%, WhatsApp 36/36 delivered, 94.4% opened.
- View transitions: src/types/react-canary.d.ts; globals.css keyframes + reduced-motion off + root not animated. event-detail.tsx: open section in <ViewTransition key={tab}> (fade 120/200 ms). gallery-board.tsx: user clicks go through startTransition + addTransitionType (folder/album/edit slide in from right, Back from left); upload/?create= jumps stay instant.
- Checks: tsc + eslint (0 errors) + next build OK; local browser (client 23, token minted locally): Reports / Dashboard / event Analytics in light + dark, no page errors; section change and gallery open each ran one transition with the right animations, none with reduced motion.
- Local MySQL needed one `mysql` CLI login first (PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED after a restart).
- Dead code shown to Jamal for his decision, nothing deleted: event-detail !workspace parts (EventHero, ScrollTabs, QR dialog, share), event-hero.tsx, scroll-tabs, GalleryPanel + ~650 lines of gallery-panel.tsx.
- Pushed 2026-12-19: backend 9ecd066 (points + delivered fix), client bfdb7a7 (charts + view transitions). Live client CSS has the animations. Live QA login (.env.qa-test) = 401 on api.eventinvit.in (old account).

## 2026-12-19 (later) — dead code removed, Vercel fixes, Mumbai region (NOT pushed yet)
- Jamal: 1 remove dead code, 2 contact form/newsletter -> SES later (memory), 4 Mumbai, 6 fix small Vercel items.
- Dead code (client): event-hero.tsx + scroll-tabs.tsx deleted; EventDetail lost the `workspace` prop and the old header/tab bar. CORRECTION: the QR popup + share were NOT dead (Download QR quick link + Event Info use them) — kept. gallery-panel.tsx 1062 -> ~350 lines (GalleryPanel, CategoryList, CategoryDialog, CategoryMedia, MoveDialog, UploadDialog, leftOf gone; MediaViewer / EditMediaDialog / ShortDialog / TrimBar kept).
- Region: vercel.json regions ["bom1"] in admin, client, public.
- Admin: middleware matcher skips api/, uploads/, files with an extension (was running on every proxy call + static file; also the setup check's own API call). /api/proxy: reads 25 s + one retry, writes 55 s and never retried (a timed-out POST could be saved twice). /api/proxy-image: browser caches 1 h only when the link has `upd` (media library); cropper links stay no-store. /api/uploads route deleted -> redirect to /uploads. event-app-mockup.png 790 KB -> .webp 114 KB.
- Public: ?lang= kept only when shaped like a language code; a language the site does not have = 404. The public login-demo section pointed at /images/event-app-mockup.png which never existed there (404 live) — added the .webp.
- Client: /event/[id] layout split into a server layout (generateStaticParams [] + dynamicParams) + workspace-shell.tsx, so 9 workspace pages are cached shells; /event/[id]/edit = force-dynamic (reads ?section= on the server). /e/[token] NOT cached: tokens are 300+ chars, the cache file name fails. Local browser: workspace, other id, guests tab, edit + ?section=venue, gallery, invite link all OK, no errors.
- Jamal committed + pushed these himself: admin b10d55c (incl. his App Studio CSS), client b89b543 (incl. e2e resume-setup.cjs, no secrets), public a2bd8c1. Live: X-Vercel-Id shows bom1 on all three; /event/:id shell MISS then HIT; admin /api/uploads -> 307 /uploads; both webp 200; public ?lang=zz 404, junk lang -> default page. /api/v1/setup/status was already 404 on the backend (route never existed), not new.
- Jamal: stay on Vercel Hobby during testing, move frontends to AWS later.

## 2026-12-19 (later 2) — items 8, 9, 10, 11 (pushed 2026-12-20)
- #8 CLAUDE.md of backend + admin: Render / vercel.app / Aiven replaced by EC2, api / admin.eventinvit.in, /api/proxy.
- #9 CORRECTION: the admin setup check in middleware.ts is commented out, nothing calls /setup/status. Nothing to fix (only my matcher comment corrected).
- #10 client: cached-shell layout.tsx (generateStaticParams []) on 13 more id folders; dashboard events/[id]/edit = force-dynamic (?section=). Still dynamic: the [...slug] catch-alls and /e/[token]. Local browser: 10 pages OK, no errors.
- #11 public site: POST /api/revalidate (x-revalidate-secret = REVALIDATE_SECRET) refreshes tag `site`; backend utils/publicSiteRevalidate.js calls it 2 s after a successful /website-builder write (burst = one call per process). Off until the env values exist: Vercel REVALIDATE_SECRET; EC2 PUBLIC_SITE_REVALIDATE_URL + PUBLIC_SITE_REVALIDATE_SECRET. The 60 s timer is unchanged; raise it only after the call works on live.
- #11 test: stub API with a copy of the live bundle: edit not shown before the call, wrong secret 401 + no change, right secret -> next visit shows the edit, 1 backend call. The real backend -> public site call was tested in two halves, not together.
- Seen: site data over 2 MB is never cached by Next (local eventify-co = 3.9 MB, every visit hits the backend). Live = 60 KB. The local, git-ignored .env.production.local of the public site still points at Render.

## 2026-12-20 — Public site refresh (#11): 4 code-review fixes (pushed 2026-12-20)
- Translate runs (SSE auto-translate stream, POST auto-translate, translate-all) now schedule the public site refresh themselves when the run ends (refreshSiteAfterRun in websiteBuilderTranslation.controller.js): the stream is a GET, and `finish` never fires once the client has gone (admin proxy stops writes at 55 s). The service reports each successful INSERT (`onSaved`), so a run that fails halfway still refreshes, and a run that saved nothing does not.
- publicSiteRevalidate.js logs only the error name / code: err.message repeated the secret when it was malformed (line break inside).
- Public site /api/revalidate compares byte lengths: a non-ASCII secret of the same character length = 401 (was 500).
- Tests (stub public site, stub DB + translation, nothing real written): stream / translate-all / POST auto-translate with the client gone -> 1 call; failure after a part was saved -> 1; nothing saved, 400 or no env -> 0; 5 saves -> 1; secret not in the log. Old code fails the same checks. Route 200 / 401 cases + tsc OK. NOT tested: live, real DB, a real 55 s proxy abort.
- Left as is: retranslate of one key (one call per language, normally far below 55 s).
- Website builder security update pushed (dcc88c0): Next 15.5.31, sharp, postcss, nanoid, source-map-js, semver; npm audit 7 -> 1 (low, quill). Live. NOT tested: sign-in, editor save, image upload.
- March axios malware check on the five Node repos: clean.
- Backend multer 1.4.5-lts.2 has 11 advisories; upgrade in progress.

## 2026-12-20 (later) — Backend: multer 1.4.5-lts.2 -> 2.5.0 (pushed 2026-12-20)
- 11 advisories -> 0 (OSV). package-lock: only multer changed + 9 packages only the old multer used removed (concat-stream 1, mkdirp, xtend, minimist, readable-stream 2 ...). Installed with --ignore-scripts.
- utils/safeMulter.js: default limits for every upload (100 fields, 110 parts, name nesting 5, array index 1000; multer 2.5 leaves these open), and upload errors carry status 400, so the push notification config upload answers 400 with the reason (was 500).
- Tests: same script on old and new, 28 upload routes, real app + real multer, controllers / sign-in / storage stubbed: valid files, size, wrong / fake type, SVG script, wrong field, two files, Tamil / Arabic names, aborts, broken multipart, crafted names. All 28 routes answer 401 without sign-in before multer runs. Whole app loads; 4 DB-free tests pass; msg91-whatsapp-otp.test.js needs the DB (not multer), not run properly.
- Differences: a file of exactly the limit is accepted (was refused); "Unexpected field" now reads "Unexpected file field"; %22 in a file name becomes a quote; an aborted upload now ends the request (before it never finished).
- NOT tested: real S3 / DB save after upload, live, Node version on EC2 (multer needs >= 10.16; our AWS packages already need >= 20).

## 2026-12-22 — App Studio asset library: fonts, icon libraries, palettes, components (NOT committed)
- Backend: 4 new tables (app_studio_fonts, _icon_sets, _palettes, _components), created on start from migrations/sql/20261222-app-studio-assets.sql. Routes /app-studio-fonts, -icon-sets, -palettes, -components; themes got GET /catalog, GET /format, POST /validate. The 28 old component types are now rows, seeded per company from services/appStudioCatalog.js.
- Admin: App Studio > Library (Fonts, Icons, Colours, Components). Builder: palette, heading + body font, icon library, colour names, icon picker, light/dark preview, Import JSON with checks, JSON format for other tools.
- Draft keeps ids and colour names; Publish stores real values (light + dark) and file URLs, so later library edits do not change a published theme. Palette role on_primary is optional: empty = white or near-black, whichever reads better.
- Old bug fixed: bodyTransform renamed every camelCase key in App Studio designs, so saves lost parentId, dataSource, fontSize, fontWeight, borders and theme colour/font. The design and validate paths are now exempt. Values already lost cannot be recovered; open and check old themes (live too).
- Also fixed: a new Button had "Navigate" with no screen, which blocked Save; it now starts with no action.
- Tests (local only): API 78/78, real asset files 10/10, browser 34/34, tsc + next build OK. Test rows and files removed.
- NOT tested: S3 storage, live, an editor role other than Super Admin. The mobile app does not read any of this yet.
- **7 layout parts (later the same day, NOT committed), from Jamal's wedding home picture (layout only):**
  - New components `curved_hero` (same options as AppCurvedPhotoHero in the app), `section_title`, `top_buttons`. New looks on old ones: countdown `style: card` (title pill), venue `style: photo_card`, menus `style: cards` + `menuIcons`, bottom `items` (2-5), button `position`. Old designs stay on the classic look.
  - Menus: a design only picks icons per slug; which menus show = participant.enabledMenus. No icon set = defaultIcon (filled in at Publish).
  - New tap actions go_back, open_app_page (home, my_events, notifications, settings, profile, scan_qr). minAppVersion becomes 2.1.0 only when a new part / look / action is used (app today = 0.1.0, draws none of it).
  - Colours left out by an imported JSON or a new piece = palette role when the theme has a palette. Saved designs are never filled in.
  - Code: appStudioCatalog.js (definitions, MENUS), appStudioSchema.js (checks, snapshot), utils/contrast.js; admin studio-parts.jsx (preview + list editors).
  - Tests, local: API 86/86, browser 26/26, tsc + next build OK. Screenshots Documents\EventInvite_Portal_Test\2026-12-22_app-studio-parts. Test rows + files removed. No theme JSON left in the DB.
- **First real theme "Emerald Garden" (later the same day, NOT committed), LOCAL DB only:** theme #23 (Wedding, v1 published), http://localhost:3002/admin/app-studio/23. Uploaded in the Library: fonts Fraunces #30, Figtree #31, Noto Sans Tamil #32, EventInvit Icons #17, palette Emerald & Champagne #13. Design file: Downloads\EventInvit_Theme_Assets\theme.json (its ids are the local ones; on live they will differ).
  - Preview fixes (studio-parts.jsx, studio.scoped.css): no line at the venue photo's fade, venue pin beside the words, hero date always on one line, hero top shade takes the page colour on a light page. Pieces without a picture show a free sample photo in the preview only (public/images/app-studio), never saved.
  - The app's AppCurvedPhotoHero must follow: date on one line, and a LIGHT top shade on a light page (it is always black today). Names, date and venue in a design are samples; the app must use the event's own data.
  - A theme has no slot for a backup font, so Noto Sans Tamil is only in the Library so far.
  - minAppVersion is 2.1.0 but the app is 0.1.0; nothing compares them yet.
- **Emerald Garden in the mobile app (later the same day, NOT committed), LOCAL only, checked on the Redmi:**
  - Backend: `events.app_studio_theme_id` (nullable, added on start; sql/20261222-event-app-studio-theme.sql). Event detail has `app_studio_theme {id, version}`; GET /client/events/:id/app-theme gives the published snapshot only (never the draft), ETag / 304. No picker in the client portal yet: the column is set by hand.
  - App: features/participant/event/studio (theme model + page), app_event_blocks.dart, theme_file_service.dart (runtime fonts / icons, cached), event_theme_repository.dart. Unknown parts are skipped (also the older App Studio types, e.g. classic `hero`). No theme, or a theme that cannot load = today's page. Offline = last saved theme.
  - Version check: minAppVersion is compared with `StudioTheme.supports` ('2.1.0' = what the renderer can draw), not with the pubspec version (0.1.0, unchanged). Raise it when the app learns new parts.
  - Bottom bar items can have `raised: true` (one per bar; App Studio "Raised button"). New bars start with a raised Scan QR; saved designs are unchanged. Emerald Garden = v2 with Scan QR; Downloads theme.json updated. A new published version reaches the app without a new build.
  - Fixed: the builder header said "v1 published" for v2. Only the label (docFromSchema read the number inside the draft); design and saves were always right.
  - PUSH_ENABLED=false (dart-define) keeps a local build from registering for push; default true.
  - Tests: event theme 15/15, raised item 3/3, app studio tests pass, tsc OK. Screenshots Documents\EventInvite_Portal_Test\2026-12-22_emerald-garden\redmi (contact_sheet.png).
  - Old problems seen, not touched: event-organizer-access.test.js 2 fail; guest_files_test, my_events_screen_test, toggle_guest_test do not load (removed code).
  - Local test rows, kept for the phone: events 125-128, participants 662-665, client 108, uploads/event-covers/qa-theme-*.webp. Test app on the phones = com.eventinvite.app.v2.local ("EventInvit LOCAL"), separate from the live app.
  - NOT tested: live, S3 files, iOS, OnePlus dark / menus / offline / Scan QR bar. Open: "Invitation" shows as a menu and as a button (Jamal decides).
- **Edit Theme opens App Studio (later the same day, NOT committed), LOCAL only:**
  - Sidebar: the App Studio entry is gone; its pages and links are unchanged. Home Screen Themes stays highlighted on App Studio pages and has an "App Studio" button (the App Studio list).
  - Edit Theme (list, grid, details page) = that theme's design in App Studio; Back returns to where it was opened. "Theme Details" = the old form. Multi Day: Edit Theme still opens the form (App Studio has no days).
  - Backend: `home_screen_templates.app_studio_theme_id` (nullable, unique, added on start; sql/20261222-home-theme-design.sql). POST /home-screen-templates/:id/design (permission home_screen_templates.edit, no approval) makes the design once, unpublished. Its name and category follow the theme and are read-only in the builder. A design deleted in App Studio is made again on the next Edit Theme.
  - A new design shows sample screens, not the theme's current app look; nothing is stored in it until Save. Publishing it changes no event (events read only events.app_studio_theme_id); the builder says so.
  - Tests, local: API 18/18, browser all passed (incl. double click, 403, old links), tsc + next build OK. Test rows removed; Emerald Garden still v2. Screenshot Documents\EventInvite_Portal_Test\2026-12-22_edit-theme-route.
  - NOT tested: live, a real phone.

## 2026-12-23 — App Studio release
- Live DB backup first: backend server ~/db-backups/event_v2_20261223_034520_before-app-studio.sql.gz (5.9 MB, owner-only, 158 of 158 tables, "Dump completed").
- Pushed: the 2026-12-22 App Studio work below 2026-12-20 (entries still say "NOT committed" as written that day). Live results are added after the deploy checks.
- App commit leaves out: scan_qr_screen.dart, pubspec.yaml, integration_test/, the older test files, and the two widget tests that need the untracked _harness.dart (app_curved_photo_hero_test, studio_home_page_test).
- Commits on main: backend 5e6f2ea, admin 287997f, mobile a9f7fa5 (code only, no APK built).
- Live checks: both deploys green; new columns and tables are there; no event or existing App Studio theme changed; all 15 events with a home theme still resolve to the same theme code with no App Studio theme (deployed event code run read-only on the server, not through a client login). Admin pages open, App Studio is out of the sidebar. Edit Theme was not pressed on live (the first open creates a draft).
- Old save bug on live: "Christmas" (#1, draft, never published) lost its nesting, data links, text sizes and theme colour/font. #2 is already deleted; #3, #4 and #5 have no saved design. Christmas has to be set up again by hand.
- Emerald Garden on live: theme #6, Wedding, published v1, not linked to any event or home theme. Fonts Fraunces #1, Figtree #2, Noto Sans Tamil #3; icons EventInvit Icons #1; palette Emerald & Champagne #1. Import file: EventInvit_Theme_Assets/theme.live.json.
- Font and icon files on live open publicly from CloudFront and match the originals, but are served as application/octet-stream, not font/ttf. The builder gets them through the API as font/ttf.
- **Create Theme = name + category, App Studio new look (later the same day, NOT committed), LOCAL only:**
  - Create Theme asks only Theme Name and Event Category, makes a Single Day home theme and its App Studio design together, and opens App Studio. Theme ID is automatic. Defaults: active, order 1, not default, hidden from organizers, no picture. The same name twice in one category is refused. Approval rule kept: saved as pending; a rejection removes theme and design. Multi Day creation comes later: its form code and API are kept.
  - `home_screen_templates.app_studio_only` (added on start; sql/20261223-home-theme-studio-only.sql) marks these themes. They cannot be shown to organizers or be default until events can use App Studio designs. Rule: assertStudioOnlyStaysHidden in homeScreenTemplate.service.js; remove it when that works. Deleting such a theme deletes its design (refused while events use it).
  - App Studio: one toolbar over the canvas; phone model dropdown under it (Redmi Note 9 Pro Max 393 x 873 read from the phone). Update = popup with the number of events, then save + publish. Reset = last saved design. Save draft = Ctrl+S or the "..." menu. Leaving with unsaved changes asks first, but not on the browser's own Back button.
  - Row menu: Preview Theme / Replace Theme. App Studio-only themes: drawn design / Import JSON. Coded and Multi Day themes: their pictures, as before.
  - Tests, local: tests/home-theme-create.test.js 30/30, browser checks passed, tsc OK, next build OK. Test rows removed; Emerald Garden still v2. Picture Documents\EventInvite_Portal_Test\2026-12-23_create-theme.
  - NOT tested: live, a real phone.
- **Project library ZIP import (same day, NOT committed), LOCAL only:**
  - App Studio > Project library: one UI library ZIP per project (not per theme). Check first, plain summary, then save all or nothing. A new version updates the same rows, so ids in themes stay valid; published themes keep their old files; used parts are never removed. New table `app_studio_libraries` (sql/20261223-app-studio-library.sql, made on start). API /api/v1/app-studio-library: GET, POST /check, POST /import (needs create + edit).
  - New themes and pasted JSON without ids take the library's fonts, icons and default colours. Existing themes unchanged.
  - Security review findings 1-6 fixed (icon font that froze the server, also in the older icon upload). Open: 7, media.service.js shows raw storage errors.
  - Open: a setting written outside "properties" in pasted JSON is dropped without a warning.
  - Tests, local: tests/app-studio-library.test.js 131/131, browser checks passed, tsc OK, next build OK. Test data removed; the ZIP is NOT uploaded, Jamal does that. NOT tested: live, S3, a real phone.
- **Create Theme by JSON (same day, NOT committed), LOCAL only (Jamal: themes are created only by pasting JSON; App Studio only edits):**
  - Create Theme = name + category + theme JSON (paste or .json file) > Check > problems in plain words, or phone preview in light and dark with a colour set choice > Create Theme. Template, design and link are saved together or not at all; the server checks again. The form's name, category and colour set win over the JSON.
  - No project library: refused with a link to it, unless the JSON names its own four library ids. Dart code, a Raiyaan export and cut-off JSON get their own message; a ```json fence is accepted. Settings beside "properties" are moved inside with a note naming the component.
  - App Studio: create dialog, sample screens and "Start from sample" removed; POST /app-studio-themes is refused. A theme without a design asks for its JSON; opening it changes nothing. No database change.
  - Tests, local: tests/theme-by-json.test.js 66/66 (test company 990002, own copy of the library, removed after), home-theme-create 30/30, app-studio-library 131/131, browser checks passed, tsc OK, next build OK (from a copy). Pictures Documents\EventInvite_Portal_Test\2026-12-23_create-by-json. NOT tested: live, a real phone.
- **Create Theme page + Edit Theme tabs (same day, NOT committed), LOCAL only:**
  - Create Theme: left = name, category, description, theme type (Multi Day shown, "Coming later"), display order, status; right = Theme JSON (drop / Upload JSON / Paste JSON, checked at once). No phone preview and no colour set choice here. Next creates the theme and opens App Studio on the Theme panel, where the colour palette is.
  - Edit Theme = /admin/home-screen-templates/:id/edit?tab=content|studio. Both tabs stay mounted, so unsaved work is kept; leaving asks first, now also on the browser's Back (src/lib/history-move.ts must load before the router). Old links (create?id=, app-studio/:id, :id/design) go there. "Theme Details" in the row menu is gone, Content is the same form.
  - Content of an App Studio theme: a new JSON replaces the design as a draft, after a popup. Fonts and colours the JSON does not name stay the theme's own. Old Single Day themes keep their screenshot in Content; Multi Day keeps its day pictures, and its App Studio tab only says "not yet".
  - Backend create now saves description, sort_order and is_active; wrong values, multi, default and show-to-organizer are refused (400). No database change. A running backend must be restarted for this.
  - Tests, local: theme-by-json 82/82, home-theme-create 30/30, app-studio-library 131/131, event-theme 15/15, raised-item 3/3, crud-contract OK, browser 61/61, tsc OK, next build OK (from a copy). Pictures Documents\EventInvite_Portal_Test\2026-12-23_theme-tabs. NOT tested: live, a real phone, a user whose changes need approval.
- **Contact Messages (same day, NOT committed), LOCAL only:**
  - The public website's contact form now really saves (POST /api/v1/public/contact). The company comes from the page's own address (Origin), never from the form; hidden bot field, 10 tries per 15 minutes per address. The newsletter form is still a fake success.
  - Admin /admin/contact: list (search, status, assignee, dates, sort, paging, export), details drawer, email reply, notes, status, spam, archive, delete; Follow-up Calendar (month/week/day, overdue, history). Reminders show in the portal bell, no reminder email. No WhatsApp and no assign, so Assigned To is always "Unassigned".
  - Database: company_website_contact_messages extended + 4 new tables, sql/20261223-contact-messages.sql, run by src/database/ensureContactMessages.js at start; also in initial_setup.sql. Permissions contact.view / .edit / .delete are given to no role: tick them for Admin.
  - The old unguarded /website-builder/contact-messages routes are removed. A running backend must be restarted for this.
  - Tests, local: contact-messages 99/99, browser pass done, tsc OK, next build OK (from a copy). Pictures Documents\EventInvite_Portal_Test\2026-12-23_contact-messages. NOT tested: live, a real phone, a real email through SES, dark mode.
- **Last fixes before live (same day, NOT committed), LOCAL only:**
  - Contact Messages: "Assigned To" is gone from the list, cards, filter, drawer, export and API. The column `assigned_to` stays in the table, unused. contact.* stays Super Admin / Developer only; other roles do not see the menu entry.
  - Theme picture: Update in App Studio draws the published design in the browser (html-to-image, already installed) and sends it to POST /app-studio-themes/:id/picture (permission home_screen_templates.edit), which puts it on the home theme. Refreshed on every publish; if it fails the design is still published, the old picture stays and the message says why. No database change; a running backend must be restarted.
  - Client portal, App Menus step: a theme without a picture shows an empty phone, not the old coloured look.
  - src/database/tools/emerald-only-theme.js also gives Emerald Garden to live events without any theme or design: 21 events, local.
  - Tests, local: contact-messages 99/99, new app-studio-picture 19/19, theme suites passed, browser checks passed, tsc OK, next build OK (from copies). Pictures and the database dump: Documents\EventInvite_Portal_Test\2026-12-23_last-fixes. NOT tested: live, S3 storage, Safari, a real phone.
- **Contact message alerts (2026-12-24, NOT committed), LOCAL only:**
  - Admin bell: new contact messages nobody has opened, for contact.view, own company; a click opens the message (/admin/contact?message=ID). Opening it, another status or a reply clears it for everyone (`company_website_contact_messages.opened_at`). GET /contact-follow-ups/reminders now also returns `new_messages`.
  - Alert email per new message: address in Website Builder > Contact Us > New message alerts (GET/PUT /contact-messages/alert-email, contact.view / contact.edit). EMPTY by default = no email; it never falls back to another address. At most 10 an hour per company. Template trigger `contact_message_received` (audience `admin`). Reply-To = the customer.
  - The address is in its own table `contact_alert_settings`, because company_website_contact_settings is sent to the public website as it is. src/database/ensureContactAlerts.js + sql/20261224-contact-alerts.sql, run at start.
  - Small faults fixed in the Contact page: empty inbox text, "already passed" message, week view on a phone, Received On heading.
  - Optional env ADMIN_PORTAL_URL (link in the email), default https://admin.eventinvit.in. Pictures Documents\EventInvite_Portal_Test\2026-12-24_contact-alerts. NOT tested: live, a real email through SES.
- **Access control fixes (2026-12-24, NOT committed), LOCAL only (security review S1, S2, S3, S7, S8, S9):**
  - Organizer access of a contact person now needs a mobile PROVED by a delivered code (`website_clients.mobile_proved`, services/mobileProof.service.js), compared as full number with country code. OTP_ACCEPT_ANY never counts. Nobody is proved by the migration: every existing contact person confirms once (sign in with the real code, or POST /client/me/mobile/request + /verify). With WhatsApp OTP off on live nobody can.
  - PUT /client/me no longer changes the mobile (400 `mobile_needs_code`; the same number passes). Login and join codes go to the account's own number, not to the digits typed.
  - Owner's contact menus are enforced in middleware/eventOrganizerAccess.js by config/contactMenuRoutes.js: a new /events/:id/... route must be added there. One request may name one event only.
  - Uploaded file addresses are accepted and deleted only for the same event (services/eventFile.service.js); every local path goes through utils/uploadPath.js. QR decode returns the short public view.
  - Database: src/database/ensureMobileProof.js at start (4 columns + `client_mobile_codes`), sql/20261224-mobile-proof.sql, initial_setup.sql. Tests: tests/access-control.test.js 155/155 (own server, nothing sent). NOT tested: live, S3 storage, a real WhatsApp code, a phone.
- **Sign-in, codes, escaping, double send (2026-12-24, NOT committed), LOCAL only (launch checks M1-M4, S4-S6):**
  - One sender for mobile codes, services/mobileCode.service.js; its header lists the 3 places OTP_ACCEPT_ANY opens. A code let in by it never marks a number verified or proved. The phone step after Google really sends its code, tied to account + full number. Not sent = 503, except mobile login / QR join while OTP_ACCEPT_ANY is on.
  - Missing NODE_ENV = production rules (utils/env.js); the database block is still chosen as before. Codes and full numbers are logged only when NODE_ENV is exactly development (utils/logPrivacy.js).
  - Google / Facebook onto an account whose email was never proved: its sessions, password, mobile and codes are removed in one transaction; events stay. With two-step on, nothing changes before its code.
  - Two-step code asked after Google, Facebook and mobile code too. A caller without `two_factor: true` (the app) gets 403 with a message, also for QR join by mobile. Public site: two-factor-step.tsx, with backup codes.
  - utils/escapeHtml.js is the one escape for values in HTML; subjects, push and WhatsApp stay plain.
  - Invitations: `request_key` + table `invitation_send_requests` (ensureInvitationSendRequests.js, sql/20261224-invitation-send-requests.sql, initial_setup.sql). No key: same content + guests within 5 minutes = repeat. Resend: 60 seconds.
  - Tests: signin-codes 32, signin-takeover-2fa 33, message-escaping 19, invitation-send-once 28 (run it alone). NOT tested: live, a real WhatsApp code, real Google / Facebook, a phone.
- **Contact follow-ups are only a reminder, reply email is one-way (2026-12-24, NOT committed), LOCAL only (Jamal's decision):**
  - The In-App follow-up made earlier the same day is removed again (code, notification type, SQL, 4 columns + index, which held no rows and never shipped). Channels: Email and Phone. Nothing is ever sent to the customer; the Schedule and Edit popups say so. The admin bell reminder stays.
  - Reply via Email goes out with NO Reply-To (`noReplyTo` in sesMailer / emailSender.sendDirect; no other email changed). Last line: not monitored, please do not reply, link to the site's own /contact page (custom domain, else slug + PUBLIC_SITE_ROOT_DOMAINS). With SES set up only its no-reply sender is offered; without SES a saved mailbox is offered and the popup warns that answers go there.
  - Seeded template "Contact Enquiry Response": the "please share your preferred plan" sentence is replaced at start only where the text is word for word the first one. "Set status to Awaiting Reply" is still ticked by default. Staff alert email keeps Reply-To = the customer.
  - Tests, local: contact-messages 146/146, tsc OK, browser schedule / edit / details / reply popup. NOT tested: live, a real email.
- **Three home themes + a design per day in App Studio (2026-12-24, NOT committed), LOCAL only:**
  - THM-008 Sapphire Evening (single, #402), THM-009 Emerald Garden Multi Day (#403), THM-010 Festive Colours Multi Day (#404). Emerald Garden (THM-007 locally, #232) is unchanged and stays the default. THM-001..006 were already deleted.
  - An App Studio design may hold seven screens (`screen.day` 1-7, optional `screen.paletteId`); the app picks by date: Day 1 before the event, last day after it. A multi-day theme fits 2 to 7 days. Nothing is hard-coded in the app. The APK 2.1.0+3 shows Day 1 every day, a new APK is needed.
  - Local events: THM-009 = 22, 25, 67, 86; THM-010 = 23, 26, 70; THM-008 = 124, 128 (preview); the rest Emerald. 29 and 30 (over 7 days) stay on Emerald.
  - Tool: src/database/tools/set-event-home-themes.js (list, dry run, backup, undo; refuses live without --live). Theme maker, backup and read-only live SQL: Downloads\EventInvit_Theme_Assets\new-themes-2026-12-24. Do not run seeders/home-screen-templates.seeder.js, it adds the old themes back.
  - Tests, local: home-theme-multi-day 31, home-theme-event-design 32, theme-by-json 82, app-studio-library 131; app 317 passed, 2 skipped. Pictures Documents\EventInvite_Portal_Test\2026-12-24_emerald-multi-day. NOT tested: live, a phone.
- **Delete Account, in the app, the client portal and on the website (2026-12-24, NOT committed), LOCAL only:**
  - services/accountDeletion.service.js (who may) and accountErasure.service.js (what goes). Proof: password, or a 6-digit code to the account's own mobile or confirmed email. An owner of an event that is not deleted is refused; unused booked dates need a clear yes.
  - Routes: GET /client/me/deletion, POST /client/me/deletion/code, POST /client/me/deletion; public POST /public/account-deletion/code and /confirm (same answer whether or not an account exists).
  - Deleted: profile, photos, RSVP answers, wishes, chats, contacts, devices, sessions. Kept: paid invoices, transactions made anonymous, the host's own guest entries, contact-form messages.
  - Database: table client_deletion_codes, src/database/ensureAccountDeletion.js at start, sql/20261224-account-deletion.sql. A running backend must be restarted.
  - Tests, local: account-deletion 77, client-delete-account 20, app widget 12, browser 22. NOT tested: live, a phone, real sending, S3 files.
- **Google Play review login (2026-12-24, NOT committed), LOCAL only:**
  - services/reviewLogin.service.js. One number signs in from the normal mobile login with a fixed code. Off unless PLAY_REVIEW_MOBILE (+91...) and PLAY_REVIEW_CODE_HASH (bcrypt) are both valid. The code itself is stored nowhere.
  - Participant only: session marked mobile_unproved, number never proved. Not for organizer login, QR join, password reset, change of mobile, Google / Facebook or the public deletion page. No code is sent to that number while it is on. An account with an event, booking or plan is refused. Two-step is not skipped.
  - A reviewer may delete the account with the same code; the next login makes it again from the host's entry on the sample event.
  - Tool: src/database/tools/play-review-account.js (--new-code on a PC; --event <id>, --apply, --production on the server). Not run on live.
  - Tests, local: play-review-login 58. NOT tested: live, a phone.

## 2026-12-24 - Everything above from 2026-12-24 is LIVE
- Entries above still say "NOT committed" as written that day. Live DB backup first: backend server ~/db-backups/event_v2_20261224_0843.sql.gz (5.7 MB, "Dump completed").
- Commits on main: backend 3087fd7, public site 403be43, client portal 880255f, admin d93fa03. Previous ones for a rollback: 53ff177, 48ffed6, 317443a, d9062dc. Roll back the sites before the backend.
- Live checks: all four deploys green; new routes answer; mobile proof columns and the two new email templates are there; public site and admin opened at 1440 and 390 without page errors; reply note, Phone channel and bell checked with every write blocked.
- NOT tested on live: a real code or email, client portal signed in, contact person confirming a mobile, deleting an account, the server log.
- First start with two PM2 copies: one logs "Mobile proof schema check failed: Deadlock found", the other finishes the job. Harmless when "[mobile proof] columns and table ready" is also there.
- Home themes on live (Wedding): THM-011 Emerald Garden (#11, design 11, content of v2) and THM-008 Sapphire Evening (#8, design 8) are shown to organizers. THM-009 Emerald Garden Multi Day (#9, design 9) and THM-010 Festive Colours Multi Day (#10, design 10) are published but HIDDEN until the new APK is out: older APKs draw Day 1 on every day.
- The old live design #6 Emerald Garden (v1) is not used by anything: the API cannot link an existing design to a home theme, so THM-011 has its own. No event theme, default theme (THM-001) or old theme was changed. State before: Downloads\EventInvit_Theme_Assets\new-themes-2026-12-24\*-live-before-20261224.json.
- App: 2.1.0+4 built from the uncommitted app source, Documents\EventInvite_Mobile_Build\V2\20261224_Event_Invite_V2_build4.apk. Not tried on a phone.

## 2026-12-24 — App Studio: components at project level, assets at theme level (pushed 2026-12-25, admin 6cfe478; admin portal only)
- App Studio tabs: Themes, Project library (shared by all themes: the ZIP + the whole component list, with add, edit, on/off, delete, Dart file), Theme assets (Fonts, Icons, Colours). Old ?tab=components opens Project library at its components.
- New "Theme assets" card (app-studio/_components/theme-assets.tsx): heading font, body font, icons, palette and day palettes, by name with a preview. On Theme Details (as published), Edit Theme > Content (the saved draft) and Create Theme (library defaults, then the JSON's). Changed in the builder's Theme panel, as before. The builder keeps its Components list; its "Assets" (pictures) is now "Images".
- No API, table or published theme changed. New themes without ids take the project library's look; no library ZIP is uploaded LOCALLY, so there a JSON must name its own four ids.
- Tests, local: browser 61 passed (the 1 other: normal 401 on the login page), app-studio-library 131, theme-by-json 82, home-theme-create, multi-day 31, event-design 32, tsc OK, next build OK (from a copy). Pictures Documents\EventInvite_Portal_Test\2026-12-24_studio-levels (the uploaded library in them is sample data). NOT tested: live, other roles.

## 2026-12-28 — Storage errors no longer show raw messages (pushed 2026-12-28), backend only
- media.service.js: a failed upload, delete, list, new folder, copy, move or rename now answers "The file could not be uploaded. Please try again." (and the like). Bucket, key, host and server path go to the log only. Closes security review finding 7.
- Errors written for the user keep their status: "Storage bucket is not configured" is 400 (was 500), a missing local file on copy / move / rename is 404 (was 500). In move and rename the message says which step failed (copy or delete).
- Tests: new media-storage-errors 26/26 (S3 stubbed, no database; the old code fails 16 of them), media-delete-by-url passed. NOT tested: live, real S3.
- Seen, not changed: a failed video trim / export shows ffmpeg's own text (clientGallery.service.js, galleryVideoEditor.service.js); approval.controller.js returns raw error text.

## 2026-12-28 — Ad Management and Lead Management (backend pushed 2026-12-28, admin portal pushed right after it; the app part is LOCAL, not committed)
- **Ad Management** (admin /admin/app-banners): ads for the app's participant Home, only EventInvit's own promotion. Text ad (hero settings: title, description, background, two buttons, position, colours, overlay) or image ad (one picture). On/off, sort order, centre delete popup.
  - Table app_banners (ensureAppBanners.js, sql/20261228-app-banners.sql, initial_setup.sql). Admin routes /app-banners, app GET /client/app-banners. The address says "banners" because ad blockers stop "ads".
  - Ads belong to company 1 and every app user sees them. Shape 2:1, best 1200 x 600, cropped to it on upload.
  - App: carousel in place of the "All your events. One place." banner, 5 seconds each. No ads, no answer and nothing saved, or a picture that does not load = the own banner stays.
  - A button (text ad) or a tap (image ad) can open the enquiry form: `link_type: 'enquiry'`, for an image ad kept in button_1_json.
- **Lead Management** (admin /admin/leads): enquiries from that form. The Contact page again on other data: list, search, filters, details, status, notes, one-way reply, follow-up calendar, spam, archive, delete, export, bell. Plus event category, date and location.
  - Tables leads, lead_follow_ups, lead_notes, lead_replies, lead_events (ensureLeads.js, sql/20261228-leads.sql). Permissions leads.view / .edit / .delete. Codes LD- and LF-.
  - Shared code: services/inbox/*, controllers/inbox.controller.js, routes/inbox.routes.js, models/inboxTables.js; Contact and Lead are two instances. In the admin portal InboxContext (hooks/use-contacts.ts) + contact/_components/words.ts. A change there changes both modules.
  - App form (/enquiry): GET /client/lead-options, POST /client/leads. Name, mobile and email come from the session on the server. 10 sends per 15 minutes per account; the same enquiry within 10 minutes is saved once. Leads go to company 1 and are deleted with the account.
  - No alert email for a new lead (only the bell). A person without an email address can only be called.
- Tests, local: app-banners 45, leads 60, contact-messages 146, account-deletion 77, client-delete-account 20, tsc and next build OK. Browser and phone results: Documents\EventInvite_Portal_Test\2026-12-28_ad-management.
- Order: backend first (tables are made at start), then admin portal, then a new APK. Older apps keep the own banner. NOT tested: live, S3 upload, a real reply email, roles other than Super Admin in the browser.
- Retested 2026-12-28 before the push: app-banners 45, leads 60, contact-messages 146, account-deletion 77, client-delete-account 20, access-control 155; admin tsc and next build OK. A live database backup was taken first.
- First real ad, LOCAL copy only (ad #36, the two samples are switched off): "Dreaming of your own event?" / "Plan My Event" opens the enquiry form. Picture CC0 (rawpixel 3283656), files in Documents\EventInvite_Portal_Test\2026-12-28_first-ad.
- App: a text ad with one button opens from a tap anywhere on the banner; with two buttons each keeps its own.

## 2026-12-28 — Wishes and Chat off for participants (backend pushed as f1aa0fd; the app part is LOCAL, not committed)
- Until the app has Report and Block. Backend: `PAUSED_FOR_PARTICIPANTS` in clientEvent.service.js leaves `wishes` and `chat` (also `wishes-2`…) out of what a participant is sent, so home themes drop them too. Host, contact person, the event's saved menus and plans are unchanged. Checked on live with build 5: both tiles are gone.
- Do NOT use Menu Management's switch for this: saving an event or plan while a menu is off drops it for good.
- App: `pausedMenus` in core/config/paused_features.dart hides the tiles and the Chat button on the Contact Person page, and sends every /event/wishes and /event/chat address to Home. Until that APK is out, build 5 still has the Chat button there.
- To bring a menu back: take it out of both lists.
- Still open: the wish and contact-chat API routes answer as before.
- Tests: new participant-paused-menus 10/10 (the old code fails 2); app paused_menus_test 3/3. Same failures with and without this change: event-wishes (5), event-organizer-access (2), quick-actions stops with an error.

## 2026-12-28 — Terms tick before joining (app only, LOCAL, not committed; also on branch join-terms 46e5692)
- AppTermsCheckbox / AppLegalText (shared/widgets/app_legal_text.dart): above Confirm, above Send Request, and before mobile Verify on a private event (that verify makes the account). The names link to /terms-conditions and /privacy-policy, also on both login screens. Both pages still show the home page.

## 2026-12-28 — Admin portal: compact ad form, active menu entry, Events > Menus removed, delete popup text (pushed 2026-12-28, admin b307d98), admin portal only
- Create / Edit Ad is one view: fields left, preview + position + colours right. A text ad with two buttons needs 650 px of window height (was 1847 px of page). All fields, rules and the saved data are the same. The message about a missing field stands beside Save; its extra toast is gone.
- Sidebar: the open page's entry was marked only on its exact address and in a colour close to the sidebar's. Now also on create / edit / detail pages (longest address wins, then ?page= / ?variant=), solid primary colour with a bar, aria-current, its group open and marked. Entries that share an address: the clicked one is marked. Hover is a lighter wash of the Appearance hover colour.
- Events > Menus is out of the sidebar; the page /admin/menus, its data and both icon pickers stay.
- Delete popups of Leads and Contact no longer say "permanently" (the row is only marked deleted): "This removes the lead from Lead Management. You can't restore it from here."
- Tests, local: ad form in the browser (both types, crop, errors, edit) at 1366x650 / 1366x768 / 1440x900 / 1919x945, sidebar over 179 admin addresses, both popups, tsc + next build OK. Live, view only: ad form at 1366x768 and 1919x945, 10 sidebar pages, both icon pickers, Contact popup. NOT tested: other roles, lead popup on live (no leads there).

## 2026-12-28 — App: Terms / Privacy in Settings, texts without Wishes and Chat, cover text (app only, LOCAL, not committed)
- Settings has Terms & Conditions and Privacy Policy rows; they open the same addresses as the login links (AppLegalText.open).
- About no longer promises wishes or writing to the contact person. The Notifications row and the "Get event updates?" question no longer promise replies. Contact Person shows "Response Time" (a fixed text about the chat) only while Chat is on (`pausedMenus`).
- Event cover "d & Priyadharshi": the words are part of the uploaded picture. A home theme's photo place is tall and narrow, so the picture's sides are cut; the page writes the names itself. No code change: use a cover without words, main subject in the middle. Ordinary photos look right.
- Tests: 387 passed, 2 skipped, the 3 known old files do not load; analyze has no errors in lib. Redmi, .local app + local backend: Settings, About, both links, Contact Person, large text on a small width. Pictures Documents\EventInvite_Portal_Test\2026-12-28_app-3-fixes. NOT tested: live app, iOS, the notification question on the phone.

## 2026-12-29 — Ad Management: phone preview, shorter texts, a transition per ad (backend, admin portal, app)
- Create / Edit Ad: the preview is a phone with the app's Home, the ad at its real place and size (app-banners/_components/phone-preview.tsx; names and events in it are samples). It stays in view while the form scrolls: `data-sticky-side` in the page lifts the overflow of `<main>` in admin/layout.tsx, on such pages only. Each setting is in the card of what it changes: Ad, Text, Background image, Buttons.
- Title 50 characters, description 150 characters and 3 lines (form, API, preview, app). Columns keep their size. An older, longer ad is never cut: it can be switched, moved and edited; only new words must fit. Words too high for the banner are drawn smaller, in the app and the preview.
- `app_banners.transition`: slide (default, as before), fade, zoom, none. It is how that ad comes in; swiping back plays it backwards. Added at server start by ensureAppBanners.js, also to an existing table (sql/20261229-app-banner-transition.sql). The app reads a missing or unknown value as slide; with reduced motion nothing plays by itself.
- App: home_ads.dart. Needs a new build, version code 8 or higher; build 7 keeps sliding and shows two lines of description (one with stacked buttons).
- Tests, local: app-banners 57, leads 60, app home_ads 20, tsc and next build OK, browser create / edit of both types at 1366x768, 1919x945 and 390. Pictures Documents\EventInvite_Portal_Test\2026-12-29_ad-phone-preview. NOT tested: a real phone, S3 upload, other roles, dark mode.

## 2026-12-29 — App 2.1.0+8: ads move by themselves, Report participant, new store pictures (backend, admin portal and client portal pushed 2026-12-29; the app is LOCAL, not committed)
- App Home ads: change every 5 seconds, swipe both ways, a held finger stops them; no dots below. With reduced motion or a screen reader nothing moves by itself.
- **Report participant** (reporting only, no Block). App: ⋮ in Participants and "Report participant" in the details, not on yourself. Reason + optional note (500). `POST /client/events/:id/participants/:participantId/report`, 10 per 15 minutes per person. The reported person is never told and nothing happens to them by itself.
  - Table `participant_reports` (ensureParticipantReports.js at start, sql/20261229-participant-reports.sql, initial_setup.sql): one row per reporter + reported + event; again = counted up and open again. The directory marks your own row `is_me`.
  - Account deletion: reports ABOUT the person are deleted; reports they SENT stay as "Deleted user", without the note.
  - Admin /admin/participant-reports: list, search, reason, Open / Closed, details, close / open again. Permissions participant_reports.view / .edit, given to no role yet (Super Admin has them). No bell for a new report.
  - Not covered: family members and the contact person (typed by the host, no account behind them), and the organizer screens.
- Client portal: a saved invitation picture is drawn at the card's own size (sharper). Saved cards keep their picture until saved again.
- Order: backend first (makes the table), then the portals, then build 8 to testers. With the old backend Report says "This person cannot be reported right now".
- Tests, local: participant-reports 48, account-deletion 77, client-delete-account 20, access-control 155, leads 60; app 417 passed, 2 skipped, the 3 known old files do not load; admin tsc + next build OK, page in the browser at 1440 and 375; Report on the Redmi with the new and an old backend. NOT tested: live, a role other than Super Admin in the browser, iOS.

## 2026-12-29 — Public site: line about participant reports (delete-account live; Privacy Policy still to do)
- Line approved by Jamal: "Reports you send about another participant (reason and note) are seen only by our staff. If you delete your account, the report may stay without your name and note." Checked against participantReport routes / service and accountErasure.service.js: true.
- /delete-account: added under "What is kept" (delete-account-section.tsx, public site commit a80ec03, pushed). Live page checked at 1440 and 390.
- /privacy-policy: NOT changed. Its text is a website builder page in the live database, not in the repo. To do in the builder (page id 7): add the line as the last bullet of section 10, "What may stay". Use the HTML source view: the visual editor rewrites the page's HTML as soon as it opens. The effective date (28 December 2026) stays unless Jamal decides otherwise. An agent's save was blocked by the permission check on 2026-12-29; nothing was saved.
- Tests: tsc and next build OK. The public site has no lint setup.

## 2026-12-29 — Live database: old accounts and events removed, two new clients and events made
- Cleanup (approved by Jamal): 53 accounts and 34 events deleted; only the Play review data stays (clients 97 and 98, event 64). Backup before it, on the server: ~/db-backups/event_v2_20261229_104713_before-account-cleanup.sql.gz. The leads and 2 sales enquiries were kept, without their account link. The image files of deleted events are still in S3.
- Made by script straight in the database, so no welcome or "event created" email went out:
  - Client 104 "Jamal" owns event 67 "Harish & Divya Wedding", 2027-02-14. Client 105 "Ismail" owns event 68 "Surya & Keerthi Wedding", 2027-03-07. Both private, plan 11 Premium, booking amount 0, marked free.
  - Account 106 "Arun Kumar": guest of 67, participant of 68. Account 107 "Priya Raman": participant of 67, guest of 68. Their mobile numbers are dummies: never send to them.
- Clients 104 and 105 have a password nobody knows: they use Forgot password. 106 and 107 sign in to the app with an email code.
- Both dates are outside the configured availability (live is open only until 2026-12-31), so the booking check was skipped. Guest rows and the two answers are dated one day back, so the 20:00 summary emails do not go out for them.
- Found, not fixed: Edit Event > Invitation Card > Save (client portal) leaves the page before the card picture is made, so invitation_image is not stored. The Customize step of Send Invitation does store it; the two cards were made there. Nothing was sent.
- NOT tested: a real email code, the phone app, Forgot password with a real email.

## 2026-12-29 — Organizer app "Event Studio": email sign-in, events from a booked date (backend pushed 2026-12-29; app is a LOCAL commit, no GitHub repo)
- Backend: `/login/email/*` accepts `login_as: organizer` for an active account that owns an event, has a reserved booking or an active plan. Everyone else: 403. Such a session never gets contact-person events (`client_sessions.mobile_unproved`), also in the QR scan. Two-step accounts are still refused. No schema change.
- App (`Event_Organizer_Mobile_App`): name Event Studio, new logo, Mobile / Email sign-in with a working resend, + makes an event from a booked date and sends `booking_id`, Social Wall removed (its menu is dropped if the API sends it).
- Found, not fixed: a booked date that is no longer open in Availability cannot become an event ("not configured for event booking"); the server does not check the booking's end date.
- Tests: organizer-email-login 45 (new), client-email-login 60, access-control 155, account-deletion 77, play-review-login 58. App run on an emulator with the local backend: email code to a created event.

## 2026-12-30 — Organizer app "Event Studio" 1.0.0+2 (app only, LOCAL commit; no backend change)
- Sign-in opens on Email, Mobile is the second tab. Terms & Conditions and Privacy Policy open the website pages and never tick the box.
- Plan on Home and Profile comes from `GET /client/billing/event-plans` (plan per event / booked date): coming events first, then the account's plan, then the last finished event. "No plan" only when there is none; a failed request says "Plan not available". Without an account plan, Profile no longer shows "Unlimited" events.
- Also fixed: Home tiles cut off on 320 wide phones, dead call and contact buttons on Event Info / Directions / Share Venue, Android backup of app data off, request logging off by default in release builds.
- APK: 20261229_Event_Studio_V2_build2.apk (version code 2, debug key, live API). Installs over build 1.
- Found, not fixed: the server's answer to an unknown email says "Please sign in with your mobile number", but mobile codes are off on live.
- Tests: analyze 73 (as before), 104 passed (73 before). Emulator: release build on live up to the unknown-email message; signed-in pages on a debug build with the local backend. NOT tested: a real sign-in on live, a real phone, iOS.

## 2026-12-30 — Organizer app "Event Studio" builds 3 and 4 (app only, NOT committed; no backend change)
- Build 3: My Events > an event opens the home page guests see, drawn from the App Studio theme of `GET /client/events/:id/app-theme`, view only, with the participant app's components (`packages/eventinvit_ui`, copied). No theme, or it cannot be loaded = Event Details. Organizer's tools stay in Home > Quick Actions. Wishes and Chat are left out, as for participants. Maps key is in android/local.properties (git-ignored).
- Build 4: Directions and Share Venue use the event's own pin, address and map link; the V1 sample (Mumbai map, route steps, 24 min, 7.8 km, sample link) is gone and the second Directions page is deleted. No pin = no map, with a message. Guest-view pages (Directions, Share, Agenda, Event Info, Downloads) have no organizer bar. Quick Actions > RSVP has Confirmed and Pending, each opens the RSVP List on that filter. Participant Details shows "14 Feb 2027, Sunday • 09:00 AM Onwards".
- APK: 20261230_Event_Studio_V2_build4.apk (version code 4, debug key, live API), installed on the Redmi over build 3; still signed in.
- Tests: analyze 73 (as before), 174 passed, 1 skipped. Redmi on live, view only: all pages above. Pictures Documents\EventInvite_Portal_Test\2026-12-30_event-studio-build4.
- Maps were blank in build 4 (FIXED later on 2026-12-30 by the key settings in Google Cloud, see build 5). Google answered "Authorization failure" (INVALID_ARGUMENT) for com.eventinvite.organizer.v2 with the debug SHA-1, also at 10:32 after Jamal added the app to the key. Same key as the participant app.
- Found, not fixed: Share Venue's app buttons only show "Sharing via ..." and share nothing; Share by Link / QR end on a sample "Invitation Viewed" page (Rajesh Kumar, Mumbai); Downloads is sample data; "Distance from you" is a straight line. NOT tested: Call, Start Navigation, Copy Link, an event without a pin on the phone, iOS.

## 2026-12-30 — Organizer app "Event Studio" build 5 (app only, NOT committed; no backend change)
- Share Venue: WhatsApp, Instagram, Telegram, SMS, Email, X and More open with the event's own text (names, date, venue, address, map link). Facebook takes only the map link. QR Code shows a code for the map link. A missing app is said. The Share Venue button opens the share sheet (it only copied the link before).
- The made-up "Invitation Viewed" page (Rajesh Kumar, Mumbai) was in seven old mock pages that nothing opened; they and their six routes are deleted. The Share It flow stays. Its last page says "Invitation Ready!" and that it is sent once Send is tapped, not "has been sent": the app cannot know.
- SMS uses Android's own message text field (MainActivity `sms`): with an `sms:` link the Redmi's message app cut the text at "&".
- APK: 20261230_Event_Studio_V2_build5.apk (version code 5, debug key, live API), installed on the Redmi over build 4; still signed in.
- Maps load on the Redmi (Directions and Share Venue).
- Tests: analyze 73 (as before), 186 passed, 1 skipped (test/widget/share_channels_test.dart is new).
- Redmi, nothing sent: Email, More, Copy Link, QR Code work; WhatsApp, Facebook, Instagram and Telegram say "not installed" (they are not on the phone; Jamal accepts this). Pictures Documents\EventInvite_Portal_Test\2026-12-30_event-studio-build5.
- NOT checked on the phone: SMS after its fix, the text in X (not installed, so it opens x.com in the browser, which went to sign-in and said "Something went wrong"), the Share It pages (tests only), the app buttons with those apps installed, scanning the QR, iOS.
- Found, not fixed: Share It sends a link https://eventinvit.com/e/<names>; no page exists behind it (Jamal chose to show it, 2026-10-26) and our domain is eventinvit.in. The participant app's Share Venue has the same dead buttons.

## 2026-12-30 — Organizer app "Event Studio": GitHub repo, build 6 with the real invitation link (app only, no backend change)
- Repo made by Jamal: Raiyaan-Infotech/Event_Studio_V2. Builds 3 to 5 pushed to main as dbac808.
- Share It sent https://eventinvit.com/e/<names>, which is not our domain. Now https://client.eventinvit.in/e/<qr token>, the page the invitation emails already use (www.eventinvit.in/e/... is a 404). Without the event's code nothing is shared and the app says so.
- Edit Event > Event Link shows the same link and Copy works (it said "coming soon").
- APK: 20261230_Event_Studio_V2_build6.apk (version code 6, debug key, live API), on the Redmi. Tests: analyze 73, 187 passed, 1 skipped. Checked: Share It > Share the Link on the Redmi, and that link in a browser at 390 shows Harish & Divya. NOT checked on the phone: Edit Event > Event Link, sharing to an app.
- Found, not fixed: the invitation page tells the guest to scan the QR with the app, which a guest who opened the link on that same phone cannot do.
## 2026-12-30 — WhatsApp invitations through MSG91 (backend + client portal, LOCAL ONLY: not committed, not pushed, no real message sent)
- Send Invitation > WhatsApp uses the approved template event_invitation_v1 (language en). Header = invitation card, else cover photo; neither = refused before anything is saved. Its button is https://client.eventinvit.in/e/{{1}}, so it opens each event's own invitation (read from MSG91, template not changed).
- New: whatsappInvitation.service.js, table whatsapp_messages (one row per accepted message, no phone number, for counting per event later), msg91_configs.whatsapp, invitation_sends.provider. Added on server start (ensureWhatsappInvitations.js, SQL 20261230-whatsapp-invitations.sql). Applied to the local DB only.
- Switch, off by default: PUT /api/v1/msg91-config/whatsapp {"invitations_enabled":true}. Off = the portal says "Coming soon". No toggle in the admin portal yet. MSG91_INVITATIONS_ENABLED=false in .env always wins; a development computer needs =true as well.
- Guests without a valid number are skipped and shown. Status is Sent or Failed with the reason; Delivered / Read are not known until a webhook exists (part 2: MSG91's docs do not give the exact event names). Old "Recorded" WhatsApp rows have no provider and cannot be sent or resent.
- Share Event, Guests and RSVPs > Send Invitation by WhatsApp still only record a row and send nothing.
- Tests: whatsapp-invitation 46, invitation-send-once 28, message-escaping 19, msg91-whatsapp-otp 32, account-deletion 77, client-delete-account 20, all passed. client-messages: 15 checks pass, then its own cleanup stops with an SQL error; not checked whether that is older. Wizard in the browser at 1440 and 390 with MSG91 stubbed: 21 checks passed. Pictures Documents\EventInvite_Portal_Test\2026-12-30_whatsapp-invitation.
- After those pictures: the preview now greets a guest who can get WhatsApp (tsc, eslint and build only, not opened in the browser again).
- NOT tested: a real message, how WhatsApp crops the card, MSG91's real answer, the live balance.
- Found, not fixed: on a phone the five step names of the wizard overlap (all channels).

## 2026-12-30 — WhatsApp invitations: Clicked
- Live: WhatsApp invitations (admin MSG91 page > WhatsApp Invitations switch). First real send worked (Jamal checked).
- View Invitation link = event token + `~` + the guest's signed code; the public page reports the tap = Clicked and Opened. Template unchanged. Invitations sent before this have no code and stay uncounted.
- Next: Delivered / Opened from an MSG91 webhook (needs one real report to see its format).

## 2026-12-30 — Clients apart from participants: website_clients.is_client
- Why: clients and participants share website_clients, and Admin -> Clients guessed who is a client. Guests 106 / 107, made by hand with source admin, got through; the counts had no filter at all.
- 1 = client: organizer signup, added by an admin, Google / Facebook signup, or the first event (draft too) or booking (hooks in models/index.js). 0 = joined by QR, email or first app login. Not writable from a request, never set back to 0. A date request alone does not set it.
- Admin -> Clients list and counts use it. Reading one account by id still works for everybody.
- Added on server start (ensureIsClient.js, SQL 20261230-website-client-is-client.sql); older accounts are marked once (data_migrations). An account made by script for a client must set is_client: true.
- Tests: client-or-participant 24; related suites as before (client-billing 9 fails, event-organizer-access and event-organizer-link fail the same on the old code).

## 2026-12-30 — Participant reports: the organizer acts too (backend + both portals)

- Organizer: event > Participants > Reports tab (`participant-reports.tsx`). `GET /client/events/:id/participant-reports`, `PATCH .../:reportId/status`. Block is the existing `PUT /client/participants/:id`.
- Super Admin: `PATCH /participant-reports/:id/block` (participant_reports.edit), event only, centre popup.
- One status and one block for both sides. Reports about the organizer or contact person go to Super Admin only; the organizer never gets the reporter's name.
- No table change: `closed_by` NULL + `closed_at` = closed by the organizer; a staff block has the reason prefix "EventInvit team: " and an activity log line.
- Fixed: report times were written in the computer's own time zone (5:30 ahead on an IST computer); now UTC.
- A report of a deleted event offers no block.
- Test: `node tests/participant-report-flow.test.js`. event-family and event-organizer-access were out of date (host picked as the participant; removed account link) and pass again.

## 2026-12-31 — View Invitation page: new design live, organizer contact added (backend + client portal)
- New design (client de98d1d) is live. Under the QR: "Need help? Contact the organizer" with the name, phone (tap to call) and email of the event's contact person. Jamal's decision; anybody with the invitation link can read them.
- `POST /public/events/qr/resolve` now also returns `organizer_contact` {phone, email}, or null when the event has neither (the card is then hidden). Not in `publicEvent`: the signed-in scan and the other readers still get no contact.
- Google Play is in closed testing: Download shows "not found" to anybody who is not a tester.
- Tests: event-qr 18, access-control 155, event-join-rsvp 27; page in the browser at 320, 390, 1280 and as iPhone. NOT tested: a real phone.
