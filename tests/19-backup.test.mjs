/** The notice that one account is out, through another one: when it is sent, when it is not, and what a restart does to it. The accounts are fake. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { BackupNotice } from '../src/backup.mjs';
import { listJson, paths, readJson, writeJson } from '../src/files.mjs';
import { readConfig } from '../src/rules.mjs';
import { deleteDir, newDir } from './helpers.mjs';

const MINUTE = 60_000;
let dir;
afterEach(() => { if (dir) deleteDir(dir); dir = null; });

/** Two accounts (or more), all connected. `sending`: what goes to the queue leaves at once. */
function build({ aliases = ['whatsapp', 'telegram'], config = {} } = {}) {
  dir = newDir();
  const c = paths(dir);
  const x = { c, clock: new Date(2026, 5, 10, 14).getTime(), sending: true, sent: [], receipts: [], config: { quietHours: null, ...config }, listed: [...aliases], logs: [], health: {} };
  const file = (id) => path.join(c.outbox, `${id}.json`);
  const accounts = aliases.map((alias, i) => {
    x.health[alias] = { network: alias === 'telegram' ? 'Telegram' : 'WhatsApp', connected: true, ignored: false, starting: false, reason: null, reachesOwner: true, waiting: 0 };
    return { alias, primary: i === 0, service: {
      get health() { const h = x.health[alias]; return { ...h, reachesOwner: h.connected && h.reachesOwner }; },
      tellOwner(text, extra, id) { writeJson(file(id), { id, text, ...extra }); },
      withdraw(id) { fs.rmSync(file(id), { force: true }); x.receipts = x.receipts.filter((r) => r.id !== id); return true; },
    } };
  });
  x.queue = () => listJson(c.outbox).map((n) => readJson(path.join(c.outbox, n)));
  /** What the courier does with the queue. */
  x.deliver = () => {
    for (const p of x.queue()) {
      if (!x.sending || !x.health[p.account].connected) continue;
      x.sent.push([p.account, p.text]);
      x.receipts.push({ id: p.id, state: 'sent' });
      fs.rmSync(file(p.id));
    }
  };
  x.start = () => { x.b = new BackupNotice({ c, log: (e, f) => x.logs.push([e, f]), config: () => readConfig(x.config), listed: () => x.listed, accounts: () => accounts, receipts: () => x.receipts, now: () => x.clock }); };
  x.pass = (minutes) => { for (let i = 0; i < minutes * 6; i++) { x.clock += 10_000; x.b.look(); x.deliver(); } };
  x.down = (alias, more = {}) => Object.assign(x.health[alias], { connected: false, ...more });
  x.up = (alias) => Object.assign(x.health[alias], { connected: true, reason: null });
  x.start();
  x.pass(2);
  return x;
}

test('out for five minutes: told once through the other one; back for one minute: said by the account itself', () => {
  const x = build();
  x.down('telegram', { reason: 'Do this.', waiting: 3 });
  x.pass(4.5);
  assert.deepEqual(x.sent, []);
  x.pass(60);
  assert.deepEqual(x.sent, [['whatsapp', 'The account "telegram" (Telegram) has had no connection since 14:02.\nDo this.\n3 messages are waiting for it.']]);
  x.up('telegram');
  x.pass(0.5);
  assert.equal(x.sent.length, 1);
  x.pass(60);
  assert.deepEqual(x.sent.slice(1), [['telegram', 'I was out from 14:02 to 15:06.\n3 messages waited here and are going out now.']]);
});

test('short outages, the time asleep, starting, and what the person chose do not count', () => {
  const x = build();
  for (let i = 0; i < 5; i++) { x.down('telegram'); x.pass(4); x.up('telegram'); x.pass(2); }
  // Four minutes, a night asleep, and four more.
  x.down('telegram');
  x.pass(4);
  x.clock += 8 * 60 * MINUTE;
  x.pass(4);
  x.up('telegram');
  x.pass(5);
  x.down('telegram', { starting: true });
  x.pass(10);
  x.down('telegram', { starting: false, ignored: true });
  x.pass(60);
  assert.deepEqual(x.sent, []);
});

test('nobody to tell: nothing waits as old news, and the account says it when it is back', () => {
  const x = build();
  x.down('telegram');
  x.down('whatsapp');
  x.pass(20);
  assert.deepEqual(x.queue(), []);
  // Both come back with the internet, one a little before the other: neither is told as being out.
  x.up('whatsapp');
  x.pass(0.5);
  x.up('telegram');
  x.pass(5);
  assert.deepEqual(x.sent.map(([a, t]) => [a, t.split('\n')[0]]), [['whatsapp', 'I was out from 14:02 to 14:22.'], ['telegram', 'I was out from 14:02 to 14:22.']]);
});

test('a notice still in the queue is taken back when it is not true anymore, or its account fell', () => {
  const x = build({ aliases: ['whatsapp', 'telegram', 'work'] });
  x.sending = false;
  x.down('telegram');
  x.pass(6);
  assert.deepEqual(x.queue().map((p) => p.account), ['whatsapp']);
  x.down('whatsapp');
  x.pass(0.5);
  assert.deepEqual(x.queue().map((p) => p.account), ['work']);
  x.up('telegram');
  x.up('whatsapp');
  x.pass(0.5);
  assert.deepEqual(x.queue(), []);
  x.pass(2);
  assert.deepEqual(x.queue().map((p) => [p.account, p.text]), [['telegram', 'I was out from 14:02 to 14:08.']]);
});

test('the account that is back cannot write to the owner: the other one says it', () => {
  const x = build();
  x.down('telegram');
  x.pass(6);
  x.up('telegram');
  x.sending = false;
  x.pass(2);
  const [{ id }] = x.queue();
  x.receipts.push({ id, state: 'queued', reason: 'bot_blocked' });
  x.pass(3);
  assert.deepEqual(x.queue().map((p) => [p.account, p.text]), [['whatsapp', 'The account "telegram" (Telegram) is back. It was out from 14:02 to 14:08.']]);
});

test('coming and going all the time gives one pair every thirty minutes', () => {
  const x = build();
  for (let i = 0; i < 9; i++) { x.down('telegram'); x.pass(6); x.up('telegram'); x.pass(2); }
  const [first, second, ...rest] = x.sent;
  assert.match(first[1], /no connection since 14:02/);
  assert.match(second[1], /out from 14:02/);
  assert.equal(rest.length, 4, 'seventy-two minutes: three pairs');
  assert.deepEqual(rest.map(([a]) => a), ['whatsapp', 'telegram', 'whatsapp', 'telegram']);
});

test('a restart in the middle neither repeats nor loses', () => {
  const x = build();
  x.down('telegram');
  x.pass(6);
  x.start();
  x.pass(20);
  assert.equal(x.sent.length, 1);
  x.start();
  x.up('telegram');
  x.pass(2);
  assert.deepEqual([x.sent.length, x.sent[1][1]], [2, 'I was out from 14:02 to 14:28.']);
  x.start();
  x.pass(10);
  assert.equal(x.sent.length, 2);

  // It ended after writing down the notice and before it reached the queue.
  x.clock += 60 * MINUTE;
  x.pass(2);
  x.sending = false;
  x.down('telegram');
  x.pass(6);
  fs.rmSync(path.join(x.c.outbox, `${x.queue()[0].id}.json`));
  x.sending = true;
  x.start();
  x.pass(2);
  assert.match(x.sent[2][1], /has had no connection/);
  assert.equal(x.sent.length, 3);
});

test('in the quiet hours it waits, and what ended before the morning is told only once', () => {
  const x = build({ config: { quietHours: { start: '14:00', end: '15:00' } } });
  x.down('telegram');
  x.pass(10);
  assert.deepEqual([x.sent, x.queue()], [[], []]);
  x.up('telegram');
  x.pass(40);
  assert.deepEqual([x.sent, x.queue()], [[], []]);
  x.pass(10);
  assert.deepEqual(x.sent, [['telegram', 'I was out from 14:02 to 14:12.']]);
  x.clock += 24 * 60 * MINUTE - 45 * MINUTE;
  x.pass(1);
  x.down('telegram');
  x.pass(60);
  assert.equal(x.sent.length, 2);
  assert.match(x.sent[1][1], /has had no connection/);
});

test('off with one account or by the owner; an account that left is forgotten; the day is said when it is another', () => {
  const x = build({ config: { language: 'pt-BR' } });
  x.config.backupNotice = false;
  x.down('telegram');
  x.pass(20);
  assert.deepEqual(x.sent, []);
  x.config.backupNotice = true;
  x.pass(6);
  assert.equal(x.sent.length, 1);
  for (let i = 0; i < 12; i++) x.pass(120);
  x.up('telegram');
  x.pass(2);
  assert.match(x.sent[1][1], /^Fiquei fora do ar de 10\/06, 14:22 a 14:\d\d\.$/);
  x.listed = ['whatsapp'];
  x.pass(1);
  assert.deepEqual(readJson(x.c.backupNotice), {});
});

test('a disk that refuses does not stop the courier, nor gives a notice it could not write down', () => {
  const x = build();
  fs.mkdirSync(x.c.backupNotice);
  x.start();
  x.down('telegram');
  x.pass(8);
  assert.deepEqual([x.sent, x.queue()], [[], []]);
  assert.ok(x.logs.length > 0 && x.logs.length < 10);
  fs.rmdirSync(x.c.backupNotice);
  x.pass(2);
  assert.equal(x.sent.length, 1);
});
