const tracking = require('../services/invitationTracking.service');

/**
 * Public, no login (a guest's mail app and phone call these): Invitation History
 * Opened / Clicked. See invitationTracking.service. Never fails loudly — a mail
 * must always get its picture and a click must always reach its page.
 */

// 1x1 transparent GIF.
const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

const open = async (req, res) => {
    const id = tracking.idFromToken(String(req.params.token || '').replace(/\.gif$/i, ''));
    await tracking.markOpened(id).catch(() => {});
    res.set({ 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, no-cache, must-revalidate, private', Pragma: 'no-cache' });
    return res.status(200).send(PIXEL);
};

const click = async (req, res) => {
    const token = String(req.params.token || '');
    const target = tracking.clickTarget(token, req.query.u, req.query.s);
    await tracking.markClicked(tracking.idFromToken(token)).catch(() => {});
    const fallback = require('../services/notificationEmail.service').portalUrl();
    return res.redirect(302, target || fallback);
};

/** The app: `{ token, action: 'open' | 'click' }` (In App button = click, push tap = click). */
const report = async (req, res) => {
    const id = tracking.idFromToken(req.body?.token);
    if (id) {
        if (req.body?.action === 'click') await tracking.markClicked(id).catch(() => {});
        else await tracking.markOpened(id).catch(() => {});
    }
    return res.status(200).json({ success: true });
};

module.exports = { open, click, report };
