const { parsePhoneNumberFromString } = require('libphonenumber-js/max');

/** The library throws on a country code that does not exist ("+9"); here that is just "not a number". */
const parse = (text, options) => {
    try { return parsePhoneNumberFromString(text, options); } catch { return undefined; }
};

/**
 * Mobile number check by country code, from Google's libphonenumber rules
 * (offline — no API call). The app runs the same rules (phone_numbers_parser),
 * so both sides agree.
 *
 *   checkMobile('+91', '98765 43210')   → { ok: true, dialCode: '+91', national: '9876543210' }
 *   checkMobile('+91', '+971501234567') → { ok: true, dialCode: '+971', national: '501234567' }
 *   checkMobile('+91', '12345')         → { ok: false }
 *
 * A number typed with its own "+code" wins over [dialCode]. A leading trunk 0
 * ("098765…") is dropped. Landlines are refused — the number is used for
 * WhatsApp / SMS invitations.
 */
const MOBILE_TYPES = new Set(['MOBILE', 'FIXED_LINE_OR_MOBILE']);

const checkMobile = (dialCode, mobile) => {
    const raw = String(mobile ?? '').replace(/[\s\-()]/g, '');
    if (!raw) return { ok: false };
    const code = String(dialCode ?? '').replace(/\D/g, '') || '91';
    const parsed = parse(raw, { defaultCallingCode: code });
    if (!parsed || !parsed.isValid() || !MOBILE_TYPES.has(parsed.getType())) {
        return { ok: false };
    }
    return {
        ok: true,
        dialCode: `+${parsed.countryCallingCode}`,
        national: String(parsed.nationalNumber),
    };
};

/**
 * One spelling for "the same number": country code + national digits, "+919876543210". Used to
 * COMPARE two numbers (an event's contact, an account), so it never guesses by the last digits.
 * Free text is fine ("+91 98846-99435", "098846 99435", "919884699435"); [dialCode] is used when
 * the text has no country of its own, +91 when that is empty too. Null when there is no number.
 */
const fullNumber = (dialCode, mobile) => {
    const text = String(mobile ?? '').trim();
    const digits = text.replace(/\D/g, '');
    if (digits.length < 6) return null;
    const cc = String(dialCode ?? '').replace(/\D/g, '') || '91';
    const own = text.startsWith('+') || text.startsWith('00');
    const international = `+${digits.replace(/^0+/, '')}`;
    const parsed = own
        ? parse(international)
        : parse(digits, { defaultCallingCode: cc });
    if (parsed?.isValid()) return parsed.number;
    if (own) return international;
    // Digits only and longer than a national number: they may carry the country code already.
    if (digits.length > 10 && !digits.startsWith('0')) {
        if (digits.startsWith(cc) || parse(international)?.isValid()) return international;
    }
    return `+${cc}${digits.replace(/^0+/, '')}`;
};

/** { dialCode, national } of a fullNumber() value. */
const splitFull = (full) => {
    const parsed = parse(String(full || ''));
    if (parsed) return { dialCode: `+${parsed.countryCallingCode}`, national: String(parsed.nationalNumber) };
    const digits = String(full || '').replace(/\D/g, '');
    // Not a number we know: split so that the two halves still spell it. Too short to split = nothing to send to.
    return digits.length > 10 ? { dialCode: `+${digits.slice(0, -10)}`, national: digits.slice(-10) } : { dialCode: '', national: '' };
};

/**
 * Where to send a code for a fullNumber() value. The senders put the country code in front of 10
 * digits or fewer and take longer ones as they are, so a long number is handed over whole.
 */
const sendTarget = (full) => {
    const { dialCode, national } = splitFull(full);
    return { dialCode, mobile: national.length > 10 ? full.replace(/\D/g, '') : national };
};

/** "Please enter a valid mobile number for +91." */
const invalidMobileMessage = (dialCode) => {
    const code = String(dialCode ?? '').replace(/\D/g, '');
    return code
        ? `Please enter a valid mobile number for +${code}.`
        : 'Please enter a valid mobile number.';
};

module.exports = { checkMobile, invalidMobileMessage, fullNumber, splitFull, sendTarget };
