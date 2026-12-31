/** Sending and receiving go apart, and what the service does when the network or the disk fails halfway. Fake WhatsApp and fake Bot API, no network. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, test } from 'node:test';
import { doctor, stop } from '../src/courier.mjs';
import { numberDigest } from '../src/contacts.mjs';
import { accountPaths, listJson, paths, readJson, writeJson } from '../src/files.mjs';
import { locale } from '../src/locales.mjs';
import { runningOwner } from '../src/lock.mjs';
import { Service } from '../src/service.mjs';
import { runningNow } from '../src/setup.mjs';
import { Telegram } from '../src/telegram.mjs';
import { transcribe } from '../src/transcription.mjs';
import { BOT, FakeTelegram, TOKEN } from './fake-telegram.mjs';
import { OWNER, breathe, buildCourier, deleteDir, newDir, receipt, replies, request, requestFile } from './helpers.mjs';

const TG_OWNER = 1000000002;
const open = [];
afterEach(async () => { for (const x of open.splice(0)) await x.end(); });

/** A gate: `wait` stays closed until `release`. `reached` counts who got to it. */
function gate() {
  const g = { reached: 0 };
  const opened = new Promise((r) => { g.release = r; });
  g.wait = () => { g.reached++; return opened; };
  return g;
}
const until = async (see, step = async () => {}) => {
  for (let i = 0; i < 400; i++) { const r = see(); if (r) return r; await step(); await new Promise((n) => { setTimeout(n, 5); }); }
  throw new Error('it did not happen');
};
const person = (number) => ({ type: 'person', number: `+${number}`, project: 'demo', permission: 'execute' });

/** WhatsApp, where the cycle waits almost nothing for a long send or download. */
async function whatsapp(options) {
  const x = await buildCourier({ patience: 200, ...options });
  open.push(x);
  x.texts = () => x.replies().map((r) => r.text);
  /** Documents only leave when the gate opens. */
  x.holdSend = () => {
    const g = gate();
    const { sendMessage } = x.engine.socket;
    x.engine.socket.sendMessage = async (jid, c, o) => { if (c.document) await g.wait(); return sendMessage(jid, c, o); };
    return g;
  };
  /** A file only downloads when the gate opens. */
  x.holdDownload = () => {
    const g = gate();
    const { downloadMedia } = x.zap.package;
    x.zap.package.downloadMedia = async (...a) => { await g.wait(); return downloadMedia(...a); };
    return g;
  };
  return x;
}

/** The Telegram account alone. `x.start()` opens it, again over the same files if it was stopped. */
async function telegram(account = {}) {
  const dir = newDir();
  const root = paths(dir);
  const x = { dir, root, c: accountPaths(root, 'telegram'), clock: new Date().setHours(12, 0, 0, 0), logs: [], notices: [], tg: await new FakeTelegram().listen() };
  writeJson(root.contacts, { accounts: { telegram: { type: 'telegram', owner_id: TG_OWNER, ...account } } });
  writeJson(x.c.bot, { token: TOKEN, username: BOT.username });
  writeJson(x.c.pairing, { salt: 's', target: numberDigest('s', String(TG_OWNER)), created: 1 });
  const log = (e, f = {}) => x.logs.push(`${e} ${JSON.stringify(f)}`);
  x.run = async (times = 1, jump = 30_000) => { for (let i = 0; i < times; i++) { x.clock += jump; await x.s.cycle(); await breathe(); } };
  x.start = async () => {
    x.engine = new Telegram({ file: x.c.bot, log, base: x.tg.base, pollSeconds: 5, retry: 20, lastSendWait: 20 });
    x.s = new Service({ c: x.c, engine: x.engine, account: 'telegram', log, now: () => x.clock, say() {}, notify: async (_, m) => { x.notices.push(m); return true; }, patience: 200 });
    await until(() => x.engine.state.status === 'connected', () => x.run(1, 1000));
    await x.run();
  };
  x.stop = async () => { x.s.stopping = true; x.s.abort.abort(); await x.engine.stop(); await x.s.sending; await x.s.delivering; };
  x.end = async () => { await x.stop(); x.tg.close(); deleteDir(dir); };
  x.request = (text, more = {}) => request(root, text, { created: x.clock, ...more });
  x.receipt = (p) => receipt(root, p);
  x.replies = () => replies(root);
  await x.start();
  open.push(x);
  /** The bot of the account changes, as the setup does it. The count of messages starts again. */
  x.changeBot = async (id, token) => {
    Object.assign(x.tg, { token, me: { ...BOT, id }, n: 0 });
    writeJson(x.c.bot, { token, username: BOT.username });
    fs.utimesSync(x.c.bot, new Date(), new Date(Date.now() + id % 1000 * 1000)); // for sure another time than before
    await until(() => x.engine.bot?.id === id && x.engine.state.status === 'connected', () => x.run(1, 1000));
    await x.run();
  };
  return x;
}

test('a long send does not hold what arrives, nor takes a second one with it', async () => {
  const x = await whatsapp();
  const g = x.holdSend();
  const big = requestFile(x.c, 'big.pdf', 'content', { created: x.clock });
  const next = x.request('after the file');
  await x.run();
  await until(() => g.reached === 1);
  x.zap.receive(OWNER, 'stop everything');
  await x.run(3);
  assert.deepEqual([x.texts(), x.receipt(big).state, x.receipt(next).state, x.zap.sent.length], [['stop everything'], 'sending', 'queued', 0]);
  // It may even expire meanwhile: who sends it is who says how it ended.
  await x.run(1, 25 * 3_600_000);
  assert.equal(x.receipt(big).state, 'sending');
  g.release();
  await until(() => x.receipt(big).state === 'sent');
  await x.run(3);
  assert.deepEqual([g.reached, x.zap.sent.length], [1, 1], 'once');
});

test('a download holds only its own conversation, in order, and up to three go at once', async () => {
  const numbers = [2, 4, 6, 7, 8].map((n) => `55119${String(n).repeat(8)}`);
  const people = Object.fromEntries(['ana', 'bia', 'caio', 'davi', 'eva'].map((alias, i) => [alias, person(numbers[i])]));
  const x = await whatsapp({ contacts: { conversations: people } });
  await x.run(5);
  const g = x.holdDownload();
  x.zap.file(OWNER, 'video', 'film', { mime: 'video/mp4', caption: 'look' });
  x.zap.receive(OWNER, 'and this');
  await x.run();
  x.zap.receive(numbers[0], 'from another one');
  await until(() => x.texts().length, () => x.run(1, 1000));
  assert.deepEqual(x.texts(), ['from another one']);
  for (const i of [1, 2, 3, 4]) x.zap.file(numbers[i], 'document', `file ${i}`, { name: `${i}.pdf` });
  await until(() => g.reached === 3, () => x.run(1, 1000));
  await x.run(3, 1000);
  assert.equal(g.reached, 3);
  g.release();
  await until(() => x.replies().length === 7, () => x.run(1, 1000));
  await x.run(3, 1000);
  assert.deepEqual([g.reached, x.replies().length, listJson(x.c.incoming)], [5, 7, []], 'each file once');
  assert.deepEqual(x.replies().filter((r) => r.conversation === 'owner').map((r) => [r.text, r.attachments.length]), [['look', 1], ['and this', 0]]);
});

test('a message deleted while its file downloads reaches nobody, and the file is not kept', async () => {
  const x = await whatsapp();
  const g = x.holdDownload();
  const id = x.zap.file(OWNER, 'image', 'regret', { mime: 'image/jpeg' });
  await x.run();
  x.zap.remove(OWNER, id);
  g.release();
  await x.s.delivering;
  await x.run(2);
  assert.deepEqual([x.texts(), listJson(x.c.incoming), fs.readdirSync(x.c.received)], [[], [], []]);
});

test('stopping in the middle: an upload that did not leave goes back to the queue, and goes out once when it comes back', async () => {
  const x = await whatsapp();
  const g = x.holdSend(); // never opens
  const p = requestFile(x.c, 'big.pdf', 'content', { created: x.clock });
  await x.run();
  await until(() => g.reached);
  assert.equal(x.receipt(p).state, 'sending');
  await x.stop();
  assert.deepEqual([x.receipt(p).state, x.receipt(p).reason, x.receipt(p).attempts], ['queued', 'disconnected', 0]);
  x.fresh();
  await x.run(4);
  assert.deepEqual([x.receipt(p).state, x.zap.sent.length], ['sent', 1]);
});

test('the stop command is seen during a send, which has a moment to finish', async () => {
  const x = await whatsapp();
  const g = x.holdSend();
  const p = requestFile(x.c, 'big.pdf', 'content', { created: x.clock });
  x.clock += 30_000;
  const done = x.s.run({ step: 5 });
  await until(() => g.reached);
  fs.writeFileSync(path.join(x.c.commands, 'stop'), '');
  await until(() => x.s.stopping);
  g.release();
  assert.equal(await done, 0);
  assert.deepEqual([x.receipt(p).state, x.zap.sent.length], ['sent', 1]);
});

test('Telegram: stopping cuts a send that does not end, and it is not sent again', async () => {
  const x = await telegram();
  const g = gate();
  x.tg.before = (method) => (method === 'sendMessage' ? g.wait() : null);
  const p = x.request('halfway');
  await x.run();
  await until(() => g.reached);
  assert.equal(x.receipt(p).state, 'sending');
  await x.stop();
  g.release();
  x.tg.before = null;
  await x.start();
  await x.run(2);
  assert.deepEqual([x.receipt(p).state, x.tg.sent.length], ['sending', 1]);
});

test('Telegram: a send that would start after the stop does not start, and stays in the queue', async () => {
  const x = await telegram();
  const [file, text] = [requestFile(x.root, 'a.txt', 'content', { created: x.clock }), x.request('behind it')];
  // The stop comes while the copy is being read again, just before the send.
  let leaving = null;
  Object.defineProperty(x.s, 'leaving', { get: () => leaving, set(v) { leaving = v; if (v) queueMicrotask(() => x.s.stop()); } });
  await x.run();
  assert.equal(x.s.stopping, true);
  await x.s.closing;
  await x.s.sending;
  // What was already on its way to the engine is refused there too.
  await assert.rejects(x.engine.sendText(String(TG_OWNER), 'late', 'id'), { code: 'disconnected' });
  await assert.rejects(x.engine.api.call('sendMessage', {}, { signal: AbortSignal.abort() }), (e) => e.code === 'disconnected' && !e.left);
  assert.deepEqual([x.receipt(file).state, x.receipt(file).attempts, x.receipt(text).state, x.tg.sent.length], ['queued', 0, 'queued', 0]);
  await x.start();
  await x.run(3);
  assert.deepEqual([x.receipt(file).state, x.receipt(text).state, x.tg.sent.length], ['sent', 'sent', 2]);
});

test('Telegram: stopping with a send in progress and another in the queue: only the first is in doubt', async () => {
  const x = await telegram();
  const g = gate();
  x.tg.before = (method) => (method === 'sendMessage' ? g.wait() : null);
  const [first, second] = [x.request('one'), x.request('two')];
  await x.run();
  await until(() => g.reached);
  x.s.stop();
  await x.s.closing;
  await x.s.sending;
  await x.run();
  g.release();
  assert.deepEqual([x.receipt(first).state, x.receipt(second).state, x.receipt(second).attempts, x.tg.sent.length], ['sending', 'queued', 0, 1]);
});

test('a file that fails is tried again, each time later, and arrives when the network comes back', async () => {
  const x = await whatsapp();
  const { downloadMedia } = x.zap.package;
  let tries = 0;
  x.zap.package.downloadMedia = async () => { tries++; throw new Error('media offline'); };
  x.zap.file(OWNER, 'image', 'photo', { mime: 'image/jpeg', caption: 'look' });
  x.zap.receive(OWNER, 'behind it');
  const at = [];
  for (let s = 0; s < 80; s++) { const before = tries; await x.run(1, 1000); await x.s.delivering; if (tries > before) at.push(s); }
  assert.deepEqual([at, x.texts()], [[0, 5, 15, 35, 75], []]);
  x.zap.package.downloadMedia = downloadMedia;
  await x.run(45, 1000);
  assert.deepEqual(x.replies().map((r) => [r.text, r.attachments.map((a) => a.type)]), [['look', ['photo']], ['behind it', []]]);
});

test('without a connection for long, the text goes without its file, and says so', async () => {
  const x = await whatsapp();
  x.zap.package.downloadMedia = async () => { x.zap.drop(428); throw new Error('dropped'); };
  x.zap.file(OWNER, 'image', 'photo', { mime: 'image/jpeg', caption: 'look' });
  await x.run(10);
  assert.deepEqual(x.texts(), []);
  await x.run(13);
  assert.deepEqual(x.replies().map((r) => [r.text, /could not download/.test(r.attachments[0].error)]), [['look', true]]);
});

test('repeated as urgent: the common one in the queue takes the urgency; one that already left does not swallow it', async () => {
  const x = await whatsapp();
  const early = x.request('the server is slow');
  await x.run();
  assert.equal(x.receipt(early).state, 'sent');
  x.clock = new Date(2026, 5, 10, 23).getTime();
  const [common, waited] = [x.request('the server is down'), x.request('the answer')];
  await x.run(2);
  assert.deepEqual([x.receipt(common).reason, x.receipt(waited).reason], ['quiet_hours', 'quiet_hours']);
  const [urgent, hurried] = [x.request('the server is down', { urgent: true }), x.request('the answer', { now: true })];
  await x.run(3);
  assert.deepEqual([common, urgent, waited, hurried].map((p) => x.receipt(p).state), ['sent', 'merged', 'sent', 'merged']);
  assert.equal(x.receipt(urgent).mergedInto, common.id);
  assert.deepEqual(x.zap.sent.slice(1).map((m) => m.text.includes('*🚨 URGENT*')), [true, false]);
  x.clock = new Date(2026, 5, 11, 12).getTime();
  const again = x.request('the disk is full');
  await x.run();
  const [now, twice] = [x.request('the disk is full', { urgent: true }), x.request('the disk is full', { urgent: true })];
  await x.run(2);
  assert.deepEqual([again, now, twice].map((p) => x.receipt(p).state), ['sent', 'sent', 'merged']);
  assert.equal(x.receipt(twice).mergedInto, now.id);
});

test('another program with the number of a dead courier is not the courier: nothing is asked of it, and it goes on', async () => {
  const dir = newDir();
  const c = paths(dir);
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  try {
    writeJson(c.lock, { pid: child.pid, created: Date.now() - 86_400_000, token: 'x' });
    writeJson(c.state, { pid: child.pid, connection: { status: 'connected' }, paired: true });
    const said = [];
    assert.equal(await stop({ dir, say: (t) => said.push(t) }), 0);
    assert.deepEqual([said, fs.existsSync(path.join(c.commands, 'stop'))], [[locale('en').courier.notRunning], false]);
    assert.equal(await doctor({ dir, say() {} }), 2);
    assert.deepEqual([runningNow(c), fs.existsSync(path.join(c.commands, 'doctor')), child.exitCode], [null, false, null]);
    // The real one, born before its lock, and one whose start could not be found out: it counts as the courier.
    const now = Date.now();
    assert.equal(runningOwner({ pid: child.pid, created: now }, () => now - 500), child.pid);
    assert.equal(runningOwner({ pid: child.pid, created: now - 1 }, () => null), child.pid);
  } finally { child.kill(); deleteDir(dir); }
});

test('a transcriber that opened another program and ended does not hold the queue past the deadline', async () => {
  const dir = newDir();
  const release = path.join(dir, 'release');
  // The one left behind keeps the output open until the file exists, and never for more than 20 seconds. Detached: on Windows, Node would end it with its parent.
  const left = `setInterval(() => { if (require('fs').existsSync(${JSON.stringify(release)})) process.exit(); }, 50); setTimeout(() => process.exit(), 20_000)`;
  const script = path.join(dir, 'transcribe.cjs');
  const run = (end) => {
    fs.writeFileSync(script, `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(left)}], { detached: true, windowsHide: true, stdio: ['ignore', 'inherit', 'ignore'] }).unref();\n${end}`);
    return transcribe({ command: [process.execPath, script], timeoutSeconds: 1 }, 'x.ogg');
  };
  try {
    assert.deepEqual(await run('console.log("heard it")'), { text: 'heard it' });
    assert.match((await run('')).error, /timed out/);
    assert.match((await run('setInterval(() => {}, 1000)')).error, /timed out/);
  } finally {
    fs.writeFileSync(release, '');
    await new Promise((r) => { setTimeout(r, 300); }); // Windows does not delete the folder of a program that is still running
    deleteDir(dir);
  }
});

test('Telegram: a message the disk refused is not confirmed to the server, and arrives after a restart, once and in order', async () => {
  const x = await telegram();
  // A file in the place of the folder: nothing can be written inside.
  fs.rmSync(x.c.incoming, { recursive: true });
  fs.writeFileSync(x.c.incoming, '');
  x.tg.receive(TG_OWNER, 'first');
  x.tg.receive(TG_OWNER, 'second');
  x.tg.press(TG_OWNER, 'pressed');
  await until(() => x.logs.some((l) => l.startsWith('incoming_not_saved')));
  await until(() => x.notices.length);
  const refused = () => x.logs.filter((l) => l.includes('save_incoming')).length;
  const before = refused();
  await until(() => refused() > before + 6);
  assert.deepEqual(x.notices, [locale('en').service.diskBody], 'said once on the computer');
  await x.run(2);
  assert.deepEqual([x.tg.updates.length, x.replies().length, x.engine.state.status], [3, 0, 'connected']);
  assert.ok(!x.tg.calls.some((c) => c.method === 'answerCallbackQuery'), 'a press that was not kept is not ended');
  await x.stop();
  fs.rmSync(x.c.incoming);
  fs.mkdirSync(x.c.incoming);
  await x.start();
  await until(() => x.replies().length === 3, () => x.run(1, 1000));
  await until(() => !x.tg.updates.length);
  await x.run(2);
  assert.deepEqual(x.replies().map((r) => r.text), ['first', 'second', 'pressed']);
});

test('Telegram: with another bot, a message with a repeated number is delivered, and nothing links to those of the bot before', async () => {
  const x = await telegram();
  const say = async (text, more) => {
    const before = x.replies().length;
    const m = x.tg.receive(TG_OWNER, text, more);
    await until(() => x.replies().length > before, () => x.run(1, 1000));
    return { m, got: x.replies().at(-1) };
  };
  const one = await say('from the first bot');
  const asked = x.request('done');
  await x.run();
  assert.match(x.receipt(asked).messageId, /^p:\d+$/);
  const number = Number(x.receipt(asked).messageId.split(':')[1]);

  await x.changeBot(1000000009, ['1000000009', 'B'.repeat(35)].join(':'));
  const two = await say('from the second', { reply_to_message: { message_id: number, date: 1, text: 'something else' } });
  assert.equal(two.m.message_id, one.m.message_id);
  assert.deepEqual([two.got.text, two.got.inReplyTo], ['from the second', null]);
  const [old, fresh] = [x.request('to the first', { replyTo: one.got.id }), x.request('to the second', { replyTo: two.got.id })];
  await x.run(3);
  const quotes = [old, fresh].map((p) => x.tg.sent.find((s) => s.params.text.includes(p === old ? 'to the first' : 'to the second')).params.reply_parameters?.message_id);
  assert.deepEqual([quotes, x.receipt(old).quoted, x.receipt(fresh).quoted], [[undefined, two.m.message_id], false, true]);
  assert.match(x.receipt(fresh).messageId, /^p1000000009:\d+$/);

  // A press on a message of the bot before: the server only gives it to that one, so it is not of this account.
  x.tg.press(TG_OWNER, 'old press', { message_id: number, from: BOT });
  const pressed = x.tg.press(TG_OWNER, 'new press', { message_id: Number(x.receipt(fresh).messageId.split(':')[1]) });
  await until(() => x.replies().some((r) => r.text === 'new press'), () => x.run(1, 1000));
  assert.equal(x.replies().find((r) => r.text === 'new press').inReplyTo, fresh.id);
  assert.ok(!x.replies().some((r) => r.text === 'old press'));
  await until(() => x.tg.calls.some((c) => c.method === 'editMessageReplyMarkup' && c.params.message_id === pressed.message.message_id));

  // Back to the first: its ids are the ones already on disk.
  await x.changeBot(BOT.id, TOKEN);
  assert.deepEqual([x.engine.reaches(`p:${number}`), x.engine.reaches(x.receipt(fresh).messageId), x.engine.reaches('-1001234567890:7')], [true, false, true]);
});

test('files of one request: one that this network does not carry holds all of them back, whoever comes first', async () => {
  const x = await telegram();
  x.engine.limits = { ...x.engine.limits, upload: 10 };
  const file = (name, content, batch, part, more) => requestFile(x.root, name, content, { created: x.clock, batch, part, ...more });
  const state = (p) => { const r = x.receipt(p); return r && [r.state, r.reason]; };
  const [small, big] = [file('a.txt', 'small', 'aaaaaaaa', '1 of 2'), file('b.txt', 'larger than ten', 'aaaaaaaa', '2 of 2')];
  // Refused already for its format, before the checks of the network.
  writeJson(x.root.config, { maxLength: 100 });
  const [long, good] = [file('c.txt', 'c', 'bbbbbbbb', '1 of 2', { text: 'a'.repeat(101) }), file('d.txt', 'd', 'bbbbbbbb', '2 of 2')];
  await x.run(3);
  assert.deepEqual([small, big, long, good].map(state), [['refused', 'batch_refused'], ['refused', 'file_too_large_for_bot'], ['refused', 'text_too_long'], ['refused', 'batch_refused']]);
  assert.deepEqual([x.tg.sent.length, listJson(x.root.outbox), fs.readdirSync(x.root.attachments)], [0, [], []]);

  // Seen while the client was still writing it: it waits for the rest, but not forever.
  const first = file('e.txt', 'e', 'cccccccc', '1 of 2');
  await x.run(2, 1000);
  assert.equal(state(first), null);
  const second = file('f.txt', 'f', 'cccccccc', '2 of 2');
  const alone = file('g.txt', 'g', 'dddddddd', '1 of 2');
  await x.run(5);
  assert.deepEqual([first, second, alone].map((p) => state(p)[0]), ['sent', 'sent', 'sent']);
  assert.deepEqual(x.tg.sent.map((s) => s.file.content), ['e', 'f', 'g']);
});

test('Telegram: a send without an answer is told to the owner once, without its text, and is never repeated', async () => {
  const x = await telegram();
  const noAnswer = () => x.tg.failures.push({ method: 'sendMessage', status: 502, description: 'Bad Gateway' });
  noAnswer();
  const p = x.request('the secret plan');
  await x.run(5);
  assert.deepEqual([x.receipt(p).state, x.tg.sent.length], ['sending', 1]);
  await x.run(20);
  assert.deepEqual([x.receipt(p).state, x.receipt(p).reason, x.tg.sent.length], ['failed', 'unconfirmed', 2]);
  const { params } = x.tg.sent[1];
  assert.equal(params.chat_id, TG_OWNER);
  assert.ok(params.text.includes(p.tag) && params.text.includes('Claude Code') && !params.text.includes('the secret plan'));
  // The notice itself without an answer: it ends there.
  noAnswer();
  const q = x.request('another one');
  await x.run(1);
  noAnswer();
  await x.run(60);
  assert.deepEqual([x.receipt(q).reason, x.tg.sent.length, listJson(x.root.outbox)], ['unconfirmed', 4, []]);
});

test('a connection that falls on every download does not hold the conversation forever', async () => {
  const x = await whatsapp();
  let tries = 0;
  x.zap.package.downloadMedia = async () => { tries++; x.zap.drop(428); throw new Error('dropped'); };
  x.zap.file(OWNER, 'image', 'photo', { mime: 'image/jpeg', caption: 'look' });
  x.zap.receive(OWNER, 'behind it');
  const cycle = async () => { if (!x.engine.socket || x.engine.state.status !== 'connected') x.zap.comeBack(); await x.run(1); await x.s.delivering; };
  for (let i = 0; i < 10; i++) await cycle();
  assert.deepEqual([x.texts(), tries > 2], [[], true]);
  for (let i = 0; i < 15; i++) await cycle();
  assert.deepEqual(x.replies().map((r) => [r.text, r.attachments.length]), [['look', 1], ['behind it', 0]]);
});

test('many files that fail in one conversation share the two minutes, and a later one has its own', async () => {
  const x = await whatsapp();
  const { downloadMedia } = x.zap.package;
  let tries = 0;
  x.zap.package.downloadMedia = async () => { tries++; throw new Error('media offline'); };
  for (let i = 0; i < 10; i++) x.zap.file(OWNER, 'image', `photo ${i}`, { mime: 'image/jpeg' });
  x.zap.receive(OWNER, 'behind them');
  await x.run(5);
  await until(() => x.replies().length === 11, () => x.run(1, 1000));
  assert.deepEqual([tries, x.replies().at(-1).text], [5 + 9, 'behind them'], 'one try for each of the others');
  await x.run(6);
  x.zap.file(OWNER, 'image', 'a new one', { mime: 'image/jpeg' });
  await x.run(2);
  assert.equal(x.replies().length, 11);
  x.zap.package.downloadMedia = downloadMedia;
  await x.run(3);
  assert.equal(x.replies().at(-1).attachments[0].type, 'photo');
});

test('the time the computer was suspended does not count as time without a connection', async () => {
  const x = await whatsapp();
  x.zap.package.downloadMedia = async () => { x.zap.drop(428); throw new Error('dropped'); };
  x.zap.file(OWNER, 'image', 'photo', { mime: 'image/jpeg', caption: 'look' });
  await x.run(3);
  await x.run(1, 8 * 3_600_000);
  await x.run(5);
  assert.deepEqual(x.texts(), []);
  await x.run(20);
  assert.deepEqual(x.texts(), ['look']);
});

test('stopping does not wait for a download the server has not answered, and what it answers later is thrown away', async () => {
  const x = await whatsapp();
  const g = gate();
  const stream = new PassThrough();
  x.zap.package.downloadMedia = async () => { await g.wait(); return stream; };
  x.zap.file(OWNER, 'image', 'photo', { mime: 'image/jpeg' });
  await x.run();
  await until(() => g.reached);
  await x.stop();
  assert.equal(listJson(x.c.incoming).length, 1, 'it is downloaded next time');
  g.release();
  await until(() => stream.destroyed);
});

test('Telegram: the file of the guests that cannot be written holds up neither the owner nor the guest', async () => {
  const x = await telegram({ guests: { enabled: true } });
  fs.mkdirSync(x.c.guests); // a folder in its place: it cannot be written
  x.tg.receive(1000000006, 'may I ask?');
  x.tg.receive(TG_OWNER, 'go ahead');
  await until(() => x.replies().length && listJson(x.root.guestReplies).length, () => x.run(1, 1000));
  await until(() => !x.tg.updates.length);
  assert.deepEqual([x.replies().map((r) => r.text), listJson(x.root.guestReplies).length], [['go ahead'], 1]);
  assert.ok(x.logs.some((l) => l.startsWith('guests_not_saved')));
  fs.rmdirSync(x.c.guests);
  x.tg.receive(1000000006, 'thanks');
  await until(() => listJson(x.root.guestReplies).length === 2, () => x.run(1, 1000));
  await x.run(3);
  assert.equal(Object.values(readJson(x.c.guests).people)[0].count, 2);
});

test('Telegram: a send that may have gone out does not expire: it ends as unconfirmed, and the owner is told', async () => {
  const x = await telegram();
  x.tg.failures.push({ method: 'sendMessage', status: 502, description: 'Bad Gateway' });
  const p = x.request('before the computer slept');
  await x.run();
  assert.equal(x.receipt(p).state, 'sending');
  await x.run(1, 25 * 3_600_000);
  assert.deepEqual([x.receipt(p).state, x.receipt(p).reason], ['failed', 'unconfirmed']);
  await x.run(3);
  assert.equal(x.tg.sent.length, 2);
  assert.ok(x.tg.sent[1].params.text.includes(p.tag));
});
