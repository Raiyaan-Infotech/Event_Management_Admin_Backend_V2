/**
 * What deleting an account removes (2026-12-24). Called only by accountDeletion.service.js, after the
 * person proved who they are and owns no event any more.
 *
 * Three rules:
 *   - what the person gave (profile, photos, answers, wishes, chats, scans, sessions) is deleted;
 *   - what belongs to somebody else stays without the person in it: a host's own guest list, chats
 *     of other participants, invoices;
 *   - events the person had already deleted are only marked deleted: those are removed for real here,
 *     with the guest lists behind them. Live events never reach this file.
 *
 * COLUMNS names every column that can point at an account. tests/account-deletion.test.js compares it
 * with the database: a new table with such a column fails there until it is handled here.
 */
const { sequelize, Sequelize } = require('../models');

const { QueryTypes } = Sequelize;
const NAME = 'Deleted user';

/** Rows that are the account's own, whatever they contain: [table, column]. */
const OWN_ROWS = [
    // Sign-in and settings
    ['client_sessions', 'website_client_id'],
    ['client_device_tokens', 'website_client_id'],
    ['client_two_factor', 'website_client_id'],
    ['client_backup_codes', 'website_client_id'],
    ['client_email_login_codes', 'website_client_id'],
    ['client_mobile_codes', 'website_client_id'],
    ['client_deletion_codes', 'website_client_id'],
    ['client_preferences', 'website_client_id'],
    ['client_notification_prefs', 'website_client_id'],
    ['client_notifications', 'website_client_id'],
    ['client_payment_methods', 'website_client_id'],
    ['client_qr_contacts', 'owner_client_id'],
    // As a guest of somebody's event
    ['event_wish_comments', 'author_client_id'],
    ['event_wish_likes', 'client_id'],
    ['event_wish_reads', 'reader_client_id'],
    ['event_wish_reports', 'reporter_client_id'],
    ['event_wish_blocks', 'author_client_id'],
    ['participant_reports', 'reported_client_id'],
    ['event_wishes', 'author_client_id'],
    ['event_contact_chats', 'participant_client_id'],
    ['event_download_logs', 'participant_client_id'],
    ['event_live_stream_views', 'website_client_id'],
    ['event_join_requests', 'requester_client_id'],
    ['event_participant_waitlist', 'participant_client_id'],
    ['event_notification_recipients', 'participant_client_id'],
    // Requests to EventInvit
    ['client_sales_enquiries', 'website_client_id'],
    ['leads', 'website_client_id'], // notes, replies, events and follow-ups go with it
    ['availability_requests', 'website_client_id'],
    ['organizer_support_chats', 'website_client_id'], // the messages and the feedback go with it
    ['organizer_support_presence', 'website_client_id'],
    // As a host. No live event is left, so these are remains of deleted ones and the guest book.
    ['events', 'website_client_id'],
    ['guest_reminders', 'website_client_id'],
    ['guest_notes', 'website_client_id'],
    ['guest_tags', 'website_client_id'],
    ['guests', 'website_client_id'],
    ['guest_groups', 'website_client_id'],
    ['invitation_sends', 'website_client_id'],
    ['invitation_send_requests', 'website_client_id'],
    ['splash_screens', 'website_client_id'],
    ['event_push_audiences', 'website_client_id'],
    ['event_message_campaigns', 'website_client_id'],
    ['event_messages', 'website_client_id'],
    ['event_notifications', 'website_client_id'],
    ['event_notification_template_prefs', 'website_client_id'],
    ['event_participants', 'website_client_id'],
    ['event_participant_response_logs', 'website_client_id'],
    ['event_participant_waitlist', 'website_client_id'],
    ['event_join_requests', 'website_client_id'],
    ['event_agenda_items', 'website_client_id'],
    ['event_downloads', 'website_client_id'],
    ['event_family_members', 'website_client_id'],
    ['event_gallery_items', 'website_client_id'],
    ['event_gallery_albums', 'website_client_id'],
    ['event_gallery_categories', 'website_client_id'],
    ['event_live_streams', 'website_client_id'],
    ['event_live_stream_types', 'website_client_id'],
    ['event_nearby_places', 'website_client_id'],
    ['event_social_links', 'website_client_id'],
    ['event_wish_comments', 'website_client_id'],
    ['event_wishes', 'website_client_id'],
];

/** Somebody else's rows that name the account: only the link (and a stored name) goes. */
const UNLINK = [
    ['events', 'organizer_client_id', null],
    ['event_participants', 'added_by_client_id', null],
    ['event_participants', 'checked_in_by_client_id', 'checked_in_by_name'],
    ['event_participants', 'verified_by_client_id', 'verified_by_name'],
    ['event_participant_response_logs', 'changed_by_client_id', null],
    ['event_gallery_items', 'uploaded_by', null],
    ['event_messages', 'sender_client_id', null],
    ['guest_notes', 'created_by_client_id', null],
    ['guest_reminders', 'created_by_client_id', null],
];

/** Handled by hand below. */
const SPECIAL = [
    'event_participants.participant_client_id', 'event_contact_chat_messages.sender_client_id',
    'participant_reports.reporter_client_id',
];
/** Kept: money records (tax and accounting law). Their personal fields are cleared below. */
const KEPT = [
    'client_invoices.website_client_id', 'client_transactions.website_client_id',
    'client_subscriptions.website_client_id', 'client_subscription_events.website_client_id',
    'event_bookings.website_client_id',
    // How many WhatsApp messages each event used: no name, number or text in it.
    'whatsapp_messages.website_client_id',
];
const COLUMNS = new Set([...OWN_ROWS, ...UNLINK].map(([t, c]) => `${t}.${c}`).concat(SPECIAL, KEPT));

/** Tables of an event that no foreign key removes with it. */
const EVENT_ROWS = [
    'event_download_logs', 'event_live_stream_views', 'event_push_audiences', 'event_wish_comments',
    'event_wish_reads', 'event_wish_reports', 'invitation_sends', 'splash_screens',
];

/** Files on rows that go: [table, columns, where]. `:id` = the account, `:events` = its deleted events. */
const FILES = [
    ['website_clients', ['avatar_url', 'cover_image_url'], '`id` = :id'],
    ['event_wishes', ['photo', 'video_url', 'thumbnail_url'], '`author_client_id` = :id'],
    ['event_wish_comments', ['photo'], '`author_client_id` = :id'],
    // Replies under the person's own wishes go with the wish.
    ['event_wish_comments', ['photo'], '`wish_id` IN (SELECT `id` FROM `event_wishes` WHERE `author_client_id` = :id)'],
    ['event_contact_chat_messages', ['photo'], '`chat_id` IN (SELECT `id` FROM `event_contact_chats` WHERE `participant_client_id` = :id)'],
    ['organizer_support_messages', ['photo'], '`chat_id` IN (SELECT `id` FROM `organizer_support_chats` WHERE `website_client_id` = :id)'],
    ['event_participants', ['photo'], '`participant_client_id` = :id'],
    ['availability_requests', ['attachment_url'], '`website_client_id` = :id'],
    ['guests', ['photo'], '`website_client_id` = :id'],
    ['splash_screens', ['background_url', 'decoration_url'], '`website_client_id` = :id'],
    ['events', ['venue_image', 'cover_image', 'organizer_image', 'custom_image', 'invitation_image', 'logo_image'], '`id` IN (:events)'],
    ['event_participants', ['photo'], '`event_id` IN (:events)'],
    ['event_family_members', ['photo'], '`event_id` IN (:events)'],
    ['event_gallery_items', ['url', 'thumbnail_url'], '`event_id` IN (:events)'],
    ['event_gallery_categories', ['cover_image'], '`event_id` IN (:events)'],
    ['event_gallery_albums', ['cover_image', 'music_url'], '`event_id` IN (:events)'],
    ['event_live_streams', ['cover_image'], '`event_id` IN (:events)'],
    ['event_social_links', ['icon_url'], '`event_id` IN (:events)'],
    ['event_downloads', ['file_url'], '`event_id` IN (:events)'],
    ['event_nearby_places', ['photo_url'], '`event_id` IN (:events)'],
    ['event_notifications', ['image_url'], '`event_id` IN (:events)'],
    ['event_message_campaigns', ['image_url'], '`event_id` IN (:events)'],
    ['event_wishes', ['photo', 'video_url', 'thumbnail_url'], '`event_id` IN (:events)'],
    ['event_wish_comments', ['photo'], '`event_id` IN (:events)'],
    ['event_contact_chat_messages', ['photo'], '`chat_id` IN (SELECT `id` FROM `event_contact_chats` WHERE `event_id` IN (:events))'],
];

/**
 * Everything of [client] (the locked row, read with every column), inside the caller's transaction.
 * Returns the addresses of files to remove once it is committed.
 */
const erase = async (client, transaction) => {
    const { id } = client;
    const run = (sql, replacements = {}) => sequelize.query(sql, { replacements: { id, ...replacements }, transaction });
    const select = (sql, replacements = {}) => sequelize.query(sql, {
        replacements: { id, ...replacements }, transaction, type: QueryTypes.SELECT,
    });
    const idsOf = async (sql, replacements) => (await select(sql, replacements)).map((r) => Number(r.id));
    /*
      Find first, then change by primary key. Most of these columns have no index, and an UPDATE or
      DELETE that scans locks every row it passes until the commit; a plain SELECT locks nothing.
    */
    const found = async (from, replacements) => idsOf(`SELECT \`${from.split('`')[1]}\`.\`id\` AS id FROM ${from}`, replacements);
    const removeWhere = async (from, replacements) => {
        const ids = await found(from, replacements);
        if (ids.length) await run(`DELETE FROM \`${from.split('`')[1]}\` WHERE \`id\` IN (:ids)`, { ids });
    };
    const updateWhere = async (table, set, where, replacements) => {
        const ids = await found(`\`${table}\` WHERE ${where}`, replacements);
        if (ids.length) await run(`UPDATE \`${table}\` SET ${set} WHERE \`id\` IN (:ids)`, { ids });
    };
    /** An empty list is not valid SQL in IN (); 0 is no row's id. */
    const list = (ids) => (ids.length ? ids : [0]);

    const events = list(await idsOf('SELECT `id` FROM `events` WHERE `website_client_id` = :id'));
    const wishes = list(await idsOf('SELECT `id` FROM `event_wishes` WHERE `author_client_id` = :id'));
    const chats = list(await idsOf('SELECT `id` FROM `event_contact_chats` WHERE `participant_client_id` = :id'));

    // One round trip for every address, before the rows are gone.
    const files = (await select(FILES.flatMap(([table, columns, where]) => columns.map((c) =>
        `SELECT \`${c}\` COLLATE utf8mb4_bin AS url FROM \`${table}\` WHERE ${where} AND \`${c}\` IS NOT NULL AND \`${c}\` <> ''`)).join(' UNION '),
    { events })).map((r) => r.url);
    const agenda = await select('SELECT `images` FROM `event_agenda_items` WHERE `event_id` IN (:events) AND `images` IS NOT NULL', { events });
    for (const row of agenda) {
        const images = typeof row.images === 'string' ? JSON.parse(row.images) : row.images;
        for (const i of [].concat(images || [])) files.push(typeof i === 'string' ? i : i?.url);
    }

    // The person's place on other people's events. A row they made by joining is theirs and goes; a
    // row the host typed stays as the host's, back to what the host knew.
    const rows = await select(
        'SELECT `id`, `guest_id`, `invite_source` FROM `event_participants` WHERE `participant_client_id` = :id FOR UPDATE',
    );
    const joined = list(rows.filter((r) => r.invite_source === 'qr').map((r) => Number(r.id)));
    const typed = list(rows.filter((r) => r.invite_source !== 'qr').map((r) => Number(r.id)));
    const mine = list(rows.map((r) => Number(r.id)));
    const guestIds = list(rows.map((r) => Number(r.guest_id)).filter(Boolean));

    // Lines in other people's bells that say the person's name ("Rahul joined", "New message from Rahul").
    await removeWhere(
        `\`client_notifications\` WHERE \`participant_id\` IN (:mine)
            OR (\`type\` LIKE 'contact_chat%' AND JSON_EXTRACT(\`meta\`, '$.chat_id') IN (:chats))
            OR (\`type\` LIKE 'wish%' AND JSON_EXTRACT(\`meta\`, '$.wish_id') IN (:wishes))`,
        { mine, chats, wishes },
    );
    await removeWhere('`event_push_audience_members` WHERE `participant_id` IN (:joined)', { joined });
    await removeWhere('`event_participant_response_logs` WHERE `participant_id` IN (:mine)', { mine });
    await run('DELETE FROM `event_participants` WHERE `id` IN (:joined)', { joined });
    await run(
        `UPDATE \`event_participants\` p LEFT JOIN \`guests\` g ON g.\`id\` = p.\`guest_id\`
            SET p.\`participant_client_id\` = NULL,
                p.\`name\` = COALESCE(g.\`name\`, p.\`name\`), p.\`email\` = IF(g.\`id\` IS NULL, p.\`email\`, g.\`email\`),
                p.\`first_name\` = IF(g.\`id\` IS NULL, p.\`first_name\`, g.\`first_name\`), p.\`last_name\` = IF(g.\`id\` IS NULL, p.\`last_name\`, g.\`last_name\`),
                p.\`whatsapp\` = IF(g.\`id\` IS NULL, p.\`whatsapp\`, g.\`whatsapp\`), p.\`company\` = IF(g.\`id\` IS NULL, p.\`company\`, g.\`company\`),
                p.\`address_line1\` = g.\`address_line1\`, p.\`address_line2\` = g.\`address_line2\`, p.\`city\` = g.\`city\`,
                p.\`state\` = g.\`state\`, p.\`postal_code\` = g.\`postal_code\`, p.\`country\` = g.\`country\`,
                p.\`title\` = g.\`title\`, p.\`gender\` = g.\`gender\`, p.\`relationship\` = g.\`relationship\`,
                p.\`relationship_option_id\` = g.\`relationship_option_id\`, p.\`photo\` = g.\`photo\`,
                p.\`date_of_birth\` = NULL, p.\`unverified_mobile\` = NULL, p.\`rsvp_side\` = NULL,
                p.\`dietary_preference\` = NULL, p.\`food_preference_option_id\` = NULL, p.\`special_requirements\` = NULL,
                p.\`custom_answers\` = NULL, p.\`notes\` = NULL, p.\`accommodation\` = 'unknown',
                p.\`response_type\` = 'none', p.\`rsvp_status\` = 'invited', p.\`responded_at\` = NULL,
                p.\`party_size\` = 1, p.\`plus_one\` = 0, p.\`plus_one_count\` = 0
          WHERE p.\`id\` IN (:typed)`,
        { typed },
    );
    // Before 2026-12-17 a scan also wrote the joiner into the host's guest book: that copy is the person's.
    const scanned = list(await idsOf("SELECT `id` FROM `guests` WHERE `id` IN (:guestIds) AND `source` = 'qr'", { guestIds }));
    await removeWhere('`invitation_sends` WHERE `guest_id` IN (:scanned)', { scanned });
    await run('DELETE FROM `guests` WHERE `id` IN (:scanned)', { scanned });
    // The host's own entry stays; the answer in it was the person's.
    await run(
        `UPDATE \`guests\` SET \`rsvp_response\` = NULL, \`rsvp_attending\` = NULL, \`rsvp_meal\` = NULL, \`rsvp_note\` = NULL,
                \`rsvp_decline_reason\` = NULL, \`rsvp_responded_at\` = NULL WHERE \`id\` IN (:guestIds)`,
        { guestIds },
    );

    // Written as an event's contact person: the chat is the other guest's, the sender becomes nobody.
    await updateWhere('event_contact_chat_messages', '`sender_client_id` = 0', "`sender_client_id` = :id AND `sender_side` = 'team'");

    // A report the person sent is about somebody else and may still be open: it stays, without them and their words.
    await updateWhere(
        'participant_reports', `\`reporter_client_id\` = NULL, \`reporter_name\` = ${sequelize.escape(NAME)}, \`note\` = NULL`,
        '`reporter_client_id` = :id',
    );

    // Deleted events: the rows no foreign key takes along, then the events themselves (OWN_ROWS).
    await removeWhere('`event_push_audience_members` WHERE `audience_id` IN (SELECT a.`id` FROM `event_push_audiences` a WHERE a.`event_id` IN (:events) OR a.`website_client_id` = :id)', { events });
    for (const table of EVENT_ROWS) await removeWhere(`\`${table}\` WHERE \`event_id\` IN (:events)`, { events }); // eslint-disable-line no-await-in-loop
    await updateWhere('event_bookings', '`event_id` = NULL', '`event_id` IN (:events)', { events });

    for (const [table, column, name] of UNLINK) {
        // eslint-disable-next-line no-await-in-loop
        await updateWhere(table, `${name ? `\`${name}\` = ${sequelize.escape(NAME)}, ` : ''}\`${column}\` = NULL`, `\`${column}\` = :id`);
    }
    // Saved from a scan of the person's QR, on other people's phones.
    await removeWhere("`client_qr_contacts` WHERE `person_kind` = 'client' AND `person_id` = :id");
    for (const [table, column] of OWN_ROWS) {
        // The one-code-per-account tables have the account as their primary key and no `id`.
        const direct = /_codes$/.test(table) && table !== 'client_backup_codes';
        // eslint-disable-next-line no-await-in-loop
        await (direct ? run(`DELETE FROM \`${table}\` WHERE \`${column}\` = :id`) : removeWhere(`\`${table}\` WHERE \`${column}\` = :id`));
    }

    // Rows that know the person only by their number or address.
    const national = String(client.mobile || '').replace(/\D/g, '');
    if (national) {
        const mobiles = [...new Set([national, national.slice(-10)])];
        const replacements = { mobiles, vendor: client.vendor_id };
        await removeWhere('`client_qr_contacts` WHERE `owner_contact_person_id` IN (SELECT l.`id` FROM `contact_person_logins` l WHERE l.`vendor_id` = :vendor AND l.`mobile` IN (:mobiles))', replacements);
        await removeWhere('`contact_person_logins` WHERE `vendor_id` = :vendor AND `mobile` IN (:mobiles)', replacements);
        await removeWhere('`signup_otps` WHERE `vendor_id` = :vendor AND `mobile` IN (:mobiles)', replacements);
    }
    if (client.email) await removeWhere('`event_join_email_codes` WHERE `email` = :email', { email: client.email });
    // The admin's change log keeps "who changed a client, when"; the values are the person's.
    const known = [client.email, client.mobile].filter(Boolean);
    if (known.length) {
        await updateWhere(
            'activity_logs', '`old_values` = NULL, `new_values` = NULL', `\`module\` = 'WebsiteClient'
                AND (JSON_UNQUOTE(JSON_EXTRACT(\`old_values\`, '$.email')) IN (:known) OR JSON_UNQUOTE(JSON_EXTRACT(\`new_values\`, '$.email')) IN (:known)
                  OR JSON_UNQUOTE(JSON_EXTRACT(\`old_values\`, '$.mobile')) IN (:known) OR JSON_UNQUOTE(JSON_EXTRACT(\`new_values\`, '$.mobile')) IN (:known))`,
            { known },
        );
    }

    // Money records stay. A tax invoice must name its buyer; a free one need not.
    await run('UPDATE `client_invoices` SET `billing_email` = NULL, `notes` = NULL WHERE `website_client_id` = :id');
    await run(`UPDATE \`client_invoices\` SET \`billing_name\` = ${sequelize.escape(NAME)}, \`billing_address\` = NULL, \`billing_gstin\` = NULL WHERE \`website_client_id\` = :id AND \`total\` = 0`);
    await run('UPDATE `client_transactions` SET `client_payment_method_id` = NULL, `method_last4` = NULL, `method_label` = NULL WHERE `website_client_id` = :id');
    await run(
        `UPDATE \`client_subscriptions\` SET \`cancellation_comments\` = NULL, \`pending_plan_id\` = NULL, \`pending_effective_at\` = NULL,
                \`cancelled_at\` = IF(\`status\` IN ('active','trialing'), UTC_TIMESTAMP(), \`cancelled_at\`),
                \`status\` = IF(\`status\` IN ('active','trialing'), 'cancelled', \`status\`)
          WHERE \`website_client_id\` = :id`,
    );
    await run("UPDATE `event_bookings` SET `status` = 'cancelled' WHERE `website_client_id` = :id AND `status` = 'reserved'");

    // The row stays, empty, because the money records point at it.
    await run(
        `UPDATE \`website_clients\` SET \`name\` = ${sequelize.escape(NAME)}, \`company_name\` = NULL, \`bio\` = NULL, \`date_of_birth\` = NULL,
                \`gender\` = NULL, \`profession\` = NULL, \`country\` = NULL, \`state\` = NULL, \`city\` = NULL, \`postal_code\` = NULL,
                \`address\` = NULL, \`visible_fields\` = NULL, \`social_links\` = NULL, \`profile_visibility\` = 'private',
                \`email\` = NULL, \`dial_code\` = NULL, \`mobile\` = NULL, \`password\` = NULL, \`provider_id\` = NULL,
                \`avatar_url\` = NULL, \`cover_image_url\` = NULL, \`email_verified\` = 0, \`mobile_verified\` = 0,
                \`otp_hash\` = NULL, \`otp_expires_at\` = NULL, \`otp_attempts\` = 0, \`otp_sent_to\` = NULL,
                \`mobile_proved\` = NULL, \`mobile_proved_at\` = NULL, \`qr_code\` = NULL, \`qr_token\` = NULL,
                \`favourite_templates\` = NULL, \`favourite_events\` = NULL, \`quick_actions\` = NULL, \`last_login_at\` = NULL,
                \`subscription_plan_id\` = NULL, \`is_active\` = 0, \`updated_at\` = UTC_TIMESTAMP(), \`deleted_at\` = UTC_TIMESTAMP()
          WHERE \`id\` = :id`,
    );
    return [...new Set(files.filter(Boolean))];
};

module.exports = { erase, COLUMNS, NAME };
