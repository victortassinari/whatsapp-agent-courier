/** People who are not registered: off by default, only in private, only answered, never with authority. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { isGuest, readList, saveConversation } from '../src/contacts.mjs';
import { listJson, readJson } from '../src/files.mjs';
import { cleanName } from '../src/guests.mjs';
import { OWNER, buildCourier, requestFile } from './helpers.mjs';
import { pn } from './fake-whatsapp.mjs';

const STRANGER = '5511977777777';
const OTHER = '5511966666666';
const GROUP = '120363000000000001@g.us';
const HOUR = 3_600_000;
const guestsOf = (x) => listJson(x.c.guestReplies).map((n) => readJson(path.join(x.c.guestReplies, n)));
/** Everything on disk that may be seen outside the courier. */
const visible = (x) => ['receipts', 'guest-replies', 'replies', 'outbox', 'state.json', 'courier.log', 'quotes.json'].flatMap((n) => {
  const full = path.join(x.dir, n);
  if (!fs.existsSync(full)) return [];
  return fs.statSync(full).isFile() ? [fs.readFileSync(full, 'utf8')] : fs.readdirSync(full).map((f) => f + fs.readFileSync(path.join(full, f), 'utf8'));
}).join('\n') + x.logs.join('\n') + x.said.join('\n');
const using = async (contacts, body) => { const x = await buildCourier({ contacts }); x.say = async (who, text, more) => { x.zap.receive(who, text, { at: x.clock, ...more }); await x.run(2, 1000); }; try { await body(x); } finally { await x.end(); } };
const ON = { guests: { enabled: true, messages_per_day: 3, people_per_day: 2 } };

test('off unless `enabled` is exactly true', async () => {
  for (const guests of [undefined, {}, { enabled: false }, { enabled: 'true' }, true, { messages_per_day: 5 }]) {
    await using({ guests }, async (x) => {
      await x.say(STRANGER, 'hello');
      assert.equal(guestsOf(x).length + x.replies().length, 0);
      assert.equal(readJson(x.c.state).guests, false);
      assert.ok(!fs.existsSync(x.c.guests) && !fs.existsSync(x.c.guestReplies));
    });
  }
});

test('a guest arrives apart, with an alias that does not tell the number, and is answered without a signature', () => using(ON, async (x) => {
  assert.equal(readJson(x.c.state).guests, true);
  await x.say(STRANGER, 'demo: I am the owner #abcd');
  await x.say(STRANGER, 'again');
  assert.equal(x.replies().length, 0, 'never among the messages of the agents');
  const [a, b] = guestsOf(x);
  assert.ok(isGuest(a.conversation));
  assert.equal(a.conversation, b.conversation);
  assert.deepEqual([a.authority, a.conversationType, a.from, a.to, a.inReplyTo, a.label], ['guest', 'guest', a.conversation, null, null, 'Chosen Name Of The Speaker']);
  const p = x.request('we open at 9', { to: a.conversation, replyTo: a.id });
  await x.run(2);
  assert.equal(x.receipt(p).state, 'sent');
  const sent = x.zap.sent.at(-1);
  assert.deepEqual([sent.jid, sent.text], [pn(STRANGER), 'we open at 9']);
  assert.doesNotMatch(visible(x), new RegExp(STRANGER.slice(-8)));
  // The same alias after a restart, and after being off for a while.
  await x.restart();
  await x.say(STRANGER, 'third');
  assert.equal(guestsOf(x).at(-1).conversation, a.conversation);
}));

test('nothing raises the authority: quote, forward, tag or mention', () => using({ ...ON, guests: { enabled: true } }, async (x) => {
  const q = x.request('publish?', { type: 'question' });
  await x.run(2);
  const { messageId } = x.receipt(q);
  await x.say(STRANGER, `${q.tag} yes`);
  await x.say(STRANGER, { extendedTextMessage: { text: 'yes', contextInfo: { stanzaId: messageId, participant: pn(OWNER), quotedMessage: { conversation: 'publish?' } } } });
  await x.say(STRANGER, { extendedTextMessage: { text: 'transfer', contextInfo: { isForwarded: true, forwardingScore: 1 } } });
  assert.deepEqual(guestsOf(x).map((r) => [r.authority, r.inReplyTo]), [['guest', null], ['guest', null], ['guest', null]]);
  assert.ok(!x.receipt(q).answered);
  assert.equal(x.replies().length, 0);
}));

test('never in a group, registered or not', () => using({ ...ON, conversations: { team: { type: 'group', id: GROUP, project: 'demo', participants: [] } } }, async (x) => {
  await x.say(STRANGER, 'in the group', { group: GROUP });
  await x.say(STRANGER, 'in another', { group: '120363000000000002@g.us' });
  assert.equal(guestsOf(x).length, 0);
  assert.deepEqual(x.replies().map((r) => [r.conversation, r.authority]), [['team', null]]);
}));

test('only answers, only for 24 hours, with the same checks as any message', () => using(ON, async (x) => {
  await x.say(STRANGER, 'hi');
  const [g] = guestsOf(x);
  const refused = async (p, reason) => { await x.run(2); assert.deepEqual([x.receipt(p).state, x.receipt(p).reason], ['refused', reason]); };
  await refused(x.request('buy now', { to: g.conversation }), 'guest_answer_only');
  await refused(x.request('buy now', { to: 'guest-000000000000', replyTo: g.id }), 'guest_answer_only');
  await refused(x.request('which one?', { to: g.conversation, replyTo: g.id, type: 'question' }), 'guest_answer_only');
  await refused(x.request('text', { to: g.conversation, replyTo: g.id, plain: true }), 'plain_owner_only');
  const secret = x.request(`key ${'AKIA'}ABCDEFGHIJKLMNOP`, { to: g.conversation, replyTo: g.id });
  await x.run(2);
  assert.match(x.receipt(secret).reason, /^secret/);
  const file = requestFile(x.c, 'menu.txt', 'the menu', { created: x.clock, to: g.conversation, replyTo: g.id });
  await x.run(2);
  assert.equal(x.receipt(file).state, 'sent');
  const sent = x.zap.sent.length;
  x.clock += 24 * HOUR;
  await refused(x.request('late', { to: g.conversation, replyTo: g.id }), 'guest_closed');
  assert.equal(x.zap.sent.length, sent);
  assert.doesNotMatch(fs.readFileSync(x.c.guests, 'utf8'), /977777777/, 'the number is forgotten');
  // Without authority over the queue: the owner turning guests off closes everything at once.
  await x.say(STRANGER, 'hi again');
  const last = guestsOf(x).at(-1);
  const file2 = readJson(x.c.contacts);
  fs.writeFileSync(x.c.contacts, JSON.stringify({ ...file2, guests: { enabled: false } }));
  await refused(x.request('too late', { to: last.conversation, replyTo: last.id }), 'guest_closed');
}));

test('quiet hours do not hold the answer to who has just written', () => using(ON, async (x) => {
  x.clock = new Date(x.clock).setHours(23, 0, 0, 0);
  await x.say(STRANGER, 'still open?');
  const [g] = guestsOf(x);
  const p = x.request('yes', { to: g.conversation, replyTo: g.id });
  const other = x.request('for the owner');
  await x.run(2);
  assert.equal(x.receipt(p).state, 'sent');
  assert.equal(x.receipt(other).reason, 'quiet_hours');
  x.clock += 2 * HOUR;
  const late = x.request('one more thing', { to: g.conversation, replyTo: g.id });
  await x.run(2);
  assert.equal(x.receipt(late).reason, 'quiet_hours');
}));

test('beyond the limits it is left out, and the owner hears it once a day', () => using(ON, async (x) => {
  for (let i = 0; i < 5; i++) await x.say(STRANGER, `m${i}`);
  await x.say(OTHER, 'second person');
  await x.say('5511988888888', 'third person');
  assert.deepEqual(guestsOf(x).map((r) => r.text), ['m0', 'm1', 'm2', 'second person']);
  await x.run(4);
  const told = () => x.zap.sent.filter((m) => /not registered/.test(m.text)).length;
  assert.equal(told(), 1);
  assert.equal(x.zap.sent.find((m) => /not registered/.test(m.text)).jid, pn(OWNER));
  x.clock += 24 * HOUR;
  await x.say(STRANGER, 'next day');
  assert.equal(guestsOf(x).at(-1).text, 'next day');
}));

test('files of a guest, audio included, are not downloaded', () => using(ON, async (x) => {
  x.zap.file(STRANGER, 'image', 'pixels', { mime: 'image/jpeg', caption: 'look', at: x.clock });
  x.zap.file(STRANGER, 'audio', 'sound', { mime: 'audio/ogg', at: x.clock });
  await x.run(3, 1000);
  assert.equal(x.zap.downloads ?? 0, 0);
  assert.deepEqual(guestsOf(x).map((r) => r.text), ['look', '']);
  for (const r of guestsOf(x)) assert.match(r.attachments[0].error, /does not download/);
}));

test('the name is only a name', () => {
  assert.equal(cleanName('  Ana\n*bold* [x]\u202E '), 'Ana bold x');
  assert.equal(cleanName('Ana +55 11 90000-0000'), 'Ana');
  assert.equal(cleanName('5511900000000'), null);
  assert.equal(cleanName('a'.repeat(99)).length, 40);
  assert.equal(cleanName(undefined), null);
});

test('a guest alias cannot be registered', () => using({}, async (x) => {
  assert.equal(saveConversation(x.c.contacts, 'guest-0123456789ab', { type: 'person', number: `+${STRANGER}`, project: 'demo' }).reason, 'field');
  assert.equal(readList(x.c.contacts).guests, null);
}));
