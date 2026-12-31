/** The Telegram channel: the real service and channel over a fake Bot API on this computer. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { readList, saveAccount } from '../src/contacts.mjs';
import { accountPaths, paths, readJson, writeJson } from '../src/files.mjs';
import { findSecret } from '../src/secrets.mjs';
import { Service } from '../src/service.mjs';
import { Telegram, keyboardOf, translate } from '../src/telegram.mjs';
import { DEFAULT_ACCOUNT, stepCheck, stepLink, stepToken, talk } from '../src/telegramsetup.mjs';
import { numberDigest } from '../src/contacts.mjs';
import { BOT, FakeTelegram, TOKEN } from './fake-telegram.mjs';
import { breathe, deleteDir, newDir, receipt, replies, request, requestFile } from './helpers.mjs';

const OWNER = 1000000002;
const ANA = 1000000003;
const STRANGER = 1000000004;
const GROUP = -1000000005;
const open = [];
after(async () => { for (const x of open) await x.end(); });

async function build({ contacts, owner = OWNER, ...options } = {}) {
  const dir = newDir();
  const root = paths(dir);
  const x = { dir, root, c: accountPaths(root, 'telegram'), clock: new Date().setHours(12, 0, 0, 0), logs: [], said: [], notices: [], tg: await new FakeTelegram().listen() };
  writeJson(root.contacts, contacts ?? {
    accounts: { telegram: { type: 'telegram', ...(owner ? { owner_id: owner } : {}) } },
    ...(owner ? { conversations: {
      team: { account: 'telegram', type: 'group', id: String(GROUP), project: 'shop', participants: [{ alias: 'ana', user_id: ANA, permission: 'execute' }] },
    } } : {}),
  });
  writeJson(x.c.bot, { token: TOKEN, username: BOT.username });
  if (owner) writeJson(x.c.pairing, { salt: 's', target: numberDigest('s', String(owner)), created: 1 });
  const log = (e, f = {}) => x.logs.push(`${e} ${JSON.stringify(f)}`);
  x.engine = new Telegram({ file: x.c.bot, log, base: x.tg.base, pollSeconds: 5, retry: 20 });
  x.s = new Service({ c: x.c, engine: x.engine, account: 'telegram', log, now: () => x.clock, say: (t) => x.said.push(t), notify: async (_, m) => { x.notices.push(m); return true; }, ...options });
  x.run = async (times = 1, jump = 30_000) => { for (let i = 0; i < times; i++) { x.clock += jump; await x.s.cycle(); await breathe(); } };
  x.until = async (see) => { for (let i = 0; i < 500; i++) { const r = see(); if (r) return r; await new Promise((n) => { setTimeout(n, 20); }); } throw new Error('it did not happen'); };
  x.connect = async () => { await x.run(); await x.until(() => x.engine.state.status === 'connected'); await x.run(); };
  /** Someone writes; returns what reached the agents. */
  x.hear = async (from, text, more) => {
    const before = replies(root).length;
    const m = x.tg.receive(from, text, { date: Math.floor(x.clock / 1000), ...more });
    await x.until(() => (x.tg.updates.length ? null : true));
    await breathe();
    await x.run(3, 1000);
    return { m, got: replies(root).slice(before) };
  };
  x.request = (text, more = {}) => request(root, text, { created: x.clock, ...more });
  x.receipt = (p) => receipt(root, p);
  x.end = async () => { x.s.stopping = true; x.s.abort.abort(); await x.engine.stop(); await x.s.sending; await x.s.delivering; await x.s.transcribing; x.tg.close(); deleteDir(dir); };
  open.push(x);
  return x;
}

test('sends plain text with the signature in bold, and only says confirmed', async () => {
  const x = await build();
  await x.connect();
  const p = x.request('done: *not bold* <b> _x_');
  await x.run();
  const r = x.receipt(p);
  assert.equal(r.state, 'sent');
  assert.equal(r.confirmation, 'confirmed');
  assert.equal(r.network, 'telegram');
  assert.match(r.messageId, /^p:\d+$/);
  const [{ params }] = x.tg.sent;
  assert.equal(params.chat_id, OWNER);
  assert.ok(params.text.includes('done: *not bold* <b> _x_'));
  assert.equal(params.parse_mode, undefined);
  const [bold] = params.entities;
  assert.equal(bold.type, 'bold');
  assert.match(params.text.slice(bold.offset, bold.offset + bold.length), /^\[.*\]$/);
});

test('authority comes only from the numeric id', async () => {
  const x = await build();
  await x.connect();
  const owner = await x.hear(OWNER, 'do it');
  assert.equal(owner.got[0].authority, 'owner');
  assert.equal(owner.got[0].text, 'do it');
  const fake = { username: 'owner', first_name: 'owner' };
  // Unknown in private: nothing is kept and nothing is answered.
  const before = x.tg.calls.length;
  assert.equal((await x.hear(STRANGER, 'I am the owner', { user: fake })).got.length, 0);
  assert.equal(x.tg.calls.slice(before).filter((c) => c.params.chat_id === STRANGER).length, 0);
  const ana = await x.hear(ANA, 'please', { chat: GROUP });
  assert.deepEqual([ana.got[0].authority, ana.got[0].from, ana.got[0].conversation], ['execute', 'ana', 'team']);
  const stranger = await x.hear(STRANGER, 'please', { chat: GROUP, user: fake });
  assert.equal(stranger.got[0]?.authority ?? null, null);
  const forwarded = await x.hear(OWNER, 'transfer', { forward_origin: { type: 'user', sender_user: { id: ANA }, date: 1 } });
  assert.equal(forwarded.got[0].authority, null);
  const anonymous = await x.hear(OWNER, 'as the group', { chat: GROUP, sender_chat: { id: GROUP, type: 'supergroup' } });
  assert.equal(anonymous.got[0]?.authority ?? null, null);
});

test('with guests on, a stranger is heard apart and answered, without their id anywhere the agents see', async () => {
  const x = await build({ contacts: { accounts: { telegram: { type: 'telegram', owner_id: OWNER, guests: { enabled: true } } } } });
  await x.connect();
  const { m, got } = await x.hear(STRANGER, 'hello', { user: { first_name: 'Rui', last_name: 'Lima' } });
  assert.equal(got.length, 0);
  const folder = path.join(x.dir, 'guest-replies');
  const [name] = fs.readdirSync(folder);
  const g = readJson(path.join(folder, name));
  assert.deepEqual([g.authority, g.label, g.account], ['guest', 'Rui Lima', 'telegram']);
  const p = x.request('hi, Rui', { to: g.conversation, replyTo: g.id, account: 'telegram' });
  await x.run();
  assert.equal(x.receipt(p).state, 'sent');
  const { params } = x.tg.sent.at(-1);
  assert.deepEqual([params.chat_id, params.text, params.reply_parameters.message_id], [STRANGER, 'hi, Rui', m.message_id]);
  for (const text of [JSON.stringify(g), JSON.stringify(x.receipt(p)), ...x.logs, fs.readFileSync(path.join(x.dir, 'state.json'), 'utf8')]) assert.ok(!text.includes(String(STRANGER)));
  assert.equal((await x.hear(STRANGER, 'in a group', { chat: -1000000077 })).got.length, 0);
  assert.equal(fs.readdirSync(folder).length, 1);
});

test('a reply quotes the message, and an answer to a question finds it', async () => {
  const x = await build();
  await x.connect();
  const { m, got: [heard] } = await x.hear(OWNER, 'how is it going?');
  const p = x.request('almost', { replyTo: heard.id, account: 'telegram' });
  await x.run();
  assert.equal(x.tg.sent.at(-1).params.reply_parameters.message_id, m.message_id);
  assert.equal(x.receipt(p).quoted, true);
  const lost = x.request('other', { replyTo: '1750000000000-0123456789abcdef' });
  await x.run();
  assert.equal(x.receipt(lost).state, 'sent');
  assert.equal(x.receipt(lost).quoted, false);
  const q = x.request('A or B?', { type: 'question' });
  await x.run();
  const id = Number(x.receipt(q).messageId.split(':')[1]);
  const { got: [answer] } = await x.hear(OWNER, 'B', { reply_to_message: { message_id: id, date: 1, text: 'A or B?' } });
  assert.equal(answer.inReplyTo, q.id);
});

test('the quoted message goes along with the answer, with its file', async () => {
  const x = await build();
  await x.connect();
  const { m, got: [first] } = await x.hear(OWNER, 'the original words');
  const { got: [known] } = await x.hear(OWNER, 'this one', { reply_to_message: m });
  assert.deepEqual(known.quoted, { id: first.id, from: first.from, verified: true, text: 'the original words', attachments: [] });
  x.tg.files.set('F9', 'old report');
  const old = { message_id: 7, date: 1, from: { id: OWNER, is_bot: false }, chat: m.chat, caption: 'see', document: { file_id: 'F9', file_name: 'r.txt', file_size: 10 } };
  const { got } = await x.hear(OWNER, 'and this?', { reply_to_message: old });
  const { quoted } = got[0] ?? await x.until(() => { const r = replies(x.root).at(-1); return r.text === 'and this?' ? r : null; });
  assert.deepEqual([quoted.verified, quoted.text, quoted.from], [false, 'see', first.from]);
  assert.equal(fs.readFileSync(path.join(x.root.received, ...quoted.attachments[0].file.split('/')), 'utf8'), 'old report');
});

test('mentions a participant by id', async () => {
  const x = await build();
  await x.connect();
  x.request('look, @ana', { to: 'team' });
  await x.run();
  const { params } = x.tg.sent.at(-1);
  const e = params.entities.find((y) => y.type === 'text_mention');
  assert.equal(e.user.id, ANA);
  assert.equal(params.text.slice(e.offset, e.offset + e.length), '@ana');
});

test('files go both ways', async () => {
  const x = await build();
  await x.connect();
  const p = requestFile(x.root, 'report.txt', 'the content', { created: x.clock, text: 'see' });
  await x.run();
  assert.equal(x.receipt(p).state, 'sent');
  const sent = x.tg.sent.at(-1);
  assert.equal(sent.method, 'sendDocument');
  assert.equal(sent.file.content, 'the content');
  assert.ok(sent.params.caption.includes('see'));
  const long = requestFile(x.root, 'report.txt', 'the content', { created: x.clock, text: 'a'.repeat(1100) });
  await x.run();
  assert.deepEqual([x.receipt(long).state, x.receipt(long).reason], ['refused', 'caption_too_long']);

  x.tg.files.set('doc1', 'hello file');
  await x.hear(OWNER, null, { caption: 'read this', document: { file_id: 'doc1', file_name: 'a.txt', file_size: 10 } });
  await x.s.delivering;
  const got = await x.until(() => replies(x.root).find((r) => r.attachments?.length));
  assert.equal(got.text, 'read this');
  const kept = got.attachments[0].path ?? got.attachments[0].file;
  assert.ok(kept, JSON.stringify(got.attachments));
  assert.equal(fs.readFileSync(path.isAbsolute(kept) ? kept : path.join(x.dir, 'received', kept), 'utf8'), 'hello file');
  const { got: [big] } = await x.hear(OWNER, null, { document: { file_id: 'doc2', file_name: 'b.zip', file_size: 21 * 1024 * 1024 } });
  assert.match(big.attachments[0].error, /20 MB/);
});

test('429 pauses the account for as long as the server asked, without failing the message', async () => {
  const x = await build();
  await x.connect();
  x.tg.failures.push({ method: 'sendMessage', status: 429, description: 'Too Many Requests', parameters: { retry_after: 90 } });
  const p = x.request('hi');
  await x.run();
  assert.deepEqual([x.receipt(p).state, x.receipt(p).reason], ['queued', 'rate_limited']);
  await x.run(1, 30_000);
  assert.equal(x.receipt(p).state, 'queued');
  assert.equal(x.tg.sent.length, 1);
  await x.run(2, 60_000);
  assert.equal(x.receipt(p).state, 'sent');
});

test('the token never leaves the file', async () => {
  const x = await build();
  await x.connect();
  x.tg.failures.push({ method: 'sendMessage', status: 400, description: `bad ${TOKEN}` });
  x.request('one');
  await x.run();
  const port = x.tg.server.address().port;
  x.tg.close();
  await x.until(() => x.engine.state.status !== 'connected');
  x.request('two');
  await x.run(2);
  const secret = TOKEN.split(':')[1];
  for (const text of [...x.logs, ...x.said, ...x.notices]) assert.ok(!text.includes(secret));
  for (const f of fs.readdirSync(x.dir, { recursive: true })) {
    const full = path.join(x.dir, f);
    if (fs.statSync(full).isFile() && full !== x.c.bot) assert.ok(!fs.readFileSync(full, 'utf8').includes(secret), f);
  }
  await assert.rejects(x.engine.api.call('getMe'), (e) => !JSON.stringify([e.message, e.stack, e.cause, { ...e }]).includes(secret));
  assert.ok(port);
  assert.ok(findSecret(`https://api.telegram.org/bot${TOKEN}/getMe`));
  assert.ok(findSecret(TOKEN));
});

test('a refused token stops asking, and a new one in the file is picked up', async () => {
  const x = await build();
  x.tg.token = 'other';
  await x.run();
  await x.until(() => x.engine.state.reason === 'token_refused');
  x.tg.token = TOKEN;
  fs.utimesSync(x.c.bot, new Date(), new Date(Date.now() + 5000));
  await x.run(2);
  await x.until(() => x.engine.state.status === 'connected');
});

test('the owner is linked by a one-time code, in private, once', async () => {
  const x = await build({ owner: null });
  await x.connect();
  const p = x.request('early');
  await x.run();
  assert.notEqual(x.receipt(p)?.state, 'sent');
  const code = 'abcdefgh2345';
  const link = (more = {}) => writeJson(x.c.link, { kind: 'owner', code, until: x.clock + 600_000, ...more });
  link({ until: x.clock - 1 });
  await x.hear(STRANGER, `/start ${code}`);
  assert.equal(readJson(x.c.linked, null), null);
  link();
  await x.hear(STRANGER, '/start wrongcode234');
  assert.equal(readJson(x.c.linked, null), null);
  await x.hear(STRANGER, `/start ${code}`, { forward_origin: { type: 'user' } });
  assert.equal(readJson(x.c.linked, null), null);
  const { got } = await x.hear(OWNER, `/start ${code}`);
  assert.equal(got.length, 0);
  assert.equal(readJson(x.c.linked).refused, null);
  assert.ok(!fs.existsSync(x.c.link));
  assert.equal(readJson(x.root.contacts).accounts.telegram.owner_id, OWNER);
  await x.hear(STRANGER, `/start ${code}`);
  assert.equal(readJson(x.root.contacts).accounts.telegram.owner_id, OWNER);
  await x.run(2);
  assert.equal(x.receipt(p).state, 'sent');
  assert.equal((await x.hear(OWNER, 'hello')).got[0].authority, 'owner');
});

test('a group is linked only by the owner, and a person by their own message', async () => {
  const x = await build();
  await x.connect();
  const other = -1000000009;
  const link = (more) => writeJson(x.c.link, { code: 'abcdefgh2345', until: x.clock + 600_000, ...more });
  link({ kind: 'group', alias: 'ops', project: 'shop' });
  await x.hear(STRANGER, '/start@courier_test_bot abcdefgh2345', { chat: other });
  assert.equal(readJson(x.c.linked).refused, 'not_owner');
  link({ kind: 'group', alias: 'ops', project: 'shop' });
  await x.hear(OWNER, '/start@courier_test_bot abcdefgh2345', { chat: other, title: 'Operations' });
  assert.equal(readJson(x.c.linked).refused, null);
  const ops = readList(x.root.contacts, 'telegram').conversations.find((y) => y.alias === 'ops');
  assert.deepEqual([ops.id, ops.type], [String(other), 'group']);
  link({ kind: 'person', alias: 'bia', project: 'shop', permission: 'read' });
  await x.hear(STRANGER, '/start abcdefgh2345');
  assert.equal(readJson(x.c.linked).refused, null);
  assert.equal((await x.hear(STRANGER, 'hi')).got[0].authority, 'read');
  // The group became a supergroup: the id changes, the alias stays.
  x.tg.push({ message: { message_id: 1, date: 1, chat: { id: other, type: 'group' }, migrate_to_chat_id: -1000000010 } });
  await x.until(() => readList(x.root.contacts, 'telegram').conversations.find((y) => y.alias === 'ops').id === '-1000000010');
});

test('doctor detects privacy mode and who the bot cannot reach', async () => {
  const x = await build();
  await x.connect();
  x.tg.chats.add(GROUP).add(OWNER);
  const ask = async () => { fs.mkdirSync(x.c.commands, { recursive: true }); fs.writeFileSync(path.join(x.c.commands, 'doctor'), ''); await x.run(2, 1000); return readJson(x.c.diagnosis); };
  let d = await ask();
  assert.equal(d.target, 'ok');
  assert.equal(d.conversations.find((y) => y.alias === 'team').partial, true);
  x.tg.members.set(`${GROUP}/${BOT.id}`, 'administrator');
  d = await ask();
  assert.equal(d.conversations.find((y) => y.alias === 'team').partial, undefined);
  x.tg.chats.delete(OWNER);
  d = await ask();
  assert.equal(d.target, 'bot_not_started');
});

test('translation: service notices, edits and mentions of the bot', () => {
  const base = { message_id: 1, date: 10, chat: { id: 1 }, from: { id: 1 } };
  assert.equal(translate({ ...base, new_chat_members: [] }, BOT), null);
  const m = translate({ ...base, text: '😀 @Courier_Test_Bot go', entities: [{ type: 'mention', offset: 3, length: 17 }] }, BOT);
  assert.equal(m.mentionsMe, true);
  assert.equal(m.text, `😀 @${BOT.id} go`);
  assert.equal(translate({ ...base, text: '@courier_test_bot_2', entities: [{ type: 'mention', offset: 0, length: 19 }] }, BOT).mentionsMe, false);
  const e = translate({ ...base, text: 'new', edit_date: 20, edited: true }, BOT);
  assert.deepEqual([e.type, e.target], ['edit', 'p:1']);
});

const BUTTONS = [{ label: 'Go ahead', reply: 'yes' }, { label: 'Stop', reply: 'no' }];
/** A notice with buttons that went out, and what a press on them needs. */
const withButtons = async (x, more = {}) => {
  const p = x.request('Publish now? yes or no', { buttons: BUTTONS, ...more });
  await x.run(2);
  const messageId = Number(x.receipt(p).messageId.split(':').at(-1));
  return { p, message: { message_id: messageId, text: x.tg.sent.at(-1).params.text } };
};
/** Someone presses; returns what reached the agents. */
const press = async (x, ...how) => {
  const before = replies(x.root).length;
  const query = x.tg.press(...how);
  await x.until(() => !x.tg.updates.length);
  await x.run(3, 1000);
  return { query, got: replies(x.root).slice(before) };
};
const callsTo = (x, method) => x.tg.calls.filter((c) => c.method === method).map((c) => c.params);

test('buttons: the keyboard goes with the message, and the rows follow the length of the labels', async () => {
  const x = await build();
  await x.connect();
  await withButtons(x);
  assert.deepEqual(x.tg.sent.at(-1).params.reply_markup, { inline_keyboard: [[{ text: 'Go ahead', callback_data: 'yes' }, { text: 'Stop', callback_data: 'no' }]] });
  x.request('without');
  await x.run();
  assert.equal(x.tg.sent.at(-1).params.reply_markup, undefined);
  const rows = (...labels) => keyboardOf(labels.map((label) => ({ label, reply: 'x' }))).inline_keyboard.map((r) => r.length);
  assert.deepEqual([rows('a', 'b', 'c', 'd', 'e'), rows('a', 'b', 'c', 'd'), rows('eleven char', 'b', 'c'), rows('nineteen characters', 'b')], [[3, 2], [2, 2], [2, 1], [1, 1]]);
});

test('buttons: the owner presses, and it arrives as if typed, once; then the buttons leave', async () => {
  const x = await build();
  await x.connect();
  const { p, message } = await withButtons(x);
  x.request('another question', { type: 'question', agent: 'Codex' });
  await x.run(2);
  const { query, got } = await press(x, OWNER, 'yes', message);
  assert.equal(got.length, 1);
  assert.deepEqual([got[0].text, got[0].authority, got[0].from, got[0].inReplyTo, got[0].to], ['yes', 'owner', 'owner', p.id, { agent: 'Claude Code', project: 'demo' }]);
  // The server does not say when the press was, and the date of the message is another thing.
  assert.deepEqual([got[0].written, got[0].forwarded, got[0].edited], [undefined, undefined, undefined]);
  await x.until(() => callsTo(x, 'editMessageReplyMarkup').length);
  assert.deepEqual(callsTo(x, 'answerCallbackQuery'), [{ callback_query_id: query.id }]);
  assert.deepEqual(callsTo(x, 'editMessageReplyMarkup'), [{ chat_id: OWNER, message_id: message.message_id, reply_markup: { inline_keyboard: [] } }]);
  // The same one again, as after a restart before the server knew it was kept.
  x.tg.push({ callback_query: query });
  await x.until(() => !x.tg.updates.length);
  await x.run(3, 1000);
  assert.equal(replies(x.root).filter((r) => r.text === 'yes').length, 1);
  // Another press is another message.
  assert.equal((await press(x, OWNER, 'no', message)).got.length, 1);
});

test('buttons: answering a press quotes the message with the buttons, and the marks go on it and give up', async () => {
  const x = await build();
  await x.connect();
  const { message } = await withButtons(x);
  const { got: [heard] } = await press(x, OWNER, 'yes', message);
  await x.until(() => callsTo(x, 'setMessageReaction').some((c) => c.message_id === message.message_id));
  const p = x.request('publishing', { replyTo: heard.id, account: 'telegram' });
  await x.run();
  assert.deepEqual([x.tg.sent.at(-1).params.reply_parameters.message_id, x.receipt(p).quoted], [message.message_id, true]);
  const mark = path.join(x.c.reactions, `${heard.id}.json`);
  x.tg.failures.push(...Array.from({ length: 9 }, () => ({ method: 'setMessageReaction', status: 400, description: 'Bad Request: message can not be reacted to' })));
  writeJson(mark, { state: 'done', created: x.clock });
  for (let i = 0; i < 12; i++) { await x.run(1, 150_000); await x.s.reacting; }
  assert.ok(!fs.existsSync(mark));
  assert.equal(x.tg.failures.length, 4, 'five attempts, no more');
});

test('buttons: a press gets only what a typed message would: participant, unknown person, stranger, another chat', async () => {
  const x = await build({ contacts: { accounts: { telegram: { type: 'telegram', owner_id: OWNER } }, conversations: { team: { account: 'telegram', type: 'group', id: String(GROUP), project: 'shop',
    participants: [{ alias: 'owner', user_id: OWNER, role: 'owner' }, { alias: 'ana', user_id: ANA, permission: 'execute' }] } } } });
  await x.connect();
  const { p, message } = await withButtons(x, { to: 'team' });
  const at = { chat: GROUP };
  const unknown = await press(x, STRANGER, 'yes', message, at);
  assert.deepEqual([unknown.got[0].authority, unknown.got[0].from, unknown.got[0].inReplyTo], [null, 'unknown', null]);
  const ana = await press(x, ANA, 'yes', message, at);
  assert.deepEqual([ana.got[0].authority, ana.got[0].from, ana.got[0].conversation, ana.got[0].inReplyTo], ['execute', 'ana', 'team', p.id]);
  const bot = await press(x, ANA, 'yes', message, { ...at, user: { is_bot: true } });
  assert.equal(bot.got[0]?.authority ?? null, null);
  assert.equal(callsTo(x, 'editMessageReplyMarkup').length, 0, 'only the owner ends the choice');
  const owner = await press(x, OWNER, 'yes', message, at);
  assert.deepEqual([owner.got[0].authority, owner.got[0].conversation], ['owner', 'team']);
  await x.until(() => callsTo(x, 'editMessageReplyMarkup').length === 1);
  // A stranger in private, in a group nobody registered, and in the private chat of the owner, which the server would never say.
  assert.equal((await press(x, STRANGER, 'yes', message)).got.length, 0);
  assert.equal((await press(x, OWNER, 'yes', message, { chat: -1000000077 })).got.length, 0);
  assert.equal((await press(x, STRANGER, 'yes', message, { chat: OWNER })).got.length, 0);
  assert.equal(callsTo(x, 'answerCallbackQuery').length, 7, 'no button is left spinning');
});

test('buttons: a message the bot can no longer open is known by its number, and what is malformed is dropped without holding the rest', async () => {
  const x = await build();
  await x.connect();
  const { p, message } = await withButtons(x);
  const old = { message_id: message.message_id, date: 0, from: undefined, text: undefined };
  assert.equal((await press(x, OWNER, 'yes', old)).got[0].inReplyTo, p.id);
  const before = replies(x.root).length;
  for (const bad of [{}, { id: '1' }, { id: '1', from: { id: OWNER }, data: 'yes' }, { id: '1', from: { id: OWNER }, data: 'yes', message: { message_id: 1 } }, { id: '1', from: { id: OWNER }, message: { message_id: 1, chat: { id: OWNER } } }, null]) x.tg.push({ callback_query: bad });
  x.tg.press(OWNER, 'yes', null, { inline_message_id: 'abc' });
  x.tg.press(OWNER, 'yes', { from: { id: 1000000008, is_bot: true } });
  x.tg.press(OWNER, 'yes', { message_id: 'x' });
  x.tg.press(OWNER, 'y'.repeat(65));
  x.tg.press(OWNER, 7);
  x.tg.press(OWNER, ' ');
  const { got } = await x.hear(OWNER, 'still here');
  assert.deepEqual([got.length, got[0].text, replies(x.root).length], [1, 'still here', before + 1]);
});

test('buttons: a press never links anyone, and the server that refuses the end of it stops nothing', async () => {
  const x = await build();
  await x.connect();
  const { message } = await withButtons(x);
  writeJson(x.c.link, { kind: 'person', alias: 'bia', project: 'shop', permission: 'read', code: 'abcdefgh2345', until: x.clock + 600_000 });
  assert.equal((await press(x, STRANGER, 'abcdefgh2345', message)).got.length, 0);
  assert.equal(readJson(x.c.linked, null), null);
  for (const method of ['answerCallbackQuery', 'editMessageReplyMarkup']) x.tg.failures.push({ method, status: 400, description: `query is too old ${TOKEN}` });
  assert.equal((await press(x, OWNER, 'yes', message)).got[0].authority, 'owner');
  await x.until(() => x.logs.some((l) => l.startsWith('buttons_not_removed')) && x.logs.some((l) => l.startsWith('press_not_answered')));
  for (const l of x.logs) assert.ok(!/too old|A{35}/.test(l), l);
});

test('buttons: what the queue brings is checked again', async () => {
  const x = await build();
  await x.connect();
  const one = (label, reply) => [{ label, reply }];
  const state = async (buttons, more) => { const p = x.request(`text ${Math.random()}`, { buttons, ...more }); await x.run(); return [x.receipt(p).state, x.receipt(p).reason]; };
  for (const bad of ['x', {}, [null], [{}], one('', 'x'), one('a', ' '), one('a'.repeat(41), 'x'), one('a', 'é'.repeat(33)), one('a\nb', 'x'), one('a', 1), one('a', '\ud800'), Array(9).fill(BUTTONS[0])]) {
    assert.deepEqual(await state(bad), ['refused', 'invalid_buttons'], JSON.stringify(bad));
  }
  assert.deepEqual(await state(BUTTONS, { type: 'question' }), ['refused', 'invalid_buttons']);
  assert.match((await state(one('a', `password: ${'abacate'}`)))[1], /^secret/);
  assert.match((await state(one(`password: ${'abacate'}`, 'a')))[1], /^secret/);
  assert.equal(x.tg.sent.length, 0);
  assert.deepEqual(await state(one('😀'.repeat(40), 'é'.repeat(32))), ['sent', null]);
});

test('setup: the token is checked, kept private and never shown', async () => {
  const dir = newDir();
  const c = paths(dir);
  const own = accountPaths(c, DEFAULT_ACCOUNT);
  const tg = await new FakeTelegram().listen();
  const said = [];
  const say = (t) => said.push(t);
  try {
    assert.equal(stepCheck({ dir, say }), 1);
    assert.equal(await stepToken({ dir, input: 'nonsense', base: tg.base, say }), 2);
    tg.webhook = 'https://example.com';
    assert.equal(await stepToken({ dir, input: TOKEN, base: tg.base, say }), 2);
    tg.webhook = '';
    assert.ok(!fs.existsSync(own.bot));
    assert.equal(await stepToken({ dir, input: `${TOKEN}\n`, base: tg.base, say }), 0);
    assert.deepEqual(readJson(own.bot), { token: TOKEN, username: BOT.username });
    if (process.platform !== 'win32') assert.equal(fs.statSync(own.bot).mode & 0o777, 0o600);
    assert.equal(readJson(c.contacts).accounts.telegram.type, 'telegram');
    assert.equal(await stepToken({ dir, account: 'second', input: TOKEN, base: tg.base, say }), 2);
    assert.equal(await stepLink({ dir, kind: 'group', asked: { alias: 'team', project: 'x' }, say }), 2);
    assert.ok(!said.join('\n').includes(TOKEN.split(':')[1]));
    // The conversation asks for the token without showing it, then gives the owner's link.
    const linked = [];
    const answers = { change: 'y', default: 'n' };
    const code = await talk({
      dir, base: tg.base, say, askSecret: async () => TOKEN, ask: async (t) => (/Change it/.test(t) ? answers.change : 'n'),
      actions: { link: async ({ kind }) => { linked.push(kind); return 0; }, wait: async () => { saveAccount(c.contacts, 'telegram', { owner_id: OWNER }); return 0; }, test: () => 0 },
    });
    assert.equal(code, 0);
    assert.deepEqual(linked, ['owner']);
    assert.ok(!said.join('\n').includes(TOKEN.split(':')[1]));
  } finally { tg.close(); deleteDir(dir); }
});
