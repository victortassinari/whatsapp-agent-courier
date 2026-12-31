/** More than one account in the same process. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DEFAULT_OWNER, numberDigest, readAccounts, readList, saveAccount, saveConversation } from '../src/contacts.mjs';
import { addMembers, createGroup, doctor, groups, stop, use } from '../src/courier.mjs';
import { accountPaths, paths, readJson, writeJson } from '../src/files.mjs';
import { Hub } from '../src/hub.mjs';
import { ROOT } from '../src/python.mjs';
import { stepConnect, stepNumbers, stepWait } from '../src/setup.mjs';
import * as telegram from '../src/telegramsetup.mjs';
import { BOT, FakeTelegram, TOKEN } from './fake-telegram.mjs';
import { FakeWhatsapp } from './fake-whatsapp.mjs';
import { ACCOUNT, OWNER, deleteDir, newDir, receipt, replies, request, writeContacts, writePairing } from './helpers.mjs';

const TG_OWNER = 1000000002;
const wait = async (see, what) => { for (let i = 0; i < 400; i++) { const r = see(); if (r) return r; await new Promise((n) => { setTimeout(n, 25); }); } throw new Error(`it did not happen: ${what}`); };

async function build(contacts, before = () => {}, options = {}) {
  const dir = newDir();
  const c = paths(dir);
  const x = { dir, c, zap: new FakeWhatsapp(), tg: await new FakeTelegram().listen(), said: [] };
  writeContacts(c, contacts);
  writeJson(c.config, { language: 'en', quietHours: null });
  writePairing(c);
  const t = accountPaths(c, 'telegram');
  writeJson(t.bot, { token: TOKEN, username: BOT.username });
  writeJson(t.pairing, { salt: 's', target: numberDigest('s', String(TG_OWNER)), created: 1 });
  before(x);
  x.hub = new Hub({ c, log() {}, notify: async () => true, say: (s) => x.said.push(s), package: x.zap.package, telegram: { base: x.tg.base, pollSeconds: 2, retry: 20 }, step: 50, pair: true, ...options, onCode: () => setTimeout(() => x.zap.pair(), 20) });
  x.done = x.hub.run();
  x.state = () => readJson(c.state, {});
  x.account = (alias) => x.state().accounts?.find((a) => a.alias === alias);
  x.on = (alias) => wait(() => x.account(alias)?.connection.status === 'connected' && x.account(alias)?.paired, `${alias} connected`);
  x.sent = (p) => wait(() => receipt(c, p)?.state === 'sent' && receipt(c, p), 'sent');
  x.end = async () => { x.hub.stop(); const code = await x.done; x.tg.close(); deleteDir(dir); return code; };
  return x;
}
const BOTH = { accounts: { telegram: { type: 'telegram', owner_id: TG_OWNER } } };

test('one of each: every message leaves by its own account', async () => {
  const x = await build(BOTH);
  try {
    await x.on('whatsapp');
    await x.on('telegram');
    // The pause between two messages is real time here: forgetting the last one skips it.
    const restNow = () => ['whatsapp', 'telegram'].forEach((a) => fs.rmSync(accountPaths(x.c, a).counter, { force: true }));
    const byDefault = request(x.c, 'to the default');
    const byTelegram = request(x.c, 'to the bot', { to: 'telegram' });
    const r1 = await x.sent(byDefault);
    const r2 = await x.sent(byTelegram);
    assert.equal(r1.account, undefined);
    assert.equal(r2.account, 'telegram');
    assert.equal(x.zap.sent.filter((m) => m.text.includes('to the default')).length, 1);
    assert.equal(x.zap.sent.filter((m) => m.text.includes('to the bot')).length, 0);
    assert.equal(x.tg.sent.length, 1);

    x.tg.receive(TG_OWNER, 'from telegram');
    const heard = await wait(() => replies(x.c).find((r) => r.text === 'from telegram'), 'heard');
    assert.deepEqual([heard.account, heard.network, heard.conversation, heard.authority], ['telegram', 'telegram', 'telegram', 'owner']);
    x.zap.receive(OWNER, 'from whatsapp');
    const other = await wait(() => replies(x.c).find((r) => r.text === 'from whatsapp'), 'heard');
    assert.deepEqual([other.account, other.network, other.conversation], [undefined, undefined, DEFAULT_OWNER]);

    // The default changes without restarting, and an answer still leaves by the account the message came from.
    use({ dir: x.dir, account: 'telegram', say() {} });
    await wait(() => x.account('telegram').primary, 'new default');
    restNow();
    const next = await x.sent(request(x.c, 'now by the bot'));
    assert.equal(next.account, 'telegram');
    const answer = await x.sent(request(x.c, 'answering', { replyTo: other.id, account: 'whatsapp' }));
    assert.equal(answer.account, undefined);
    assert.ok(x.zap.sent.some((m) => m.text.includes('answering')));

    const lost = request(x.c, 'nobody', { to: 'nobody' });
    await wait(() => receipt(x.c, lost)?.reason === 'unknown_recipient', 'refused once');
  } finally { assert.equal(await x.end(), 0); }
});

test('what waited in the queue while the courier was off leaves by its account, and the first one to start does not refuse it', async () => {
  let waiting;
  const x = await build(BOTH, (y) => { waiting = request(y.c, 'answer from before', { account: 'telegram' }); });
  try {
    assert.equal((await x.sent(waiting)).account, 'telegram');
    assert.equal(x.zap.sent.filter((m) => m.text.includes('answer from before')).length, 0);
  } finally { await x.end(); }
});

test('an account that fails does not stop the other, and one added while running starts', async () => {
  const x = await build({});
  try {
    await x.on('whatsapp');
    assert.equal(x.state().accounts.length, 1);
    x.tg.token = 'other';
    saveAccount(x.c.contacts, 'telegram', { type: 'telegram', owner_id: TG_OWNER });
    await wait(() => x.account('telegram')?.connection.reason === 'token_refused', 'refused');
    await x.sent(request(x.c, 'still here'));
    const file = readJson(x.c.contacts);
    delete file.accounts;
    writeJson(x.c.contacts, file);
    await wait(() => !x.account('telegram'), 'removed');
    assert.equal(x.account('whatsapp').connection.status, 'connected');
  } finally { await x.end(); }
});

test('contacts.json: accounts, names and old files', () => {
  const dir = newDir();
  const c = paths(dir);
  try {
    writeContacts(c);
    assert.deepEqual(readAccounts(c.contacts).accounts, [{ alias: 'whatsapp', network: 'whatsapp', primary: true }]);
    const input = JSON.stringify({ send_from: '+5511944444444' });
    assert.equal(stepNumbers({ dir, account: 'work', input: JSON.stringify({ send_from: '+5511922222222' }), say() {} }) === 0
      || stepNumbers({ dir, account: 'work', input, confirm: true, say() {} }) === 0, true);
    const work = readList(c.contacts, 'work');
    assert.equal(work.reason, undefined);
    assert.deepEqual(work.account.names, ['work']);
    assert.equal(work.contacts.notifyTo, OWNER);
    assert.equal(readList(c.contacts).contacts.sendFrom, ACCOUNT);
    assert.throws(() => accountPaths(c, '../x'));
    assert.equal(fs.existsSync(path.join(dir, 'accounts')), false);
  } finally { deleteDir(dir); }
});

test('step by step, with the real commands: only Telegram, and then a WhatsApp besides it', async () => {
  const dir = newDir();
  const c = paths(dir);
  const tg = await new FakeTelegram().listen();
  const said = [];
  const say = (t) => said.push(t);
  process.env.COURIER_ENTRY = fileURLToPath(new URL('./fake-courier.mjs', import.meta.url));
  process.env.FAKE_TELEGRAM = tg.base;
  try {
    writeJson(c.config, { quietHours: null });
    assert.equal(await telegram.stepToken({ dir, input: TOKEN, base: tg.base, say }), 0);
    assert.equal(await telegram.stepLink({ dir, say }), 0);
    const code = /start=([a-z0-9]{12})/.exec(said.join('\n'))[1];
    tg.receive(TG_OWNER, `/start ${code}`);
    assert.equal(await telegram.stepWait({ dir, seconds: 20, say }), 0);
    assert.equal(telegram.stepCheck({ dir, say }), 0, said.at(-1));
    // In another process, without holding this one, where the fake server is.
    const { stdout } = await promisify(execFile)(process.execPath, ['src/python.mjs', 'client/courier.py', 'notify', 'hello', '--to', 'telegram'], { cwd: ROOT, env: { ...process.env, COURIER_DIR: dir } });
    assert.match(stdout, /accepted by Telegram/);
    assert.equal(tg.sent.at(-1).params.chat_id, TG_OWNER);
    tg.chats.add(TG_OWNER);
    said.length = 0;
    assert.equal(await doctor({ dir, say }), 0, said.join('\n'));
    assert.match(said.join('\n'), /bot token/);
    saveConversation(c.contacts, 'team', { account: 'telegram', type: 'group', id: '-1000000005', project: 'demo', participants: [] });
    said.length = 0;
    for (const f of [groups, (o) => createGroup({ ...o, alias: 'x', project: 'demo', name: 'X' }), (o) => addMembers({ ...o, alias: 'team' })]) assert.equal(await f({ dir, say }), 1);
    for (const text of said) assert.match(text, /Telegram does not let a bot/);

    const input = JSON.stringify({ send_from: '+5511922222222', notify_to: `+${OWNER}` });
    assert.equal(stepNumbers({ dir, account: 'work', input, confirm: true, say }), 0, said.at(-1));
    assert.equal(await stepConnect({ dir, account: 'work', say }), 0, said.at(-1));
    assert.match(said.join('\n'), /ABCD-1234/);
    // The fake phone belongs to another number: the courier refuses to use it, and only on that account.
    assert.equal(await stepWait({ dir, account: 'work', seconds: 20, say }), 1);
    said.length = 0;
    assert.equal(await doctor({ dir, say }), 1);
    assert.match(said.join('\n'), /telegram \(Telegram\), where the notices go[\s\S]*work \(WhatsApp\)/);
    const state = readJson(c.state);
    assert.equal(state.accounts.find((a) => a.alias === 'work').problem, 'wrong_account');
    assert.equal(state.accounts.find((a) => a.alias === 'telegram').connection.status, 'connected');
    assert.doesNotMatch(fs.readFileSync(c.log, 'utf8'), /ABCD|55119|1000000002/);
    assert.ok(!fs.readFileSync(c.log, 'utf8').includes(TOKEN.split(':')[1]));
  } finally {
    await stop({ dir, final: false, say });
    delete process.env.COURIER_ENTRY;
    delete process.env.FAKE_TELEGRAM;
    tg.close();
    deleteDir(dir);
  }
});

test('an account that lost its login is told through the other one, and says by itself when it is back', async () => {
  const x = await build(BOTH, () => {}, { backup: { down: 400, up: 100 } });
  const file = accountPaths(x.c, 'telegram').bot;
  const later = (n) => fs.utimesSync(file, new Date(), new Date(Date.now() + n * 1000));
  try {
    await x.on('whatsapp');
    await x.on('telegram');
    writeJson(x.c.config, { language: 'pt-BR', quietHours: null });
    x.tg.token = 'other';
    later(5);
    await wait(() => x.account('telegram').connection.reason === 'token_refused', 'refused');
    const held = request(x.c, 'for the bot', { to: 'telegram' });
    const told = await wait(() => x.zap.sent.find((m) => m.text.includes('sem conexão')), 'told');
    assert.equal(told.jid, `${OWNER}@s.whatsapp.net`);
    assert.match(told.text, /Courier · connection[\s\S]*A conta "telegram" \(Telegram\) está sem conexão desde \d\d:\d\d\.\nO Telegram recusou o token/);
    assert.ok(!told.text.includes(TOKEN.split(':')[1]));
    x.tg.token = TOKEN;
    later(10);
    await x.sent(held);
    fs.rmSync(accountPaths(x.c, 'telegram').counter, { force: true }); // the pause between two messages is real time here
    const back = await wait(() => x.tg.sent.find((m) => m.params.text.includes('Fiquei fora do ar')), 'back');
    assert.equal(back.params.chat_id, TG_OWNER);
    assert.match(back.params.text, /1 mensagem esperou aqui/);
    await wait(() => !readJson(x.c.backupNotice).telegram.from, 'closed');
    assert.equal([...x.zap.sent, ...x.tg.sent].filter((m) => /Courier · connection/.test(m.text ?? m.params?.text)).length, 2);
  } finally { await x.end(); }
});

/** Both accounts with a send that only ends when `release` is called. */
async function bothSending() {
  const x = await build(BOTH);
  await x.on('whatsapp');
  await x.on('telegram');
  const opened = new Promise((r) => { x.release = r; });
  const engineOf = (alias) => x.hub.running.get(alias).service.engine;
  const { socket } = engineOf('whatsapp');
  const { sendMessage } = socket;
  socket.sendMessage = async (...a) => { await opened; return sendMessage(...a); };
  x.tg.before = (method) => (method === 'sendMessage' ? opened : null);
  engineOf('telegram').lastSendWait = 20;
  x.sending = [request(x.c, 'by whatsapp'), request(x.c, 'by telegram', { to: 'telegram' })];
  x.states = () => x.sending.map((p) => receipt(x.c, p)?.state);
  await wait(() => x.states().every((s) => s === 'sending') && x.tg.sent.length, 'both sending');
  return x;
}

test('asked to stop, every account ends its send first; an account taken out of the file, too', async () => {
  const x = await bothSending();
  try {
    writeContacts(x.c, {});
    await wait(() => x.hub.running.get('telegram')?.service.stopping, 'telegram leaving');
    fs.writeFileSync(path.join(x.c.commands, 'stop'), '');
    await wait(() => x.hub.stopping, 'stopping');
    await new Promise((r) => { setTimeout(r, 200); });
    assert.deepEqual(x.states(), ['sending', 'sending']);
    x.release();
    assert.equal(await x.done, 0);
    assert.deepEqual(x.states(), ['sent', 'sent']);
  } finally { x.release(); await x.end(); }
});

test('both accounts wait for the stop the owner asked for, and a signal from the system in the middle closes them at once', async () => {
  const x = await bothSending();
  try {
    fs.writeFileSync(path.join(x.c.commands, 'stop'), '');
    await wait(() => x.hub.stopping, 'stopping');
    await new Promise((r) => { setTimeout(r, 200); });
    assert.deepEqual(x.states(), ['sending', 'sending'], 'neither was cut');
    const before = Date.now();
    x.hub.stop();
    await x.done;
    assert.ok(Date.now() - before < 15_000);
    // On WhatsApp it had not been built: it goes out next time. On Telegram there is no telling.
    assert.deepEqual(x.states(), ['queued', 'sending']);
  } finally { x.release(); await x.end(); }
});
