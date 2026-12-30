require('dotenv').config();  // ← MUST be first

require('./utils/env').warnAtStart();
require('./services/reviewLogin.service').warnAtStart();

const app = require('./app');
const http = require('http');

const PORT = process.env.PORT || 5000;

async function startServer() {
  try {
    // Now DB env vars are loaded, this will work
    // Verify DB connection
    const { sequelize } = require('./models');
    await sequelize.authenticate();
    console.log('Database connection established successfully.');
    // MSG91 sending settings (admin page first, .env second) - warm the cache.
    require('./services/msg91Settings.service').refresh().catch(() => {});
    // Home Screen Themes columns (2026-12-11). Awaited: the model reads them on every query.
    await require('./database/ensureHomeThemes').ensureHomeThemes().catch((e) =>
      console.error('Home theme schema check failed:', e.message));
    // App Studio themes table (2026-12-18). Awaited: the model reads it on every query.
    await require('./database/ensureAppStudio').ensureAppStudio().catch((e) =>
      console.error('App Studio table check failed:', e.message));
    // Ad Management table (2026-12-28). Awaited: the app's Home reads it.
    await require('./database/ensureAppBanners').ensureAppBanners().catch((e) =>
      console.error('Ad management schema check failed:', e.message));
    // Lead Management tables (2026-12-28). Awaited: the app's enquiry form writes to them.
    await require('./database/ensureLeads').ensureLeads().catch((e) =>
      console.error('Leads schema check failed:', e.message));
    // Reports about participants (2026-12-29). Awaited: the app and the admin list use the table.
    await require('./database/ensureParticipantReports').ensureParticipantReports().catch((e) =>
      console.error('Participant reports schema check failed:', e.message));
    // Organizer Support tables (2026-12-30). Awaited: Event Studio and the admin portal use them.
    await require('./database/ensureOrganizerSupport').ensureOrganizerSupport().catch((e) =>
      console.error('Organizer support schema check failed:', e.message));
    // Contact Messages tables (2026-12-23). Awaited: the public form and the admin list read them.
    await require('./database/ensureContactMessages').ensureContactMessages().catch((e) =>
      console.error('Contact messages schema check failed:', e.message));
    // Contact alerts: opened_at + alert address (2026-12-24). Awaited: the message list reads the column.
    await require('./database/ensureContactAlerts').ensureContactAlerts().catch((e) =>
      console.error('Contact alerts schema check failed:', e.message));
    // Email login codes table + its email template (2026-12-23). Awaited: the login reads the table.
    await require('./database/ensureEmailLogin').ensureEmailLogin().catch((e) =>
      console.error('Email login schema check failed:', e.message));
    // Joining a public event by email code (2026-12-24). Awaited: the participant model reads its column.
    await require('./database/ensureEventJoinEmail').ensureEventJoinEmail().catch((e) =>
      console.error('Join by email schema check failed:', e.message));
    // Proved mobile numbers (2026-12-24). Awaited: the client and session models read the columns.
    await require('./database/ensureMobileProof').ensureMobileProof().catch((e) =>
      console.error('Mobile proof schema check failed:', e.message));
    // Clients apart from participants (2026-12-30). Awaited: the client model reads the column.
    await require('./database/ensureIsClient').ensureIsClient()
      .then((r) => { if (r) console.log(`Clients marked: ${r.clients}`); })
      .catch((e) => console.error('Client mark check failed:', e.message));
    // Codes that confirm deleting an account (2026-12-24). Awaited: the delete screens write to the table.
    await require('./database/ensureAccountDeletion').ensureAccountDeletion().catch((e) =>
      console.error('Account deletion schema check failed:', e.message));
    // invitation_sends.payload + template_code (2026-12-15). Awaited: the model reads them.
    await require('./database/ensureInvitationSendPayload').ensureInvitationSendPayload().catch((e) =>
      console.error('Invitation send schema check failed:', e.message));
    // WhatsApp invitations (2026-12-30). Awaited: two models read the new columns.
    await require('./database/ensureWhatsappInvitations').ensureWhatsappInvitations().catch((e) =>
      console.error('WhatsApp invitations schema check failed:', e.message));
    // The repeat check of invitation sends (2026-12-24). Awaited: every send writes to the table.
    await require('./database/ensureInvitationSendRequests').ensureInvitationSendRequests().catch((e) =>
      console.error('Invitation send requests schema check failed:', e.message));
    // Per-event plans (2026-12-16): ONE-TIME reset of existing clients' account Free plan
    // (events keep their plan). Awaited so no request sees a half-done reset.
    await require('./database/ensurePerEventPlans').ensurePerEventPlans()
      .then((r) => { if (r) console.log('Per-event plans reset:', JSON.stringify(r)); })
      .catch((e) => console.error('Per-event plans reset failed:', e.message));


    const server = http.createServer(app);

    /*
      Scheduled campaigns. Started HERE and nowhere else: a scheduler running
      in more than one place sends the same notification twice, and one that is
      never started makes "Schedule for Later" a button that silently does nothing.
    */
    /*
      PM2 cluster mode runs several copies of this file (NODE_APP_INSTANCE = 0, 1, ...).
      Only copy 0 runs the schedulers, or every reminder / campaign goes out once per
      copy. Fork mode and `node src/server.js` have no instance number = run them.
    */
    const instance = process.env.NODE_APP_INSTANCE;
    if (instance === undefined || instance === '0') {
      require('./services/campaignScheduler.service').start();
      // The mobile app's scheduled notifications (event_notifications).
      require('./services/eventNotificationScheduler.service').start();
      // QR joiners waiting for guest-limit room: let them in once there is room.
      require('./services/participantWaitlist.service').start();
      // Message Templates that fire on a date (reminders, digests, plan expiry).
      require('./services/organizerNotificationScheduler.service').start();
      // One-time repair, no-op once done: client accounts with no company were hidden
      // from Admin -> Clients (2026-12-03).
      require('./services/websiteClient.service').backfillMissingCompany().catch((e) =>
        console.error('Client company backfill failed:', e.message));
      // Performance indexes (2026-12-04), added only when missing.
      require('./database/ensureIndexes').ensureIndexes().catch((e) =>
        console.error('Index check failed:', e.message));
      // Push Notifications → Audience tables (2026-12-04), created only when missing.
      require('./database/ensurePushAudience').ensurePushAudience().catch((e) =>
        console.error('Push audience schema check failed:', e.message));
      // guests.source += 'qr' (2026-12-16) — QR self-registrations.
      require('./database/ensureGuestQrSource').ensureGuestQrSource().catch((e) =>
        console.error('Guest source check failed:', e.message));
      // event_join_requests (2026-12-17) — private-event join requests.
      require('./database/ensureEventJoinRequests').ensureEventJoinRequests().catch((e) =>
        console.error('Join requests table check failed:', e.message));
      // guests.mobile_key (2026-12-18) — indexed last-10-digits for mobile look-ups.
      require('./database/ensureGuestMobileKey').ensureGuestMobileKey().catch((e) =>
        console.error('Guest mobile key check failed:', e.message));
    } else {
      console.log(`Instance ${instance}: schedulers run on instance 0 only`);
    }

    server.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
      console.log(`Environment: ${process.env.NODE_ENV}`);

    });
  } catch (error) {
    console.error('Unable to start server:', error);
    process.exit(1);
  }
}

startServer();
