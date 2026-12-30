const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const path = require('path');
const cookieParser = require('cookie-parser');
const compression = require('compression');
const errorHandler = require('./middleware/errorHandler');
const bodyTransform = require('./middleware/bodyTransform');
const logger = require('./utils/logger');
const { urlForLog } = require('./utils/logPrivacy');

const app = express();

/*
 * Behind ONE reverse proxy (Nginx on EC2, Render's router on Render): take the
 * visitor's real IP from X-Forwarded-For. Without this every request looked like
 * 127.0.0.1, so the login / OTP rate limits were one shared bucket for all users
 * and logs / sessions stored the proxy's IP. The number = proxy hops we trust;
 * never `true` (that trusts any forged header). TRUST_PROXY=0 turns it off.
 */
app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 1));

// Middleware
app.use(compression());
app.use(helmet({ crossOriginResourcePolicy: false }));
app.use(cookieParser());
const ALLOWED_ORIGINS = (process.env.FRONTEND_URL || 'http://localhost:3000,http://localhost:3001')
  .split(',')
  .map(o => o.trim());

// `/api/v1/public/*` is the tenant public-site read model plus its signup,
// newsletter and contact forms. Every tenant site gets its own subdomain or
// custom domain, so the set of legitimate browser origins is open-ended and an
// env whitelist can never enumerate it — each new customer domain would be
// blocked until someone remembered to add it. Those routes are unauthenticated
// and touch no cookies (nothing under /public calls res.cookie; the vendor
// client login hands its token back in the response body), so they are served
// with permissive, credential-less CORS.
//
// Everything else keeps the strict credentialed whitelist — that is what
// carries the admin, vendor and staff JWT cookies, and `credentials: true`
// with a reflected origin is only safe against a closed list.
// EXCEPTION to the above: the website-client auth endpoints DO set cookies —
// they issue the client-portal session. A credential-less, wildcard-origin
// response makes the browser discard Set-Cookie silently, so these few paths
// must go through the credentialed whitelist instead.
//
// LIMITATION, stated rather than hidden: that whitelist cannot enumerate
// open-ended tenant domains, so this works for the origins in FRONTEND_URL
// (the public site and the portal on localhost today) and NOT for a customer's
// own custom domain. When tenant domains need it, the answer is the handoff
// token already in utils/jwt.js — log in on the tenant origin, redirect to the
// portal's own origin, exchange it for a session there — not reflecting an
// arbitrary origin with credentials: true, which is what that combination
// makes unsafe.
const COOKIE_BEARING_PUBLIC_PATHS = [
  '/api/v1/public/website-clients/login',
  // The 2FA login challenge's second leg. It sets the SAME session cookies as
  // `login` above the moment the code verifies — missed here, the browser's
  // `credentials: 'include'` fetch is silently rejected against the wildcard
  // CORS response below (`origin: '*'` cannot combine with credentials), which
  // surfaces to the visitor as a generic "Could not reach the server."
  '/api/v1/public/website-clients/login/2fa/verify',
  // Mobile-number sign-in (the Mobile tab on the portal's /login): the verify
  // leg sets the same session cookies. The request leg sets none and stays public.
  '/api/v1/public/website-clients/login/otp/verify',
  '/api/v1/public/website-clients/logout',
];

const isPublicSiteRoute = (req) =>
  req.path.startsWith('/api/v1/public/') && !COOKIE_BEARING_PUBLIC_PATHS.includes(req.path);

app.use(cors((req, cb) => {
  if (isPublicSiteRoute(req)) {
    return cb(null, { origin: '*', credentials: false });
  }
  const origin = req.headers.origin;
  if (!origin || ALLOWED_ORIGINS.includes(origin)) {
    return cb(null, { origin: true, credentials: true });
  }
  // 403, not 500: the request is refused on purpose, before any route runs (this
  // refusal is also what stops a cross-site form post from using the cookies).
  cb(require('./utils/apiError').forbidden('This website is not allowed to call the API.'));
}));
morgan.token('url', (req) => urlForLog(req.originalUrl || req.url));
app.use(morgan('dev'));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(bodyTransform);

// Static files
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

// Browser caching for reads (performance, 2026-12-04).
//  - Every GET: "private, no-cache" = the browser keeps a copy but asks first; Express's ETag
//    then answers 304 Not Modified with no body when nothing changed. Never stale.
//  - Reference data only admins change (locations, fonts, decorations, templates, plans,
//    badges), when asked by the client portal (client.*): kept 5 minutes with no request.
//    The admin portal always revalidates, so an admin sees an edit at once.
// Every ApiResponse carries "timestamp": now, so two identical answers never had the same ETag
// and a 304 was impossible. Hash the body WITHOUT that field (the field itself stays).
const etagOf = require('etag');
app.set('etag', (body) => {
    const text = Buffer.isBuffer(body) ? body.toString('utf8') : String(body);
    return etagOf(text.replace(/"timestamp":"[^"]*"/, ''), { weak: true });
});
const REFERENCE_READS = /^\/(locations|template-fonts|decorations|frame-styles|event-templates|home-screen-templates|plan-badges|client\/splash-screens\/decorations|client\/billing\/plans)(\/|$)/;
app.use('/api/v1', (req, res, next) => {
    if (req.method !== 'GET') return next();
    // Only the client portal (client.*) gets the 5-minute reuse; admin, local dev and anything
    // else always revalidate, so an edit is never hidden behind a cached copy.
    const fromClientPortal = /^https?:\/\/client\./i.test(req.get('origin') || req.get('referer') || '');
    const reference = REFERENCE_READS.test(req.path);
    res.set('Cache-Control', reference && fromClientPortal ? 'private, max-age=300' : 'private, no-cache');
    if (reference) res.vary('Origin');
    next();
});

// Routes
app.use('/api/v1/auth', require('./routes/auth.routes'));
app.use('/api/v1/users',       require('./routes/user.routes'));
app.use('/api/v1/roles', require('./routes/role.routes'));
app.use('/api/v1/permissions', require('./routes/permission.routes'));
app.use('/api/v1/modules', require('./routes/module.routes'));
app.use('/api/v1/companies', require('./routes/company.routes'));
app.use('/api/v1/settings', require('./routes/setting.routes'));
app.use('/api/v1/locations', require('./routes/location.routes'));
app.use('/api/v1/languages', require('./routes/language.routes'));
app.use('/api/v1/currencies', require('./routes/currency.routes'));
app.use('/api/v1/media', require('./routes/media.routes'));
app.use('/api/v1/translations', require('./routes/translation.routes'));
app.use('/api/v1/translation-keys', require('./routes/translationKey.routes'));
app.use('/api/v1/email-configs', require('./routes/emailConfig.routes'));
app.use('/api/v1/push-notification-configs', require('./routes/pushNotificationConfig.routes'));
app.use('/api/v1/msg91-config', require('./routes/msg91Config.routes'));
app.use('/api/v1/whatsapp-config', require('./routes/whatsappConfig.routes'));
app.use('/api/v1/email-templates', require('./routes/emailTemplate.routes'));
app.use('/api/v1/activity-logs', require('./routes/activityLog.routes'));
app.use('/api/v1/approvals', require('./routes/approval.routes'));
app.use('/api/v1/color-palettes', require('./routes/colorPalette.routes'));
app.use('/api/v1/vendors', require('./routes/vendor.routes'));
app.use('/api/v1/menus', require('./routes/menu.routes'));
// Menu Management
app.use('/api/v1/event-categories', require('./routes/eventCategory.routes'));
app.use('/api/v1/event-menus', require('./routes/eventMenu.routes'));
// Event Availability - daily event limits per date (super admin).
app.use('/api/v1/event-availability', require('./routes/eventAvailability.routes'));
app.use('/api/v1/notification-categories', require('./routes/notificationCategory.routes'));
app.use('/api/v1/notification-templates', require('./routes/notificationTemplate.routes'));
// The two dropdowns on the mobile app's guest registration form, per category.
// Admin-managed rather than hardcoded: a hardcoded list in a Flutter build can
// only be changed by shipping through app-store review.
app.use('/api/v1/guest-relationship-options', require('./routes/guestRelationshipOption.routes'));
app.use('/api/v1/guest-food-preference-options', require('./routes/guestFoodPreferenceOption.routes'));
// Menu Management → Responsibilities (Contact Person, per event category).
app.use('/api/v1/event-responsibilities', require('./routes/eventResponsibility.routes'));
// Invitation templates — the super admin's Create Template wizard
app.use('/api/v1/event-templates', require('./routes/eventTemplate.routes'));
// The DESIGN family a template or frame belongs to (Elegant, Floral, Minimal).
// NOT /event-categories, which is what kind of EVENT something is.
app.use('/api/v1/template-categories', require('./routes/templateCategory.routes'));
// Uploaded border / frame artwork, classified by a template category.
app.use('/api/v1/frame-styles', require('./routes/frameStyle.routes'));
app.use('/api/v1/home-screen-templates', require('./routes/homeScreenTemplate.routes'));
// Admin → App Studio (2026-12-18): mobile app screens built in the admin portal.
app.use('/api/v1/app-studio-themes', require('./routes/appStudioTheme.routes'));
// …and its asset library: fonts, icon libraries, colour palettes, components (2026-12-22).
app.use('/api/v1/app-studio-fonts', require('./routes/appStudioAssets.routes').fonts);
app.use('/api/v1/app-studio-icon-sets', require('./routes/appStudioAssets.routes').iconSets);
app.use('/api/v1/app-studio-palettes', require('./routes/appStudioAssets.routes').palettes);
app.use('/api/v1/app-studio-components', require('./routes/appStudioAssets.routes').components);
// …and the project library ZIP that fills it (2026-12-23).
app.use('/api/v1/app-studio-library', require('./routes/appStudioLibrary.routes'));
// Ad Management (2026-12-28): the ads of the mobile app's Home carousel.
app.use('/api/v1/app-banners', require('./routes/appBanner.routes'));
app.use('/api/v1/home-screen-categories', require('./routes/homeScreenCategory.routes'));
// Ornament images placed inside a template — corners, dividers, tops.
app.use('/api/v1/decorations', require('./routes/decoration.routes'));
// Fonts the admin adds for templates (upload or link); `/:id/file` is public.
app.use('/api/v1/template-fonts', require('./routes/templateFont.routes'));
app.use('/api/v1/plan-types', require('./routes/planType.routes'));
app.use('/api/v1/subscription-plans', require('./routes/subscriptionPlan.routes'));
app.use('/api/v1/plan-badges', require('./routes/planBadge.routes'));
// People who signed up on a tenant's public website. The public signup
// endpoint lives under /api/v1/public — everything here is admin-only.
app.use('/api/v1/website-clients', require('./routes/websiteClient.routes'));
// Client portal — requires a signed-in website client (see websiteClientAuth).
app.use('/api/v1/client', require('./routes/clientPortal.routes'));
// Lead Management (2026-12-28): enquiries from the mobile app + their follow-up calendar.
app.use('/api/v1/leads', require('./routes/lead.routes').messages);
app.use('/api/v1/lead-follow-ups', require('./routes/lead.routes').followUps);
// Reports about participants, sent from the mobile app (2026-12-29).
app.use('/api/v1/participant-reports', require('./routes/participantReport.routes'));
// Organizer Support (2026-12-30): chat with the organizers who use Event Studio.
app.use('/api/v1/organizer-support', require('./routes/organizerSupport.routes').admin);
// Public website contact form: messages + follow-up calendar (2026-12-23).
app.use('/api/v1/contact-messages', require('./routes/contactMessage.routes').messages);
app.use('/api/v1/contact-follow-ups', require('./routes/contactMessage.routes').followUps);
app.use('/api/v1/timezones', require('./routes/timezone.routes'));
app.use('/api/v1/public',    require('./routes/public.routes'));
app.use('/api/v1/website-builder', require('./routes/companyWebsiteBuilder.routes'));

// Basic health check
app.get('/health', (req, res) => {
  res.json({ status: 'OK', timestamp: new Date() });
});

// Error Handler
app.use(errorHandler);

module.exports = app;
