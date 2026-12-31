/** Voice message: downloaded in order, transcribed outside the queue by a fake local command, and never lost. Fake WhatsApp, no network. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { writeJson, readJson, listJson } from '../src/files.mjs';
import { ROOT } from '../src/python.mjs';
import { readTranscription, transcribe, transcribeAll } from '../src/transcription.mjs';
import { OWNER, buildCourier } from './helpers.mjs';

const x = await buildCourier();
const { dir, c, logs, run, replies } = x;
const script = path.join(dir, 'transcribe.mjs');
const release = path.join(dir, 'release');

/**
 * The fake command does what each audio says: "wait" only finishes when the test releases it, and "hold x" when the file "x" exists. Records start
 * and end, to prove how many run at once, and how many audios each call received. One line per audio.
 */
const FAKE = `import fs from 'node:fs';
import path from 'node:path';
const dir = ${JSON.stringify(dir)};
const note = (file, x) => fs.appendFileSync(path.join(dir, file), x);
const audios = process.argv.slice(2);
note('order', 's');
note('calls', audios.length + ' ');
for (const audio of audios) {
  const x = fs.readFileSync(audio, 'utf8');
  const until = x.startsWith('wait') ? 'release' : x.startsWith('hold') && x.split(' ')[1];
  while (until && !fs.existsSync(path.join(dir, until))) await new Promise((r) => setTimeout(r, 50));
  console.error('notice about ' + audio);
  if (x === 'failure') process.exit(1);
  console.log(x === 'mute' ? '' : x === 'two lines' ? 'one\\ntwo' : 'heard: ' + x + ' café');
}
note('order', 'e');
`;
const command = [process.execPath, script];
const configure = (transcription) => writeJson(c.config, { transcription });
const voice = (text) => x.zap.file(OWNER, 'audio', text, { mime: 'audio/ogg; codecs=opus' });
/** Runs until there is no pending transcription. */
const finish = async () => { while (listJson(c.transcribe).length) { await run(); await x.s.transcribing; } };

before(() => fs.writeFileSync(script, FAKE));
after(async () => { fs.writeFileSync(release, ''); await x.end(); });
beforeEach(() => configure({ command }));

test('configuration: program with full path, list of texts, 3-minute timeout', () => {
  assert.deepEqual(readTranscription({ command }), { command, timeoutSeconds: 180, batch: 1, parallel: 1 });
  assert.deepEqual(readTranscription({ command, batch: 8, parallel: 2 }), { command, timeoutSeconds: 180, batch: 8, parallel: 2 });
  assert.deepEqual(readTranscription({ command, batch: 999, parallel: 999 }), { command, timeoutSeconds: 180, batch: 16, parallel: 4 });
  assert.deepEqual(readTranscription({ command, batch: 0, parallel: '2' }), { command, timeoutSeconds: 180, batch: 1, parallel: 1 });
  for (const bad of [undefined, null, {}, { command: [] }, { command: 'python x.py' }, { command: ['python', 'x.py'] }, { command: [process.execPath, 3] }]) {
    assert.equal(readTranscription(bad), null);
  }
});

test('the transcriber runs in the courier folder: an ffmpeg planted in the current folder is not the one it finds', async () => {
  const previous = process.cwd();
  process.chdir(dir);
  try {
    const r = await transcribe({ command: [process.execPath, '-e', 'console.log(process.cwd())'], timeoutSeconds: 30 }, 'x.ogg');
    assert.equal(fs.realpathSync(r.text), fs.realpathSync(ROOT));
  } finally { process.chdir(previous); }
});

test('voice: delivered with the path and text, once, with the message authority', async () => {
  voice('go ahead');
  await run();
  await finish();
  const r = replies().at(-1);
  assert.deepEqual([r.attachments.length, r.attachments[0].type, r.attachments[0].transcript, r.authority], [1, 'audio', 'heard: go ahead café', 'owner']);
  assert.equal(fs.readFileSync(path.join(c.received, ...r.attachments[0].file.split('/')), 'utf8'), 'go ahead');
  assert.equal(r.text, '', 'the transcript does not mix with the written text');
  const count = replies().length;
  await run(3);
  assert.equal(replies().length, count);
});

test('no command, failure, no speech or timed out: the audio goes without text and says why', async () => {
  const cases = [['hi', null, /no transcription command/], ['failure', { command }, /transcription failed/], ['mute', { command }, /found no speech/],
    ['hi', { command: [path.join(dir, 'does-not-exist.exe')] }, /did not open/]];
  for (const [text, config, reason] of cases) {
    configure(config);
    voice(text);
    await run();
    await finish();
    const [a] = replies().at(-1).attachments;
    assert.match(a.noTranscript, reason);
    assert.ok(!a.transcript && a.file);
  }
  const audio = path.join(dir, 'x.ogg');
  fs.writeFileSync(audio, 'wait');
  assert.match((await transcribe({ command, timeoutSeconds: 1 }, audio)).error, /timed out/);
});

test('does not hold back the queue: text and notice go ahead, one audio at a time, and a restart in the middle neither loses nor repeats', async () => {
  fs.writeFileSync(path.join(dir, 'order'), '');
  const previous = replies().length;
  voice('wait 1');
  voice('wait 2');
  x.zap.receive(OWNER, 'text after');
  const notice = x.request('notice in the middle');
  await run(3);
  assert.deepEqual(replies().slice(previous).map((r) => r.text), ['text after']);
  assert.equal(x.receipt(notice).state, 'sent');
  assert.equal(listJson(c.transcribe).length, 2);
  // Shuts down in the middle: the process is terminated, and the wait continues on disk.
  await x.stop();
  assert.equal(replies().length, previous + 1);
  x.fresh();
  fs.writeFileSync(path.join(dir, 'order'), '');
  await run(2);
  fs.writeFileSync(release, '');
  await finish();
  await run(2);
  const audios = replies().slice(previous).flatMap((r) => r.attachments.map((a) => a.transcript)).sort();
  assert.deepEqual(audios, ['heard: wait 1 café', 'heard: wait 2 café']);
  assert.equal(replies().length, previous + 3);
  assert.equal(fs.readFileSync(path.join(dir, 'order'), 'utf8'), 'sese', 'one at a time');
});

/** Waits, without running a cycle, for something the transcriber does. */
const until = async (check) => { for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(check()); };
const noted = (file) => (fs.existsSync(path.join(dir, file)) ? fs.readFileSync(path.join(dir, file), 'utf8') : '');
const clear = () => { for (const f of ['order', 'calls']) fs.writeFileSync(path.join(dir, f), ''); };
const heard = (from) => replies().slice(from).flatMap((r) => r.attachments.map((a) => a.transcript ?? a.noTranscript));
const free = (name) => fs.writeFileSync(path.join(dir, name), '');

test('starts on arrival: one cycle is enough for the whole line, with no other cycle in between', async () => {
  clear();
  const previous = replies().length;
  for (const v of ['a1', 'a2', 'a3']) voice(v);
  await run();
  await until(() => replies().length === previous + 3);
  assert.deepEqual(heard(previous), ['heard: a1 café', 'heard: a2 café', 'heard: a3 café']);
  assert.equal(noted('order'), 'sesese');
});

test('batch: what arrived during a call goes together in the next one, in order', async () => {
  configure({ command, batch: 3 });
  await run();
  clear();
  const previous = replies().length;
  for (const v of ['hold b', 'b2', 'mute', 'b4', 'b5']) voice(v);
  await run();
  await until(() => noted('calls') === '1 ');
  free('b');
  await until(() => replies().length === previous + 5);
  assert.deepEqual(heard(previous), ['heard: hold b café', 'heard: b2 café', 'the transcription found no speech in the audio', 'heard: b4 café', 'heard: b5 café']);
  assert.equal(noted('calls'), '1 3 1 ');
});

test('batch: a bad audio or a program that does not write one line per audio sends each one alone, and no text changes message', async () => {
  const settings = readTranscription({ command, batch: 3 });
  const files = (texts) => texts.map((t, i) => { const f = path.join(dir, `batch${i}.ogg`); fs.writeFileSync(f, t); return f; });
  const failed = await transcribeAll(settings, files(['c1', 'failure', 'c3']));
  assert.deepEqual(failed.map((r) => r.text ?? r.error), ['heard: c1 café', 'the transcription failed', 'heard: c3 café']);
  const lines = await transcribeAll(settings, files(['d1', 'two lines']));
  assert.deepEqual(lines.map((r) => r.text), ['heard: d1 café', 'one\ntwo']);
});

test('parallel: up to the limit at once, and an audio that ends first waits for the earlier one of its conversation', async () => {
  configure({ command, parallel: 2 });
  await run();
  clear();
  const previous = replies().length;
  for (const v of ['hold p1', 'p2', 'hold p3', 'p4']) voice(v);
  await run();
  // Which of two programs begins first is up to the computer: what matters is three that began, one that ended, and never three open.
  const began = () => [...noted('order')].sort().join('');
  await until(() => began() === 'esss');
  await run(2);
  assert.equal(began(), 'esss');
  let open = 0;
  for (const x of noted('order')) assert.ok((open += x === 's' ? 1 : -1) <= 2, 'never a third at once');
  assert.equal(replies().length, previous, 'the second is ready and waits for the first');
  free('p1');
  await until(() => replies().length === previous + 2);
  free('p3');
  await until(() => replies().length === previous + 4);
  assert.deepEqual(heard(previous), ['heard: hold p1 café', 'heard: p2 café', 'heard: hold p3 café', 'heard: p4 café']);
});

test('parallel: the wait of a conversation does not hold another one', async () => {
  configure({ command, parallel: 2 });
  await run();
  const previous = replies().length;
  voice('hold q1');
  await run();
  const [name] = listJson(c.transcribe);
  const other = readJson(path.join(c.transcribe, name));
  const file = path.join(c.received, 'other.ogg');
  fs.writeFileSync(file, 'q2');
  writeJson(path.join(c.transcribe, `${Number(name.split('-')[0]) + 1}-other.json`),
    { ...other, id: 'other', conversation: 'another', attachments: [{ ...other.attachments[0], file: 'other.ogg' }] });
  await run();
  await until(() => replies().length === previous + 1);
  assert.deepEqual(heard(previous), ['heard: q2 café']);
  free('q1');
  await until(() => replies().length === previous + 2);
});

test('log without file name or what was said', () => {
  assert.ok(logs.some((x) => x.startsWith('transcription')));
  for (const x of ['Ptt', 'heard', 'go ahead']) assert.ok(!logs.join().includes(x), x);
});
