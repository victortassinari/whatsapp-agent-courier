/** Pure rules, secrets, atomic writing and lock. No network. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { paths, DAMAGED, writeJson, readJson, cleanOld, DATA_FOLDER } from '../src/files.mjs';
import { sendingKind, checkCopy, keepReceived, fileLimits, cleanName } from '../src/attachments.mjs';
import { localDay, requestAnswered, inQuietHours, route, readConfig, buildMessage, waitReason, validateRequest } from '../src/rules.mjs';
import { findSecret } from '../src/secrets.mjs';
import { takeLock } from '../src/lock.mjs';
import { deleteDir, newDir, refuseRealDir } from './helpers.mjs';

const dir = newDir();
const c = paths(dir);
after(() => deleteDir(dir));
const as = (h, m = 0) => new Date(2026, 5, 10, h, m);

test('quiet hours cross midnight', () => {
  const s = { start: '22:00', end: '07:00' };
  assert.deepEqual([21, 22, 3, 6, 7, 12].map((h) => inQuietHours(s, as(h))), [false, true, true, true, false, false]);
  assert.equal(inQuietHours(null, as(3)), false);
  assert.equal(inQuietHours({ start: '12:00', end: '13:00' }, as(12, 30)), true);
});

test('interval, cap, quiet hours and urgent', () => {
  const config = readConfig({ dailyLimit: 2, urgentReserve: 1 });
  const count = (sent, ago = 3600) => ({ day: localDay(as(12)), sent, lastSent: as(12).getTime() - ago * 1000 });
  const check = (urgent, counter, at = as(12)) => waitReason({ urgent }, { config, counter, now: at });
  assert.equal(check(false, count(0)), null);
  assert.equal(check(false, count(0, 5)), 'interval');
  assert.equal(check(true, count(0, 5)), 'interval');
  assert.equal(check(false, count(2)), 'daily_limit');
  assert.equal(check(true, count(2)), null);
  assert.equal(check(true, count(3)), 'daily_limit');
  assert.equal(check(false, count(0), as(23)), 'quiet_hours');
  assert.equal(check(true, count(0), as(23)), null);
  // The day turns over: the cap resets.
  assert.equal(waitReason({}, { config, counter: { day: '2026-06-09', sent: 2, lastSent: 0 }, now: as(12) }), null);
});

test('bad configuration falls back to default or the safe limit', () => {
  const r = readConfig({ minIntervalSeconds: 0, dailyLimit: 9999, quietHours: { start: 'x' } });
  assert.deepEqual([r.minIntervalSeconds, r.dailyLimit, r.quietHours.start], [10, 9999, '22:00']);
  assert.equal(readConfig({ quietHours: null }).quietHours, null);
  assert.equal(readConfig('garbage').dailyLimit, null);
});

test('without a configured cap, the count of the day does not hold sending', () => {
  const counter = { day: localDay(as(12)), sent: 100000, lastSent: 0 };
  assert.equal(waitReason({}, { config: readConfig({}), counter, now: as(12) }), null);
});

test('malformed request is refused and valid ones are cleaned', () => {
  const config = readConfig();
  const p = { id: '1700000000000-aaaaaaaa', tag: '#mn22', type: 'notice', text: 'hi\r\nline\u0007', agent: '*Codex*', project: 'x\ny' };
  const { item } = validateRequest(p, `${p.id}.json`, config);
  assert.deepEqual([item.text, item.agent, item.project, item.urgent], ['hi\nline', 'Codex', 'x y', false]);
  assert.ok(validateRequest({ ...p, id: '../../x' }, '../../x.json', config).error);
  assert.equal(validateRequest({ ...p, text: 'a'.repeat(1501) }, `${p.id}.json`, config).error, 'text_too_long');
  assert.equal(validateRequest(null, 'x.json', config).error, 'unreadable_request');
  assert.match(buildMessage(item), /^\*\[Codex · x y\]\* #mn22\nhi/);
});

test('reply goes to the right question', () => {
  const q = (id, tag, answered) => ({ id, tag, type: 'question', state: 'sent', updated: 1000, answered });
  assert.equal(requestAnswered([], [q('a', '#mmmm')], 2000), 'a');
  assert.equal(requestAnswered([], [q('a', '#mmmm'), q('b', '#nnnn')], 2000), null);
  assert.equal(requestAnswered(['#mmmm'], [q('a', '#mmmm'), q('b', '#nnnn')], 2000), 'a');
  assert.equal(requestAnswered([], [q('a', '#mmmm', 1500)], 2000), 'a');
  assert.equal(requestAnswered([], [q('a', '#mmmm', 1500)], 1500 + 6 * 60_000), null);
  assert.equal(requestAnswered(['#that'], [], 2000), null);
  // Tag cited that belongs to nobody: the person was replying to something else, not to the open question.
  assert.equal(requestAnswered(['#zzzz'], [q('a', '#mmmm')], 2000), null);
  assert.equal(requestAnswered(['#mmmm', '#nnnn'], [q('a', '#mmmm'), q('b', '#nnnn')], 2000), null, 'cites two: does not choose');
  // A question in the middle of sending may already be on the owner's screen.
  const midway = { ...q('b', '#nnnn'), state: 'sending', attempts: 1 };
  assert.equal(requestAnswered([], [q('a', '#mmmm'), midway], 2000), null, 'two open');
  assert.equal(requestAnswered([], [midway], 2000), 'b');
  assert.equal(requestAnswered(['#nnnn'], [midway], 2000), 'b');
  assert.equal(requestAnswered([], [q('a', '#mmmm'), { ...midway, state: 'failed', reason: 'unconfirmed' }], 2000), null, 'may have gone out');
  assert.equal(requestAnswered([], [q('a', '#mmmm'), { ...midway, attempts: 0 }], 2000), 'a', 'has not tried yet');
  assert.equal(requestAnswered([], [q('a', '#mmmm'), { ...midway, state: 'failed', reason: 'refused_by_whatsapp' }], 2000), 'a');
});

test('routing: tag, name at the start, single open question and inbox', () => {
  const T = 1e12;
  const r = (id, agent, project, extra = {}) => ({ id, tag: `#${id}`, type: 'notice', state: 'sent', updated: T - 1000, answered: null, agent, project, ...extra });
  const receipts = [r('aaaa', 'Claude Code', 'cafe-station'), r('bbbb', 'Codex', 'inventory', { type: 'question' }), r('cccc', 'Claude Code', 'agenda')];
  const routed = (text, { tags = [], listeners = [], base = receipts } = {}) => {
    const { inReplyTo, to } = route({ text, tags }, base, listeners, T);
    return [inReplyTo, to === 'inbox' ? to : `${to.agent}/${to.project}`];
  };
  assert.deepEqual(routed('inventory: x', { tags: ['#aaaa'] }), ['aaaa', 'Claude Code/cafe-station'], 'the tag is worth more than the name');
  assert.deepEqual(routed('yes', { tags: ['#zzzz'] }), [null, 'inbox']);
  assert.deepEqual(routed('Café:go ahead'), [null, 'Claude Code/cafe-station'], 'does not go to someone else\'s open question');
  assert.deepEqual(routed('inventory: option B'), ['bbbb', 'Codex/inventory'], 'links to its question');
  assert.deepEqual(routed('codex: option B'), ['bbbb', 'Codex/inventory']);
  assert.deepEqual(routed('yes, go'), ['bbbb', 'Codex/inventory'], 'only one open');
  assert.deepEqual(routed('answer: https://example.com'), ['bbbb', 'Codex/inventory'], 'unknown name does not count');
  for (const name of ['inbox', 'recepção']) assert.deepEqual(routed(`${name}: who is there?`), [null, 'inbox']);
  assert.deepEqual(routed('claude: hi'), [null, 'inbox'], 'two projects of the same agent');
  const listeners = [{ agent: 'Claude Code', project: 'agenda', heartbeat: T - 500 }, { agent: 'x', project: 'receiver', inbox: true, heartbeat: T - 500 }];
  assert.deepEqual(routed('claude: hi', { listeners }), [null, 'Claude Code/agenda'], 'only one of them is listening');
  assert.deepEqual(routed('hi', { base: [], listeners }), [null, 'inbox']);
  assert.deepEqual(routed('agenda: hi', { base: [], listeners }), [null, 'Claude Code/agenda'], 'a listener-only project is also known');
  assert.deepEqual(routed('age: hi', { base: [], listeners }), [null, 'inbox'], 'prefix too short');
});

test('secrets: same vectors as Python', () => {
  const v = JSON.parse(fs.readFileSync(new URL('./secret-vectors.json', import.meta.url), 'utf8'));
  for (const parts of v.refuse) assert.ok(findSecret(parts.join('')), `passed: ${parts[0]}...`);
  for (const t of v.accept) assert.equal(findSecret(t), null, `refused: ${t}`);
});

test('secrets: `allowLinks` lets web links through, and only them', () => {
  for (const v of [undefined, null, 1, 'true', 'yes', false]) assert.equal(readConfig({ allowLinks: v }).allowLinks, false, String(v));
  assert.equal(readConfig({ allowLinks: true }).allowLinks, true);
  const v = JSON.parse(fs.readFileSync(new URL('./secret-vectors.json', import.meta.url), 'utf8')).links;
  for (const parts of v.accept) {
    assert.ok(findSecret(parts.join('')), 'refused by default');
    assert.equal(findSecret(parts.join(''), { allowLinks: true }), null, `refused: ${parts[0]}`);
  }
  for (const parts of v.refuse) assert.ok(findSecret(parts.join(''), { allowLinks: true }), `passed: ${parts[0]}...`);
  assert.ok(findSecret(['https://a.example/?t=AKIA', 'ABCDEFGHIJKLMNOP'].join(''), { file: true, allowLinks: true }), 'never in files');
});

test('atomic writing: reader never sees a half-written file', async () => {
  const target = path.join(dir, 'swap.json');
  writeJson(target, { n: -1, body: 'x'.repeat(50_000) });
  const reader = spawn(process.execPath, ['-e', `const fs=require('fs');let bad=0,reads=0;const f=Date.now()+1500;
    while(Date.now()<f){try{const t=fs.readFileSync(process.argv[1],'utf8');reads++;try{JSON.parse(t)}catch{bad++}}catch{}}
    console.log(reads+' '+bad)`, target]);
  let output = '';
  reader.stdout.on('data', (d) => { output += d; });
  const end = new Promise((r) => reader.on('close', r));
  const until = Date.now() + 1600;
  let i = 0;
  while (Date.now() < until) { writeJson(target, { n: i++, body: 'x'.repeat(50_000) }); await new Promise((r) => setTimeout(r, 1)); }
  await end;
  const [read, bad] = output.trim().split(' ').map(Number);
  assert.ok(read > 20, `read ${read}`);
  assert.equal(bad, 0);
  assert.equal(fs.readdirSync(dir).filter((x) => x.endsWith('.tmp')).length, 0);
});

test('old cleanup does not touch the login', () => {
  fs.mkdirSync(c.session, { recursive: true });
  const old = new Date(Date.now() - 60 * 86_400_000);
  for (const file of [path.join(c.session, 'login.db'), path.join(c.receipts, 'a.json')]) {
    fs.writeFileSync(file, '{}');
    fs.utimesSync(file, old, old);
  }
  assert.equal(cleanOld(c, 14), 1);
  assert.ok(fs.existsSync(path.join(c.session, 'login.db')));
});

test('damaged incoming, which may have number and text, disappears in time; recent ones and ones still waiting stay', () => {
  const old = new Date(Date.now() - 60 * 86_400_000);
  const create = (name, when) => { const a = path.join(c.incoming, name); fs.writeFileSync(a, 'x'); if (when) fs.utimesSync(a, when, when); return a; };
  const files = [create(`1-a.json${DAMAGED}`, old), create(`2-b.json${DAMAGED}`), create('3-c.json', old)];
  cleanOld(c, 14);
  assert.deepEqual(files.map((a) => fs.existsSync(a)), [false, true, true]);
  for (const a of files.slice(1)) fs.rmSync(a);
});

test('real folder is refused in tests', () => {
  for (const name of [DATA_FOLDER, '.carteiro-whatsapp', '.aviso-whatsapp']) assert.throws(() => refuseRealDir(path.join(os.homedir(), name)));
});

test('lock: only one instance, and recovers from dead process, reused PID and corrupted file', async () => {
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    `import {takeLock} from ${JSON.stringify(new URL('../src/lock.mjs', import.meta.url).href)};
     console.log(takeLock(process.argv[1]) ? 'got it' : 'no'); setInterval(()=>{},1000)`, c.lock]);
  await new Promise((r) => child.stdout.once('data', r));
  assert.equal(takeLock(c.lock), null, 'live owner holds the lock');
  // Live PID, but the process was born after the lock: it is another program with the same number.
  const reused = path.join(dir, 'reused.json');
  writeJson(reused, { pid: child.pid, created: Date.now() - 86_400_000, token: 'x' });
  takeLock(reused).release();
  child.kill();
  await new Promise((r) => child.on('close', r));
  const t = takeLock(c.lock);
  assert.ok(t, 'dead owner releases the lock');
  assert.equal(readJson(c.lock).pid, process.pid);
  t.release();
  assert.equal(fs.existsSync(c.lock), false);
  fs.writeFileSync(c.lock, '{broken');
  takeLock(c.lock).release();
});

test('received name: cleaned, inside the folder and without overwriting', () => {
  for (const [raw, clean] of [
    ['..\\..\\Windows\\x.txt', 'x.txt'], ['../../etc/passwd', 'passwd'], ['C:\\a\\b.pdf', 'b.pdf'], ['note.txt:hidden', 'note.txt_hidden'],
    ['photo\u202Egpj.exe', 'photogpj.exe'], ['con.txt', '_con.txt'], ['..', 'file'], ['', 'file'], ['a\0b.png', 'ab.png'],
    ['x. . .', 'x'], [`${'é'.repeat(300)}.jpeg`, `${'é'.repeat(80)}.jpeg`],
  ]) {
    assert.equal(cleanName(raw), clean);
    assert.equal(cleanName(clean), clean, 'cleaning again changes nothing');
  }
  const source = path.join(dir, 'downloaded');
  fs.writeFileSync(source, 'contents');
  const op = { received: path.join(dir, 'received'), day: '2026-12-28' };
  const a = keepReceived(source, '../photo.jpg', op);
  const b = keepReceived(source, 'photo.jpg', op);
  assert.equal(a.file, '2026-12-28/Photo - WhatsApp (2026-12-28) - 01 photo.jpg');
  assert.equal(b.file, '2026-12-28/Photo - WhatsApp (2026-12-28) - 02 photo.jpg');
  assert.deepEqual([a.type, a.mime, a.size], ['photo', 'image/jpeg', 8]);
  assert.equal(keepReceived(source, 'voice.ogg', op).type, 'audio');
  if (process.platform === 'win32') assert.match(fs.readFileSync(`${path.join(op.received, a.file)}:Zone.Identifier`, 'utf8'), /ZoneId=3/);
});

test('received name: nothing a shell understands, with the extension kept and no file on top of another', () => {
  const source = path.join(dir, 'downloaded-shell');
  fs.writeFileSync(source, 'contents');
  const op = { received: path.join(dir, 'received-shell'), day: '2026-12-29' };
  const kept = (name) => keepReceived(source, name, op).file.replace(/^.* - \d\d /, '');
  for (const [raw, clean] of [
    ['$(calc).pdf', '_(calc).pdf'], ['a`id`.txt', 'a_id_.txt'], ["it's; rm -rf ~ & x.png", 'it_s_ rm -rf _ _ x.png'], ['%PATH%!x!^.zip', '_PATH__x__.zip'],
    // Curly quotes close a string in PowerShell.
    ['a\u2019; b \u201cc\u201d.docx', 'a__ b _c_.docx'], ['#{x}[1]=~.csv', '__x__1___.csv'], ['x.p$f', 'x.p_f'],
    ['Relat\u00f3rio (1), v2_final+a@b.pdf', 'Relat\u00f3rio (1), v2_final+a@b.pdf'], ['con.txt', '_con.txt'], ['$$$', '___'],
  ]) assert.equal(kept(raw), clean);
  assert.equal(kept('a$.txt'), kept('a&.txt'));
  assert.equal(fs.readdirSync(path.join(op.received, op.day)).filter((n) => !n.includes(':')).length, 12, 'the same clean name, in two files');
  assert.equal(cleanName("it's $5.pdf"), "it's $5.pdf", 'what goes out keeps its name');
});

test('file to send: class, limits and second check', () => {
  assert.deepEqual([sendingKind('a.PNG'), sendingKind('a.mp4'), sendingKind('a.pdf'), sendingKind('a.png', true)], ['image', 'video', 'document', 'document']);
  assert.equal(fileLimits({ files: { mediaMB: 9999 } }).mediaMB, 100 * 1024 * 1024, 'does not go past the ceiling');
  const lim = fileLimits({ files: { mediaMB: 1 } });
  const file = path.join(dir, 'x');
  const check = (name, content, extra = {}) => {
    fs.writeFileSync(file, content);
    return checkCopy(file, { name, size: Buffer.byteLength(content), ...extra }, lim);
  };
  assert.equal(check('a.png', 'x'), null);
  assert.equal(check('a.png', Buffer.alloc(2 ** 20 + 1)), 'file_too_large');
  assert.equal(check('a.png', Buffer.alloc(2 ** 20 + 1), { asDocument: true }), null);
  assert.match(check('server.pem', 'x'), /^secret/);
  assert.match(check('note.txt', 'a senha: ' + 'abacate'), /^secret/);
  assert.equal(check('../a.png', 'x'), 'unreadable_request');
  assert.equal(check('a.png', 'x', { size: 2 }), 'unreadable_request');
});

test('lock: of 6 simultaneous processes on a dead lock, only one wins', async () => {
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  writeJson(c.lock, { pid: dead, created: 1, token: 'old' });
  const code = `import {takeLock} from ${JSON.stringify(new URL('../src/lock.mjs', import.meta.url).href)};
    while(Date.now()<Number(process.argv[2])); console.log(takeLock(process.argv[1]) ? 'got it' : 'no'); setTimeout(()=>{},4000)`;
  const when = String(Date.now() + 1500);
  const outputs = await Promise.all(Array.from({ length: 6 }, () => new Promise((r) => {
    const f = spawn(process.execPath, ['--input-type=module', '-e', code, c.lock, when]);
    let s = '';
    f.stdout.on('data', (d) => { s += d; });
    f.on('close', () => r(s.trim()));
  })));
  assert.equal(outputs.filter((s) => s === 'got it').length, 1, outputs.join());
});

test('secrets: everything is checked; only `false` in the configuration turns it off, and only in the owner conversation', () => {
  for (const v of [undefined, null, 0, 'false', 'no', true]) assert.equal(readConfig({ filterOwnerSecrets: v }).filterOwnerSecrets, true, String(v));
  assert.equal(readConfig({ filterOwnerSecrets: false }).filterOwnerSecrets, false);
  for (const x of [`https://vault.example.com/confirm/${'Ab3'.repeat(11)}`, 'Cd4'.repeat(11)]) {
    assert.ok(findSecret(x), 'default, in any conversation');
    assert.equal(findSecret(x, { noFilter: true }), null);
  }
});
