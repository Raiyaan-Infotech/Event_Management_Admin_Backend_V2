const express = require('express');
// multer + a check that each file's content matches its type (utils/safeMulter.js, 2026-12-18).
const multer = require('../utils/safeMulter');
const router = express.Router();
const controller = require('../controllers/clientPortal.controller');
const { authLimiter } = require('../middleware/rateLimit');
const eventController = require('../controllers/clientEvent.controller');
const guestController = require('../controllers/clientGuest.controller');
const billingController = require('../controllers/clientBilling.controller');
const preferencesController = require('../controllers/clientPreferences.controller');
const messageController = require('../controllers/clientMessage.controller');
const rsvpController = require('../controllers/clientRsvp.controller');
const participantController = require('../controllers/clientParticipant.controller');
const participantSettingsController = require('../controllers/clientParticipantSettings.controller');
const guestProfileController = require('../controllers/clientGuestProfile.controller');
const securityController = require('../controllers/clientSecurity.controller');
const deviceController = require('../controllers/clientDevice.controller');
const splashController = require('../controllers/clientSplashScreen.controller');
const galleryController = require('../controllers/clientGallery.controller');
const galleryService = require('../services/clientGallery.service');
const galleryAlbumController = require('../controllers/clientGalleryAlbum.controller');
const galleryAlbumService = require('../services/clientGalleryAlbum.service');
const agendaController = require('../controllers/clientAgenda.controller');
const rsvpBoardController = require('../controllers/clientRsvpBoard.controller');
const liveStreamController = require('../controllers/clientLiveStream.controller');
const liveStreamService = require('../services/clientLiveStream.service');
const socialLinkController = require('../controllers/clientSocialLink.controller');
const socialLinkService = require('../services/clientSocialLink.service');
const downloadController = require('../controllers/clientDownload.controller');
const downloadService = require('../services/clientDownload.service');
const familyController = require('../controllers/clientFamily.controller');
const wishController = require('../controllers/clientWish.controller');
const nearbyController = require('../controllers/clientNearby.controller');
const nearbyPlaceController = require('../controllers/clientNearbyPlace.controller');
const wishService = require('../services/clientWish.service');
const organizerContactController = require('../controllers/clientOrganizerContact.controller');
const agendaService = require('../services/clientAgenda.service');
const eventNoticeController = require('../controllers/clientEventNotification.controller');
const eventNoticeService = require('../services/clientEventNotification.service');
const pushAudienceController = require('../controllers/clientPushAudience.controller');
const guestRegistrationController = require('../controllers/guestRegistration.controller');
const eventNotificationTemplateController = require('../controllers/clientEventNotificationTemplate.controller');
const { isWebsiteClientAuthenticated } = require('../middleware/websiteClientAuth');
const { codeLimiter, mobileCodeLimiter, deletionCodeLimiter, leadLimiter, reportLimiter } = require('../middleware/rateLimit');
const { eventOrganizerAccess } = require('../middleware/eventOrganizerAccess');

/**
 * Client portal API — everything here requires a signed-in website client.
 *
 * Mounted at /api/v1/client. Deliberately separate from the admin routes: a
 * client must never reach /event-categories directly, because that endpoint is
 * the whole catalogue rather than what their plan allows.
 */
router.use(isWebsiteClientAuthenticated);
// An event's organizer manages it as its owner would — see the middleware.
// Directly after authentication, so every route below is covered.
router.use(eventOrganizerAccess);

router.get('/me', controller.me);
// Organizer Support (2026-12-30): the organizer's own chat with the EventInvit team.
router.use('/support-chat', require('./organizerSupport.routes').client);

// Ads on the mobile app's Home (2026-12-28): active ones only, in order.
router.get('/app-banners', require('../controllers/appBanner.controller').forApp);
// The enquiry form an ad opens: a participant who wants an event of their own.
const leadController = require('../controllers/lead.controller');
router.get('/lead-options', leadController.formOptions);
router.post('/leads', leadLimiter, leadController.submit);

// Scan QR + My Favourites (2026-10-28) — the caller's own QR, what a scanned
// code is (event / person), and the people saved from scans.
const qrScanController = require('../controllers/clientQrScan.controller');
router.get('/me/qr', qrScanController.myQr);
router.post('/qr/scan', qrScanController.scan);
router.get('/favourites', qrScanController.listFavourites);
router.put('/favourites/:id', qrScanController.setFavourite);
// Organizer scan for ONE event — /events/:id/… so eventOrganizerAccess lets
// the organizer / contact person act as the owner.
router.post('/events/:id/scan/participant', qrScanController.lookupParticipant);
router.post('/events/:id/participants/:participantId/check-in', qrScanController.checkIn);
// Event Attendance (client portal → QR Code, 2026-11-16): the list of check-ins + Verify /
// Mark Attendance by the organizer. /events/:id/… → organizer / contact person act as owner.
const attendanceController = require('../controllers/clientAttendance.controller');
router.get('/events/:id/attendance', attendanceController.list);
router.post('/events/:id/attendance/bulk', attendanceController.bulk);
router.get('/events/:id/attendance/:participantId', attendanceController.getOne);
router.post('/events/:id/attendance/:participantId/verify', attendanceController.verify);
router.post('/events/:id/attendance/:participantId/mark', attendanceController.mark);
// Files Downloaded (client portal → QR Code, 2026-11-16): who downloaded which file (event_download_logs).
const downloadLogController = require('../controllers/clientDownloadLog.controller');
router.get('/events/:id/download-logs', downloadLogController.list);
router.get('/events/:id/download-logs/participants/:participantId', downloadLogController.participantHistory);
router.delete('/events/:id/download-logs/participants/:participantId', downloadLogController.removeParticipant);

// Self-service account management. No id parameter anywhere: each acts on the
// session's own client, so none of them can be aimed at another account.
router.put('/me', controller.updateMe);
// Change or confirm the mobile number: a code to that number, then the save (docs: clientMobileChange.service.js).
router.post('/me/mobile/request', authLimiter, mobileCodeLimiter, controller.requestMobileCode);
router.post('/me/mobile/verify', codeLimiter, controller.verifyMobileCode);
router.put('/me/password', controller.changeMyPassword);
// Set Password for an account with none (Google sign-up): code to the email, then the password.
router.post('/me/password/set-code', authLimiter, controller.requestSetPasswordCode);
router.post('/me/password/set', codeLimiter, controller.setMyPassword);
// Delete account: what is in the way, a code to the account's own mobile / email, then the deletion.
// POST is for callers that cannot send a body with DELETE; both do the same.
router.get('/me/deletion', controller.deletionSummary);
router.post('/me/deletion/code', authLimiter, deletionCodeLimiter, controller.requestDeletionCode);
router.post('/me/deletion', codeLimiter, controller.deleteMyAccount);
router.delete('/me', codeLimiter, controller.deleteMyAccount);

/**
 * Settings — preferences and notification choices.
 *
 * `/settings` returns everything the two screens need in ONE response:
 * the client's stored values, the notification CATALOGUE, the allowed options
 * for every dropdown, which preferences are actually applied yet, and whether
 * either channel can deliver anything. The catalogue is served rather than
 * hardcoded in the UI so the list the screen renders and the list the server
 * validates against cannot drift apart.
 *
 * Both writes answer with that same full shape, so the screen replaces its
 * state instead of merging into it.
 */
router.get('/settings', preferencesController.getSettings);
router.put('/settings/preferences', preferencesController.updatePreferences);
router.put('/settings/notifications', preferencesController.updateNotifications);

/**
 * Security — Active Sessions, Authorized Devices and two-factor authentication.
 *
 * ⚠ Sessions and devices are ONE table read two ways, not two tables. See the
 * ClientSession model header: two would be two copies of "which device is this",
 * and the first symptom of them drifting is a device you revoked still being
 * able to sign in.
 *
 * None of these takes a client id — each acts on the session's own client — and
 * a session id is matched against the caller's own rows before anything happens
 * to it, so one client cannot revoke another's session by guessing a number.
 *
 * The 2FA routes are rate limited: they check a six-digit code, which is only a
 * second factor if guessing it is slow.
 */
router.get('/security/sessions', securityController.listSessions);
router.delete('/security/sessions/:id', securityController.revokeSession);
router.post('/security/sessions/revoke-all', securityController.revokeOtherSessions);

router.get('/security/devices', securityController.listDevices);
router.delete('/security/devices/:id', securityController.removeDevice);

/*
 * Push device tokens — the mobile app's FCM address.
 *
 * ⚠ NOT the same thing as `/security/devices` just above, despite the word.
 * That lists SESSIONS for a person reviewing where they are signed in. These
 * are FCM registration tokens, which exist per app INSTALL and outlive any
 * session — see ClientDeviceToken for why the two cannot share a table.
 */
router.get('/devices', deviceController.list);
router.post('/devices', deviceController.register);
router.delete('/devices', deviceController.unregister);

router.get('/security/2fa', securityController.getTwoFactor);
router.post('/security/2fa/setup', codeLimiter, securityController.setupTwoFactor);
router.post('/security/2fa/confirm', codeLimiter, securityController.confirmTwoFactor);
router.post('/security/2fa/disable', codeLimiter, securityController.disableTwoFactor);
router.post('/security/2fa/backup-codes', codeLimiter, securityController.regenerateBackupCodes);

/**
 * Avatar upload, client-scoped.
 *
 * `/media/upload` cannot serve this: it sits behind the admin JWT,
 * `hasPermission('media.upload')` and the approval middleware, so a website
 * client gets 401. Same reason `/client/media/proxy` exists.
 *
 * IMAGES ONLY and 4MB, both stricter than the admin uploader's 10MB and its
 * list that includes PDF, video and audio. A profile photo has no reason to be
 * any of those, and the narrower the filter the less there is to get wrong.
 *
 * SVG is excluded deliberately, unlike the admin list: an SVG is a document
 * that can carry script, and this one is rendered back into other people's
 * pages. The raster formats cannot do that.
 */
const avatarUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 4 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
        if (allowed.includes(file.mimetype)) return cb(null, true);
        cb(new Error('Please choose a JPG, PNG, WEBP or GIF image.'), false);
    },
});

router.put(
    '/me/avatar',
    (req, res, next) => {
        // Multer's own errors are surfaced as a readable 400 rather than
        // reaching the generic handler as a 500 — "File too large" is something
        // the person can act on.
        avatarUpload.single('file')(req, res, (err) => {
            if (err) {
                return res.status(400).json({
                    success: false,
                    message: err.code === 'LIMIT_FILE_SIZE'
                        ? 'That image is larger than 4MB.'
                        : err.message || 'That image could not be uploaded.',
                });
            }
            next();
        });
    },
    controller.updateMyAvatar,
);
router.delete('/me/avatar', controller.removeMyAvatar);
// Profile cover image (Additional Details, 2026-10-29) — up to 5MB.
const coverUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const allowed = ['image/jpeg', 'image/png', 'image/webp'];
        if (allowed.includes(file.mimetype)) return cb(null, true);
        cb(new Error('Please choose a JPG, PNG or WEBP image.'), false);
    },
});
router.put(
    '/me/cover',
    (req, res, next) => {
        coverUpload.single('file')(req, res, (err) => {
            if (err) {
                return res.status(400).json({
                    success: false,
                    message: err.code === 'LIMIT_FILE_SIZE'
                        ? 'That image is larger than 5MB.'
                        : err.message || 'That image could not be uploaded.',
                });
            }
            next();
        });
    },
    controller.updateMyCover,
);
router.delete('/me/cover', controller.removeMyCover);
router.get('/event-options', controller.eventOptions);
// Create Event wizard Step 1: mobile app home screen designs + their style chips.
router.get('/home-screen-templates', require('../controllers/clientHomeScreenTemplate.controller').list);
router.put('/favourite-templates', controller.setFavouriteTemplates);
// Home → Quick Actions: the plan's menus the organizer picked, in their order.
router.get('/quick-actions', controller.getQuickActions);
router.put('/quick-actions', controller.saveQuickActions);

// Inlines one of our own uploaded files as a data URI, so the invitation
// download can rasterise a card whose frame and decorations come from a CDN
// that sends no CORS header. SSRF-guarded in the service — see the controller.
router.get('/media/proxy', controller.proxyImage);

// Events. `/events/stats` and `/events/qr/decode` are declared BEFORE
// `/events/:id`, or Express matches "stats" and "qr" as an id and the handler
// spends its time looking for event number NaN.
router.get('/events/stats', eventController.stats);
router.get('/events/analytics', eventController.analytics);
router.post('/events/qr/decode', eventController.decodeQr);

/**
 * An event's cover photo — the mobile app's list card and event screen.
 *
 * Raster images only, 5MB. No SVG, for the same reason as the avatar: an SVG
 * can carry script, and this is rendered into other people's screens. Declared
 * with the other literal `/events/...` routes, before `/events/:id`.
 */
const eventCoverUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const allowed = ['image/jpeg', 'image/png', 'image/webp'];
        if (allowed.includes(file.mimetype)) return cb(null, true);
        cb(new Error('Please choose a JPG, PNG or WEBP image.'), false);
    },
});

router.post(
    '/events/cover-image',
    (req, res, next) => {
        eventCoverUpload.single('file')(req, res, (err) => {
            if (err) {
                return res.status(400).json({
                    success: false,
                    message: err.code === 'LIMIT_FILE_SIZE'
                        ? 'That image is larger than 5MB.'
                        : err.message || 'That image could not be uploaded.',
                });
            }
            next();
        });
    },
    eventController.uploadCover,
);

/**
 * The finished invitation, rendered to PNG by the portal wizard after a save
 * (`events.invitation_image`). Owner only — enforced in the service. 10MB: a
 * print-resolution card is a large PNG, and it is the portal's own render, not
 * an arbitrary upload. Raster only, same reason as the cover.
 */
const invitationImageUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const allowed = ['image/png', 'image/jpeg', 'image/webp'];
        if (allowed.includes(file.mimetype)) return cb(null, true);
        cb(new Error('The invitation must be a PNG, JPG or WEBP image.'), false);
    },
});

router.post(
    '/events/:id/invitation-image',
    (req, res, next) => {
        invitationImageUpload.single('file')(req, res, (err) => {
            if (err) {
                return res.status(400).json({
                    success: false,
                    message: err.code === 'LIMIT_FILE_SIZE'
                        ? 'The invitation image is larger than 10MB.'
                        : err.message || 'The invitation image could not be uploaded.',
                });
            }
            next();
        });
    },
    eventController.uploadInvitationImage,
);

// Per-event notification template toggles — a client's control over which
// of the admin's applicable templates are on for ONE of their own events.
// '/events/notification-templates/summary' sits at a different depth than
// '/events/:id', so it can't collide, but is kept up here with the other
// literal event routes for the same reason they are.
router.get('/events/notification-templates/summary', eventNotificationTemplateController.summary);

/**
 * Joining an event by QR — the Confirm step of the app's registration flow, and
 * the whole of the "Existing Participant" flow (which posts only the token).
 *
 * Authenticated on purpose: the mobile number was verified during the OTP step,
 * so the guest row is written against `req.websiteClient` rather than whatever
 * the form claims. Reading the number from the body instead would let somebody
 * verify their own phone and then register as another person.
 *
 * `/events/joined` is My Events for a GUEST — events they were invited to,
 * which is a different question from `/events`, the events they own.
 */
router.post('/events/join', guestRegistrationController.join);
// Private events (2026-12-17): access check after OTP, and Request to join.
router.post('/events/join/access', guestRegistrationController.access);
router.post('/events/join/request', guestRegistrationController.requestToJoin);
router.get('/events/joined', guestRegistrationController.myEvents);

/**
 * The GUEST's own RSVP for one event (the app's RSVP screen) — one answer per
 * event. Distinct from `/rsvps/:id`, which is the HOST editing a guest's answer.
 * Both write the same `event_participants` columns, which is why an answer given here
 * shows on the portal's RSVPs screen with nothing to sync.
 */
router.get('/events/:id/my-rsvp', guestRegistrationController.myRsvp);
// The ORGANIZER's settings for that form (the app's Edit Event → RSVP). Owner
// only — the service looks the event up under the caller's own account.
router.get('/events/:id/rsvp-settings', rsvpController.getSettings);
router.put('/events/:id/rsvp-settings', rsvpController.updateSettings);
// Participant Settings (Edit Event → Participants) — GET, PUT
router.get('/events/:id/participant-settings', participantSettingsController.getSettings);
router.put('/events/:id/participant-settings', participantSettingsController.updateSettings);
router.post('/events/:id/my-rsvp', guestRegistrationController.submitMyRsvp);
// The participants directory — a guest-safe read beside my-rsvp, NOT /guests
// (that is the host's register, scoped to the host's account). Any guest who
// joined. See participantsDirectory. (The Family list is /family-members.)
router.get('/events/:id/participants', guestRegistrationController.participantsDirectory);
// Report another participant of the event (2026-12-29). Read in admin -> Participant Reports.
router.post('/events/:id/participants/:participantId/report', reportLimiter, require('../controllers/participantReport.controller').report);
// The organizer reads and closes the reports of their own event (2026-12-30). Blocking is PUT /participants/:id.
router.get('/events/:id/participant-reports', require('../controllers/participantReport.controller').listForOrganizer);
router.patch('/events/:id/participant-reports/:reportId/status', require('../controllers/participantReport.controller').setStatusForOrganizer);

/*
 * Wishlist. `/events/wishlist` is declared BEFORE `/events/:id` for the same
 * reason `/events/stats` is — Express would otherwise match "wishlist" as an
 * id and hand it to getById, which answers 404 for it.
 *
 * POST/DELETE rather than a PUT carrying a boolean: the heart is a toggle in
 * the UI, but on the wire "add this" and "remove this" are two different
 * intentions, and both are idempotent.
 */
router.get('/events/wishlist', eventController.wishlist);
router.post('/events/:id/wishlist', eventController.addToWishlist);
router.delete('/events/:id/wishlist', eventController.removeFromWishlist);

// Event Availability calendar (railway-style): status of each date for event creation.
router.get('/availability', require('../controllers/eventAvailability.controller').clientCalendar);
// Contact Support for unavailable dates (call back / email + optional PDF/JPG/PNG up to 5 MB).
const availabilityAttachment = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
router.post('/availability/requests', (req, res, next) => availabilityAttachment.single('attachment')(req, res, (err) => {
    if (err) {
        return res.status(400).json({ success: false, message: err.code === 'LIMIT_FILE_SIZE' ? 'The attachment is larger than 5 MB.' : 'The attachment could not be uploaded.' });
    }
    return next();
}), require('../controllers/eventAvailability.controller').createClientRequest);
router.get('/availability/requests', require('../controllers/eventAvailability.controller').listClientRequests);
router.get('/availability/requests/:id', require('../controllers/eventAvailability.controller').getClientRequest);
router.post('/availability/requests/:id/cancel', require('../controllers/eventAvailability.controller').cancelClientRequest);

router.get('/events', eventController.list);
router.post('/events', eventController.create);
router.get('/events/:id', eventController.getById);
// The App Studio design the mobile app draws as this event's home page (2026-12-22).
router.get('/events/:id/app-theme', eventController.appTheme);
router.put('/events/:id', eventController.update);
router.delete('/events/:id', eventController.remove);

// Organizer Contact photo: images only, 4MB — the avatar filter. A literal path,
// so it cannot be read as an event id.
router.post(
    '/events/organizer-photo',
    (req, res, next) => {
        avatarUpload.single('file')(req, res, (err) => {
            if (err) {
                return res.status(400).json({
                    success: false,
                    message: err.code === 'LIMIT_FILE_SIZE'
                        ? 'That image is larger than 4MB.'
                        : err.message || 'That image could not be uploaded.',
                });
            }
            next();
        });
    },
    organizerContactController.uploadPhoto,
);

// Organizer Contact — GET and PUT scoped to the caller's event.
// Declared AFTER /events/:id DELETE to respect Express ordering.
router.get('/events/:id/organizer-contact', organizerContactController.getContact);
router.put('/events/:id/organizer-contact', organizerContactController.updateContact);
// Menu Config — which additional menus the contact person may use (owner only).
router.get('/events/:id/contact-menus', organizerContactController.getContactMenus);
router.put('/events/:id/contact-menus', organizerContactController.updateContactMenus);
// Add Responsibility — which responsibilities the contact person handles (owner only).
router.get('/events/:id/contact-responsibilities', organizerContactController.getContactResponsibilities);
router.put('/events/:id/contact-responsibilities', organizerContactController.updateContactResponsibilities);
// Contact Person chat (2026-10-26): the team's Participant Chats, and a
// participant's own chat with the event team.
const contactChatController = require('../controllers/clientContactChat.controller');
const CONTACT_PHOTO_BYTES = 5 * 1024 * 1024;
const contactPhotoUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: CONTACT_PHOTO_BYTES },
    fileFilter: (req, file, cb) => {
        if (require('../services/clientContactChat.service').PHOTO_MIMES.includes(file.mimetype)) return cb(null, true);
        return cb(new Error('Please choose a JPG, PNG or WEBP image.'));
    },
});
/** Optional `photo` on a chat message (2026-11-11) — plain JSON passes straight through. */
const contactPhoto = (req, res, next) => {
    contactPhotoUpload.single('photo')(req, res, (err) => {
        if (err) {
            return res.status(400).json({
                success: false,
                message: err.code === 'LIMIT_FILE_SIZE' ? 'That photo is larger than 5MB.' : err.message || 'That photo could not be uploaded.',
            });
        }
        return next();
    });
};
router.get('/events/:id/contact-chats', contactChatController.list);
// Contact Messages (2026-11-11): New Message (participants to write to + start a chat).
router.get('/events/:id/contact-chats/recipients', contactChatController.recipients);
router.post('/events/:id/contact-chats', contactPhoto, contactChatController.start);
router.get('/events/:id/contact-chats/:chatId/messages', contactChatController.messages);
router.post('/events/:id/contact-chats/:chatId/messages', contactPhoto, contactChatController.reply);
router.get('/events/:id/contact-chats/:chatId/details', contactChatController.details);
router.patch('/events/:id/contact-chats/:chatId', contactChatController.status);
router.get('/events/:id/my-contact-chat', contactChatController.myChat);
router.post('/events/:id/my-contact-chat/messages', contactPhoto, contactChatController.sendMine);

router.get('/events/:id/notification-templates', eventNotificationTemplateController.listApplicable);
router.patch('/events/:id/notification-templates/:templateId', eventNotificationTemplateController.toggle);
router.post('/events/:id/notification-templates/:templateId/test', eventNotificationTemplateController.testTrigger);

/**
 * Guests.
 *
 * The literal paths come BEFORE `/guests/:id`, or Express matches "stats",
 * "groups", "import" and "export" as an id and the handler spends its time
 * looking for guest number NaN.
 */
router.get('/guests/stats', guestController.stats);
router.get('/guests/capacity', guestController.capacity);
// The Add/Edit Guest form's dropdowns. Literal path, so it must sit with the
// others ABOVE `/guests/:id` or Express matches "form-options" as an id.
router.get('/guests/form-options', guestController.formOptions);
router.get('/guests/export', guestController.exportGuests);
router.post('/guests/bulk', guestController.bulk);
// A guest's photo: images only, 4MB — the same filter as the client's own avatar.
router.post(
    '/guests/photo',
    (req, res, next) => {
        avatarUpload.single('file')(req, res, (err) => {
            if (err) {
                return res.status(400).json({
                    success: false,
                    message: err.code === 'LIMIT_FILE_SIZE'
                        ? 'That image is larger than 4MB.'
                        : err.message || 'That image could not be uploaded.',
                });
            }
            next();
        });
    },
    guestController.uploadPhoto,
);

// Import. `preview` writes nothing; `import` is the only one that does.
router.get('/guests/import/sample', guestController.sampleCsv);
router.post('/guests/import/preview', guestController.previewImport);
router.post('/guests/import', guestController.commitImport);

// Groups, also before `/guests/:id` for the same reason.
router.get('/guests/groups/all', guestController.allGroups);
router.get('/guests/groups/stats', guestController.groupStats);
router.get('/guests/groups', guestController.listGroups);
router.post('/guests/groups', guestController.createGroup);
router.get('/guests/groups/:id', guestController.getGroup);
router.put('/guests/groups/:id', guestController.updateGroup);
router.delete('/guests/groups/:id', guestController.removeGroup);

router.get('/guests', guestController.list);
router.post('/guests', guestController.create);
router.get('/guests/:id', guestController.getById);
router.put('/guests/:id', guestController.update);
router.delete('/guests/:id', guestController.remove);

/**
 * Participants (§581) — the people attending one event. The phone book is
 * `/guests` above. `capacity` is a literal path, so it sits above `/:id`.
 */
router.get('/participants/stats', participantController.stats);
router.get('/participants/capacity', participantController.capacity);
router.get('/participants', participantController.list);
router.post('/participants', participantController.create);
router.get('/participants/:id', participantController.getById);
router.put('/participants/:id', participantController.update);
router.delete('/participants/:id', participantController.remove);

/**
 * Messages.
 *
 * ⚠ Nothing here delivers anything yet. No WhatsApp, SMS or SMTP provider is
 * configured, so `send` records the campaign and its per-recipient rows and
 * says so in its own response — the same shape the vendor newsletter uses.
 * Every payload carries `channels[]` with the real state and the reason, so the
 * screens describe it rather than each hardcoding an assumption.
 *
 * `composer`, `preview` and `test` come BEFORE `/messages/:id`, or Express
 * matches them as an id and the handler looks for campaign number NaN.
 */
router.get('/messages/composer', messageController.composer);
// Writes nothing — it resolves the audience so the review step and the send
// cannot disagree about who is reachable.
router.post('/messages/preview', messageController.preview);
router.post('/messages/test', messageController.sendTest);
router.post('/messages/send', messageController.send);
router.get('/messages', messageController.list);
router.get('/messages/:id', messageController.getById);

/**
 * Invitations flow (Jamal's design, 2026-11-18): step 3 Share with Guests and
 * step 4 Track Responses. To the event's PHONE-BOOK guests (not participants),
 * saved in invitation_sends and sent (WhatsApp only when the Super Admin has
 * switched it on). `audience` comes before `/:id`.
 */
const invitationSendController = require('../controllers/clientInvitationSend.controller');
router.get('/invitation-sends/audience', invitationSendController.audience);
router.get('/invitation-sends/campaigns', invitationSendController.campaigns);
router.get('/invitation-sends/campaigns/:key', invitationSendController.campaign);
router.post('/invitation-sends/campaigns/:key/resend', invitationSendController.resendCampaign);
router.delete('/invitation-sends/campaigns/:key', invitationSendController.removeCampaign);
router.get('/invitation-sends', invitationSendController.list);
router.post('/invitation-sends', invitationSendController.send);
router.post('/invitation-sends/:id/resend', invitationSendController.resend);
router.delete('/invitation-sends/:id', invitationSendController.remove);

/**
 * RSVPs.
 *
 * ⚠ An RSVP is NOT a row — it is the response columns on a guest. So there is
 * no DELETE here. `PUT /:id/reset` CLEARS the response and leaves the guest on
 * the list; deleting the PERSON is `DELETE /guests/:id`, which already exists.
 * Two verbs for two different acts, so a destructive button cannot be wired to
 * the wrong one by reading the route name.
 *
 * `stats` and `export` precede `/:id`, or Express matches them as an
 * id and the handler looks for RSVP number NaN.
 */
router.get('/rsvps/stats', rsvpController.stats);
router.get('/rsvps/export', rsvpController.exportRows);
router.get('/rsvps', rsvpController.list);
router.get('/rsvps/:id', rsvpController.getById);
router.put('/rsvps/:id', rsvpController.update);
// Named `reset`, not `delete`. See above.
router.put('/rsvps/:id/reset', rsvpController.resetResponse);

/**
 * Guest Profile — the PERSON across every event.
 *
 * ⚠ A different question from `/rsvps/:id`, which is one guest's answer about
 * ONE event. The profile stitches every guest row sharing an email; the
 * payload's `identity` block says so, because that stitch can be wrong in two
 * directions and only the reader can tell.
 *
 * `:id` is a guest id — the same id `/rsvps/:id` takes, because an RSVP IS a
 * guest. One row, two lenses.
 *
 * ⚠ Every nested route repeats `:id`. Ownership is then checked on BOTH the
 * guest and the child, so a valid note id cannot be reached through a guest it
 * does not belong to.
 *
 * There is deliberately no route that writes name / email / phone here. Those
 * belong to `/guests/:id` — the same rule the RSVP edit screen follows.
 */
router.get('/guests/:id/profile', guestProfileController.get);
router.put('/guests/:id/profile', guestProfileController.update);

router.post('/guests/:id/notes', guestProfileController.createNote);
router.put('/guests/:id/notes/:noteId', guestProfileController.updateNote);
router.delete('/guests/:id/notes/:noteId', guestProfileController.deleteNote);

router.post('/guests/:id/tags', guestProfileController.addTag);
router.delete('/guests/:id/tags/:tagId', guestProfileController.removeTag);

router.post('/guests/:id/reminders', guestProfileController.createReminder);
router.put('/guests/:id/reminders/:reminderId', guestProfileController.updateReminder);
router.delete('/guests/:id/reminders/:reminderId', guestProfileController.deleteReminder);

/**
 * Notifications.
 *
 * Reads and flags only. There is deliberately NO create route: the feed is
 * written by other services through `notify()`, and a client who could post to
 * their own feed could forge "Payment Successful".
 *
 * `/count` and `/read-all` precede `/:id` for the same reason as above.
 */
router.get('/notifications/count', messageController.notificationCount);
router.put('/notifications/read-all', messageController.markAllRead);
router.get('/notifications', messageController.listNotifications);
router.put('/notifications/:id/read', messageController.markRead);
router.put('/notifications/:id/archive', messageController.archive);

/**
 * Billing — Phase 1: Overview and Change Plan.
 *
 * No `:id` on any of these: each acts on the signed-in client's own
 * subscription, so none can be aimed at another account.
 *
 * There is deliberately no checkout, payment-method or invoice route. Those
 * screens exist in the design and have neither tables nor a payment provider
 * behind them; the overview payload reports each as unavailable with a reason
 * rather than the API pretending to serve them.
 */
router.get('/billing/overview', billingController.overview);
router.get('/billing/plans', billingController.plans);
router.get('/billing/history', billingController.history);
router.post('/billing/change-plan', billingController.changePlan);
// Book Event → Payment (2026-11-18): saves the payment details as a PENDING payment — no gateway yet.
router.post('/billing/checkout', billingController.checkout);

// Per-event plans (2026-11-19): book a date with the plan for that event; list booked dates.
const bookingController = require('../controllers/clientBooking.controller');
router.get('/bookings/summary', bookingController.summary);
// Subscription page: every booked date / event with its own plan (2026-12-16).
router.get('/billing/event-plans', bookingController.eventPlans);
router.get('/bookings', bookingController.list);
router.post('/bookings', bookingController.create);
router.get('/bookings/:id', bookingController.getOne);
router.post('/billing/cancel', billingController.cancel);
router.post('/billing/resume', billingController.resume);

// Invoices. The literal path comes BEFORE `/billing/invoices/:id`, the same
// trap as `/events/stats` and `/guests/groups` — otherwise Express matches the
// word as an id and the handler looks for invoice number NaN.
/**
 * Payment methods.
 *
 * ⚠ POST takes the PROVIDER'S TOKEN, never card details. The card is taken by
 * the gateway's own hosted field in the browser and never reaches this server;
 * `clientPaymentMethod.service` refuses a card-shaped body so that stays true.
 *
 * The literal path comes BEFORE `/:id`, the same ordering §325 already caught
 * once on the invoice routes.
 */
router.get('/billing/payment-methods', billingController.listPaymentMethods);
router.post('/billing/payment-methods', billingController.addPaymentMethod);
router.put('/billing/payment-methods/:id/default', billingController.setDefaultPaymentMethod);
router.delete('/billing/payment-methods/:id', billingController.removePaymentMethod);

router.get('/billing/invoices', billingController.listInvoices);
router.get('/billing/invoices/:id', billingController.getInvoice);

// Contact Sales. Stored, not emailed — there is no SMTP in this system.
router.post('/billing/contact-sales', billingController.contactSales);

/**
 * Splash Screens — a standalone module, NOT yet tied to an event. See the
 * model/service headers for why `event_name` is plain text rather than a
 * foreign key, and why this is the mobile app's own splash screen, not a web
 * page.
 *
 * ⚠ The literal `/splash-screens/media` path comes BEFORE `/splash-screens/:id`
 * — the same ordering trap `/billing/invoices/:id` already caught once:
 * Express would otherwise match "media" as an id.
 */
const splashMediaUpload = multer({
    storage: multer.memoryStorage(),
    // 20MB covers the mock's own stated video/image limit; audio in practice
    // never approaches it, so one generous ceiling is simpler than three.
    limits: { fileSize: 20 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const allowed = [
            'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/svg+xml',
            'video/mp4', 'video/webm',
            'audio/mpeg', 'audio/wav', 'audio/ogg',
        ];
        if (allowed.includes(file.mimetype)) return cb(null, true);
        cb(new Error('Please choose an image, video (MP4/WebM) or audio (MP3/WAV/OGG) file.'), false);
    },
});

router.post(
    '/splash-screens/media',
    (req, res, next) => {
        // Multer's own errors surfaced as a readable 400 — "File too large" is
        // something the person can act on, a 500 is not.
        splashMediaUpload.single('file')(req, res, (err) => {
            if (err) {
                return res.status(400).json({
                    success: false,
                    message: err.code === 'LIMIT_FILE_SIZE'
                        ? 'That file is larger than 20MB.'
                        : err.message || 'That file could not be uploaded.',
                });
            }
            next();
        });
    },
    splashController.uploadMedia,
);

/**
 * Event gallery — real photos and videos, replacing the app's mock screen.
 *
 * Multer's ceiling is the VIDEO cap, the larger of the two; the per-type caps
 * (5MB image / 5MB video) are enforced in the service, which knows the file's
 * type. Enforcing 2MB here would reject a legitimate 3MB video before anything
 * could tell the difference.
 */
const galleryUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: galleryService.MAX_VIDEO_BYTES },
    fileFilter: (req, file, cb) => {
        const allowed = [...galleryService.IMAGE_MIMES, ...galleryService.VIDEO_MIMES];
        if (allowed.includes(file.mimetype)) return cb(null, true);
        cb(new Error('Please choose a JPG, PNG, WEBP or GIF image, or an MP4, WebM or MOV video.'), false);
    },
});

router.get('/events/:id/gallery', galleryController.list);
router.get('/events/:id/gallery/usage', galleryController.usage);
router.post(
    '/events/:id/gallery',
    (req, res, next) => {
        galleryUpload.single('file')(req, res, (err) => {
            if (err) {
                return res.status(400).json({
                    success: false,
                    message: err.code === 'LIMIT_FILE_SIZE'
                        ? `That file is larger than ${Math.round(galleryService.MAX_VIDEO_BYTES / (1024 * 1024))}MB.`
                        : err.message || 'That file could not be uploaded.',
                });
            }
            next();
        });
    },
    galleryController.upload,
);
/**
 * Upload Shorts (2026-10-23): the clip (`file`, up to 10 MB), optional
 * background music (`music`, any audio — ffmpeg proves it is sound) and an
 * optional cover picture (`cover`). The service checks each one's own rules.
 */
const shortUpload = multer({
    storage: multer.memoryStorage(),
    // The clip may be larger when it is sent to be TRIMMED (web portal); the service caps the cut clip.
    limits: { fileSize: Math.max(galleryService.MAX_SHORT_SOURCE_BYTES, galleryService.MAX_MUSIC_BYTES), files: 3 },
    fileFilter: (req, file, cb) => {
        const ok = file.fieldname === 'file'
            ? galleryService.VIDEO_MIMES.includes(file.mimetype)
            : file.fieldname === 'cover'
                ? galleryService.IMAGE_MIMES.includes(file.mimetype)
                // Phones label songs many ways (audio/*, an .m4a as video/mp4,
                // or no type at all).
                : file.fieldname === 'music'
                    && (/^audio\//.test(file.mimetype) || ['video/mp4', 'application/octet-stream'].includes(file.mimetype));
        if (ok) return cb(null, true);
        cb(new Error(
            file.fieldname === 'music' ? 'Please choose a song (MP3, M4A, AAC, WAV or OGG).'
                : file.fieldname === 'cover' ? 'The cover must be a JPG, PNG or WEBP image.'
                    : 'Please choose an MP4, WebM or MOV video.'
        ), false);
    },
});
router.post(
    '/events/:id/gallery/shorts',
    (req, res, next) => {
        shortUpload.fields([
            { name: 'file', maxCount: 1 },
            { name: 'music', maxCount: 1 },
            { name: 'cover', maxCount: 1 },
        ])(req, res, (err) => {
            if (err) {
                return res.status(400).json({
                    success: false,
                    message: err.code === 'LIMIT_FILE_SIZE'
                        ? `That file is larger than ${Math.round(galleryService.MAX_SHORT_SOURCE_BYTES / (1024 * 1024))}MB.`
                        : err.message || 'That short could not be uploaded.',
                });
            }
            next();
        });
    },
    galleryController.uploadShort,
);
router.put('/events/:id/gallery/reorder', galleryController.reorder);
router.post('/events/:id/gallery/bulk', galleryController.bulk);
router.put('/gallery/:itemId', galleryController.update);
// A video's / short's cover, changed after upload (image ≤ the photo cap).
router.post(
    '/gallery/:itemId/cover',
    (req, res, next) => {
        galleryUpload.single('file')(req, res, (err) => {
            if (err) {
                return res.status(400).json({
                    success: false,
                    message: err.message || 'That picture could not be uploaded.',
                });
            }
            next();
        });
    },
    galleryController.replaceCover,
);
router.delete('/gallery/:itemId', galleryController.remove);

// Edit Video / Shorts export (web gallery design 03, 2026-11-06) — OFF until a paid server:
// mounted only with VIDEO_EDITOR_ENABLED=true (a full re-encode needs real CPU). session.md 8g.
if (process.env.VIDEO_EDITOR_ENABLED === 'true') {
    const videoEditorController = require('../controllers/clientVideoEditor.controller');
    const editMusicUpload = multer({
        storage: multer.memoryStorage(),
        limits: { fileSize: galleryService.MAX_MUSIC_BYTES, files: 1 },
        fileFilter: (req, file, cb) => ((/^audio\//.test(file.mimetype) || ['video/mp4', 'application/octet-stream'].includes(file.mimetype))
            ? cb(null, true) : cb(new Error('Please choose a song (MP3, M4A, AAC, WAV or OGG).'), false)),
    });
    router.post(
        '/gallery/:itemId/edit',
        (req, res, next) => {
            editMusicUpload.single('music')(req, res, (err) => {
                if (err) {
                    return res.status(400).json({
                        success: false,
                        message: err.code === 'LIMIT_FILE_SIZE'
                            ? `The music must be ${Math.round(galleryService.MAX_MUSIC_BYTES / (1024 * 1024))}MB or smaller.`
                            : err.message || 'That song could not be uploaded.',
                    });
                }
                next();
            });
        },
        videoEditorController.exportEdit,
    );
}

// Gallery categories — per event, host-authored. Declared after the item routes
// so '/gallery/categories' can never be read as an item id.
// Gallery albums (Create Album, 2026-11-04): slideshows from the gallery's photos + their MP3.
const albumMusicUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: galleryAlbumService.MAX_MUSIC_BYTES },
    fileFilter: (req, file, cb) => (galleryAlbumService.MUSIC_MIMES.includes(file.mimetype)
        ? cb(null, true) : cb(new Error('Please choose an MP3 file.'), false)),
});
router.get('/events/:id/gallery/albums', galleryAlbumController.list);
router.post('/events/:id/gallery/albums', galleryAlbumController.create);
router.post(
    '/events/:id/gallery/albums/music',
    (req, res, next) => {
        albumMusicUpload.single('file')(req, res, (err) => {
            if (err) {
                return res.status(400).json({
                    success: false,
                    message: err.code === 'LIMIT_FILE_SIZE' ? 'The song must be 10 MB or smaller.' : err.message,
                });
            }
            return next();
        });
    },
    galleryAlbumController.uploadMusic,
);
router.put('/gallery/albums/:albumId', galleryAlbumController.update);
router.delete('/gallery/albums/:albumId', galleryAlbumController.remove);

router.get('/events/:id/gallery/categories', galleryController.listCategories);
router.post('/events/:id/gallery/categories', galleryController.createCategory);
router.post(
    '/events/:id/gallery/categories/cover',
    (req, res, next) => {
        galleryUpload.single('file')(req, res, (err) => {
            if (err) {
                return res.status(400).json({
                    success: false,
                    message: err.code === 'LIMIT_FILE_SIZE'
                        ? `That image is larger than ${Math.round(galleryService.MAX_IMAGE_BYTES / (1024 * 1024))}MB.`
                        : err.message || 'That image could not be uploaded.',
                });
            }
            next();
        });
    },
    galleryController.uploadCategoryCover,
);
router.put('/gallery/categories/:categoryId', galleryController.updateCategory);
router.delete('/gallery/categories/:categoryId', galleryController.removeCategory);

/**
 * Event agenda / schedule. Reads are open to the host and the event's
 * participants; every write is host-only (enforced in the service).
 * Its "Show in Event App" switch is the Agenda MENU in the event's `menu_ids`
 * (saved with the normal event PUT) — `menu_id` / `is_default` come back on
 * the list so the app can lock it when Agenda is a Default menu.
 * Literal paths (`/reorder`, `/media`) have no `:itemId`
 * sibling at the same depth, so no ordering trap here.
 */
const agendaImageUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: agendaService.MAX_IMAGE_BYTES },
    fileFilter: (req, file, cb) => {
        if (agendaService.IMAGE_MIMES.includes(file.mimetype)) return cb(null, true);
        cb(new Error('Please choose a JPG, PNG or WEBP image.'), false);
    },
});

// RSVP board (portal "RSVP Responses", 2026-11-04): one row per event guest with their answer.
router.get('/events/:id/rsvp-board', rsvpBoardController.list);
router.put('/rsvp-board/:guestId', rsvpBoardController.update);
router.put('/rsvp-board/:guestId/hide', rsvpBoardController.hide);
router.delete('/rsvp-board/:guestId', rsvpBoardController.clear);

router.get('/events/:id/agenda', agendaController.list);
router.post('/events/:id/agenda', agendaController.create);
router.put('/events/:id/agenda/reorder', agendaController.reorder);
router.post(
    '/events/:id/agenda/media',
    (req, res, next) => {
        agendaImageUpload.single('file')(req, res, (err) => {
            if (err) {
                return res.status(400).json({
                    success: false,
                    message: err.code === 'LIMIT_FILE_SIZE'
                        ? `That image is larger than ${Math.round(agendaService.MAX_IMAGE_BYTES / (1024 * 1024))}MB.`
                        : err.message || 'That image could not be uploaded.',
                });
            }
            next();
        });
    },
    agendaController.uploadImage,
);
router.get('/agenda/:itemId', agendaController.getOne);
router.put('/agenda/:itemId', agendaController.update);
router.post('/agenda/:itemId/duplicate', agendaController.duplicate);
router.delete('/agenda/:itemId', agendaController.remove);

/**
 * Live Streaming (2026-10-20). Stream Types are per event, like gallery
 * categories (one built-in "Live Stream" type). Reads: host + participants
 * (participants get enabled streams only); writes: host-only, in the service.
 * `/events/:id/live-streams/cover` and `/live-stream-types/reorder` are literal
 * paths with no `:id` sibling at the same depth.
 */
const liveStreamCoverUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: liveStreamService.MAX_IMAGE_BYTES },
    fileFilter: (req, file, cb) => {
        if (liveStreamService.IMAGE_MIMES.includes(file.mimetype)) return cb(null, true);
        cb(new Error('Please choose a JPG, PNG or WEBP image.'), false);
    },
});

router.get('/events/:id/live-stream-types', liveStreamController.listTypes);
router.post('/events/:id/live-stream-types', liveStreamController.createType);
router.put('/events/:id/live-stream-types/reorder', liveStreamController.reorderTypes);
router.put('/live-stream-types/:typeId', liveStreamController.updateType);
router.delete('/live-stream-types/:typeId', liveStreamController.removeType);
router.get('/events/:id/live-streams', liveStreamController.list);
router.post('/events/:id/live-streams', liveStreamController.create);
router.post(
    '/events/:id/live-streams/cover',
    (req, res, next) => {
        liveStreamCoverUpload.single('file')(req, res, (err) => {
            if (err) {
                return res.status(400).json({
                    success: false,
                    message: err.code === 'LIMIT_FILE_SIZE'
                        ? `That image is larger than ${Math.round(liveStreamService.MAX_IMAGE_BYTES / (1024 * 1024))}MB.`
                        : err.message || 'That image could not be uploaded.',
                });
            }
            next();
        });
    },
    liveStreamController.uploadCover,
);
router.get('/live-streams/:streamId', liveStreamController.getOne);
router.put('/live-streams/:streamId', liveStreamController.update);
router.patch('/live-streams/:streamId/status', liveStreamController.setStatus);
router.post('/live-streams/:streamId/duplicate', liveStreamController.duplicate);
router.post('/live-streams/:streamId/share', liveStreamController.share);
router.post('/live-streams/:streamId/view', liveStreamController.recordView);
router.delete('/live-streams/:streamId', liveStreamController.remove);

/**
 * Social Links (2026-10-20). Four preset links (Instagram, Facebook, X,
 * YouTube) exist for every event; others are custom with an uploaded icon.
 * Reads: host + participants (participants get links with a URL that are
 * shown in the app); writes: host-only, in the service. `/reorder` and `/icon`
 * are literal paths with no `:id` sibling at the same depth.
 */
const socialIconUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: socialLinkService.MAX_ICON_BYTES },
    fileFilter: (req, file, cb) => {
        if (socialLinkService.ICON_MIMES.includes(file.mimetype)) return cb(null, true);
        cb(new Error('Please choose a PNG, JPG or WEBP image.'), false);
    },
});

router.get('/events/:id/social-links', socialLinkController.list);
router.post('/events/:id/social-links', socialLinkController.create);
router.put('/events/:id/social-links/reorder', socialLinkController.reorder);
router.post(
    '/events/:id/social-links/icon',
    (req, res, next) => {
        socialIconUpload.single('file')(req, res, (err) => {
            if (err) {
                return res.status(400).json({
                    success: false,
                    message: err.code === 'LIMIT_FILE_SIZE'
                        ? 'That icon is larger than 1MB.'
                        : err.message || 'That icon could not be uploaded.',
                });
            }
            next();
        });
    },
    socialLinkController.uploadIcon,
);
router.get('/social-links/:linkId', socialLinkController.getOne);
router.put('/social-links/:linkId', socialLinkController.update);
router.delete('/social-links/:linkId', socialLinkController.remove);

/**
 * Downloads (2026-11-10). Files for participants to download. Reads: host + participants (what is
 * meant for them); writes: host-only, in the service. The file is uploaded first (`/file`, 25 MB),
 * then saved with the download. `/hit` = a participant downloads it (+1 on its count).
 */
const downloadUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: downloadService.MAX_FILE_BYTES },
    fileFilter: (req, file, cb) => {
        if (downloadService.acceptsFile(file.originalname)) return cb(null, true);
        cb(new Error('Supported: PDF, DOCX, XLSX, PPTX, JPG, PNG, WEBP, ZIP, MP4.'), false);
    },
});

router.get('/events/:id/downloads', downloadController.list);
router.post('/events/:id/downloads', downloadController.create);
router.post(
    '/events/:id/downloads/file',
    (req, res, next) => {
        downloadUpload.single('file')(req, res, (err) => {
            if (err) {
                return res.status(400).json({
                    success: false,
                    message: err.code === 'LIMIT_FILE_SIZE'
                        ? 'That file is larger than 25MB.'
                        : err.message || 'That file could not be uploaded.',
                });
            }
            next();
        });
    },
    downloadController.uploadFile,
);
router.get('/downloads/:downloadId', downloadController.getOne);
router.put('/downloads/:downloadId', downloadController.update);
router.delete('/downloads/:downloadId', downloadController.remove);
router.post('/downloads/:downloadId/hit', downloadController.hit);

/**
 * The organizer's notifications from the mobile app (Home → Send
 * Notification). Host-only. Own tables — `event_notifications` — and not the
 * Messages routes above.
 *
 * One notification is `/event-notifications/:notificationId`, NOT
 * `/notifications/:id`: that path is the signed-in client's own feed.
 */
const eventNoticeImageUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: eventNoticeService.MAX_IMAGE_BYTES },
    fileFilter: (req, file, cb) => {
        if (eventNoticeService.IMAGE_MIMES.includes(file.mimetype)) return cb(null, true);
        cb(new Error('Please choose a JPG, PNG or WEBP image.'), false);
    },
});

router.get('/events/:id/notifications', eventNoticeController.list);
router.post('/events/:id/notifications', eventNoticeController.create);
router.get('/events/:id/notifications/audience', eventNoticeController.audience);
router.post(
    '/events/:id/notifications/image',
    (req, res, next) => {
        eventNoticeImageUpload.single('file')(req, res, (err) => {
            if (err) {
                return res.status(400).json({
                    success: false,
                    message: err.code === 'LIMIT_FILE_SIZE'
                        ? 'That image is larger than 5MB.'
                        : err.message || 'That image could not be uploaded.',
                });
            }
            next();
        });
    },
    eventNoticeController.uploadImage,
);
router.get('/event-notifications/:notificationId', eventNoticeController.getOne);
router.put('/event-notifications/:notificationId', eventNoticeController.update);
router.put('/event-notifications/:notificationId/reschedule', eventNoticeController.reschedule);
router.delete('/event-notifications/:notificationId', eventNoticeController.remove);
router.put('/event-notifications/:notificationId/cancel-schedule', eventNoticeController.cancelSchedule);
router.post('/event-notifications/:notificationId/retry', eventNoticeController.retry);
router.get('/events/:id/notifications/test-devices', eventNoticeController.testDevices);
router.post('/events/:id/notifications/test', eventNoticeController.sendTest);

/** Push Notifications → Audience (client portal, 2026-12-04). */
router.get('/events/:id/push-audiences', pushAudienceController.list);
router.post('/events/:id/push-audiences', pushAudienceController.create);
router.get('/events/:id/push-audiences/options', pushAudienceController.options);
router.get('/events/:id/push-audiences/:audienceId', pushAudienceController.getOne);
router.put('/push-audiences/:audienceId', pushAudienceController.update);
router.put('/push-audiences/:audienceId/members', pushAudienceController.setMembers);
router.put('/push-audiences/:audienceId/status', pushAudienceController.setStatus);
router.delete('/push-audiences/:audienceId', pushAudienceController.remove);

/**
 * Event family list (the app's Edit Event → Family). Reads are open to the host
 * and the event's participants (view-only, trimmed by the host's family
 * settings); every write is host-only (enforced in the service). A family member
 * is a display record — no login, not a guest. "Show in Event App" is the
 * Family MENU in the event's `menu_ids`, like Agenda. Photos go through the
 * existing /guests/photo upload.
 */
router.get('/events/:id/family-members', familyController.list);
router.post('/events/:id/family-members', familyController.create);
router.put('/events/:id/family-members/reorder', familyController.reorder);
router.get('/events/:id/family-settings', familyController.getSettings);
router.put('/events/:id/family-settings', familyController.updateSettings);
router.get('/family-members/:memberId', familyController.getOne);
router.put('/family-members/:memberId', familyController.update);
router.delete('/family-members/:memberId', familyController.remove);

/**
 * Wed Wishes (2026-10-16) — a feed of Text / Image / Video posts with likes.
 * Participants post (visible at once) and edit / delete their own; the
 * organizer posts, edits, hides, deletes and blocks a writer from Wishes (per
 * event). A post's image / video goes up WITH it (multipart `file`), so a file
 * is never stored without its post. Rules in the service.
 */
const wishMediaUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: wishService.MAX_UPLOAD_BYTES },
    fileFilter: (req, file, cb) => {
        if (wishService.MEDIA_MIMES.includes(file.mimetype)) return cb(null, true);
        return cb(new Error('Please choose a JPG, PNG or WEBP image, or an MP4, WebM or MOV video.'));
    },
});
/** Optional `file` — a text post sends plain JSON and passes straight through. */
const wishMedia = (req, res, next) => {
    wishMediaUpload.single('file')(req, res, (err) => {
        if (err) {
            return res.status(400).json({
                success: false,
                message: err.code === 'LIMIT_FILE_SIZE'
                    ? `That file is larger than ${Math.round(wishService.MAX_UPLOAD_BYTES / (1024 * 1024))}MB.`
                    : err.message || 'That file could not be uploaded.',
            });
        }
        return next();
    });
};
router.get('/events/:id/wishes', wishController.list);
router.post('/events/:id/wishes', wishMedia, wishController.create);
router.get('/events/:id/wish-settings', wishController.getSettings);
router.put('/events/:id/wish-settings', wishController.updateSettings);
router.get('/events/:id/wish-filter', wishController.getFilter);
router.put('/events/:id/wish-filter', wishController.updateFilter);
router.get('/wishes/:wishId', wishController.getOne);
router.put('/wishes/:wishId', wishController.update);
router.post('/wishes/:wishId/media', wishMedia, wishController.replaceMedia);
router.delete('/wishes/:wishId', wishController.remove);
router.post('/wishes/:wishId/like', wishController.like);
router.delete('/wishes/:wishId/like', wishController.unlike);
router.post('/wishes/:wishId/block', wishController.block);
router.delete('/wishes/:wishId/block', wishController.unblock);
// Comments + reports (Wishes Monitor, 2026-11-09).
router.get('/wishes/:wishId/comments', wishController.listComments);
router.post('/wishes/:wishId/comments', wishMedia, wishController.addComment);
router.post('/events/:id/wish-threads/read', wishController.markRead);
router.post('/events/:id/wish-threads/hide', wishController.hideThread);
router.put('/wish-comments/:commentId', wishController.updateComment);
router.delete('/wish-comments/:commentId', wishController.removeComment);
router.post('/wishes/:wishId/report', wishController.report);
router.get('/wishes/:wishId/reports', wishController.listReports);

// Near By (2026-10-24): settings = organizer; places = organizer + participants.
router.get('/events/:id/nearby-settings', nearbyController.getSettings);
router.put('/events/:id/nearby-settings', nearbyController.updateSettings);
router.get('/events/:id/nearby', nearbyController.list);

/**
 * Near By places (2026-11-10): the places the organizer chooses from Google Maps suggestions.
 * Reads: host + participants (visible ones); writes + suggestions: host-only, in the service.
 */
router.get('/events/:id/nearby-places', nearbyPlaceController.list);
router.get('/events/:id/nearby-places/suggestions', nearbyPlaceController.suggestions);
router.post('/events/:id/nearby-places', nearbyPlaceController.add);
router.put('/events/:id/nearby-places/reorder', nearbyPlaceController.reorder);
router.put('/nearby-places/:placeId', nearbyPlaceController.update);
router.delete('/nearby-places/:placeId', nearbyPlaceController.remove);

// The app's read: the ACTIVE splash for one event, or null. Declared BEFORE
// `/splash-screens/:id` — the same ordering trap as `/events/stats`, since
// Express would otherwise match "for-event" as an id.
router.get('/splash-screens/for-event/:eventId', splashController.forEvent);
router.get('/splash-screens/decorations', splashController.decorations);

router.get('/splash-screens', splashController.list);
router.post('/splash-screens', splashController.create);
router.get('/splash-screens/:id', splashController.getOne);
router.put('/splash-screens/:id', splashController.update);
router.delete('/splash-screens/:id', splashController.remove);

module.exports = router;
