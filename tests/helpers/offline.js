/**
 * Load FIRST in a test that could send something: no email, WhatsApp, SMS or push can leave this
 * computer. Amazon SES and MSG91 are switched off and every connection to another machine is
 * stopped (and counted in `blocked`). `proveOff()` throws when one of them is still on.
 */
require('dotenv').config();
for (const k of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'SES_ACCESS_KEY_ID', 'SES_SECRET_ACCESS_KEY', 'AWS_REGION', 'SES_REGION']) process.env[k] = '';
process.env.MSG91_OTP_ENABLED = 'false';
process.env.MSG91_SMS_OTP_ENABLED = 'false';
process.env.MSG91_INVITATIONS_ENABLED = 'false';

const net = require('net');
const blocked = [];
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guarded(...args) {
    const o = Array.isArray(args[0]) ? args[0][0] : args[0];
    const host = o && typeof o === 'object' ? o.host || 'localhost' : (typeof args[1] === 'string' && args[1]) || 'localhost';
    if (/^(localhost|127\.|::1)/.test(host)) return connect.apply(this, args);
    blocked.push(host);
    process.nextTick(() => this.destroy(new Error('stopped by the test: not this computer')));
    return this;
};

const proveOff = () => {
    if (!/localhost|127\.0\.0\.1/.test(process.env.DB_HOST)) throw new Error('Local database only.');
    if (require('../../src/services/sesMailer.service').isConfigured()) throw new Error('Amazon SES must be off.');
    if (!require('../../src/services/msg91Whatsapp.service').isDisabled()) throw new Error('MSG91 must be off.');
};

module.exports = { blocked, proveOff };
