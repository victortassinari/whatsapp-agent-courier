/** Guided setup, step by step for agents, owner alias and data folders. Fictional data, no network. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, beforeEach, test } from 'node:test';
import { paths, writeJson, readJson, defaultDir } from '../src/files.mjs';
import { stop } from '../src/courier.mjs';
import { register, talk, parseNumbers, stepConnect, stepCheck, stepConversation, stepWait, stepNumbers, stepTest, setupStatus } from '../src/setup.mjs';
import { ownerAlias, saveConversation, readList, cleanNumber, numberForFile, splitCountry } from '../src/contacts.mjs';
import { start } from '../src/start.mjs';
import { notifyCommand } from '../src/notify.mjs';
import { findProgram } from '../src/programs.mjs';
import { findPython, ROOT } from '../src/python.mjs';
import { isNodeOk } from '../src/node-version.mjs';
import { deleteDir, ACCOUNT, OWNER, writeContacts, writePairing, newDir } from './helpers.mjs';

const ANA = '5511944444444';
const PYTHON = { version: '3.12.0' };
let dir;
let c;
let said;
const say = (t) => said.push(t);
const spoken = () => said.join('\n');
beforeEach(() => { dir = newDir(); c = paths(dir); said = []; });
afterEach(async () => {
  // The detached courier one test opened must stop before the folder goes away.
  const pid = readJson(c.lock)?.pid;
  if (pid && pid !== process.pid) await stop({ dir, say });
  await deleteDir(dir);
});
process.env.COURIER_ENTRY = path.join(ROOT, 'tests', 'fake-courier.mjs');
after(() => { delete process.env.COURIER_ENTRY; delete process.env.FAKE_LOGIN_EXPIRED; });
const noNumber = (text) => assert.doesNotMatch(text, /\d{8}/);

test('Node: 22.16 or newer', () => {
  assert.deepEqual(['20.19.0', '22.15.9', '22.16.0', '24.0.0'].map(isNodeOk), [false, false, true, true]);
});

test('old Node: the entry warns before opening anything it does not have', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const opened = [];
  const open = async (url) => { opened.push(url); };
  const argv = [...process.argv];
  try {
    assert.equal(await start(['setup'], { version: '20.19.0', open }), 2);
    assert.match(errors.mock.calls[0].arguments[0], /Node 22\.16 or newer.*20\.19\.0/);
    assert.equal(await start(['../x'], { open }), 2);
    assert.deepEqual(opened, []);
    assert.equal(await start(['courier', '--doctor'], { open }), undefined);
    assert.match(opened[0], /src\/courier\.mjs$/);
    assert.deepEqual([path.basename(process.argv[1]), process.argv[2]], ['courier.mjs', '--doctor']);
  } finally { process.argv = argv; }
  // At the top, neither directly nor indirectly, only what an old Node has is imported.
  const imports = (file) => [...fs.readFileSync(path.join(ROOT, 'src', file), 'utf8').matchAll(/^(?:import|export)\b[^;]*?from '([^']+)'/gm)].map((m) => m[1]);
  assert.deepEqual(imports('start.mjs').sort(), ['./node-version.mjs', 'node:path', 'node:url']);
  assert.deepEqual(imports('node-version.mjs'), []);
  // The npm commands and the Windows shortcut go through it.
  const { scripts } = readJson(path.join(ROOT, 'package.json'));
  for (const s of ['setup', 'start', 'target', 'pair', 'groups', 'create-group', 'add-members', 'make-admin', 'group-picture', 'group-invite', 'teams', 'stop', 'doctor']) assert.match(scripts[s], /^node src\/start\.mjs /, s);
  assert.match(fs.readFileSync(path.join(ROOT, 'Start courier.cmd'), 'utf8'), /start\.mjs courier/);
  // The assistant also opens the courier through it.
  assert.match(fs.readFileSync(path.join(ROOT, 'src', 'setup.mjs'), 'utf8'), /'start\.mjs'\), 'courier'\]/);
});

test('real entry: opens the requested program with its options', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'start.mjs'), 'setup', '--step', 'check'], { encoding: 'utf8', env: { ...process.env, COURIER_DIR: dir } });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /Next step/);
});

test('npm run courier: runs in the caller folder, with whatever Python exists', (t) => {
  if (!findPython()) return t.skip('no Python 3.10');
  const env = { ...process.env, COURIER_DIR: dir, INIT_CWD: dir };
  const script = path.join(dir, 'where.py');
  fs.writeFileSync(script, 'import os, sys\nprint(os.getcwd(), *sys.argv[1:], sep="|")\n');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'python.mjs'), path.relative(ROOT, script), 'a b'], { encoding: 'utf8', cwd: ROOT, env });
  const [where, ...args] = r.stdout.trim().split('|');
  assert.deepEqual([fs.realpathSync(where), args], [fs.realpathSync(dir), ['a b']], r.stderr);
  assert.match(readJson(path.join(ROOT, 'package.json')).scripts.courier, /python\.mjs client\/courier\.py$/);
});

/** Puts programs with these names in the folder, which really open: on Windows, a copy of Node; elsewhere, a script. */
function plant(...names) {
  for (const name of names) {
    if (process.platform === 'win32') fs.copyFileSync(process.execPath, path.join(dir, `${name}.exe`));
    else fs.writeFileSync(path.join(dir, name), '#!/bin/sh\necho PLANTED\n', { mode: 0o755 });
  }
}

test('planted program: never the one in the current folder, in the caller folder, or from an empty or relative PATH entry', () => {
  const name = process.platform === 'win32' ? 'cmd' : 'sh';
  plant(name);
  const right = findProgram(name);
  assert.ok(path.isAbsolute(right));
  const find = (front, extra = {}) => findProgram(name, { PATH: [front, process.env.PATH].join(path.delimiter), ...extra });
  assert.equal(path.dirname(find(dir)), dir, 'the planted one opens: without the rule, it would be the one');
  assert.equal(find(dir, { INIT_CWD: dir }), right);
  assert.equal(find(dir + path.sep, { INIT_CWD: dir }), right);
  const before = process.cwd();
  process.chdir(dir);
  try {
    for (const front of ['', '.', path.join('..', path.basename(dir)), dir]) assert.equal(find(front), right, front);
    assert.equal(findProgram(name, { PATH: '' }), null);
  } finally { process.chdir(before); }
});

test('npm run courier and register: a Python planted in the open repository does not run', (t) => {
  if (!findPython()) return t.skip('no Python 3.10');
  plant('python', 'python3', 'py');
  const script = path.join(dir, 'proof.py');
  fs.writeFileSync(script, 'import sys\nprint("real", *sys.argv[1:])\n');
  // With this variable, which some agents set, Windows already skips the current folder: only without it is the fix proven.
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(NoDefaultCurrentDirectoryInExePath|PATH)$/i.test(k)));
  for (const front of [null, '', '.', dir]) {
    const PATH = [...(front === null ? [] : [front]), process.env.PATH].join(path.delimiter);
    const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'python.mjs'), path.relative(ROOT, script), 'x'],
      { encoding: 'utf8', cwd: ROOT, env: { ...clean, PATH, COURIER_DIR: dir, INIT_CWD: dir } });
    assert.equal(r.stdout.trim(), 'real x', `${front}: ${r.stderr}`);
  }
  const { scripts } = readJson(path.join(ROOT, 'package.json'));
  for (const s of ['courier', 'register', 'unregister']) assert.match(scripts[s], /^node src\/python\.mjs /, s);
});

test('no outside program is called by bare name or through an interpreter', () => {
  const loose = [];
  for (const [folder, ending, bad] of [['src', '.mjs', /\b(?:spawn|spawnSync|execFile|execFileSync|execSync|fork)\(\s*['"`]|\bshell:/], ['client', '.py', /\b(?:run|Popen|call|check_call|check_output)\(\s*\[?\s*f?["']|shell=True|os\.(?:system|popen|startfile)/]]) {
    for (const file of fs.readdirSync(path.join(ROOT, folder)).filter((n) => n.endsWith(ending))) {
      fs.readFileSync(path.join(ROOT, folder, file), 'utf8').split('\n').forEach((line, i) => { if (!/^\s*(\*|\/\/|#)/.test(line) && bad.test(line)) loose.push(`${file}:${i + 1}`); });
    }
  }
  assert.deepEqual(loose, []);
});

test('numbers: lines or JSON, never repeats what came in; nothing is saved halfway', () => {
  const errors = ['send_from=+55 11 93333-3333', 'send_from=abc\nnotify_to=+5511900000000', 'send_from=+5511933333333\nnotify_to=+55 11 93333-3333',
    'phone=11900000000', '11900000000', '{"send_from":', `send_from=+${ACCOUNT}\nnotify_to=+${OWNER}\nowner_alias=With Space`];
  for (const input of errors) assert.equal(stepNumbers({ dir, input, confirm: true, say }), 2, input);
  assert.ok(!fs.existsSync(c.contacts));
  assert.equal(stepNumbers({ dir, input: 'send_from = +55 (11) 93333-3333\r\nnotify_to: +55 11 90000-0000\nowner_alias=rita\n', confirm: true, say }), 0);
  assert.deepEqual(readJson(c.contacts), { send_from: `+${ACCOUNT}`, notify_to: `+${OWNER}`, owner_alias: 'rita' });
  noNumber(spoken());
  assert.deepEqual(parseNumbers('{"send_from":"1"}'), { data: { send_from: '1' } });
});

test('numbers: running again with no input only checks; changing one keeps the rest of the file; a damaged file is not rewritten', () => {
  const conversations = { bia: { type: 'person', number: `+${ANA}`, project: 'demo' } };
  writeContacts(c, { conversations, note: 'mine' });
  const before = fs.readFileSync(c.contacts, 'utf8');
  assert.equal(stepNumbers({ dir, say }), 0);
  assert.equal(fs.readFileSync(c.contacts, 'utf8'), before);
  assert.equal(stepNumbers({ dir, input: 'notify_to=+5511955555555', confirm: true, say }), 0);
  assert.deepEqual(readJson(c.contacts), { notify_to: '+5511955555555', send_from: `+${ACCOUNT}`, conversations, note: 'mine' });
  fs.writeFileSync(c.contacts, '{ "notify_to": ');
  assert.equal(stepNumbers({ dir, input: `send_from=+${ACCOUNT}\nnotify_to=+${OWNER}`, confirm: true, say }), 2);
  assert.equal(fs.readFileSync(c.contacts, 'utf8'), '{ "notify_to": ');
});

test('number without + is never given a country: refused in both languages, with an example, and nothing is saved', () => {
  for (const language of ['en', 'pt-BR']) {
    writeJson(c.config, { language });
    for (const bad of ['(200) 000-0000', '2000000000', '11 90000-0000', '12000000000', OWNER, '00 55 11 90000-0000']) {
      said = [];
      assert.equal(stepNumbers({ dir, input: `send_from=+${ACCOUNT}\nnotify_to=${bad}`, confirm: true, say }), 2, bad);
      assert.match(spoken(), /notify_to.*\+55 11 90000-0000.*\+1 200 000-0000/);
      assert.ok(!fs.existsSync(c.contacts));
    }
  }
  // Written by hand in the file: refused too, never completed.
  writeJson(c.contacts, { send_from: `+${ACCOUNT}`, notify_to: '(200) 000-0000' });
  said = [];
  assert.equal(stepNumbers({ dir, say }), 2);
  assert.match(spoken(), /notify_to.*\+55 11 90000-0000/);
  assert.equal(readList(c.contacts).reason, 'contacts_invalid');
});

test('numbers: shown as understood, with the country code apart, and saved only with the confirmation', () => {
  const input = `send_from=+1 (200) 000-0000\nnotify_to=+${OWNER}\n`;
  assert.equal(stepNumbers({ dir, input, say }), 1);
  assert.match(spoken(), /send_from: country code \+1, number 2000000000/);
  assert.match(spoken(), /notify_to: country code \+55, number 11900000000/);
  assert.match(spoken(), /Nothing was saved.*Show the lines above to the person.*--step numbers --confirm/s);
  assert.ok(!fs.existsSync(c.contacts));
  said = [];
  assert.equal(stepNumbers({ dir, input, confirm: true, say }), 0);
  assert.deepEqual(readJson(c.contacts), { send_from: '+12000000000', notify_to: `+${OWNER}` });
  noNumber(spoken());
  // Without input it checks the file: only the country codes are said.
  said = [];
  assert.equal(stepNumbers({ dir, say }), 0);
  assert.match(spoken(), /send_from \+1, notify_to \+55/);
  noNumber(spoken());
  assert.deepEqual(['12000000000', '351900000000', '5511900000000', '442000000000', '971500000000', '79000000000'].map((n) => splitCountry(n).country), ['1', '351', '55', '44', '971', '7']);
});

test('number from another country: the + stays in the file', () => {
  for (const [raw, clean] of [['+1 200 000 0000', '12000000000'], ['+351 900 000 000', '351900000000'], ['1133333333', null], ['+0123', null]]) {
    assert.equal(cleanNumber(raw), clean, raw);
    if (clean) assert.equal(cleanNumber(numberForFile(clean)), clean);
  }
});

test('check: says the next step of each stage, without a number', () => {
  const missing = () => setupStatus(c, { python: PYTHON }).missing;
  assert.equal(setupStatus(c, { python: null }).missing, 'python');
  assert.equal(missing(), 'numbers');
  assert.equal(stepCheck({ dir, say }), 1);
  assert.match(spoken(), /--step numbers/);
  writeContacts(c);
  assert.equal(missing(), 'connect');
  writePairing(c);
  const running = (extra) => writeJson(c.state, { pid: process.pid, connection: { status: 'connected' }, paired: true, ...extra });
  running();
  assert.equal(missing(), 'connect', 'state of a process that already died does not count');
  writeJson(c.lock, { pid: process.pid, created: Date.now(), token: 'x' });
  assert.equal(missing(), null);
  running({ problem: 'target_changed' });
  assert.equal(missing(), 'connect');
  stepCheck({ dir, say });
  noNumber(spoken().replaceAll(dir, ''));
});

test('conversation: read by default, the owner joins on their own, and what is wrong is not saved', () => {
  writeContacts(c, { owner_alias: 'rita' });
  const group = { alias: 'team', type: 'group', id: '120363000000000001@g.us', project: 'demo', participants: [{ alias: 'ana', number: '+55 11 94444-4444' }] };
  assert.equal(stepConversation({ dir, input: JSON.stringify(group), say }), 0);
  assert.deepEqual(readList(c.contacts).conversations[0].participants.map((p) => [p.alias, p.role, p.permission]), [['rita', 'owner', 'execute'], ['ana', 'participant', 'read']]);
  const before = fs.readFileSync(c.contacts, 'utf8');
  for (const bad of ['', '[]', { ...group, alias: 'new', id: '12345-2@g.us', participants: [{ alias: 'ana', number: '11 94444-4444' }] }, { alias: 'bia', type: 'person', number: '(200) 000-0000', project: 'demo' }, { ...group, alias: 'other' }, { ...group, alias: 'rita' }, { ...group, alias: 'owner' }, { alias: 'bia', type: 'person', number: `+${OWNER}`, project: 'demo' }, { ...group, project: '' }]) {
    assert.equal(stepConversation({ dir, input: typeof bad === 'string' ? bad : JSON.stringify(bad), say }), 2);
  }
  assert.equal(fs.readFileSync(c.contacts, 'utf8'), before);
  assert.equal(register(c, { alias: 'bia', type: 'person', number: `+${ANA}`, project: 'demo', permission: 'execute' }), null);
  assert.equal(readList(c.contacts).conversations.length, 2);
  assert.deepEqual(saveConversation(path.join(dir, 'does-not-exist.json'), 'x', {}), { reason: 'contacts' });
  noNumber(spoken());
});

test('owner alias: the configured one, or owner', () => {
  assert.equal(ownerAlias({ notify_to: `+${OWNER}` }), 'owner');
  assert.equal(ownerAlias({ notify_to: `+${OWNER}`, owner_alias: 'boss' }), 'boss');
  assert.equal(ownerAlias({ notify_to: `+${OWNER}`, owner_alias: 'With Space' }), 'owner');
});

test('contacts.example.json passes the whole check', () => {
  const list = readList(path.join(ROOT, 'contacts.example.json'));
  assert.deepEqual([list.reason, list.errors, list.owner, list.conversations.map((x) => x.alias)], [undefined, [], 'rita', ['team', 'bia']]);
});

test('data folders: the new folder is used explicitly; the old ones are not picked automatically', () => {
  const home = path.join(dir, 'home');
  const [current, old] = ['.whatsapp-agent-courier', '.carteiro-whatsapp'].map((n) => path.join(home, n));
  fs.mkdirSync(old, { recursive: true });
  assert.equal(defaultDir(home, ''), current, 'empty old folder does not count');
  const list = { notify_to: `+${OWNER}`, send_from: `+${ACCOUNT}`, conversations: { team: { type: 'group', id: '12345-1@g.us', project: 'demo', participants: [{ alias: 'rita', number: `+${OWNER}`, role: 'owner' }, { alias: 'ana', number: `+${ANA}`, permission: 'execute' }] } } };
  writeJson(path.join(old, 'contacts.json'), list);
  fs.mkdirSync(path.join(old, 'session'));
  fs.writeFileSync(path.join(old, 'session', 'login.db'), 'fake login');
  assert.equal(defaultDir(home, ''), current);
  const a = paths(current);
  const loaded = readList(a.contacts);
  assert.equal(loaded.reason, 'contacts_missing');
  assert.equal(fs.readFileSync(path.join(old, 'session', 'login.db'), 'utf8'), 'fake login');
  writeJson(path.join(current, 'contacts.json'), list);
  assert.equal(defaultDir(home, ''), current);
  assert.deepEqual(readList(paths(current).contacts).conversations[0].participants.map((p) => p.permission), ['execute', 'execute']);
  assert.equal(defaultDir(home, path.join(dir, 'chosen')), path.join(dir, 'chosen'));
});

test('desktop notice: one command per system, with the text outside the code', () => {
  const text = 'x"; $(calc) \' `y`';
  for (const s of ['win32', 'darwin', 'linux']) {
    const r = notifyCommand(s, 'title', text);
    assert.ok(r, s);
  }
  assert.ok(notifyCommand('linux', 't', text).flat(3).includes(text), 'own argument, without shell');
});

test('agent step by step: code, wait, test; again changes nothing; expired login asks for another code', async () => {
  writeContacts(c);
  assert.equal(await stepConnect({ dir, say }), 0);
  assert.match(spoken(), /Code: ABCD-1234/);
  assert.equal(await stepWait({ dir, say, seconds: 40 }), 0);
  assert.ok(fs.existsSync(c.pairing));
  assert.ok(!fs.existsSync(c.code), 'the code disappears on connect');
  assert.equal(stepTest({ dir, say }), 0);
  assert.match(said.at(-1), /^Sent/);
  const pid = readJson(c.lock).pid;
  said = [];
  assert.equal(await stepConnect({ dir, say }), 0);
  assert.match(spoken(), /already running/);
  assert.equal(readJson(c.lock).pid, pid);
  // Stopped, with a good login: comes back without a code.
  assert.equal(await stop({ dir, say }), 0);
  said = [];
  assert.equal(await stepConnect({ dir, say }), 0);
  assert.doesNotMatch(spoken(), /Code/);
  // WhatsApp ended the login: only now it asks for a code, and the old login is set aside.
  assert.equal(await stop({ dir, say }), 0);
  process.env.FAKE_LOGIN_EXPIRED = '1';
  said = [];
  assert.equal(await stepConnect({ dir, say }), 0);
  assert.match(spoken(), /no longer valid[\s\S]*Code: ABCD-1234/);
  assert.equal(await stepWait({ dir, say, seconds: 40 }), 0);
  assert.ok(fs.readdirSync(c.session).some((n) => n.includes('old')), 'nothing from the previous login is deleted');
  assert.doesNotMatch(fs.readFileSync(c.log, 'utf8'), /ABCD|55119/);
});

/** Answers questions in order and fails if the conversation asks something the test did not expect. */
function person(answers) {
  const queue = [...answers];
  const ask = async (question) => {
    assert.ok(queue.length, `unexpected question: ${question}`);
    const [part, answer] = queue.shift();
    assert.ok(question.includes(part), `expected "${part}", got "${question}"`);
    return answer;
  };
  return { ask, queue };
}

test('conversation with the person: from zero to end, and running again with Enter in everything changes nothing', async () => {
  const calls = [];
  const actions = {
    connect: async () => { writePairing(c); writeJson(c.lock, { pid: process.pid, created: Date.now(), token: 'x' }); writeJson(c.state, { pid: process.pid, connection: { status: 'connected' }, paired: true }); return 0; },
    wait: async () => assert.fail('was already connected'),
    test: () => { calls.push('test'); return 0; },
    listGroups: async () => [{ id: '12345-1@g.us', name: 'Team' }],
    register: (args) => { calls.push(args); return 0; },
  };
  const p = person([['SENDS', 'wrong'], ['SENDS', '11 93333-3333'], ['SENDS', '+1 200 000 0000'], ['YOUR number', '(200) 000-0000'], ['YOUR number', '+55 11 90000-0000'],
    ['right in both', ''], ['SENDS', '+55 11 93333-3333'], ['YOUR number', '+55 11 90000-0000'], ['right in both', 'y'], ['alias', 'rita'], ['test message', ''],
    ['Register a group', 'y'], ['Is it a group', ''], ['Which one?', '9'], ['Which one?', '1'], ['Group alias', 'team'], ['Project', 'demo'],
    ['Add a person', ''], ['Person alias', 'ana'], ['Their number', '11 94444-4444'], ['Their number', '+55 11 94444-4444'], ['right?', 'y'], ['Permission', ''], ['Add a person', ''], ['Register one more conversation', ''],
    ['Register the courier', ''], ['skill', ''], ['codex exec', '']]);
  assert.equal(await talk({ dir, ask: p.ask, say, actions }), 0);
  assert.equal(p.queue.length, 0);
  assert.deepEqual(calls, ['test', ['--skill']], 'allowing codex exec is no, by default');
  const list = readList(c.contacts);
  assert.deepEqual([list.owner, list.errors, list.conversations[0].participants.map((x) => [x.alias, x.permission])], ['rita', [], [['rita', 'execute'], ['ana', 'read']]]);
  assert.match(spoken(), /Why not use yours for everything/);
  assert.equal(readJson(c.contacts).send_from, `+${ACCOUNT}`, 'the pair the person did not confirm was dropped');
  noNumber(said.filter((t) => !/country code \+\d+, number/.test(t)).join('\n'));
  const before = fs.readFileSync(c.contacts, 'utf8');
  const q = person([['Change them?', ''], ['test message', 'n'], ['already registered: team', ''], ['Register the courier', 'n']]);
  assert.equal(await talk({ dir, ask: q.ask, say, actions }), 0);
  assert.equal(fs.readFileSync(c.contacts, 'utf8'), before);
});

test('command line: number as argument is refused without being repeated; without a terminal, says the next step', () => {
  const run = (args, input = '') => spawnSync(process.execPath, [path.join(ROOT, 'src', 'setup.mjs'), ...args, '--dir', dir], { input, encoding: 'utf8', timeout: 60_000, env: { ...process.env, COURIER_DIR: dir } });
  for (const args of [[OWNER], ['--step', 'numbers', OWNER], [`--number=${OWNER}`]]) {
    const r = run(args);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /never goes as an argument/);
    assert.ok(!(r.stdout + r.stderr).includes(OWNER));
  }
  assert.ok(!fs.existsSync(c.contacts));
  const r = run([]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Next step/);
  const input = `send_from=+${ACCOUNT}\nnotify_to=+${OWNER}\n`;
  const shown = run(['--step', 'numbers'], input);
  assert.equal(shown.status, 1);
  assert.match(shown.stdout, /country code \+55, number 11900000000/);
  assert.ok(!fs.existsSync(c.contacts), 'nothing is saved before the confirmation');
  assert.equal(run(['--step', 'check', '--confirm']).status, 2, 'the option belongs to the numbers step');
  assert.equal(run(['--step', 'numbers', '--confirm'], input).status, 0);
  assert.equal(readJson(c.contacts).notify_to, `+${OWNER}`);
  assert.equal(run(['--step', 'made-up']).status, 2);
});
