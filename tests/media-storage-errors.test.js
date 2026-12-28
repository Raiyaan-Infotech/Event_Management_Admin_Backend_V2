/**
 * A storage failure must not show the bucket, key, host or server path to the caller; the log keeps
 * it (2026-12-28). S3 and the settings are stubbed: no database, no network, nothing stored.
 *
 *   node tests/media-storage-errors.test.js
 */
const fs = require('fs');
const { S3Client } = require('@aws-sdk/client-s3');
const { Setting } = require('../src/models');
const logger = require('../src/utils/logger');
const errorHandler = require('../src/middleware/errorHandler');
const media = require('../src/services/media.service');

let passed = 0, failed = 0;
const ok = (label, cond, extra) => {
    if (cond) passed += 1; else failed += 1;
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${label} ${cond ? '' : JSON.stringify(extra)}`);
};

const RAW = 'AccessDenied: arn:aws:s3:::secret-bucket/tenant/a.jpg at secret-bucket.s3.ap-south-1.amazonaws.com';
const s3 = { driver: 's3', aws_bucket: 'secret-bucket', aws_region: 'ap-south-1', aws_access_key: 'x', aws_secret_key: 'y' };
let settings = s3;
Setting.findAll = async ({ where }) => (where.group === 'media' ? Object.entries(settings).map(([key, value]) => ({ key, value })) : []);
let send = async () => { throw new Error(RAW); };
S3Client.prototype.send = (command) => send(command);
let logged = [];
logger.logError = (e) => { logged.push(e.message); };
console.error = () => {}; // errorHandler prints the error it was given

const file = () => ({ buffer: Buffer.from('x'), mimetype: 'text/plain', size: 1, originalname: 'a.txt' });
/** The answer a visitor would get for the failure of [fn]. */
const answer = async (fn) => {
    logged = [];
    try { await fn(); return { status: 200 }; } catch (err) {
        const out = {};
        errorHandler(err, { method: 'POST' }, { status(s) { out.status = s; return this; }, json(b) { out.message = b.message; out.body = JSON.stringify(b); } });
        return out;
    }
};

(async () => {
    const cases = [
        ['upload', () => media.upload(file()), 'The file could not be uploaded. Please try again.'],
        ['replace', () => media.upload(file(), { customPath: 'a/b.txt' }), 'The file could not be uploaded. Please try again.'],
        ['delete', () => media.deleteFile('a/b.txt'), 'The file could not be deleted. Please try again.'],
        ['list', () => media.listFiles('a'), 'The files could not be loaded. Please try again.'],
        ['folder', () => media.createFolder('a'), 'The folder could not be created. Please try again.'],
        ['copy', () => media.copyFile('a/b.txt', 'c', 'b.txt'), 'The file could not be copied. Please try again.'],
        ['move, copy fails', () => media.moveFile('a/b.txt', 'c'), 'The file could not be copied. Please try again.'],
        ['rename, copy fails', () => media.renameFile('a/b.txt', 'c.txt'), 'The file could not be copied. Please try again.'],
    ];
    for (const [name, fn, message] of cases) {
        const a = await answer(fn);
        ok(`${name}: 500 with the plain message only`, a.status === 500 && a.message === message && !/secret-bucket|amazonaws|tenant|AccessDenied/.test(a.body), a);
        ok(`${name}: the log keeps the detail`, logged.includes(RAW), logged);
    }

    send = async (c) => { if (c.constructor.name === 'DeleteObjectCommand') throw new Error(RAW); return {}; };
    for (const [name, fn] of [['move', () => media.moveFile('a/b.txt', 'c')], ['rename', () => media.renameFile('a/b.txt', 'c.txt')]]) {
        const a = await answer(fn);
        ok(`${name}, delete fails: says the delete failed`, a.status === 500 && a.message === 'The file could not be deleted. Please try again.' && logged.includes(RAW), a);
    }

    settings = { ...s3, aws_bucket: '' };
    for (const [name, fn] of [['upload', () => media.upload(file())], ['list', () => media.listFiles('no-bucket')]]) {
        const a = await answer(fn);
        ok(`${name}: "not configured" stays a 400`, a.status === 400 && a.message === 'Storage bucket is not configured', a);
    }

    settings = { driver: 'local' };
    const none = 'qa-none/missing.txt';
    for (const [name, fn] of [['copy', () => media.copyFile(none, 'x', 'y.txt')], ['move', () => media.moveFile(none, 'x')], ['rename', () => media.renameFile(none, 'y.txt')]]) {
        const a = await answer(fn);
        ok(`local ${name} of a missing file: 404, no server path`, a.status === 404 && a.message === 'That file no longer exists.', a);
    }
    const mkdir = fs.mkdirSync;
    fs.mkdirSync = () => { throw new Error("EACCES: permission denied, mkdir '/srv/app/uploads/a'"); };
    const a = await answer(() => media.createFolder('a'));
    fs.mkdirSync = mkdir;
    ok('local folder failure: no server path, detail in the log', a.message === 'The folder could not be created. Please try again.' && /\/srv\/app/.test(logged[0]), a);
    ok('a path outside uploads stays a 400', (await answer(() => media.deleteFile('../.env'))).status === 400);

    settings = s3; send = async () => ({});
    ok('a working upload still works', (await media.upload(file())).url.startsWith('https://secret-bucket.s3.'));

    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.log(e); process.exit(1); });
