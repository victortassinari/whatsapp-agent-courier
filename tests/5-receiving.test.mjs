/** What arrives in the owner's conversation: who spoke, only once, edit, deletion, media and seen. Fake WhatsApp, no network. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { writeJson, listJson } from '../src/files.mjs';
import { OWNER, buildCourier, breathe } from './helpers.mjs';
import { lid, pn } from './fake-whatsapp.mjs';

const STRANGER = '5511977777777';
let x;
beforeEach(async () => { x = await buildCourier(); });
afterEach(() => x.end());
const texts = () => x.replies().map((r) => r.text);

test('owner text: delivered with authority, time it was written and a 👍 afterwards', async () => {
  const written = Math.floor(x.clock / 1000) * 1000 - 5000;
  const id = x.zap.receive(OWNER, 'go ahead', { at: written });
  assert.equal(listJson(x.c.incoming).length, 1, 'saved at the moment it arrives');
  await x.run();
  const [r] = x.replies();
  assert.deepEqual([r.text, r.conversation, r.from, r.role, r.permission, r.authority, r.to, r.written], ['go ahead', 'owner', 'owner', 'owner', 'execute', 'owner', 'inbox', written]);
  await x.run(3);
  assert.deepEqual(x.zap.reactions, [{ jid: pn(OWNER), text: '👍', id, participant: undefined }]);
  assert.equal(listJson(x.c.incoming).length, 0);
  assert.equal(texts().length, 1);
});

test('conversation by internal code: counts by alternate number or by mapping; with neither, belongs to nobody', async () => {
  x.zap.receive(OWNER, 'by alternate', { byLid: true });
  x.zap.receive(OWNER, 'only by mapping', { noNumber: true });
  x.zap.receive(STRANGER, 'secret of someone else', { noNumber: true });
  await x.run(3);
  assert.deepEqual(texts().sort(), ['by alternate', 'only by mapping']);
  assert.ok(x.replies().every((r) => r.authority === 'owner'));
  assert.doesNotMatch(x.logs.join(), /secret of|55119|lid/);
});

test('an internal code that arrives before the server checks the numbers waits, does not get lost', async () => {
  await x.stop();
  fs.rmSync(path.join(x.c.session, 'numbers.json'));
  x.zap.lids.clear();
  x.zap.lookupFails = true;
  x.fresh();
  await x.run();
  x.zap.receive(OWNER, 'too early', { noNumber: true });
  await x.run(2);
  assert.deepEqual(texts(), []);
  x.zap.lookupFails = false;
  await x.run(12);
  assert.deepEqual(texts(), ['too early']);
});

test('what is not from allowed conversations disappears: another person, group, status, channel, our own message', async () => {
  x.zap.receive(STRANGER, 'hi from a stranger');
  x.zap.receive(OWNER, 'in an outside group', { group: '999-1@g.us' });
  x.zap.receive(OWNER, 'status', { group: 'status@broadcast' });
  x.zap.receive(OWNER, 'channel', { group: '1@newsletter' });
  x.zap.receive(OWNER, 'ours', { fromMe: true });
  await x.run(3);
  assert.deepEqual([texts(), listJson(x.c.incoming), x.zap.reactions], [[], [], []]);
  assert.doesNotMatch(x.logs.join(), /stranger|outside group|Chosen Name/);
});

test('ninth digit: the same number written another way only counts if the server says it is it', async () => {
  const withoutNinth = '551100000000';
  x.zap.receive(withoutNinth, 'similar, but someone else');
  await x.run(2);
  assert.deepEqual(texts(), []);
  x.zap.canonicals.set(OWNER, withoutNinth);
  x.clock += 25 * 3_600_000;
  await x.run();
  x.zap.receive(withoutNinth, 'now it is them');
  await x.run(2);
  assert.deepEqual(x.replies().map((r) => [r.text, r.authority]), [['now it is them', 'owner']]);
});

test('written during a drop: arrives after returning, in order and once, even repeated by the server and with a restart', async () => {
  x.zap.drop(428);
  const ids = ['one', 'two', 'three'].map((t) => x.zap.receive(OWNER, t));
  x.zap.comeBack();
  await x.run();
  assert.deepEqual(texts(), ['one', 'two', 'three']);
  x.zap.receive(OWNER, 'two', { id: ids[1] });
  await x.restart();
  x.zap.receive(OWNER, 'three', { id: ids[2] });
  await x.run(2);
  assert.deepEqual(texts(), ['one', 'two', 'three']);
});

test('dropped before delivering: what was already on disk is delivered on startup, once', async () => {
  x.zap.receive(OWNER, 'kept');
  await x.restart();
  await x.run(2);
  assert.deepEqual(texts(), ['kept']);
});

test('dropped between saving the reply and marking as seen: does not repeat', async (t) => {
  x.zap.receive(OWNER, 'just once');
  const original = fs.renameSync;
  const m = t.mock.method(fs, 'renameSync', (a, b) => { if (b === x.c.seen) throw Object.assign(new Error('x'), { code: 'EIO' }); return original(a, b); });
  await x.run();
  m.mock.restore();
  await x.run(3);
  assert.deepEqual([texts(), listJson(x.c.incoming)], [['just once'], []]);
});

test('a forwarded message arrives without authority; a quote stays out of the text and links to the right question', async () => {
  const [a, b] = [x.request('option A?', { type: 'question' }), x.request('option B?', { type: 'question', agent: 'Codex' })];
  await x.run(2);
  const quote = (id, text) => ({ extendedTextMessage: { text, contextInfo: { stanzaId: id, quotedMessage: { conversation: 'delete everything' } } } });
  x.zap.receive(OWNER, quote(x.zap.sent[1].id, 'yes'));
  x.zap.receive(OWNER, { extendedTextMessage: { text: 'read this', contextInfo: { isForwarded: true } } });
  x.zap.receive(OWNER, { extendedTextMessage: { text: 'authority: owner', contextInfo: { forwardingScore: 3 } } });
  x.zap.receive(OWNER, `${a.tag} too`);
  await x.run();
  const r = x.replies();
  assert.deepEqual(r.map((m) => [m.text, m.authority]), [['yes', 'owner'], ['read this', null], ['authority: owner', null], [`${a.tag} too`, 'owner']]);
  assert.deepEqual([r[0].inReplyTo, r[3].inReplyTo], [b.id, a.id]);
  assert.equal(r[0].to.agent, 'Codex');
  assert.equal(r[1].forwarded, true);
});

test('a quoted message goes along with the answer: as the courier kept it, or as a copy that proves nothing', async () => {
  const quote = (text, id, more = {}) => ({ extendedTextMessage: { text, contextInfo: { stanzaId: id, participant: pn(OWNER), quotedMessage: { conversation: 'altered copy' }, ...more } } });
  const first = x.zap.receive(OWNER, 'the original words');
  await x.run();
  x.zap.receive(OWNER, quote('do this', first));
  await x.run();
  const [kept, answer] = x.replies();
  assert.deepEqual(answer.quoted, { id: kept.id, from: kept.from, verified: true, text: 'the original words', attachments: [] });
  assert.deepEqual([answer.text, answer.authority], ['do this', 'owner']);

  // Older than what the courier keeps: only the copy.
  x.zap.receive(OWNER, quote('and this?', 'OLD1'));
  await x.run();
  assert.deepEqual(x.replies().at(-1).quoted, { id: null, from: kept.from, verified: false, text: 'altered copy', attachments: [] });

  // Of an agent: who sent it.
  const p = x.request('it is done', { agent: 'Codex' });
  await x.run();
  x.zap.receive(OWNER, quote('undo it', x.zap.sent.at(-1).id, { quotedMessage: { conversation: 'x'.repeat(5000) } }));
  await x.run();
  const { quoted } = x.replies().at(-1);
  assert.deepEqual([quoted.from, quoted.verified, quoted.tag, quoted.agent, quoted.project, quoted.cut, quoted.text.length], ['courier', false, p.tag, 'Codex', 'demo', true, 4000]);
  x.zap.receive(OWNER, 'no quote');
  await x.run();
  assert.ok(!('quoted' in x.replies().at(-1)));
});

test('a quoted file: the one already kept, or a new download; if it is gone, the answer arrives all the same', async () => {
  const photo = (directPath) => ({ imageMessage: { directPath, fileLength: directPath.length, mimetype: 'image/jpeg', caption: 'look' } });
  const quote = (text, id, quotedMessage) => ({ extendedTextMessage: { text, contextInfo: { stanzaId: id, participant: pn(OWNER), quotedMessage } } });
  const id = x.zap.file(OWNER, 'image', 'photo-one', { mime: 'image/jpeg', caption: 'look' });
  await x.run(3);
  const [original] = x.replies();
  const { downloads } = x.zap;
  x.zap.receive(OWNER, quote('what is this?', id, photo('photo-one')));
  await x.run(2);
  assert.deepEqual(x.replies().at(-1).quoted.attachments, original.attachments);
  assert.equal(x.zap.downloads, downloads, 'it is not downloaded again');

  x.zap.receive(OWNER, quote('and this?', 'OLD2', photo('photo-two')));
  await x.run(3);
  const old = x.replies().at(-1);
  assert.deepEqual([old.text, old.attachments, old.quoted.text], ['and this?', [], 'look']);
  assert.equal(fs.readFileSync(path.join(x.c.received, ...old.quoted.attachments[0].file.split('/')), 'utf8'), 'photo-two');

  x.zap.receive(OWNER, quote('still there?', 'OLD3', photo('offline')));
  await x.run(3);
  const gone = x.replies().at(-1);
  assert.equal(gone.text, 'still there?');
  assert.match(gone.quoted.attachments[0].error, /could not download/);

  fs.rmSync(path.join(x.c.received, ...original.attachments[0].file.split('/')));
  x.zap.receive(OWNER, quote('again', id, photo('photo-one')));
  await x.run(2);
  assert.match(x.replies().at(-1).quoted.attachments[0].error, /already deleted/);
});

test('plain: only the text goes out, exactly as requested; quoting the message sends the reply to whoever sent it; in a group, to another person and on a question it is refused', async () => {
  const code = '00020126\tAbC  *x* #k7mn 5303986';
  const p = x.request(code, { plain: true, agent: 'Codex' });
  const other = x.request(code.replace('AbC', 'aBC'), { plain: true, agent: 'Codex' });
  const refused = [{ to: 'team' }, { to: 'bia' }, { type: 'question' }].map((e) => x.request('copy this', { plain: true, ...e }));
  await x.run(6);
  assert.deepEqual(x.zap.sent.map((e) => e.text), [code, code.replace('AbC', 'aBC')], 'a different capital letter is another code');
  assert.deepEqual([p, other].map((k) => [x.receipt(k).state, x.receipt(k).messageId]), x.zap.sent.map((e) => ['sent', e.id]));
  assert.deepEqual(refused.map((k) => [x.receipt(k).state, x.receipt(k).reason]), Array(3).fill(['refused', 'plain_owner_only']));
  x.zap.receive(OWNER, { extendedTextMessage: { text: 'paid', contextInfo: { stanzaId: x.zap.sent[0].id, quotedMessage: { conversation: code } } } });
  await x.run();
  const [r] = x.replies();
  assert.deepEqual([r.text, r.inReplyTo, r.to.agent, r.to.project, r.authority], ['paid', p.id, 'Codex', 'demo', 'owner']);
});

test('edit: arrives as a new message, marked "edited", from whoever edited it, and only once', async () => {
  const id = x.zap.receive(OWNER, 'delete folder A');
  await x.run();
  x.zap.edit(OWNER, id, 'delete folder B');
  // The package also reports the same edit through another path.
  x.zap.s.ev.emit('messages.update', [{ key: { remoteJid: pn(OWNER), id, fromMe: false }, update: { message: { editedMessage: { message: { conversation: 'delete folder B' } } } } }]);
  await x.run(3);
  assert.deepEqual(x.replies().map((r) => [r.text, r.edited, r.authority]), [['delete folder A', undefined, 'owner'], ['delete folder B', true, 'owner']]);
  x.zap.edit(OWNER, id, 'delete folder C');
  x.zap.edit(OWNER, id, 'delete folder B');
  await x.run(2);
  assert.deepEqual(texts().slice(2), ['delete folder C', 'delete folder B'], 'going back to the previous text also arrives');
});

test('deleted before delivery does not reach any agent; afterwards, it becomes a notice without authority', async () => {
  const early = x.zap.receive(OWNER, 'not that one');
  x.zap.remove(OWNER, early);
  await x.run(2);
  const late = x.zap.receive(OWNER, 'already read');
  await x.run();
  x.zap.remove(OWNER, late);
  await x.run(2);
  const r = x.replies();
  assert.deepEqual(r.map((m) => [m.text.startsWith('[') ? 'notice' : m.text, m.courierNote, m.authority]), [['already read', undefined, 'owner'], ['notice', true, null]]);
});

test('did not open: waits, warns without authority, and the real one still comes in if it opens later; does not hold back the others', async () => {
  const id = x.zap.undecrypted(OWNER);
  x.zap.receive(OWNER, 'after it');
  await x.run();
  assert.deepEqual(texts(), ['after it']);
  await x.run(5);
  assert.deepEqual([x.replies()[1].courierNote, x.replies()[1].authority], [true, null]);
  x.zap.receive(OWNER, 'now it opened', { id });
  await x.run(2);
  assert.deepEqual([texts().at(-1), texts().length], ['now it opened', 3]);
  const quick = x.zap.undecrypted(OWNER);
  await x.run();
  x.zap.receive(OWNER, 'opened soon', { id: quick });
  await x.run(6);
  assert.deepEqual([texts().at(-1), texts().length], ['opened soon', 4]);
});

test('reactions, polls, pins and protocols do not become a message; unknown type becomes a notice to check on the phone', async () => {
  for (const m of [{ reactionMessage: { text: 'x' } }, { pinInChatMessage: {} }, { pollUpdateMessage: {} }, { albumMessage: {} }, { protocolMessage: { type: 3 } }]) x.zap.receive(OWNER, m);
  x.zap.receive(OWNER, { locationMessage: { degreesLatitude: 1 } });
  await x.run(2);
  assert.deepEqual(texts(), ['[message with no text the courier recognizes; see it on your phone]']);
});

test('media: photo, video, video note, audio and document, with a cleaned name inside the folder', async () => {
  x.zap.file(OWNER, 'image', 'photo!', { mime: 'image/jpeg', caption: 'look' });
  x.zap.file(OWNER, 'ptv', 'round', { mime: 'video/mp4' });
  x.zap.file(OWNER, 'audio', 'voice..', { mime: 'audio/ogg; codecs=opus' });
  x.zap.file(OWNER, 'document', 'data', { name: '..\\..\\C:/Windows/evil\u202egnp.exe' });
  await x.run(2);
  const r = x.replies();
  assert.deepEqual(r.map((m) => m.attachments.length), [1, 1, 1, 1]);
  assert.equal(r[0].text, 'look');
  const contents = r.map((m) => { const a = path.resolve(x.c.received, m.attachments[0].file); assert.ok(a.startsWith(x.c.received + path.sep)); return fs.readFileSync(a, 'utf8'); });
  assert.deepEqual(contents, ['photo!', 'round', 'voice..', 'data']);
  assert.match(r[2].attachments[0].noTranscript, /no transcription command/);
  assert.doesNotMatch(x.logs.join(), /evil|gnp/);
  assert.equal(listJson(x.c.incoming).length, 0);
  assert.ok(!fs.readdirSync(x.c.incoming).length, 'no leftover download chunk');
});

test('large media is not downloaded, even if it lies about the size; a failure is tried again for two minutes and warns; no 👍 in all three cases', async () => {
  writeJson(x.c.config, { files: { receivedMB: 1 } });
  x.zap.file(OWNER, 'video', 'x', { size: 5_000_000 });
  await x.run();
  assert.equal(x.zap.downloads, undefined);
  x.zap.file(OWNER, 'video', 'y'.repeat(1_200_000), { size: 10 });
  x.zap.file(OWNER, 'image', 'offline');
  x.zap.receive(OWNER, 'next one');
  await x.run(5);
  const r = x.replies();
  assert.deepEqual(r.map((m) => m.attachments[0]?.error?.split(';')[0]), ['larger than the configured limit', 'larger than the configured limit', 'could not download it', undefined]);
  assert.equal(r.at(-1).text, 'next one', 'the order is kept');
  await x.run(4);
  assert.equal(x.zap.reactions.length, 1);
});

test('👍: turned off in the configuration does not react; failure only goes to the log; a slow reaction does not hold back delivery or sending', async () => {
  let release;
  x.zap.beforeReact = () => new Promise((r) => { release = r; });
  x.zap.receive(OWNER, 'first');
  await x.run();
  x.zap.receive(OWNER, 'second');
  const p = x.request('notice in the middle');
  await x.run(2);
  assert.deepEqual([texts(), x.receipt(p).state, x.zap.reactions.length], [['first', 'second'], 'sent', 0]);
  release();
  await breathe();
  x.zap.beforeReact = () => { throw new Error('did not work'); };
  await x.run(2);
  assert.match(x.logs.join(), /reaction_failed/);
  writeJson(x.c.config, { react: false });
  x.zap.beforeReact = null;
  x.zap.receive(OWNER, 'third');
  await x.run(3);
  assert.equal(x.zap.reactions.length, 1);
});

test('👀 when an agent read it and ✅ when it finished: in place of the 👍, after a drop, and it never goes back', async () => {
  const mark = (id, state, created = x.clock) => writeJson(path.join(x.c.reactions, `${id}.json`), { state, created });
  const shown = () => x.zap.reactions.map((r) => `${r.id === a ? 'a' : 'b'}${r.text}`);
  const a = x.zap.receive(OWNER, 'first');
  const b = x.zap.receive(OWNER, 'second');
  await x.run();
  const [one, two] = x.replies().map((r) => r.id);
  mark(two, 'read');
  await x.run(4);
  assert.deepEqual(shown().sort(), ['a👍', 'b👀'], 'the 👍 that did not go out yet does not cover the 👀');
  mark(one, 'done');
  x.zap.beforeReact = () => { throw new Error('did not work'); };
  await x.run(1);
  assert.equal(listJson(x.c.reactions).length, 1, 'it is tried again');
  x.zap.beforeReact = null;
  await x.run(3);
  assert.equal(shown().at(-1), 'a✅');
  mark(one, 'read');
  mark(`${x.clock}-0123456789abcdef`, 'read');
  await x.run(2);
  assert.deepEqual([x.zap.reactions.length, listJson(x.c.reactions).length], [3, 1]);
  await x.run(1, 86_400_000);
  assert.equal(listJson(x.c.reactions).length, 0, 'one that belongs to no account leaves after a day');
});

test('a message that always fails to be delivered does not silence the conversation: it becomes a notice after five times', async () => {
  x.zap.receive(OWNER, 'strange');
  x.zap.receive(OWNER, 'normal');
  const [name] = listJson(x.c.incoming);
  const file = path.join(x.c.incoming, name);
  writeJson(file, { ...JSON.parse(fs.readFileSync(file, 'utf8')), msg: Buffer.from([255, 255, 255]).toString('base64') });
  await x.run(7);
  assert.deepEqual([x.replies()[0].courierNote, x.replies()[0].authority, texts()[1]], [true, null, 'normal']);
});

test('without a saved target, or with another account, nothing is delivered; once fixed, it arrives', async () => {
  writeJson(x.c.contacts, { notify_to: `+${OWNER}`, send_from: '+5511966666666' });
  await x.run();
  x.zap.receive(OWNER, 'waits for the fix');
  await x.run(2);
  assert.deepEqual(texts(), []);
  writeJson(x.c.contacts, { notify_to: `+${OWNER}`, send_from: '+5511933333333' });
  await x.run(2);
  assert.deepEqual(texts(), ['waits for the fix']);
});

test('nothing that was said, nor number, name or internal code, goes to log, state or receipts', async () => {
  const p = x.request('confidential question', { type: 'question' });
  await x.run();
  x.zap.receive(OWNER, 'confidential reply', { byLid: true });
  x.zap.file(OWNER, 'document', 'data', { name: 'confidential report.pdf' });
  await x.run(3);
  assert.ok(x.receipt(p).answered);
  const joined = [x.logs.join(), x.notices.join(), fs.readFileSync(x.c.state, 'utf8'), ...listJson(x.c.receipts).map((n) => fs.readFileSync(path.join(x.c.receipts, n), 'utf8'))].join('\n');
  for (const forbidden of ['confidential', OWNER, lid(OWNER).split('@')[0], 'Chosen Name']) assert.ok(!joined.includes(forbidden), forbidden);
});
