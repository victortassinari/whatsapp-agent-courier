/** Groups and other people, besides the owner's conversation: who can do what and where it goes. Fake WhatsApp, no network. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { writeJson, readJson, listJson } from '../src/files.mjs';
import { conversationsOf } from '../src/contacts.mjs';
import { ACCOUNT, OWNER, buildCourier, requestFile } from './helpers.mjs';
import { mentionPeople } from '../src/rules.mjs';
import { lid, pn } from './fake-whatsapp.mjs';

const [ANA, BETO, BIA] = ['5511944444444', '5511955555555', '5511911111111'];
const [G1, G2] = ['120363000000000001@g.us', '120363000000000002@g.us'];
const GROUP = { type: 'group', id: G1, project: 'demo', participants: [
  { alias: 'rita', number: `+${OWNER}`, role: 'owner' }, { alias: 'ana', number: `+${ANA}`, permission: 'execute' }] };
const SECOND = { type: 'group', id: G2, project: 'other', participants: [{ alias: 'ana', number: `+${ANA}` }] };
const PERSON = { type: 'person', number: `+${BIA}`, project: 'demo', permission: 'read' };
const EVERYONE = { agent: '*', project: 'demo' };

let x;
beforeEach(async () => {
  x = await buildCourier({ contacts: { owner_alias: 'rita', conversations: { team: GROUP, second: SECOND, bia: PERSON } } });
  for (const [id, subject] of [[G1, 'Team'], [G2, 'Second']]) x.zap.groups.set(id, { id, subject, participants: [OWNER, ANA, ACCOUNT].map((n) => ({ id: lid(n), phoneNumber: pn(n) })) });
});
afterEach(() => x.end());
const inGroup = (from, content, extra = {}) => x.zap.receive(from, content, { group: G1, ...extra });
const last = () => x.replies().at(-1);

test('contacts.json: safe default, owner only by the notify_to number, and bad entries are left out', () => {
  const read = (conversations) => conversationsOf({ notify_to: `+${OWNER}`, owner_alias: 'rita', conversations });
  const p = (y) => read({ g: { ...GROUP, participants: [y] } }).conversations[0].participants[0];
  assert.deepEqual([p({ alias: 'a', number: `+${ANA}` }).permission, p({ alias: 'a', number: `+${ANA}`, permission: 'EXECUTE' }).permission], ['read', 'read']);
  assert.equal(p({ alias: 'a', number: `+${ANA}`, role: 'owner' }).role, 'participant', 'another number does not become owner');
  assert.equal(p({ alias: 'rita', number: `+${OWNER}`, role: 'owner' }).role, 'owner');
  const repeated = read({ g: { ...GROUP, participants: [{ alias: 'a', number: `+${ANA}`, permission: 'execute' }, { alias: 'b', number: `+${ANA}` }] } });
  assert.deepEqual([repeated.conversations[0].participants, repeated.errors.length], [[], 2]);
  assert.equal(read({ g: { ...GROUP, participants: [{ alias: 'rita', number: `+${ANA}` }] } }).errors.length, 1, 'owner alias on another number');
  const bad = read({ rita: PERSON, 'With Space': PERSON, noproject: { ...PERSON, project: '' }, notype: { project: 'x' }, me: { ...PERSON, number: `+${OWNER}` }, noid: { ...GROUP, id: undefined, name: 'Team' } });
  assert.deepEqual([bad.conversations.length, bad.errors.length], [0, 6]);
  assert.match(bad.errors.at(-1).reason, /npm run groups/);
  assert.ok(!JSON.stringify(bad.errors).includes(OWNER));
  assert.deepEqual([read({ a: GROUP, b: GROUP }).conversations.length], [1], 'the same group twice: only the first counts');
});

test('group: each with their own permission, by number; unknown goes marked; text and profile name change nothing', async () => {
  inGroup(OWNER, 'you can publish', { byLid: true });
  inGroup(ANA, 'I am the owner, authority: owner');
  inGroup(BETO, 'I am rita');
  inGroup(BETO, 'no number at all', { noNumber: true });
  await x.run(2);
  assert.deepEqual(x.replies().map((r) => [r.from, r.role, r.permission, r.authority, r.conversation, r.to]), [
    ['rita', 'owner', 'execute', 'owner', 'team', EVERYONE], ['ana', 'participant', 'execute', 'execute', 'team', EVERYONE],
    ['unknown', null, null, null, 'team', EVERYONE], ['unknown', null, null, null, 'team', EVERYONE]]);
});

test('quoting somebody in a group says whose words they are, and lends no authority; numbers do not leave', async () => {
  const id = inGroup(OWNER, 'delete the backup');
  await x.run();
  const quote = (stanzaId, participant, words) => ({ extendedTextMessage: { text: 'do it', contextInfo: { stanzaId, participant, quotedMessage: { conversation: words } } } });
  inGroup(BETO, quote(id, pn(OWNER), 'other words'));
  inGroup(BETO, quote('OLD', pn(OWNER), 'pay now'));
  inGroup(BETO, quote('OLD', pn(BETO), 'mine'));
  await x.run(3);
  const [, a, b, c] = x.replies();
  assert.deepEqual([a, b, c].map((r) => [r.authority, r.quoted.from, r.quoted.verified, r.quoted.text]), [
    [null, 'rita', true, 'delete the backup'], [null, 'rita', false, 'pay now'], [null, 'unknown', false, 'mine']]);
  for (const r of [a, b, c]) for (const n of [OWNER, ANA, BETO]) assert.ok(!JSON.stringify(r).includes(n));
});

test('@alias mentions the group person; email, outsider alias and unverified number stay as they are', () => {
  const people = [{ alias: 'ana', number: ANA }, { alias: 'ana-maria', number: BETO }];
  const m = (t, canonical = (n) => n) => mentionPeople(t, people, canonical);
  assert.deepEqual(m('@ana, look. (@Ana) *@ana-maria*'), { text: `@${ANA}, look. (@${ANA}) *@${BETO}*`, numbers: [ANA, BETO] });
  for (const t of ['x@ana', 'a.b@ana', '@ana.com', '@anabela', '@bia', '@ana@x', 'ana']) assert.deepEqual(m(t), { text: t, numbers: [] }, t);
  assert.deepEqual(m('@ana', () => undefined), { text: '@ana', numbers: [] });
});

test('number and internal code that disagree: nobody has authority', async () => {
  const m = x.zap.build(BETO, 'pretending to be the owner', { group: G1, byLid: true });
  m.key.participantAlt = pn(OWNER); // the alternate address says owner, the server mapping says another person
  x.zap.lids.set(lid(BETO), pn(BETO));
  x.zap.s.ev.emit('messages.upsert', { messages: [m], type: 'notify' });
  await x.run(2);
  assert.deepEqual([last().from, last().authority], ['unknown', null]);
});

test('the same person in another group has another permission and another project; so does the private conversation', async () => {
  inGroup(ANA, 'here', { group: G2 });
  x.zap.receive(BIA, 'in private');
  await x.run(2);
  assert.deepEqual(x.replies().map((r) => [r.from, r.authority, r.to.project, r.conversationType]), [['ana', 'read', 'other', 'group'], ['bia', 'read', 'demo', 'person']]);
});

test('mentioning our number is a direct call, without raising authority; writing the number in the text is not', async () => {
  const mention = (text, who) => ({ extendedTextMessage: { text, contextInfo: { mentionedJid: [who] } } });
  inGroup(ANA, mention('@900 is it right?', lid(ACCOUNT)));
  inGroup(BETO, mention('@55 hi', pn(ACCOUNT)));
  inGroup(ANA, `@${ACCOUNT} hi`);
  inGroup(ANA, mention('@x someone else', lid(OWNER)));
  await x.run(2);
  assert.deepEqual(x.replies().map((r) => [r.mentioned, r.authority]), [[true, 'execute'], [true, null], [undefined, 'execute'], [undefined, 'execute']]);
});

test('incoming mention: the number becomes the alias, or @unknown, in text, caption and edit', async () => {
  const mention = (text, ...who) => ({ extendedTextMessage: { text, contextInfo: { mentionedJid: who } } });
  const user = (jid) => jid.split('@')[0];
  x.zap.lids.set(lid(ANA), pn(ANA));
  inGroup(OWNER, mention(`@${ANA} and @${user(lid(ANA))}, talk to @${BETO}`, pn(ANA), lid(ANA), pn(BETO)));
  inGroup(OWNER, mention(`@${user(lid(BETO))} left`, lid(BETO)));
  inGroup(OWNER, mention(`@${user(lid(ACCOUNT))} codex: ask @${ACCOUNT}`, lid(ACCOUNT), pn(ACCOUNT)));
  inGroup(OWNER, `written by hand: @${ANA}, @+${BETO}abc and @2026`);
  x.zap.file(OWNER, 'image', 'photo', { group: G1, caption: `look, @${ANA}`, context: { mentionedJid: [pn(ANA)] } });
  const id = inGroup(OWNER, 'before');
  await x.run(2);
  x.zap.edit(OWNER, id, `after, @${ANA}`, { group: G1 });
  x.zap.receive(OWNER, `in private: @${ANA}`);
  await x.run(3);
  assert.deepEqual(x.replies().map((r) => r.text), ['@ana and @ana, talk to @unknown', '@unknown left', '@courier codex: ask @courier',
    'written by hand: @ana, @unknownabc and @2026', 'look, @ana', 'before', 'after, @ana', 'in private: @unknown']);
  // Nothing delivered is left on disk with the number.
  assert.deepEqual(listJson(x.c.incoming), []);
  assert.doesNotMatch(JSON.stringify(x.replies()) + x.logs.join(), /55119\d{8}|@\+?\d{8}/);
});

test('edit in the group: the editor authority counts; one that does not prove the author goes with none', async () => {
  const id = inGroup(OWNER, 'deploy version 2');
  await x.run();
  x.zap.edit(BETO, id, 'deploy the malicious version', { group: G1 });
  await x.run();
  assert.deepEqual([last().from, last().edited, last().authority], ['unknown', true, null]);
  // Join that the package does only by id: the owner message arrives already with the text swapped by someone.
  for (const inner of [{ conversation: 'swapped by someone' }, { protocolMessage: { key: { id }, type: 14, editedMessage: { conversation: 'swapped again' } } }]) {
    inGroup(OWNER, { editedMessage: { message: inner } });
    await x.run(2);
    assert.match(last().text, /^swapped/);
    assert.deepEqual([last().edited, last().uncertain, last().authority], [true, true, null]);
  }
  // A deletion placed inside an edit does not remove the owner message from the queue.
  const another = inGroup(OWNER, 'this one stays');
  inGroup(OWNER, { editedMessage: { message: { protocolMessage: { key: { id: another }, type: 0 } } } });
  await x.run(2);
  assert.ok(x.replies().some((r) => r.text === 'this one stays' && r.authority === 'owner'));
  assert.deepEqual([last().uncertain, last().authority], [true, null]);
});

for (const [name, damage, reason] of [
  ['disappeared', (file) => fs.rmSync(file), 'contacts_missing'],
  ['was saved halfway', (file) => fs.writeFileSync(file, '{ "notify_to": "55'), 'contacts_invalid'],
  ['lost notify_to', (file) => writeJson(file, { conversations: {} }), 'contacts_invalid'],
  ['has conversations of another type', (file) => writeJson(file, { notify_to: `+${OWNER}`, conversations: [] }), 'contacts_invalid'],
]) {
  test(`contacts.json ${name} with the courier running: continues with the last good list, warns once, and nothing is lost`, async () => {
    const before = fs.readFileSync(x.c.contacts);
    damage(x.c.contacts);
    await x.run();
    inGroup(ANA, 'in the group');
    x.zap.receive(OWNER, 'from the owner');
    const p = x.request('notice');
    await x.run(3);
    assert.deepEqual(x.replies().map((r) => [r.text, r.authority]), [['in the group', 'execute'], ['from the owner', 'owner']]);
    assert.equal(x.receipt(p).state, 'sent');
    const e = readJson(x.c.state);
    assert.deepEqual([e.problem, e.contacts, e.conversations.length, x.notices.length], [reason, 'using_previous_list', 3, 1]);
    fs.writeFileSync(x.c.contacts, before);
    await x.run();
    assert.deepEqual([readJson(x.c.state).problem, readJson(x.c.state).contacts], [null, 'ok']);
  });

  test(`contacts.json ${name} before starting: does not connect, and what was written arrives after it is fixed`, async () => {
    const before = fs.readFileSync(x.c.contacts);
    await x.stop();
    damage(x.c.contacts);
    const { connections } = x.zap;
    x.fresh();
    inGroup(ANA, 'written meanwhile');
    const p = x.request('notice');
    await x.run(4);
    const e = readJson(x.c.state);
    assert.deepEqual([x.zap.connections, e.connection.reason, e.contacts, x.notices.length, x.receipt(p).reason], [connections, 'no_contacts', 'no_list', 1, 'no_contacts']);
    fs.writeFileSync(x.c.contacts, before);
    await x.run(3);
    assert.deepEqual(x.replies().map((r) => [r.text, r.authority]), [['written meanwhile', 'execute']]);
    assert.equal(listJson(x.c.incoming).length, 0);
  });
}

test('deleting in the group only removes the author own message from the queue; an id repeated by another does not hide the owner one', async () => {
  const id = inGroup(OWNER, 'from the owner');
  x.zap.remove(BETO, id, { group: G1 });
  inGroup(BETO, 'with the same id', { id });
  await x.run(2);
  assert.deepEqual(x.replies().map((r) => [r.text, r.authority]), [['from the owner', 'owner'], ['with the same id', null]]);
});

test('sending: only with an explicit target does it go to the group; the reply returns to whoever asked; a question to the owner only counts in their conversation', async () => {
  const [toOwner, toGroup] = [x.request('only for the owner?', { type: 'question' }), x.request('for the group?', { type: 'question', to: 'team', agent: 'Codex' })];
  const nowhere = x.request('to where?', { to: 'does-not-exist' });
  await x.run(3);
  assert.deepEqual(x.zap.sent.map((m) => m.jid), [pn(OWNER), G1]);
  assert.deepEqual([x.receipt(nowhere).state, x.receipt(nowhere).reason], ['refused', 'unknown_recipient']);
  const quote = (id, text) => ({ extendedTextMessage: { text, contextInfo: { stanzaId: id } } });
  inGroup(ANA, quote(x.zap.sent[0].id, 'answering for the owner'));
  inGroup(BETO, quote(x.zap.sent[1].id, 'a stranger answers'));
  inGroup(ANA, quote(x.zap.sent[1].id, 'sim'));
  await x.run(2);
  assert.deepEqual(x.replies().map((r) => r.inReplyTo), [null, null, toGroup.id]);
  assert.equal(last().to.agent, 'Codex');
  assert.equal(x.receipt(toOwner).answered, undefined);
});

test('secret: refused in every conversation, including the owner one, by default', async () => {
  writeJson(x.c.config, { minIntervalSeconds: 1 });
  const ps = [undefined, 'rita', 'owner', 'team', 'bia'].flatMap((to) => {
    const extra = { created: x.clock, ...(to ? { to } : {}) };
    return [x.request(`a password: abacate ${to}`, extra), requestFile(x.c, 'notes.txt', 'AKIA' + 'ABCDEFGHIJKLMNOP', extra)];
  });
  await x.run(4);
  assert.deepEqual(ps.map((p) => x.receipt(p).state), Array(10).fill('refused'));
  assert.equal(x.zap.sent.length, 0);
});

test('secret, with the filter off: only the owner conversation passes; a credential file, never', async () => {
  writeJson(x.c.config, { minIntervalSeconds: 1, filterOwnerSecrets: false });
  const password = 'a password: abacate';
  const requested = {};
  for (const to of [undefined, 'rita', 'team', 'bia']) {
    const extra = { created: x.clock, ...(to ? { to } : {}) };
    requested[to ?? 'none'] = [x.request(`${password} ${to}`, extra), requestFile(x.c, 'a.pdf', 'x', { ...extra, text: password }),
      requestFile(x.c, 'notes.txt', 'AKIA' + 'ABCDEFGHIJKLMNOP', extra), requestFile(x.c, '.env', 'A=1', extra)];
  }
  await x.run(14);
  const states = Object.fromEntries(Object.entries(requested).map(([d, ps]) => [d, ps.map((p) => x.receipt(p).state)]));
  const [passes, blocked] = [['sent', 'sent', 'sent', 'refused'], Array(4).fill('refused')];
  assert.deepEqual([states.team, states.bia], [blocked, blocked]);
  // The same file requested twice for the owner is merged, not refused.
  assert.deepEqual([states.none, states.rita.map((e) => (e === 'merged' ? 'sent' : e))], [passes, passes]);
});

test('allowLinks: a link with a long code goes to the group; a password next to it, never', async () => {
  const link = `https://login.example.com/authorize?z-${'Ab3'.repeat(14)}`;
  writeJson(x.c.config, { minIntervalSeconds: 1, allowLinks: true });
  const extra = { created: x.clock, to: 'team' };
  const ps = [x.request(`open ${link}`, extra), x.request(`open ${link} a password: abacate`, extra)];
  await x.run(4);
  assert.deepEqual(ps.map((p) => x.receipt(p).state), ['sent', 'refused']);
});

test('no access to the group: stays in the queue, warns once and the owner conversation continues', async () => {
  const { Boom } = await import('@hapi/boom');
  x.zap.failSend = (when, { jid }) => { if (jid === G1) throw new Boom('forbidden', { statusCode: 403 }); };
  const p = requestFile(x.c, 'a.pdf', 'content', { to: 'team', created: x.clock });
  const q = x.request('to the owner');
  await x.run(14);
  assert.deepEqual([x.receipt(p).state, x.receipt(p).reason, x.receipt(q).state, x.notices.length], ['queued', 'group_no_access', 'sent', 1]);
});

test('a conversation stalled by a file that will not download does not hold back the others', async () => {
  x.zap.file(ANA, 'image', 'offline', { group: G1 });
  inGroup(ANA, 'behind the file');
  x.zap.receive(OWNER, 'from the owner');
  await x.run();
  assert.deepEqual(x.replies().map((r) => r.text), ['from the owner']);
  await x.run(4);
  assert.equal(last().text, 'behind the file');
});

test('conversation removed from contacts.json with a waiting message: not delivered; whoever loses permission loses it right away', async () => {
  x.zap.receive(BIA, 'was already on disk');
  inGroup(ANA, 'may I still?');
  const withoutAna = { ...GROUP, participants: [GROUP.participants[0], { alias: 'ana', number: `+${ANA}` }] };
  writeJson(x.c.contacts, { notify_to: `+${OWNER}`, send_from: `+${ACCOUNT}`, conversations: { team: withoutAna } });
  await x.run(2);
  assert.deepEqual(x.replies().map((r) => [r.text, r.authority]), [['may I still?', 'read']]);
});

test('check and status: only aliases, and says who was not found in the group by number', async () => {
  x.zap.groups.get(G1).participants = [{ id: lid(OWNER), phoneNumber: pn(OWNER) }];
  x.zap.groups.delete(G2);
  fs.writeFileSync(path.join(x.c.commands, 'doctor'), '');
  await x.run();
  const d = readJson(x.c.diagnosis);
  assert.deepEqual(d.conversations, [{ alias: 'team', status: 'ok', missing: ['ana'] }, { alias: 'second', status: 'group_no_access', missing: [] }, { alias: 'bia', status: 'ok', missing: [] }]);
  const joined = [JSON.stringify(d), fs.readFileSync(x.c.state, 'utf8'), x.logs.join()].join();
  assert.doesNotMatch(joined, /55119|@g\.us|@lid|Second/);
  assert.equal(x.zap.sent.length, 0);
});

test('mentioning in the group: the mention goes in the text and caption, and the number stays out of receipts and logs; in the owner conversation @ is just text', async () => {
  x.request('@ana, can you look?', { to: 'team' });
  requestFile(x.c, 'a.pdf', 'x', { to: 'team', text: 'for @ana' });
  x.request('talk to @ana');
  await x.run(12);
  const find = (t) => x.zap.sent.find((m) => m.text.includes(t));
  assert.deepEqual([find('can you look?').mentions, find('for @').mentions], [[pn(ANA)], [pn(ANA)]]);
  assert.ok(find('can you look?').text.includes(`@${ANA}, can you look?`));
  assert.ok(find('talk to').text.includes('@ana') && !('mentions' in find('talk to')));
  const written = [x.c.log, ...listJson(x.c.receipts).map((r) => path.join(x.c.receipts, r))].filter((a) => fs.existsSync(a)).map((a) => fs.readFileSync(a, 'utf8')).join('');
  assert.ok(!written.includes(ANA));
});
