const crypto = require('crypto');
const { Sequelize, InvitationSend } = require('../models');
const { publicApiBase } = require('../utils/configFields');

const { Op } = Sequelize;

/**
 * Invitation History (part 2, 2026-12-15) — Opened / Clicked per invitation_sends row.
 *
 *  - Email: a 1x1 picture at the end of the mail = opened; every link goes
 *    through /public/invite-track/c/… first = clicked (and opened).
 *  - In App: the guest reading it (clientNotification.markRead) = opened; the
 *    button tapped (the app posts /public/invite-track) = clicked.
 *  - WhatsApp: the View Invitation button opens the public invitation page with the
 *    guest's token at the end of the link; the page posts /public/invite-track = opened and clicked.
 *  - Push: the push tapped (the app posts /public/invite-track) = opened and clicked.
 *
 * A row is named by a signed token `<id>.<sig>` so a guest's mail or phone can
 * report without a login, and nobody can mark rows they were not sent.
 * Times are kept from the FIRST open / click.
 */

// No built-in fallback: a public default would let anyone forge tracking tokens.
const secret = () => {
    const value = process.env.INVITE_TRACK_SECRET || process.env.ACCESS_TOKEN_SECRET;
    if (!value) throw new Error('INVITE_TRACK_SECRET / ACCESS_TOKEN_SECRET is not set');
    return value;
};
const sign = (text) => crypto.createHmac('sha256', secret()).update(String(text)).digest('base64url').slice(0, 22);

const tokenFor = (id) => `${Number(id)}.${sign(`inv:${Number(id)}`)}`;

/** The row id a token names, or null when it was not signed here. */
const idFromToken = (token) => {
    const m = /^(\d{1,10})\.([A-Za-z0-9_-]{22})$/.exec(String(token || ''));
    if (!m) return null;
    const want = Buffer.from(sign(`inv:${m[1]}`));
    const got = Buffer.from(m[2]);
    return want.length === got.length && crypto.timingSafeEqual(want, got) ? Number(m[1]) : null;
};

const base = () => `${publicApiBase()}/api/v1/public/invite-track`;
const openUrl = (id) => `${base()}/o/${tokenFor(id)}.gif`;
/** The link a guest clicks: comes back here, then goes on to `url` (signed, so it is no open redirect). */
const clickUrl = (id, url) => {
    const t = tokenFor(id);
    return `${base()}/c/${t}?u=${encodeURIComponent(url)}&s=${sign(`${t}|${url}`)}`;
};
const clickTarget = (token, url, s) => (/^https?:\/\//i.test(String(url || '')) && sign(`${token}|${url}`) === s ? url : null);

/** Every http(s) link of a mail through the click tracker, and the open picture at the end. */
const instrumentEmail = (html, id) => {
    const linked = String(html || '').replace(/href="(https?:\/\/[^"]+)"/gi, (all, url) => {
        const real = url.replace(/&amp;/g, '&');
        return `href="${clickUrl(id, real).replace(/&/g, '&amp;')}"`;
    });
    const pixel = `<img src="${openUrl(id)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;opacity:0">`;
    return /<\/body>/i.test(linked) ? linked.replace(/<\/body>/i, `${pixel}</body>`) : `${linked}${pixel}`;
};

const OPENABLE = ['sent', 'delivered'];
/** First open only. Returns true when this call stamped it. */
const markOpened = async (id) => {
    if (!id) return false;
    const [n] = await InvitationSend.update(
        { opened_at: new Date() },
        { where: { id, opened_at: null, status: { [Op.in]: OPENABLE } } },
    );
    return n > 0;
};
/** A click is an open too. */
const markClicked = async (id) => {
    if (!id) return false;
    await markOpened(id);
    const [n] = await InvitationSend.update(
        { clicked_at: new Date() },
        { where: { id, clicked_at: null, status: { [Op.in]: OPENABLE } } },
    );
    return n > 0;
};

module.exports = { tokenFor, idFromToken, openUrl, clickUrl, clickTarget, instrumentEmail, markOpened, markClicked };
