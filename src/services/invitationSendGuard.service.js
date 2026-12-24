const crypto = require('crypto');
const { sequelize } = require('../models');
const ApiError = require('../utils/apiError');

/**
 * Is this send a repeat of one already taken? (2026-12-24)
 *
 * A double click or a retry after a lost answer used to email every guest twice. The portal now
 * sends one `request_key` per send; portals without it are recognised by the same content to the
 * same guests within REPEAT_MINUTES. The row is written in the SAME transaction as the
 * invitations, and its unique key makes the second request wait for the first, also in the other
 * server process.
 */
const REPEAT_MINUTES = 5;
const KEEP_DAYS = 30;
const KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;

const sha256 = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

const cleanKey = (raw) => {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'string' || !KEY_RE.test(raw)) {
        throw ApiError.badRequest('request_key must be 8 to 64 letters, digits, "-" or "_".');
    }
    return raw;
};

const COLUMNS = `batch_key, content_hash, picked, created_at > NOW() - INTERVAL ${REPEAT_MINUTES} MINUTE AS recent`;

const sameContent = (row, contentHash) => {
    if (row.content_hash !== contentHash) {
        throw ApiError.conflict('This send was already used for a different invitation. Please press Send again.');
    }
    return row;
};

/** The first send made with this key, or null. Read before the checks a late retry would fail. */
const findByKey = async (clientId, key, contentHash) => {
    const [[row]] = await sequelize.query(
        `SELECT ${COLUMNS} FROM invitation_send_requests WHERE website_client_id = :clientId AND request_hash = :hash`,
        { replacements: { clientId, hash: sha256(['key', key]) } },
    );
    return row ? sameContent(row, contentHash) : null;
};

/**
 * Takes the request inside the send's transaction. null = it is new, go on. Otherwise the row of
 * the send it repeats, and nothing may be written or sent.
 */
const claim = async ({ clientId, key, contentHash, guestIds, batchKey, picked }, transaction) => {
    const hash = key ? sha256(['key', key]) : sha256(['content', contentHash, guestIds]);
    const run = (sql, extra = {}) => sequelize.query(sql, {
        replacements: { clientId, hash, contentHash, batchKey, picked, ...extra }, transaction,
    });
    // Waits here while another request with the same hash is still being written.
    await run(`INSERT INTO invitation_send_requests (website_client_id, request_hash, content_hash, batch_key, picked)
               VALUES (:clientId, :hash, :contentHash, :batchKey, :picked) ON DUPLICATE KEY UPDATE id = id`);
    const [[row]] = await run(`SELECT ${COLUMNS} FROM invitation_send_requests
                                WHERE website_client_id = :clientId AND request_hash = :hash FOR UPDATE`);
    if (row.batch_key === batchKey) return null;
    if (key) return sameContent(row, contentHash);

    if (Number(row.recent)) {
        // Trying again is right when nothing arrived, or when that send was deleted from the history.
        const [[left]] = await run(
            `SELECT COUNT(*) AS n FROM invitation_sends
              WHERE website_client_id = :clientId AND batch_key = :first AND deleted_at IS NULL AND status <> 'failed'`,
            { first: row.batch_key },
        );
        if (Number(left.n)) return row;
    }
    await run(`UPDATE invitation_send_requests SET batch_key = :batchKey, picked = :picked, created_at = NOW()
                WHERE website_client_id = :clientId AND request_hash = :hash`);
    return null;
};

/** The client's old requests; only the last minutes matter, the rest is for looking back. */
const forgetOld = (clientId) => sequelize.query(
    `DELETE FROM invitation_send_requests WHERE website_client_id = :clientId AND created_at < NOW() - INTERVAL ${KEEP_DAYS} DAY`,
    { replacements: { clientId } },
);

module.exports = { cleanKey, findByKey, claim, forgetOld, sha256 };
