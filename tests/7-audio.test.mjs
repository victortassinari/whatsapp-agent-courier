/** Voice message: downloaded in order, transcribed outside the queue by a fake local command, and never lost. Fake WhatsApp, no network. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { writeJson, listJson } from '../src/files.mjs';
import { ROOT } from '../src/python.mjs';
import { readTranscription, transcribe } from '../src/transcription.mjs';
import { OWNER, buildCourier } from './helpers.mjs';

const x = await buildCourier();
const { dir, c, logs, run, replies } = x;
const script = path.join(dir, 'transcribe.mjs');
const release = path.join(dir, 'release');

/** The fake command does what the audio says: "wait" only finishes when the test releases it. Records start and end, to prove one at a time. */
const FAKE = `import fs from 'node:fs';
const [audio] = process.argv.slice(2);
const x = fs.readFileSync(audio, 'utf8');
fs.appendFileSync(${JSON.stringify(path.join(dir, 'order'))}, 's');
if (x.startsWith('wait')) while (!fs.existsSync(${JSON.stringify(release)})) await new Promise((r) => setTimeout(r, 50));
fs.appendFileSync(${JSON.stringify(path.join(dir, 'order'))}, 'e');
console.error('notice about ' + audio);
if (x === 'failure') process.exit(1);
if (x !== 'mute') console.log('heard: ' + x + ' café');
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
  assert.deepEqual(readTranscription({ command }), { command, timeoutSeconds: 180 });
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

test('log without file name or what was said', () => {
  assert.ok(logs.some((x) => x.startsWith('transcription')));
  for (const x of ['Ptt', 'heard', 'go ahead']) assert.ok(!logs.join().includes(x), x);
});
