/**
 * Which MENU each part of the event API belongs to (2026-12-24, security review S7), so that the
 * menus the owner allows the contact person (`events.contact_menu_ids`) hold on the server and not
 * only on the screen. Keys are the first path piece: /events/:id/<key> or /<key>/:rowId.
 *
 * OPEN = no additional menu to switch off: the event itself, its contact card, or the caller's own
 * answer. A piece in neither list is REFUSED for a limited contact person, so a new route must be
 * added here (tests/access-control.test.js checks that every route is).
 */
const MENU_OF = {
    gallery: 'gallery',
    agenda: 'agenda',
    'family-members': 'family',
    'family-settings': 'family',
    'live-streams': 'live-streaming',
    'live-stream-types': 'live-streaming',
    'social-links': 'social-links',
    downloads: 'downloads',
    'download-logs': 'downloads',
    nearby: 'near-by',
    'nearby-places': 'near-by',
    'nearby-settings': 'near-by',
    wishes: 'wishes',
    'wish-settings': 'wishes',
    'wish-filter': 'wishes',
    'wish-threads': 'wishes',
    'wish-comments': 'wishes',
    'contact-chats': 'chat',
    participants: 'participants',
    'participant-settings': 'participants',
    'participant-reports': 'participants',
    attendance: 'participants',
    scan: 'participants',
    rsvps: 'rsvp',
    'rsvp-settings': 'rsvp',
    'rsvp-board': 'rsvp',
};

const OPEN = new Set([
    '', // the event itself
    'app-theme', 'my-rsvp', 'my-contact-chat', 'wishlist', 'invitation-image',
    // The contact card; the two "contact-" lists are the owner's alone and refuse by themselves.
    'organizer-contact', 'contact-menus', 'contact-responsibilities',
    // Notifications is a Home shortcut, not an event menu: Menu Config never lists it.
    'notifications', 'event-notifications', 'push-audiences', 'notification-templates',
    // Splash Screens is a Default menu, read by everybody who opens the event.
    'splash-screens',
    // The create-event form's catalogue.
    'event-options',
]);

module.exports = { MENU_OF, OPEN };
