/**
 * The mobile a participant typed when joining by email (2026-12-24) is not proven, so it sits in
 * `event_participants.unverified_mobile`. `mobile` stays what every look-up in the system trusts:
 * a number typed by a stranger must never open, link to or merge with somebody else's entry.
 * The organizer still needs to read it, so the organizer's screens show it through this file.
 */
const digits = (v) => String(v ?? '').replace(/\D/g, '');

/** What the organizer sees. */
const shownMobile = (p) => p.mobile || p.unverified_mobile || null;

/** True when that number is only what the participant typed. */
const isUnverified = (p) => !p.mobile && Boolean(p.unverified_mobile);

/**
 * An organizer's edit form sends back every field it was shown. Saving a table number must not
 * turn the typed number into a trusted one, so it is dropped here unless it was changed.
 */
const withoutUnverifiedMobile = (p, body = {}) => {
    if (!isUnverified(p)) return body;
    const sent = digits(body.mobile);
    if (sent && sent.slice(-10) !== digits(p.unverified_mobile).slice(-10)) return body;
    const { mobile, dial_code, ...rest } = body;
    return rest;
};

module.exports = { shownMobile, isUnverified, withoutUnverifiedMobile };
