/**
 * Sending a 6-digit code to a mobile (WhatsApp, and SMS when switched on): one place for sign-up,
 * the phone step after Google / Facebook, mobile login and joining by QR (2026-12-24).
 *
 * ── WHERE OTP_ACCEPT_ANY=true LETS ANY CODE IN ──────────────────────────────
 *   1. mobile login                      websiteClient.service      verifyLoginOtp
 *   2. joining an event by QR + mobile   guestRegistration.service  verifyOtp
 *   3. phone step after Google/Facebook  websiteClientOAuth.service verifyMobileOtp
 * Nowhere else: sign-up, contact person login, change of mobile, email login, join by email and
 * password reset always check the code. In all three the right code is still recognised, and only
 * the right code marks a number verified or proved (mobileProof.service).
 */
const msg91 = require('./msg91Whatsapp.service');
const msg91Sms = require('./msg91Sms.service');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');
const { isDevelopment, acceptAnyCode } = require('../utils/env');
const { mobileForLog, textForLog } = require('../utils/logPrivacy');
const { fullNumber } = require('../utils/phone');
const reviewLogin = require('./reviewLogin.service');

/**
 * Returns { delivered, reason, silent, echo }.
 *   silent: this is a development machine that sends nothing on purpose (WhatsApp off / not set up)
 *   echo:   the code may be shown on screen: silent, or OTP_DEV_ECHO asks for it. Development only.
 */
const deliver = async ({ dialCode, mobile, code, purpose }) => {
    if (reviewLogin.isReviewNumber(fullNumber(dialCode, mobile))) {
        logger.warn?.(`[play-review] ${purpose} code not sent: no code goes to the review number`);
        return { delivered: false, reason: 'review_number', silent: false, echo: false };
    }
    const [wa, sms] = await Promise.all([
        msg91.sendOtp({ dialCode, mobile, code, purpose }),
        msg91Sms.sendOtp({ dialCode, mobile, code, purpose }),
    ]);
    const delivered = wa.delivered || sms.delivered;
    const silent = isDevelopment() && !delivered && ['disabled', 'not_configured'].includes(wa.reason);
    if (!delivered) {
        logger.error?.(
            `[OTP] ${purpose} code NOT SENT to ${mobileForLog(`${dialCode || ''}${mobile}`)}: `
            + `whatsapp=${textForLog(wa.reason)} sms=${textForLog(sms.reason)}${isDevelopment() ? ` code=${code}` : ''}`,
        );
    }
    return {
        delivered,
        reason: delivered ? null : wa.reason,
        silent,
        echo: silent || (isDevelopment() && process.env.OTP_DEV_ECHO === 'true'),
    };
};

/**
 * The sign-in codes (login, contact person, QR join): sends the code and returns the answer's
 * delivery fields. When nothing went out the person is told so, after `forget` removes the stored
 * code; except while OTP_ACCEPT_ANY is on, because the test logins then need no real code
 * (`neverAcceptsAny`: this one always does).
 */
const sendSignInCode = async ({ forget, neverAcceptsAny = false, ...message }) => {
    const { delivered, reason, echo } = await deliver(message);
    if (!delivered && !echo && (neverAcceptsAny || !acceptAnyCode())) {
        await forget();
        throw new ApiError('We could not send the code right now. Please try again in a few minutes.', 503);
    }
    return {
        delivered,
        ...(!delivered && isDevelopment() ? { delivery_error: reason } : {}),
        ...(echo ? { dev_code: message.code } : {}),
    };
};

module.exports = { deliver, sendSignInCode };
