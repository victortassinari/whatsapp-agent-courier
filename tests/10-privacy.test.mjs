/**
 * No personal data in the repository: phone, email, user folder, group id or the name of whoever is working on the code.
 *
 * The rules are generic on purpose: a list of what is secret would itself be a leak. Example phone ends with eight identical digits
 * (5511900000000); any other is treated as real.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { findProgram } from '../src/programs.mjs';
import { ROOT } from '../src/python.mjs';

const GIT = findProgram('git');
const git = (...args) => { if (!GIT) return ''; const r = spawnSync(GIT, args, { cwd: ROOT, encoding: 'utf8' }); return r.status === 0 ? r.stdout : ''; };

/** Versioned files and those that would enter the next `git add`. Without git (downloaded as zip), everything except dependencies. */
function repositoryFiles() {
  const list = git('ls-files', '-co', '--exclude-standard', '-z').split('\0').filter(Boolean);
  const all = list.length ? list : fs.readdirSync(ROOT, { recursive: true }).filter((x) => !/(^|[\\/])(node_modules|__pycache__|\.git)([\\/]|$)/.test(x));
  // The package-lock only has names, npm addresses and digests.
  return all.filter((x) => x !== 'package-lock.json' && fs.existsSync(path.join(ROOT, x)) && fs.statSync(path.join(ROOT, x)).isFile());
}

const PHONES = [
  /(?<![\w.])55\d{10,11}(?!\w)/g,
  /(?<![\w.])\+\d[\d ().-]{6,17}\d(?!\w)/g,
  /(?<![\w.-])\(?[1-9]\d\)?[ -]?9\d{4}[ -]?\d{4}(?![\w-])/g,
  /(?<![\w.])\([1-9]\d\) ?\d{4}[ -]?\d{4}(?!\w)/g,
];
const isExample = (t) => /(\d)\1{7}$/.test(t.replace(/\D/g, ''));
const HOMES = [/(?:[a-z]:|\/mnt\/[a-z])[\\/]+users[\\/]+([^\\/\s"'`,;:)|]+)/gi, /(?<![\w.}])\/(?:home|Users)\/([^\\/\s"'`,;:)|]+)/g];
const EXAMPLE_HOME = /^(exemplo|example|[<${[*].*|\.\.\.)$/i;
const DOMAINS = /^(.+\.)?(example\.(com|org|net)|exemplo\.com|noreply\.github\.com|anthropic\.com|whatsapp\.net)$/i;
const EXAMPLE_GROUP = /^(120363000000000\d{3}|\d{1,5}-\d)$/;
/** Machine accounts: they do not belong to anyone. */
const COMMON = new Set(['exemplo', 'runner', 'runneradmin', 'administrator', 'admin', 'ubuntu', 'vscode', 'usuario', 'github', 'actions']);

/** Computer account name and git name, at runtime: the test does not store them. */
function editorNames() {
  const names = [os.userInfo().username, git('config', '--global', 'user.name')].join(' ').toLowerCase().split(/[^\p{L}]+/u);
  return [...new Set(names)].filter((n) => n.length >= 5 && !COMMON.has(n));
}

/** What is personal in a text: only the type and line, so the test error itself does not spread the data. */
function findPersonal(text, names = []) {
  const found = [];
  text.split('\n').forEach((raw, i) => {
    const note = (type) => found.push(`${type} (line ${i + 1})`);
    for (const [, name] of HOMES.flatMap((r) => [...raw.matchAll(r)])) if (!EXAMPLE_HOME.test(name)) note('user folder');
    for (const [, domain] of raw.matchAll(/[\w.+-]+@((?:[\w-]+\.)+[a-z]{2,})(?![\w.-])/gi)) if (!DOMAINS.test(domain) && domain !== 'g.us') note('email');
    for (const [, id] of raw.matchAll(/([\d-]{5,})@g\.us/g)) if (!EXAMPLE_GROUP.test(id)) note('group id');
    const line = raw.replace(/https?:\/\/\S+/g, ''); // help pages have long numbers in the address
    if (PHONES.flatMap((r) => line.match(r) ?? []).some((t) => !isExample(t))) note('phone');
    for (const n of names) if (new RegExp(`(?<![\\p{L}])${n}(?![\\p{L}])`, 'iu').test(raw)) note('name of whoever edits the code');
  });
  return found;
}

test('the rules catch what is personal and accept the examples', () => {
  // Built at runtime, so this file passes too.
  const n = ['98765', '4321'];
  const bad = {
    phone: [`5511${n.join('')}`, `+55 (11) ${n.join('-')}`, `11 ${n.join('-')}`, `(11) ${n.join(' ')}`, `"11${n.join('')}"`, `(11) 3${n[0].slice(2)}-${n[1]}`, `+1 415 ${n[0].slice(0, 3)} ${n[1]}`],
    'user folder': [['C:', 'Users', 'jdoe', 'x'].join('\\'), ['c:', 'users', 'jdoe'].join('/'), ['', 'mnt', 'c', 'Users', 'jdoe', 'x'].join('/'), ['', 'home', 'jdoe', 'x'].join('/'), ['C:', '', 'Users', '', 'jdoe'].join('\\')],
    'email': [['jdoe', 'company.com.br'].join('@')],
    'group id': [['120363123456789012', 'g.us'].join('@'), [`5511${n.join('')}-1600000000`, 'g.us'].join('@')],
    'name of whoever edits the code': ['hello, Jdoe!', 'alias: "jdoe"'],
  };
  for (const [type, texts] of Object.entries(bad)) for (const t of texts) assert.ok(findPersonal(t, ['jdoe']).some((a) => a.startsWith(type)), `${type}: ${t}`);
  for (const t of ['5511900000000', '+55 11 90000-0000', '(11) 93333-3333', 'C:/Users/example/x', '/mnt/c/Users/<user>/x', '/home/example', '120363000000000001@g.us', 'jdoes and ajdoe',
    '2026-12-28T23:00:17', 'baileys@7.3.1', '1798498471930', 'https://faq.whatsapp.com/453914586839706', '5511900000000@s.whatsapp.net']) assert.deepEqual(findPersonal(t, ['jdoe']), [], t);
});

test('no file in the repository has personal data', () => {
  const names = editorNames();
  const list = repositoryFiles();
  assert.ok(list.length > 30, 'the file list came back too short');
  const found = list.flatMap((x) => [...findPersonal(x, names), ...findPersonal(fs.readFileSync(path.join(ROOT, x), 'utf8'), names)].map((a) => `${x}: ${a}`));
  assert.deepEqual(found, []);
});

test('nothing from the data folder is versioned', () => {
  if (!git('rev-parse', '--git-dir')) return;
  const fromFolder = ['contacts.json', 'config.json', 'code.json', 'pairing.json', 'state.json', 'diagnosis.json', 'seen.json', 'counter.json',
    'groups.json', 'group-created.json', 'quotes.json', 'contact-requests.json', 'guests.json', 'guest-replies/x.json', 'backup-notice.json', 'link.json', 'linked.json', 'bot.json', 'accounts/work/session/login.db', 'courier.log', 'stopped-by-owner', 'session/login.db', 'outbox/x.json', 'replies/x.json', 'receipts/x.json',
    'received/x.jpg', 'attachments/x.jpg', 'incoming/x.json', 'read/x.json', 'transcribe/x.json', 'listeners/x.json',
    '.whatsapp-agent-courier/contacts.json', 'contatos.json', 'estado.json', 'pareamento.json', 'sessao/login.db',
    '.carteiro-whatsapp/contatos.json', '.aviso-whatsapp/contatos.json', '.env',
    'voice.env', 'voice-usage.json', 'voice-usage.lock'];
  assert.deepEqual(fromFolder.filter((x) => !git('check-ignore', '--no-index', x)), [], 'missing from .gitignore');
  for (const x of ['contacts.example.json', 'voice.env.example']) assert.ok(!git('check-ignore', '--no-index', x), x);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'voice.env.example'), 'utf8'), /^\w+=\S/m, 'the example has no value');
});
