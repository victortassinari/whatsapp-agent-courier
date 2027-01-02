/**
 * What the engine expects from the real baileys package, without connecting. If an update changes something here, `npm run update` rolls it back.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { BufferJSON, initAuthCreds, makeEventBuffer, makeWASocket, proto } from 'baileys';
import { listJson } from '../src/files.mjs';
import { translate } from '../src/message.mjs';
import { EngineError, Engine } from '../src/engine.mjs';
import { PACKAGE } from '../src/package.mjs';
import { deleteDir, OWNER, writePairing, buildCourier, newDir } from './helpers.mjs';
import { pn, FakeWhatsapp } from './fake-whatsapp.mjs';

const ANA = '5511944444444';
const GROUP = '12345-1@g.us';
const dir = newDir();
const silent = { level: 'silent', child: () => silent, trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} };
const isOpen = [];
const create = (extra = {}) => {
  const s = makeWASocket({ auth: { creds: initAuthCreds(), keys: { get: async () => ({}), set: async () => {} } }, logger: silent, autoConnect: false, ...extra });
  isOpen.push(s);
  return s;
};
after(async () => { for (const s of isOpen) await s.destroy(); deleteDir(dir); });

test('the socket has everything the engine calls, and does not connect by itself', () => {
  const s = create();
  for (const f of ['connect', 'disconnect', 'destroy', 'sendMessage', 'requestPairingCode', 'onWhatsApp', 'groupMetadata', 'groupParticipantsUpdate', 'groupFetchAllParticipating', 'updateProfilePicture', 'groupInviteCode', 'updateMediaMessage']) assert.equal(typeof s[f], 'function', f);
  for (const f of ['getPNForLID', 'getLIDForPN']) assert.equal(typeof s.signalRepository.lidMapping[f], 'function', f);
  // The stand-in must not have a function the real one does not have.
  const fake = new FakeWhatsapp().package.createSocket({ auth: { creds: {} } });
  for (const [name, value] of Object.entries(fake)) if (typeof value === 'function') assert.equal(typeof s[name], 'function', name);
});

test('the server reply arrives through the event the engine listens to', () => {
  const s = create();
  const seen = [];
  s.ws.on('CB:ack,class:message', (n) => seen.push(n.attrs.id));
  s.ws.emit('CB:ack,class:message', { tag: 'ack', attrs: { id: 'A1', class: 'message' } });
  assert.deepEqual(seen, ['A1']);
});

test('the engine starts on the real package without network: sending disconnected is certain that nothing went out', async () => {
  const engine = new Engine({ dir, log: () => {}, package: { ...PACKAGE, createSocket: (config) => { const s = PACKAGE.createSocket(config); s.connect = async () => {}; return s; } } });
  await engine.start({ pair: { number: '5511933333333', show() {} } });
  await assert.rejects(engine.sendText('5511900000000@s.whatsapp.net', 'x', 'ID'), (e) => e instanceof EngineError && e.code === 'disconnected');
  engine.state = { status: 'connected' };
  engine.session.state.creds.me = { id: '5511933333333@s.whatsapp.net' };
  await assert.rejects(engine.sendText('5511900000000@s.whatsapp.net', 'x', 'ID'), (e) => e instanceof EngineError);
  assert.match(engine.newId(), /^[0-9A-Z]{16,}$/);
  assert.equal(await engine.stop(), true);
});

test('the package joins an edit to a message still held only by id: the translator recognizes it and does not trust the author', async () => {
  const s = create();
  const arrived = [];
  s.ev.on('messages.upsert', ({ messages }) => arrived.push(...messages));
  const key = { remoteJid: '1-1@g.us', id: 'M1', fromMe: false, participant: '5511900000000@s.whatsapp.net' };
  s.ev.buffer();
  s.ev.emit('messages.upsert', { messages: [{ key, message: { conversation: 'from the owner' }, messageTimestamp: 1 }], type: 'append' });
  s.ev.emit('messages.update', [{ key: { ...key, participant: '5511955555555@s.whatsapp.net' }, update: { message: { editedMessage: { message: { conversation: 'from another' } } } } }]);
  s.ev.flush();
  await new Promise((r) => setImmediate(r));
  assert.equal(arrived.length, 1);
  const m = translate(arrived[0]);
  if (m.text === 'from another') assert.equal(m.tampered, true);
  else assert.equal(m.text, 'from the owner');
});

/** A whole courier over the real socket, without connection: events enter through the same function the package uses when opening a message. */
async function courierOnPackage() {
  const x = await buildCourier({ connected: false, contacts: { conversations: { team: { type: 'group', id: GROUP, project: 'demo', participants: [
    { alias: 'rita', number: `+${OWNER}`, role: 'owner' }, { alias: 'ana', number: `+${ANA}`, permission: 'read' }] } } } });
  writePairing(x.c);
  x.fresh({ pair: true, engine: { package: { ...PACKAGE, createSocket: (config) => { const s = PACKAGE.createSocket(config); s.connect = async () => {}; x.socket = s; return s; } } } });
  await x.run();
  x.engine.session.state.creds.me = { id: '5511933333333@s.whatsapp.net' };
  // Numbers already checked with the server, which does not exist here.
  x.s.addresses.matches = (a, b) => a === b;
  let n = 0;
  x.arrive = (from, message, id = `P${++n}`) => x.socket.upsertMessage({ key: { remoteJid: GROUP, id, fromMe: false, participant: pn(from) }, message, messageTimestamp: 1_780_000_000 }, 'append');
  return x;
}
const edit = (id, editedMessage) => ({ protocolMessage: { key: { id }, type: 14, editedMessage } });
const FORGED = { conversation: 'forged' };

for (const [name, attack] of [
  ['simple edit', [edit('M1', FORGED)]],
  ['edit inside edit', [edit('M1', edit('M1', FORGED))]],
  ['edit wrapped inside edit', [edit('M1', { editedMessage: { message: edit('M1', FORGED) } })]],
  ['deletion inside edit', [edit('M1', { protocolMessage: { key: { id: 'M0' }, type: 0 } })]],
  ['same id by another participant', [FORGED, 'M1']],
]) {
  test(`events held by the package, ${name}: the owner message does not disappear nor lend authority`, async () => {
    const x = await courierOnPackage();
    try {
      x.socket.ev.buffer();
      await x.arrive(OWNER, { conversation: 'first' }, 'M0');
      await x.arrive(OWNER, { conversation: 'from the owner' }, 'M1');
      await x.arrive(ANA, ...attack);
      assert.ok(x.socket.ev.isBuffering());
      assert.ok(listJson(x.c.incoming).length >= 2, 'on disk before the package releases the events');
      x.socket.ev.flush();
      await x.run(3);
      const read = x.replies();
      assert.deepEqual(read.filter((r) => r.authority === 'owner').map((r) => r.text), ['first', 'from the owner']);
      const forgeries = read.filter((r) => r.text === 'forged');
      assert.ok(forgeries.every((r) => r.from === 'ana'));
      if (/simple|participant/.test(name)) assert.deepEqual(forgeries.map((r) => r.authority), ['read']);
    } finally { await x.end(); }
  });

  test(`with only what the package releases after joining, ${name}: nothing with the owner signature passes as original`, () => {
    const ev = makeEventBuffer(silent);
    const released = [];
    ev.on('messages.upsert', ({ messages }) => { released.push(...messages); });
    // What the package does with each message: delivers it and, if it is an edit, swaps the edited content.
    const arrive = (from, message, id = 'E1') => {
      const key = { remoteJid: GROUP, id, fromMe: false, participant: pn(from) };
      ev.emit('messages.upsert', { messages: [{ key, message, messageTimestamp: 1 }], type: 'append' });
      const p = message.protocolMessage;
      if (p) ev.emit('messages.update', [{ key: { ...key, id: p.key.id }, update: { message: { editedMessage: { message: p.editedMessage } } } }]);
    };
    ev.buffer();
    arrive(OWNER, { conversation: 'from the owner' }, 'M1');
    arrive(ANA, ...attack);
    ev.flush();
    ev.destroy();
    const fromOwner = released.filter((m) => m.key.participant === pn(OWNER));
    assert.ok(fromOwner.every((m) => translate(m).tampered && translate(m).type !== 'deleted'));
    assert.equal(fromOwner.length, name.startsWith('same id') ? 0 : 1);
  });
}

test('a real message crosses the disk unchanged: text, quote, mention, media key and protocol', () => {
  const roundTrip = (message, extra = {}) => proto.WebMessageInfo.decode(proto.WebMessageInfo.encode(proto.WebMessageInfo.fromObject({ key: { id: 'A' }, message, messageTimestamp: 1_780_000_000, ...extra })).finish());
  const t = translate(roundTrip({ extendedTextMessage: { text: ' hi ', contextInfo: { stanzaId: 'Q', quotedMessage: { conversation: 'before' }, mentionedJid: ['900@lid'], isForwarded: true, forwardingScore: 1 } } }), ['900@lid']);
  assert.deepEqual([t.text, t.quoted, t.mentions, t.mentionsMe, t.forwarded, t.tampered, t.writtenAt], ['hi', { id: 'Q', text: 'before', author: null, mine: false, mentions: [], media: null }, ['900@lid'], true, true, false, 1_780_000_000_000]);
  const f = roundTrip({ imageMessage: { mediaKey: Buffer.from([1, 2, 3]), directPath: '/x', fileLength: 5_000_000_000, mimetype: 'image/png' } });
  assert.deepEqual([...f.message.imageMessage.mediaKey], [1, 2, 3]);
  assert.deepEqual([translate(f).media.size, translate(f).media.name], [5_000_000_000, 'photo.png']);
  const e = translate(roundTrip({ protocolMessage: { key: { id: 'Z' }, type: 14, editedMessage: { conversation: 'new' } } }));
  assert.deepEqual([e.type, e.target, e.text], ['edit', 'Z', 'new']);
  assert.equal(e.tampered, false);
  // With `editedMessage` on the outside there is no way to know who wrote it, even when it brings the protocol inside.
  const wrapped = translate(roundTrip({ editedMessage: { message: edit('Z', { conversation: 'new' }) } }));
  assert.deepEqual([wrapped.type, wrapped.tampered], ['edit', true]);
  // What is not in the known list goes out without authority; temporary, with caption and with the group key are known.
  const isTampered = (m) => translate(roundTrip(m)).tampered;
  assert.equal(isTampered({ groupStatusMessage: { message: { conversation: 'x' } } }), true);
  assert.equal(isTampered({ conversation: 'x', editedMessage: { message: { conversation: 'y' } } }), true);
  assert.equal(isTampered({ ephemeralMessage: { message: { editedMessage: { message: { conversation: 'y' } } } } }), true);
  assert.equal(isTampered({ ephemeralMessage: { message: { extendedTextMessage: { text: 'x' } } } }), false);
  assert.equal(isTampered({ documentWithCaptionMessage: { message: { documentMessage: { caption: 'x' } } } }), false);
  assert.equal(isTampered({ conversation: 'x', messageContextInfo: {}, senderKeyDistributionMessage: { groupId: 'g' } }), false);
  assert.deepEqual(translate(roundTrip({ protocolMessage: { key: { id: 'Z' }, type: 0 } })).type, 'deleted');
  assert.equal(translate(roundTrip(undefined, { messageStubType: 2 })).type, 'undecrypted');
  assert.equal(translate(roundTrip({ viewOnceMessageV2: { message: { imageMessage: { directPath: '/y', caption: 'just once' } } } })).text, 'just once');
  assert.ok(BufferJSON);
});
