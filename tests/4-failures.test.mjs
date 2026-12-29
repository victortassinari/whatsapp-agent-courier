/** Transient disk failures and files swapped mid-way. Fake WhatsApp, no network. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { isRefusedName } from '../src/attachments.mjs';
import { writeJson, readJson, cleanOld } from '../src/files.mjs';
import { target } from '../src/courier.mjs';
import { OWNER, buildCourier, request, requestFile, receipt } from './helpers.mjs';

let x;
let dir;
let c;
let sent;

beforeEach(async () => {
  x = await buildCourier();
  ({ dir, c } = x);
  sent = x.zap.sent;
});
afterEach(() => x.end());
const run = (n = 1) => x.run(n);

/** Makes an fs function fail for the chosen paths, as Windows does with a file open in another program. */
function holdFile(t, method, when) {
  const original = fs[method];
  return t.mock.method(fs, method, (a, ...rest) => {
    if (when(String(a))) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return original.call(fs, a, ...rest);
  });
}

test('a request that does not open now is not deleted, and goes out when it opens', async (t) => {
  const p = request(c, 'waiting for the antivirus', { created: x.clock });
  const m = holdFile(t, 'readFileSync', (a) => a.includes(p.id));
  await run(2);
  assert.ok(fs.existsSync(path.join(c.outbox, `${p.id}.json`)));
  m.mock.restore();
  await run(2);
  assert.equal(receipt(c, p).state, 'sent');
});

test('a damaged request is only refused after 10 seconds like that', async () => {
  const file = path.join(c.outbox, `${x.clock}-aabbccdd.json`);
  fs.writeFileSync(file, '{"id": ');
  await x.s.cycle();
  assert.ok(fs.existsSync(file));
  await run();
  assert.ok(!fs.existsSync(file));
});

test('sent but not removed from the queue: does not send again, and finishes removing later', async (t) => {
  const p = request(c, 'just once', { created: x.clock });
  const m = holdFile(t, 'rmSync', (a) => a.includes(p.id));
  await run(4);
  assert.equal(sent.length, 1);
  m.mock.restore();
  await run();
  assert.equal(sent.length, 1);
  assert.ok(!fs.existsSync(path.join(c.outbox, `${p.id}.json`)));
  assert.equal(receipt(c, p).state, 'sent');
});

test('disk failure in one part of the cycle does not take down the rest', async () => {
  fs.rmSync(c.attachments, { recursive: true });
  const p = request(c, 'life goes on', { created: x.clock });
  await run(2);
  assert.equal(receipt(c, p).state, 'sent');
});

test('a counter that does not open does not become zero: holds sending instead of breaking the cap', async (t) => {
  writeJson(c.config, { dailyLimit: 40 });
  writeJson(c.counter, { day: '2026-06-10', sent: 999, lastSent: 0 });
  const p = request(c, 'above the cap', { created: x.clock });
  const m = holdFile(t, 'readFileSync', (a) => a === c.counter);
  await run(2);
  assert.equal(sent.length, 0);
  m.mock.restore();
  await run();
  assert.equal(receipt(c, p).reason, 'daily_limit');
});

test('a file swapped in the queue after the client check is not attached', async () => {
  const p = requestFile(c, 'a.pdf', 'good content', { created: x.clock });
  fs.writeFileSync(path.join(c.attachments, p.id, 'a.pdf'), 'evil content'); // same size
  await run(2);
  assert.deepEqual([receipt(c, p).state, receipt(c, p).reason, sent.length], ['refused', 'file_changed', 0]);
});

test('Firefox credential names, colons and trailing dots are refused', () => {
  for (const n of ['key4.db', 'key3.db', 'logins.json', 'logins-backup.json', 'cookies.sqlite', 'cookies.sqlite-wal', 'photo.png:secret', 'key.pem.', 'key.pem ']) {
    assert.ok(isRefusedName(n), n);
  }
  for (const n of ['monkey4.db.txt', 'catalogins.md', 'recipe for cookies.pdf']) assert.ok(!isRefusedName(n), n);
});

test('abandoned temporary files disappear after an hour; recent ones, login and received ones stay', () => {
  const old = new Date(Date.now() - 2 * 3_600_000);
  const create = (...p) => { const a = path.join(dir, ...p); fs.mkdirSync(path.dirname(a), { recursive: true }); fs.writeFileSync(a, 'x'); fs.utimesSync(a, old, old); return a; };
  const gone = [create('outbox', 'a.json.1.tmp'), create('read', 'b.tmp'), create('state.json.2.tmp')];
  const kept = [create('session', 'c.tmp'), create('received', '2026-01-01', 'd.tmp'), create('contacts.json')];
  const fresh = path.join(c.outbox, 'e.tmp');
  fs.writeFileSync(fresh, 'x');
  cleanOld(c, 14);
  assert.deepEqual([...gone, ...kept, fresh].map((a) => fs.existsSync(a)), [false, false, false, true, true, true, true]);
});

test('--target gives up if the running courier does not stop, without touching pairing or the number', async (t) => {
  writeJson(c.lock, { pid: process.pid, created: Date.now(), token: 'x' }); // live owner that never releases
  const delay = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (f) => delay(f, 0));
  assert.equal(await target({ dir, typed: '+5511955555555' }), 1);
  assert.equal(readJson(c.contacts).notify_to, `+${OWNER}`);
  assert.ok(fs.existsSync(c.pairing));
});
