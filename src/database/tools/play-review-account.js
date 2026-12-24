#!/usr/bin/env node
/**
 * Google Play's review login (services/reviewLogin.service.js), made by hand (2026-12-24).
 *
 * 1. On your own PC, once: a new code and its hash. The code is shown here and saved nowhere; only
 *    the hash goes to the server.
 *      node src/database/tools/play-review-account.js --new-code
 *
 * 2. Where the backend runs, with PLAY_REVIEW_MOBILE and PLAY_REVIEW_CODE_HASH in its .env:
 *      node src/database/tools/play-review-account.js --event 12              dry run
 *      node src/database/tools/play-review-account.js --event 12 --apply
 *    makes the review account and puts it on event 12 as a participant. Safe to run
 *    again: what is already right stays as it is. Nobody is notified.
 *
 *    --name "App Review"   name of a new account
 *    --use-existing        accept an account that somebody else may already use
 *    --production          needed on anything but a development PC with a local database
 */
const crypto = require('crypto');
const path = require('path');

const isLocal = () => process.env.NODE_ENV === 'development' && /^(localhost|127\.0\.0\.1|::1)$/.test(process.env.DB_HOST || '');

const newCode = () => {
    for (;;) {
        const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
        // Not one somebody would try first: few different digits, or a straight run.
        const run = '01234567890'.includes(code) || '09876543210'.includes(code);
        if (new Set(code).size >= 4 && !run) return code;
    }
};

/** Makes or repairs the review account. Returns what was (or would be) done; throws what stands in the way. */
const prepare = async ({ eventId, name = 'App Review', apply = false, useExisting = false, production = false }) => {
    if (!isLocal() && !production) throw new Error('This is not a development PC with a local database. Add --production if you really mean this server.');
    const m = require('../../models');
    const review = require('../../services/reviewLogin.service');
    const { assertParticipantCapacity } = require('../../services/clientParticipant.service');
    const { splitFull, fullNumber } = require('../../utils/phone');
    const { Op } = m.Sequelize;

    const now = review.config();
    if (!now) throw new Error('PLAY_REVIEW_MOBILE or PLAY_REVIEW_CODE_HASH is missing or not valid in .env.');
    const event = Number(eventId) > 0 ? await m.Event.findByPk(Number(eventId)) : null;
    if (!event) throw new Error('Give the sample event: --event <id> of an event that is not deleted.');

    const { dialCode, national } = splitFull(now.mobile);
    const digits = now.mobile.slice(1);
    const spellings = [...new Set([national, digits])];
    const done = [];

    await m.sequelize.transaction(async (transaction) => {
        const rows = await m.WebsiteClient.findAll({
            where: { vendor_id: review.DEFAULT_VENDOR_ID, mobile: { [Op.in]: spellings } },
            paranoid: false, transaction, lock: transaction.LOCK.UPDATE,
            attributes: ['id', 'name', 'email', 'dial_code', 'mobile', 'vendor_id', 'subscription_plan_id', 'is_active', 'mobile_proved', 'deleted_at'],
        });
        if (rows.some((r) => r.deleted_at)) throw new Error('A removed account still holds this number. Use another number, or free it in Admin first.');
        let [client] = rows;
        if (rows.length > 1 || (client && fullNumber(client.dial_code, client.mobile) !== now.mobile)) {
            throw new Error('Another account already uses these digits. Use another number.');
        }

        if (client) {
            const why = await review.refusal(client);
            if (why) throw new Error(`Account ${client.id} cannot be the review account: ${why}. Use another number.`);
            const elsewhere = await m.EventParticipant.count({ where: { participant_client_id: client.id, event_id: { [Op.ne]: event.id } }, transaction });
            if ((client.email || client.mobile_proved || elsewhere) && !useExisting) {
                throw new Error(`Account ${client.id} looks like somebody's own (email, confirmed number or other events). Everybody with the review code could open it. Use another number, or add --use-existing.`);
            }
            if (Number(client.is_active) !== 1) {
                done.push('account switched on again');
                if (apply) await client.update({ is_active: 1 }, { hooks: false, transaction });
            }
            if (await m.ClientTwoFactor.count({ where: { website_client_id: client.id }, transaction })) {
                done.push('two-step verification removed: the app cannot ask for it');
                if (apply) {
                    await m.ClientTwoFactor.destroy({ where: { website_client_id: client.id }, transaction });
                    await m.ClientBackupCode.destroy({ where: { website_client_id: client.id }, transaction });
                }
            }
        } else {
            done.push('account made');
            if (apply) {
                const vendor = await m.Vendor.findByPk(review.DEFAULT_VENDOR_ID, { attributes: ['id', 'company_id'], transaction });
                client = await m.WebsiteClient.create({
                    name, dial_code: dialCode, mobile: national, vendor_id: review.DEFAULT_VENDOR_ID,
                    company_id: vendor?.company_id ?? null, source: 'website', is_active: 1,
                }, { transaction });
            }
        }

        const place = await m.EventParticipant.findOne({
            where: { event_id: event.id, [Op.or]: [{ mobile: { [Op.in]: spellings } }, ...(client ? [{ participant_client_id: client.id }] : [])] },
            transaction, lock: transaction.LOCK.UPDATE,
        });
        if (place?.is_blocked) throw new Error(`The host blocked this number on event ${event.id}.`);
        if (!place) {
            await assertParticipantCapacity(event.id, 1, { transaction });
            done.push('put on the event as a participant');
            if (apply) {
                await m.EventParticipant.create({
                    event_id: event.id, website_client_id: event.website_client_id, participant_client_id: client.id,
                    company_id: event.company_id ?? client.company_id, name: client.name, dial_code: dialCode, mobile: national,
                    invite_source: 'manual', rsvp_status: 'invited', invited_at: new Date(),
                }, { transaction });
            }
        } else if (!client || Number(place.participant_client_id) !== Number(client.id)) {
            done.push('place on the event linked to the account');
            if (apply) await place.update({ participant_client_id: client.id }, { transaction });
        }
    });
    return { event: { id: event.id, name: event.name }, done };
};

module.exports = { prepare, newCode };

if (require.main === module) {
    require('dotenv').config({ path: path.join(__dirname, '..', '..', '..', '.env') });
    const args = process.argv.slice(2);
    const flag = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
    (async () => {
        if (args.includes('--new-code')) {
            const code = newCode();
            console.log(`\nReview code (for the Play Console, App access): ${code}`);
            console.log('Keep it in your password manager. It is not saved anywhere and cannot be shown again.\n');
            console.log("For the server's .env (this is only the hash):");
            console.log(`PLAY_REVIEW_CODE_HASH='${await require('bcryptjs').hash(code, 12)}'\n`);
            return;
        }
        const apply = args.includes('--apply');
        const { mobileForLog } = require('../../utils/logPrivacy');
        const r = await prepare({
            eventId: flag('event'), name: flag('name'), apply,
            useExisting: args.includes('--use-existing'), production: args.includes('--production'),
        });
        console.log(`\nReview number: ${mobileForLog(process.env.PLAY_REVIEW_MOBILE)}\nEvent: ${r.event.id} ${r.event.name}`);
        console.log(r.done.length ? `${apply ? 'Done' : 'Would do'}: ${r.done.join('; ')}.` : 'Everything is already in place.');
        if (!apply && r.done.length) console.log('Nothing was changed. Add --apply to do it.');
    })().then(() => process.exit(0), (e) => { console.error(`\nNot done: ${e.message}`); process.exit(1); });
}
