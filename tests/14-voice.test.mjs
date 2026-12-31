/** A voice message going out: the audio, the signature right after it, and the same checks as text. Fake WhatsApp, no network. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { getAudioDuration, prepareWAMessageMedia } from 'baileys';
import { writeJson, readJson } from '../src/files.mjs';
import { readConfig, repeatKey } from '../src/rules.mjs';
import { ACCOUNT, OWNER, buildCourier, requestFile, writeContacts } from './helpers.mjs';
import { lid, pn } from './fake-whatsapp.mjs';

const ANA = '5511944444444';
const G1 = '120363000000000001@g.us';
const GROUP = { type: 'group', id: G1, project: 'demo', participants: [
  { alias: 'rita', number: `+${OWNER}`, role: 'owner' }, { alias: 'ana', number: `+${ANA}`, permission: 'execute' }] };

/** An Ogg/Opus of 2.4 seconds, with only the headers and the last page. */
function ogg() {
  const page = (type, samples, n, content) => {
    const h = Buffer.alloc(28);
    h.write('OggS'); h[5] = type; h.writeBigUInt64LE(BigInt(samples), 6); h.writeUInt32LE(7, 14); h.writeUInt32LE(n, 18); h[26] = 1; h[27] = content.length;
    const p = Buffer.concat([h, content]);
    let sum = 0; // the Ogg checksum, which the package requires
    for (const b of p) { sum ^= b << 24; for (let i = 0; i < 8; i++) sum = sum & 0x80000000 ? (sum << 1) ^ 0x04c11db7 : sum << 1; }
    p.writeUInt32LE(sum >>> 0, 22);
    return p;
  };
  const head = Buffer.alloc(19);
  head.write('OpusHead'); head[8] = 1; head[9] = 1; head.writeUInt32LE(48000, 12);
  return Buffer.concat([page(2, 0, 0, head), page(0, 0, 1, Buffer.from('OpusTags')), page(4, 115_200, 2, Buffer.alloc(40, 1))]);
}

let x;
beforeEach(async () => {
  x = await buildCourier({ contacts: { conversations: { team: GROUP } } });
  x.zap.groups.set(G1, { id: G1, subject: 'Team', participants: [OWNER, ANA, ACCOUNT].map((n) => ({ id: lid(n), phoneNumber: pn(n) })) });
});
afterEach(() => x.end());
const speak = (text, extra = {}, audio = ogg()) => requestFile(x.c, 'voice.ogg', audio, { created: x.clock, type: 'voice', text, ...extra });
const signature = (p) => `*[Claude Code · demo]* ${p.tag}\nVoice message above, with a computer-generated voice.`;

test('goes out as a voice message, with its duration, and the signature right after; the copy is deleted and the text stays nowhere', async () => {
  const p = speak('Finished the migration.', { to: 'team' });
  await x.run();
  const [audio, text] = x.zap.sent;
  assert.deepEqual([x.zap.sent.length, audio.jid, audio.type, audio.ptt, audio.seconds, audio.mime], [2, G1, 'audio', true, 3, 'audio/ogg; codecs=opus']);
  assert.equal(audio.text, undefined, 'a voice message has no caption');
  assert.deepEqual([text.jid, text.text], [G1, signature(p)]);
  assert.deepEqual([x.receipt(p).state, x.receipt(p).messageId, x.receipt(p).signature], ['sent', audio.id, 'sent']);
  assert.deepEqual([fs.readdirSync(x.c.attachments), fs.readdirSync(x.c.outbox)], [[], []]);
  assert.ok(![JSON.stringify(x.receipt(p)), ...x.logs].some((t) => t.includes('migration')));
  assert.equal(readJson(x.c.counter).sent, 2);
  await x.run(3);
  assert.equal(x.zap.sent.length, 2);
  x.s.writeState();
  assert.equal(readJson(x.c.state).voice, true);
});

test('the signature follows the language of the messages', async () => {
  writeJson(x.c.config, { language: 'pt-BR' });
  speak('Oi.', { to: 'team' });
  await x.run();
  assert.match(x.zap.sent[1].text, /\nMensagem de voz acima, com voz gerada por computador\.$/);
});

test('a reply that quotes the audio, or the signature, reaches the one who spoke', async () => {
  const p = speak('You can listen.', { to: 'team' });
  await x.run();
  for (const [i, m] of x.zap.sent.entries()) {
    x.zap.receive(ANA, { extendedTextMessage: { text: `heard ${i}`, contextInfo: { stanzaId: m.id, participant: pn(ACCOUNT), quotedMessage: m.text ? { conversation: m.text } : { audioMessage: { ptt: true } } } } }, { group: G1 });
  }
  await x.run(2);
  assert.deepEqual(x.replies().map((r) => [r.text, r.inReplyTo]), [['heard 0', p.id], ['heard 1', p.id]]);
});

test('in the owner\'s conversation only the audio goes, and a reply that quotes it reaches the one who spoke', async () => {
  const p = speak('Done.');
  await x.run(3);
  assert.deepEqual([x.zap.sent.map((m) => m.type), x.receipt(p).state, x.receipt(p).signature], [['audio'], 'sent', undefined]);
  assert.equal(readJson(x.c.counter).sent, 1);
  x.zap.receive(OWNER, { extendedTextMessage: { text: 'thanks', contextInfo: { stanzaId: x.zap.sent[0].id, participant: pn(ACCOUNT), quotedMessage: { audioMessage: { ptt: true } } } } });
  await x.run(2);
  assert.deepEqual(x.replies().map((r) => [r.text, r.inReplyTo]), [['thanks', p.id]]);
});

test('mentions someone of the group in the text that follows the audio; anyone else, or outside a group, is refused', async () => {
  const p = speak('Can you look?', { to: 'team', mention: ['ana'] });
  const bad = [speak('A.', { to: 'team', mention: ['bia'] }), speak('B.', { mention: ['ana'] }), speak('C.', { to: 'team', mention: 'ana' })];
  await x.run(2);
  const [audio, text] = x.zap.sent;
  assert.deepEqual([x.zap.sent.length, audio.mentions, text.mentions, text.text], [2, undefined, [pn(ANA)], `${signature(p)} @${ANA}`]);
  assert.ok(!JSON.stringify(x.receipt(p)).includes(ANA), 'the number does not stay in the receipt');
  assert.deepEqual(bad.map((r) => x.receipt(r).reason), ['unknown_mention', 'unknown_mention', 'unreadable_request']);
  x.s.writeState();
  assert.deepEqual(readJson(x.c.state).conversations[0].participants, ['rita', 'ana']);
});

test('a signature that did not go out goes later, even after a restart, without repeating the audio', async () => {
  x.zap.failSend = (when, { c }) => { if (when === 'before' && c.text) throw new Error('network'); };
  const p = speak('Hi.', { to: 'team' });
  await x.run();
  assert.deepEqual([x.receipt(p).state, x.receipt(p).signature, x.zap.sent.map((m) => m.type)], ['sent', 'missing', ['audio']]);
  x.zap.failSend = null;
  await x.restart();
  await x.run(2);
  assert.deepEqual([x.receipt(p).signature, x.zap.sent.map((m) => m.type), x.zap.sent[1].text], ['sent', ['audio', 'text'], signature(p)]);
});

const noText = (which = () => true) => { x.zap.failSend = (when, { jid, c }) => { if (when === 'before' && c.text && which(jid)) throw new Error('network'); }; };

test('crashed while the audio was leaving: the receipt says sending and the signature is missing; when it comes back, signs and does not repeat the audio', async () => {
  x.zap.confirms = 'silent';
  noText();
  const p = speak('Hi.', { to: 'team' });
  await x.run();
  assert.deepEqual([x.receipt(p).state, x.receipt(p).signature], ['sending', 'missing']);
  x.zap.failSend = null;
  await x.restart();
  await x.run(25);
  assert.deepEqual([x.receipt(p).reason, x.receipt(p).signature, x.zap.sent.map((m) => m.type)], ['unconfirmed', 'sent', ['audio', 'text']]);
  assert.equal(x.zap.sent[1].text, signature(p));
});

test('a signature refused by the server, or expired, goes to the log and is not tried again', async () => {
  x.zap.failSend = (when, { c }) => { if (c.text) x.zap.confirms = 'refuse'; };
  const refused = speak('One.', { to: 'team' });
  await x.run(3);
  assert.deepEqual([x.receipt(refused).state, x.receipt(refused).signature, x.zap.sent.map((m) => m.type)], ['sent', 'refused', ['audio', 'text']]);
  x.zap.confirms = 'ok';
  noText();
  const expired = speak('Two.', { to: 'team' });
  await x.run();
  assert.equal(x.receipt(expired).signature, 'missing');
  await x.run(1, 25 * 3_600_000);
  assert.deepEqual([x.receipt(expired).state, x.receipt(expired).signature], ['sent', 'expired']);
  x.zap.failSend = null;
  await x.run(2);
  assert.equal(x.zap.sent.length, 3);
  assert.deepEqual(x.logs.filter((t) => t.startsWith('signature_lost')).map((t) => JSON.parse(t.slice(t.indexOf('{')))),
    [{ id: refused.id, reason: 'refused' }, { id: expired.id, reason: 'expired' }]);
});

test('a signature that fails in one conversation does not hold up the others', async () => {
  const G2 = '120363000000000002@g.us';
  x.zap.groups.set(G2, { ...x.zap.groups.get(G1), id: G2 });
  writeContacts(x.c, { conversations: { team: GROUP, other: { ...GROUP, id: G2 } } });
  await x.run();
  noText();
  const [a, b] = [speak('A.', { to: 'team' }), speak('B.', { to: 'other' })];
  await x.run(2);
  assert.deepEqual([a, b].map((p) => x.receipt(p).signature), ['missing', 'missing']);
  noText((jid) => jid === G1);
  await x.run(1, 20 * 60_000); // both may be tried again, and the first group's comes first
  assert.deepEqual([a, b].map((p) => x.receipt(p).signature), ['missing', 'sent']);
});

test('the heartbeat goes on while the signature waits for the server', async (t) => {
  let beat;
  x.zap.failSend = (when, { c }) => {
    if (when !== 'before' || !c.text) return;
    x.s.lastCycle = 0;
    t.mock.timers.tick(10_000);
    beat = x.s.lastCycle;
  };
  t.mock.timers.enable({ apis: ['setInterval'] });
  speak('Hi.', { to: 'team' });
  await x.run();
  assert.equal(beat, x.clock);
});

test('audio that did not go out leaves no loose signature; refused by the server, neither', async () => {
  x.zap.failSend = (when, { c }) => { if (when === 'before' && c.audio) throw new Error('upload'); };
  const p = speak('One.', { to: 'team' });
  await x.run(2);
  assert.deepEqual([x.receipt(p).state, x.receipt(p).signature, x.zap.sent.length], ['queued', null, 0]);
  Object.assign(x.zap, { failSend: null, confirms: 'refuse' });
  await x.run(6);
  assert.deepEqual([x.receipt(p).state, x.zap.sent.map((m) => m.type)], ['failed', ['audio']]);
});

test('no confirmation of the audio: signs anyway, because it may have gone out, and repeats neither of them', async () => {
  x.zap.confirms = 'silent';
  const p = speak('Two.', { to: 'team' });
  await x.run(25);
  assert.deepEqual([x.receipt(p).reason, x.receipt(p).signature, x.zap.sent.map((m) => m.type)], ['unconfirmed', 'sent', ['audio', 'text']]);
});

test('the same checks as text: secret in a group, target, quiet hours, interval and repetition', async () => {
  const key = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
  const [secret, outside] = [speak(`the key is ${key}`, { to: 'team' }), speak('Hi.', { to: 'other' })];
  await x.run();
  assert.match(x.receipt(secret).reason, /^secret/);
  assert.equal(x.receipt(outside).reason, 'unknown_recipient');
  // Two audios of the same text are never the same byte by byte.
  const [a, b, c] = [speak('Same.'), speak('same.', {}, Buffer.concat([ogg(), Buffer.from('x')])), speak('Other.')];
  await x.run();
  await x.run(1, 5000);
  assert.deepEqual([x.receipt(a).state, x.receipt(b).state, x.receipt(c).reason], ['sent', 'merged', 'interval']);
  await x.run();
  x.clock = new Date(2026, 5, 10, 23).getTime();
  const [common, urgent] = [speak('Night.'), speak('Run.', { urgent: true })];
  await x.run(2);
  assert.deepEqual([x.receipt(common).reason, x.receipt(urgent).state], ['quiet_hours', 'sent']);
  assert.ok(!x.zap.sent.some((m) => m.text?.includes(key)));
});

test('in the owner\'s conversation, turning the secret filter off counts for text, never for voice', async () => {
  writeJson(x.c.config, { filterOwnerSecrets: false });
  const text = `the key is ${['AKIA', 'IOSFODNN7EXAMPLE'].join('')}`;
  const [spoken, written] = [speak(text), x.request(text)];
  await x.run(2);
  assert.match(x.receipt(spoken).reason, /^secret/);
  assert.deepEqual([x.receipt(written).state, x.zap.sent.map((m) => m.type)], ['sent', ['text']]);
});

test('refuses what is not Ogg/Opus, has no text or is too long, and deletes the copy', async () => {
  const ps = [speak('Hi.', {}, 'ID3 mp3 in disguise'), speak('Hi.', {}, 'OggS vorbis'), speak(' '), speak('a'.repeat(1001)), speak('a'.repeat(1000))];
  await x.run();
  assert.deepEqual(ps.map((p) => x.receipt(p).reason), ['invalid_voice', 'invalid_voice', 'empty_text', 'text_too_long', null]);
  assert.deepEqual(fs.readdirSync(x.c.attachments), []);
  writeJson(x.c.config, { maxLength: 100 });
  const p = speak('b'.repeat(101));
  await x.run();
  assert.equal(x.receipt(p).reason, 'text_too_long');
});

test('the repetition key is the same as in the Python client', () => {
  // The same value is in test_client.py.
  const item = { type: 'voice', agent: 'Claude Code', project: 'demo', text: 'Hello, Naïve!\nAll  good?', to: 'team', file: { name: 'voice.ogg', sha256: 'f'.repeat(64) } };
  const expected = createHash('sha256').update('voice\nClaude Code\ndemo\nhello, naïve! all good?\n\n\n\nteam').digest('hex').slice(0, 32);
  assert.equal(repeatKey(item), expected);
  assert.equal(expected, '0b6c13e86e5ec7143f7d2db086a88751');
  assert.equal(repeatKey({ ...item, mention: ['ana', 'beto'] }), '8e4086c860b2f9e331d730c0549d2005');
});

test('replyWithVoice is a list of aliases, and anything else is empty', () => {
  assert.deepEqual([undefined, 'team', { team: true }, ['team', 3, 'Not An Alias']].map((v) => readConfig({ replyWithVoice: v }).replyWithVoice), [[], [], [], ['team']]);
});

test('the real package builds a voice message with what the engine passes', async () => {
  const file = path.join(x.dir, 'v.ogg');
  fs.writeFileSync(file, ogg());
  assert.equal(await getAudioDuration(file), 2.4);
  const { audioMessage: m } = await prepareWAMessageMedia({ audio: { url: file }, ptt: true, seconds: 3, mimetype: 'audio/ogg; codecs=opus' },
    { upload: async () => ({ mediaUrl: 'https://example.invalid/x', directPath: '/x' }) });
  assert.deepEqual([m.ptt, m.seconds, m.mimetype, Number(m.fileLength)], [true, 3, 'audio/ogg; codecs=opus', ogg().length]);
});

test('to a contact, the note after the audio says the voice is generated, without names or tag, and quoting it finds the agent', async () => {
  const HOTEL = '5511922222222';
  writeContacts(x.c, { conversations: { team: GROUP, hotel: { type: 'person', number: `+${HOTEL}`, project: 'demo', permission: 'contact' } } });
  const p = speak('Table for two?', { to: 'hotel' });
  await x.run(4);
  const [audio, note, ...rest] = x.zap.sent.filter((s) => s.jid === pn(HOTEL));
  assert.deepEqual([audio.type, note.text, rest.length], ['audio', 'Voice message above, with a computer-generated voice.', 0]);
  for (const id of [note.id, audio.id]) {
    x.zap.receive(HOTEL, { extendedTextMessage: { text: 'Yes', contextInfo: { stanzaId: id, participant: pn(ACCOUNT), quotedMessage: { conversation: 'x' } } } });
    await x.run(2);
    const r = x.replies().at(-1);
    assert.deepEqual([r.inReplyTo, r.to.agent, r.authority], [p.id, 'Claude Code', null]);
  }
});
