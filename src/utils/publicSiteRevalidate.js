const logger = require('./logger');

/**
 * Tells the public site (www.eventinvit.in) to refresh its cached pages after
 * a website-builder save, so the change shows at once (Vercel review 2026-12-19).
 *
 * Needs in .env:
 *   PUBLIC_SITE_REVALIDATE_URL    e.g. https://www.eventinvit.in/api/revalidate
 *   PUBLIC_SITE_REVALIDATE_SECRET the same value as REVALIDATE_SECRET on Vercel
 * Without them this does nothing and the site refreshes on its own timer.
 *
 * Saves often come in bursts (a form saving several sections), so calls wait
 * 2 s and are merged into one. Never throws and never delays the response.
 */
const DELAY_MS = 2000;
let timer = null;

async function fire() {
  timer = null;
  const url = process.env.PUBLIC_SITE_REVALIDATE_URL;
  const secret = process.env.PUBLIC_SITE_REVALIDATE_SECRET;
  if (!url || !secret) return;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'x-revalidate-secret': secret },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) logger.warn(`[publicSiteRevalidate] ${res.status} from ${url}`);
  } catch (err) {
    // Not err.message: for a malformed secret it repeats the header value.
    logger.warn(`[publicSiteRevalidate] ${[err.name, err.cause?.code].filter(Boolean).join(' ')}`);
  }
}

function schedulePublicSiteRevalidate() {
  if (!process.env.PUBLIC_SITE_REVALIDATE_URL || !process.env.PUBLIC_SITE_REVALIDATE_SECRET) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(fire, DELAY_MS);
  if (timer.unref) timer.unref();
}

/**
 * Express middleware: after a successful write (not GET/HEAD), schedule a refresh.
 * Long translate runs schedule their own (websiteBuilderTranslation.controller.js):
 * `finish` never fires when the client has gone.
 */
function revalidatePublicSiteAfterWrite(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.on('finish', () => {
      if (res.statusCode < 400) schedulePublicSiteRevalidate();
    });
  }
  next();
}

module.exports = { schedulePublicSiteRevalidate, revalidatePublicSiteAfterWrite };
