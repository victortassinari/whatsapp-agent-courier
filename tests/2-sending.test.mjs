/** The queue, the limits and sending, with server confirmation. Fake WhatsApp, no network. */
import assert from 'node:assert/strict';
import { Boom } from '@hapi/boom';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { writeJson, readJson } from '../src/files.mjs';
import { imageSize } from '../src/engine.mjs';
import { OWNER, buildCourier, requestFile } from './helpers.mjs';
import { pn } from './fake-whatsapp.mjs';

let x;
beforeEach(async () => { x = await buildCourier(); });
afterEach(() => x.end());
const file = (name, content, extra = {}) => requestFile(x.c, name, content, { created: x.clock, ...extra });

test('sends to the owner number, with agent and project at the start, and only says sent with the server reply', async () => {
  const p = x.request('line one\nline two https://example.invalid', { type: 'question' });
  await x.run();
  const [m] = x.zap.sent;
  assert.equal(m.jid, pn(OWNER));
  assert.equal(m.text, `*[Claude Code · demo]* ${p.tag}\nline one\nline two https://example.invalid\nReply here. If another question is open, start with ${p.tag}`);
  assert.deepEqual([x.receipt(p).state, x.receipt(p).confirmation, x.receipt(p).messageId], ['sent', 'confirmed', m.id]);
  assert.ok(!fs.existsSync(path.join(x.c.outbox, `${p.id}.json`)));
  assert.equal(readJson(x.c.counter).sent, 1);
});

test('no server reply: does not repeat, becomes "unknown", and a late confirmation fixes it, even after restarting', async () => {
  x.zap.confirms = 'silent';
  const p = x.request('may have gone out');
  await x.run(3);
  assert.deepEqual([x.receipt(p).state, x.receipt(p).reason, x.zap.sent.length], ['sending', 'waiting_for_whatsapp', 1]);
  await x.restart();
  await x.run(25);
  assert.deepEqual([x.receipt(p).state, x.receipt(p).reason, x.zap.sent.length], ['failed', 'unconfirmed', 1]);
  x.zap.lateReceipt(x.zap.sent[0].id);
  assert.deepEqual([x.receipt(p).state, x.receipt(p).confirmation], ['sent', 'confirmed']);
});

test('refused by the server: failed, without repeating', async () => {
  x.zap.confirms = 'refuse';
  const p = x.request('not accepted');
  await x.run(3);
  assert.deepEqual([x.receipt(p).state, x.receipt(p).reason, x.zap.sent.length], ['failed', 'refused_by_whatsapp', 1]);
});

test('error before going out returns to the queue without using cap or attempt, waits longer each time, warns once and does not hold back the others', async () => {
  x.zap.failSend = (when, { c }) => { if (when === 'before' && c.text.includes('stubborn')) throw new Error('file'); };
  const bad = x.request('stubborn');
  const good = x.request('calm');
  await x.run(2);
  assert.equal(x.receipt(good).state, 'sent');
  assert.deepEqual([x.receipt(bad).state, x.receipt(bad).reason, x.receipt(bad).attempts], ['queued', 'send_problem', 0]);
  await x.run(12);
  assert.equal(x.notices.length, 1);
  assert.equal(readJson(x.c.counter).sent, 1);
  x.zap.failSend = null;
  await x.run(40);
  assert.equal(x.receipt(bad).state, 'sent');
});

test('error after building: only certain it did not go out when the package says it did not even write', async () => {
  const cases = [[new Error('network'), 'sending'], [new Boom('timeout', { statusCode: 408 }), 'sending'], [new Boom('closed', { statusCode: 428 }), 'queued']];
  for (const [error, state] of cases) {
    x.zap.failSend = (when) => { if (when === 'after') throw error; };
    const p = x.request(`case ${state} ${error.message}`);
    await x.run();
    assert.equal(x.receipt(p).state, state, error.message);
    fs.rmSync(path.join(x.c.outbox, `${p.id}.json`));
  }
  assert.equal(x.zap.sent.length, 0);
});

test('a send that never returns does not trap the courier: it stays as unknown', async (t) => {
  const delay = globalThis.setTimeout;
  x.engine.socket.sendMessage = () => new Promise(() => {});
  t.mock.method(globalThis, 'setTimeout', (f, ms, ...a) => delay(f, ms === 120_000 ? 20 : ms, ...a));
  const p = x.request('vanished');
  await x.run();
  assert.equal(x.receipt(p).state, 'sending');
});

test('drop in the middle of sending: keeps the queue, does not duplicate, and the rest goes out on return', async () => {
  x.zap.confirms = 'silent';
  x.zap.onSend = () => x.zap.drop(428);
  const [a, b] = [x.request('in the middle'), x.request('after')];
  await x.run(2);
  assert.deepEqual([x.receipt(a).state, x.receipt(b).state, x.zap.sent.length], ['sending', 'queued', 1]);
  assert.equal(readJson(x.c.state).connection.reason, 'no_network');
  Object.assign(x.zap, { confirms: 'ok', onSend: null });
  x.zap.comeBack();
  await x.run(2);
  assert.deepEqual([x.receipt(b).state, x.zap.sent.length], ['sent', 2]);
});

test('files: image, video and document, with caption, name and type; the copy disappears afterwards', async () => {
  const ps = [file('screen.png', 'picture', { text: 'look' }), file('v.mp4', 'video'), file('r.pdf', 'pdf'), file('t.png', 'original', { asDocument: true })];
  await x.run(4);
  assert.deepEqual(x.zap.sent.map((m) => [m.type, m.content, m.mime, m.name]), [['image', 'picture', 'image/png', undefined], ['video', 'video', 'video/mp4', undefined],
    ['document', 'pdf', 'application/pdf', 'r.pdf'], ['document', 'original', 'image/png', 't.png']]);
  assert.match(x.zap.sent[0].text, /look/);
  assert.ok(ps.every((p) => x.receipt(p).state === 'sent'));
  assert.deepEqual(fs.readdirSync(x.c.attachments), []);
});

test('PNG and JPEG dimensions come from the header; other content does not break', () => {
  const sample = path.join(x.dir, 'm');
  const measure = (b) => { fs.writeFileSync(sample, b); return imageSize(sample); };
  const png = Buffer.alloc(30); png.writeUInt32BE(0x89504e47, 0); png.writeUInt32BE(640, 16); png.writeUInt32BE(480, 20);
  assert.deepEqual(measure(png), { width: 640, height: 480 });
  const jpg = Buffer.from('ffd8ffe000040000ffc000110801e0028003', 'hex');
  assert.deepEqual(measure(jpg), { width: 640, height: 480 });
  for (const b of ['', 'x', 'any text that is not an image at all']) assert.deepEqual(measure(b), {});
});

test('interval, quiet hours, urgent and cap', async () => {
  const [a, b] = [x.request('one'), x.request('two')];
  await x.run();
  await x.run(1, 5000);
  assert.deepEqual([x.receipt(a).state, x.receipt(b).reason], ['sent', 'interval']);
  await x.run();
  x.clock = new Date(2026, 5, 10, 23).getTime();
  const [normal, urgent] = [x.request('normal'), x.request('hurry', { urgent: true })];
  await x.run(2);
  assert.deepEqual([x.receipt(normal).reason, x.receipt(urgent).state], ['quiet_hours', 'sent']);
  // Someone waits for these: they pass, and nothing calls them urgent.
  const waited = [x.request('the answer', { replyTo: '1781103691000-0123456789abcdef' }), x.request('for now', { now: true })];
  await x.run(3);
  assert.deepEqual(waited.map((p) => x.receipt(p).state), ['sent', 'sent']);
  assert.deepEqual(x.zap.sent.slice(-3).map((m) => m.text.includes('*🚨 URGENT*')), [true, false, false]);
  x.clock = new Date(2026, 5, 11, 12).getTime();
  writeJson(x.c.config, { dailyLimit: 1 });
  const other = x.request('above the cap');
  await x.run(3);
  assert.deepEqual([x.receipt(normal).state, x.receipt(other).reason], ['sent', 'daily_limit']);
});

test('duplicates are merged, expired ones expire', async () => {
  const [a, b] = [x.request('same'), x.request('same')];
  const old = x.request('old', { created: x.clock - 25 * 3_600_000 });
  await x.run(2);
  assert.deepEqual([a, b, old].map((p) => x.receipt(p).state), ['sent', 'merged', 'expired']);
  assert.match(x.zap.sent[0].text, /\(repeated 2 times\)/);
  assert.equal(x.zap.sent.length, 1);
});

test('owner number: whatever the server says about the ninth digit wins; not on WhatsApp, nothing goes out', async () => {
  const end = x.end;
  await end();
  x = await buildCourier();
  x.zap.canonicals.set(OWNER, '551100000000');
  x.clock += 25 * 3_600_000; // expires what was already known
  await x.run();
  x.request('to the right address');
  await x.run();
  assert.equal(x.zap.sent[0].jid, pn('551100000000'));
  x.zap.notOnWhatsapp.add(OWNER);
  x.clock += 25 * 3_600_000;
  await x.run();
  const p = x.request('with nowhere to go');
  await x.run();
  assert.deepEqual([x.receipt(p).reason, x.zap.sent.length], ['number_not_on_whatsapp', 1]);
});

test('the target changed in contacts.json, or the connected account is another: nothing goes out and warns once', async () => {
  writeJson(x.c.contacts, { notify_to: '+5511955555555', send_from: '+5511933333333' });
  const p = x.request('to whom?');
  await x.run(3);
  assert.deepEqual([x.receipt(p).reason, x.zap.sent.length, x.notices.length], ['target_changed', 0, 1]);
  writeJson(x.c.contacts, { notify_to: `+${OWNER}`, send_from: '+5511966666666' });
  await x.run(3);
  assert.deepEqual([x.receipt(p).reason, x.zap.sent.length, x.notices.length], ['wrong_account', 0, 2]);
  writeJson(x.c.contacts, { notify_to: `+${OWNER}`, send_from: '+5511933333333' });
  await x.run(2);
  assert.equal(x.receipt(p).state, 'sent');
});
