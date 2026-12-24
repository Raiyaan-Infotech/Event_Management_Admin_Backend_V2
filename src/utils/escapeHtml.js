const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** A value going into HTML (text or a quoted attribute). Once only: never on something already escaped. */
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => MAP[c]);

module.exports = { escapeHtml };
