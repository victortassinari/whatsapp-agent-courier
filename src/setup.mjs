/**
 * Guided setup from zero: `npm run setup`. Running it again breaks nothing: what is ready is checked and skipped.
 *
 * In a terminal it talks to the person. Without a terminal (an agent setting it up), it says what is missing and the next step, and each
 * step runs by itself, with no questions:
 *
 *   npm run setup -- --step check          what is ready and the next step
 *   npm run setup -- --step numbers        shows how the numbers on standard input were understood; with --confirm, saves them. With no
 *                                          input, checks the ones in contacts.json
 *   npm run setup -- --step connect        starts the courier and shows the 8-character code
 *   npm run setup -- --step wait           waits for the person to type the code on the phone
 *   npm run setup -- --step test           sends a test message to the owner
 *   npm run setup -- --step groups         shows the groups the second number is in
 *   npm run setup -- --step conversation   registers a group or a person: JSON on standard input
 *
 * The steps numbers, connect, wait and test take `--account <alias>`, for one more WhatsApp account. Telegram and Teams have their own: `npm run telegram` and `npm run teams`.
 *
 * A number is never accepted as an argument, which appears in the process list, and is shown only when the person has to
 * confirm it before it is saved. Exit 0: done. 1: not done yet. 2: something missing.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { accountPaths, defaultDir, paths, readJson, readOrFail } from './files.mjs';
import { stop, readStdin, groups, request as askCourier } from './courier.mjs';
import { isAlias, DEFAULT_OWNER, MAIN_ACCOUNT, readAccounts, saveAccount, saveConversation, readContacts, readList, cleanNumber, sameNumber, changeFile, numberForFile, splitCountry } from './contacts.mjs';
import { findPython, ROOT, runPython } from './python.mjs';
import { runningOwner } from './lock.mjs';
import { isNodeOk } from './node-version.mjs';
import { locale, localeFor } from './locales.mjs';

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const stepCommand = (name) => `npm run setup -- --step ${name}`;
const CONFIRM = '--confirm';

function nextOf(L, kind) {
  const n = L.setup.next;
  if (kind === 'numbers') return n.numbers(stepCommand('numbers'), CONFIRM);
  if (kind === 'connect') return n.connect(stepCommand('connect'));
  if (kind === 'wait') return n.wait(stepCommand('wait'));
  if (['telegram', 'teams'].includes(kind)) return `npm run ${kind}`;
  return n[kind];
}

// ---------------------------------------------------------------- status

/** On WSL, with the repository on the Windows disk, the courier is the Windows one. */
export function wrongSide() {
  if (process.platform !== 'linux' || !ROOT.startsWith('/mnt/')) return false;
  try { return /microsoft/i.test(fs.readFileSync('/proc/version', 'utf8')); } catch { return false; }
}

/** The state saved by the courier running now, or null if there is none. State from a process that already died does not count. */
export function runningNow(c, account = MAIN_ACCOUNT) {
  const pid = runningOwner(readJson(c.lock));
  if (!pid) return null;
  const e = readJson(c.state);
  if (e?.pid !== pid) return { pid };
  // The fields at the top are the primary account's, which may be another one.
  return e.accounts ? { pid, ...e.accounts.find((x) => x.alias === account) } : e;
}

/** What is already ready, without starting anything or showing a number. `missing`: the next step, or null. */
export function setupStatus(c, { python = findPython(), account = MAIN_ACCOUNT } = {}) {
  const own = accountPaths(c, account);
  const accounts = readAccounts(c.contacts).accounts ?? [];
  const others = accounts.filter((a) => a.alias !== account).map((a) => {
    const now = runningNow(c, a.alias);
    return { ...a, connected: now?.connection?.status === 'connected', linked: fs.existsSync(accountPaths(c, a.alias).pairing) };
  });
  // Only on Telegram: there are no WhatsApp numbers to ask for.
  const without = account === MAIN_ACCOUNT && accounts.length > 0 && !accounts.some((a) => a.alias === account);
  const list = readList(c.contacts, without ? null : account);
  const numbers = !list.reason && !without && !!readContacts(c.contacts, account).sendFrom;
  const e = runningNow(c, account);
  const connected = e?.connection?.status === 'connected';
  const target = fs.existsSync(own.pairing);
  const ready = connected && target && !['target_changed', 'wrong_account', 'number_not_on_whatsapp'].includes(e.problem);
  const missing = !isNodeOk() ? 'node' : !python ? 'python' : without ? (others.find((a) => !a.connected || !a.linked)?.network ?? null) : !numbers ? 'numbers' : fs.existsSync(own.code) && e ? 'wait' : !ready ? 'connect' : null;
  return { others, without, node: isNodeOk(), python: python?.version ?? null, numbers, running: !!e, connected, target, problem: e?.problem ?? null, owner: list.owner ?? null, conversations: list.conversations?.map((x) => x.alias) ?? [], listErrors: list.errors ?? [], missing };
}

export function stepCheck({ dir, say = console.log } = {}) {
  const c = paths(dir);
  const L = localeFor(readJson(c.config));
  const K = L.setup.check;
  const s = setupStatus(c);
  const yesNo = (x) => (x ? K.ok : K.missing);
  say(K.node(yesNo(s.node)));
  say(K.python(s.python));
  if (!s.without) say(K.numbers(yesNo(s.numbers)));
  const state = s.connected ? K.courierStates.connected : s.running ? K.courierStates.running : K.courierStates.stopped;
  if (!s.without) { say(K.courier(state)); say(K.target(yesNo(s.target), s.problem)); }
  for (const a of s.others) say(K.account(a.alias, a.network, a.connected, a.linked));
  say(K.owner(s.owner ?? DEFAULT_OWNER));
  say(K.conversations(s.conversations.join(', ') || K.none));
  for (const e of s.listErrors) say(K.listError(e.alias, e.reason));
  say(K.dataFolder(c.dir));
  say(s.missing ? K.nextStep(nextOf(L, s.missing)) : K.allGood(stepCommand('test'), stepCommand('groups'), stepCommand('conversation')));
  return s.missing ? 1 : 0;
}

// ---------------------------------------------------------------- numbers

/** Reads `field=value` per line, or JSON. Returns only the known fields. */
export function parseNumbers(text, L = locale('en')) {
  const N = L.setup.numbers;
  let data = {};
  if (text.trim().startsWith('{')) {
    try { data = JSON.parse(text); } catch { return { error: N.jsonError }; }
  } else {
    for (const line of text.split(/\r?\n/)) {
      const [, field, value] = /^\s*([a-z_]+)\s*[=:]\s*(.*?)\s*$/.exec(line) ?? [];
      if (field) data[field] = value;
      else if (line.trim()) return { error: N.lineError };
    }
  }
  const strange = Object.keys(data).filter((k) => !['send_from', 'notify_to', 'owner_alias'].includes(k));
  return strange.length ? { error: N.unknownField(strange.map((k) => k.slice(0, 20)).join(', ')) } : { data };
}

/** Says how a number was understood, with the country code apart. Only for the person who is about to confirm it. */
const understood = (L, field, raw) => { const { country, rest } = splitCountry(cleanNumber(raw)); return L.setup.numbers.understood(field, country, rest); };

/**
 * Checks the numbers and, with `confirm`, saves them. Without it, says how each one was understood and saves nothing: a wrong country code
 * would give a stranger the owner's authority. Only changes what came in; the rest of the file stays. An error never repeats the number.
 */
export function stepNumbers({ dir, account = MAIN_ACCOUNT, input = '', confirm = false, say = console.log } = {}) {
  const c = paths(dir);
  const L = localeFor(readJson(c.config));
  const N = L.setup.numbers;
  const parsed = parseNumbers(input, L);
  const no = (reason) => { say(N.notSaved(reason)); return 2; };
  if (parsed.error) return no(parsed.error);
  const data = parsed.data;
  const fields = {};
  for (const field of ['send_from', 'notify_to']) {
    if (data[field] === undefined) continue;
    const n = cleanNumber(data[field]);
    if (!n) return no(N.notPhone(field));
    fields[field] = numberForFile(n);
  }
  if (data.owner_alias) {
    if (!isAlias(data.owner_alias)) return no(N.aliasRule);
    fields.owner_alias = data.owner_alias;
  }
  const file = readOrFail(c.contacts);
  const written = account === MAIN_ACCOUNT ? file : file?.accounts?.[account];
  const before = readContacts(c.contacts, account);
  const extra = account === MAIN_ACCOUNT ? '' : ` --account ${account}`;
  if (extra && fields.owner_alias) return no(N.aliasOnMain);
  const [send, notify] = [cleanNumber(fields.send_from) ?? before.sendFrom, cleanNumber(fields.notify_to) ?? before.notifyTo];
  if (!send || !notify) { const field = !send ? 'send_from' : 'notify_to'; return no(written?.[field] ? N.notPhone(field) : N.missing(field)); }
  if (sameNumber(send, notify)) return no(N.sameNumber);
  const typed = ['send_from', 'notify_to'].filter((f) => fields[f]);
  if (typed.length && !confirm) {
    for (const f of typed) say(understood(L, f, fields[f]));
    say(N.confirmFirst(`${stepCommand('numbers')}${extra} ${CONFIRM}`));
    return 1;
  }
  if (Object.keys(fields).length && !(extra ? saveAccount(c.contacts, account, { type: 'whatsapp', ...fields }) : changeFile(c.contacts, fields))) return no(extra ? N.accountAlias(account) : N.writeError);
  const { reason, errors } = readList(c.contacts, account);
  if (reason) { say(N.invalidContacts(reason)); return 2; }
  for (const e of errors) say(N.conversationError(e.alias, e.reason));
  // Whoever wrote the file by hand may have the country wrong: the code is said, never the number.
  if (!typed.length) say(N.countries(splitCountry(send).country, splitCountry(notify).country));
  say(N.checked(c.contacts, stepCommand('connect') + extra));
  return 0;
}

// ---------------------------------------------------------------- connection

/** Opens the courier detached from this terminal, to stay running afterwards, through the entry that checks Node. Tests replace the entry with one that has no network. */
export function openCourier(c, options) {
  const fake = process.env.COURIER_ENTRY?.trim();
  const entry = fake ? [fake] : [path.join(ROOT, 'src', 'start.mjs'), 'courier'];
  const child = spawn(process.execPath, [...entry, ...options, '--dir', c.dir], { detached: true, stdio: 'ignore', windowsHide: true, cwd: ROOT });
  child.on('error', () => {});
  child.unref();
  return child;
}

/** Waits for `see` to return something, while the courier is alive. Returns null if the time is up or it stopped. */
export async function waitFor(c, seconds, see, account = MAIN_ACCOUNT) {
  const start = Date.now();
  while (Date.now() - start < seconds * 1000) {
    const e = runningNow(c, account);
    const r = e && see(e);
    if (r) return r;
    // The first seconds are for the new process to take the lock.
    if (!e && Date.now() - start > 8000) return null;
    await sleep(300);
  }
  return null;
}

const showCode = (code, say, L) => { say(L.setup.connect.code(code)); say(L.setup.onPhone); say(L.setup.codeExpires); };
/** Drops where only a new code solves it. */
const NEEDS_CODE = ['no_login', 'session_ended'];

/**
 * Starts the courier. If there is already a login, only connects: the code is asked for only when there is no other way, because asking for a new one
 * sets the current login aside. Returns 0 with the code on screen, or already connected.
 */
export async function stepConnect({ dir, account = MAIN_ACCOUNT, say = console.log } = {}) {
  const c = paths(dir);
  const own = accountPaths(c, account);
  const extra = account === MAIN_ACCOUNT ? '' : ` --account ${account}`;
  const install = (...more) => openCourier(c, ['--install', ...more, ...(extra ? ['--account', account] : [])]);
  const status = () => setupStatus(c, { python: {}, account });
  const L = localeFor(readJson(c.config));
  const C = L.setup.connect;
  if (wrongSide()) { say(C.wrongDisk); return 2; }
  if (!status().numbers) { say(C.missingNumbers(stepCommand('numbers') + extra)); return 2; }
  const now = runningNow(c, account);
  const code = now && readJson(own.code)?.code;
  if (code) { showCode(code, say, L); say(C.nextWait(stepCommand('wait') + extra)); return 0; }
  if (!status().missing) { say(C.alreadyConnected); return 0; }
  if (now && await stop({ dir, final: false, say }) !== 0) return 1;

  let pair = !fs.existsSync(path.join(own.session, 'login.db')) && !fs.existsSync(path.join(own.session, 'login.copy.db'));
  if (!pair) {
    say(C.savedLogin);
    install();
    const r = await waitFor(c, 90, (e) => (e.connection?.status === 'connected' ? 'connected' : NEEDS_CODE.includes(e.connection?.reason) ? 'code' : null), account);
    if (r === 'connected') return stepWait({ dir, account, say, seconds: 60 });
    if (r !== 'code') { say(C.loginNotWorked); return 1; }
    say(C.loginExpired);
    if (await stop({ dir, final: false, say }) !== 0) return 1;
    pair = true;
  }
  install('--pair');
  const fresh = await waitFor(c, 90, () => readJson(own.code)?.code, account);
  if (!fresh) { say(C.noCode); return 1; }
  showCode(fresh, say, L);
  say(C.nextWait(stepCommand('wait') + extra));
  return 0;
}

/** Waits for the connection and for the target to be saved. */
export async function stepWait({ dir, account = MAIN_ACCOUNT, say = console.log, seconds = 180 } = {}) {
  const c = paths(dir);
  const extra = account === MAIN_ACCOUNT ? '' : ` --account ${account}`;
  const L = localeFor(readJson(c.config));
  const W = L.setup.wait;
  const r = await waitFor(c, seconds, (e) => {
    if (e.connection?.status !== 'connected') return null;
    if (W.refusals[e.problem]) return { refusal: W.refusals[e.problem] };
    return e.paired ? { ok: true } : null;
  }, account);
  if (r?.ok) { say(W.connectedNext(stepCommand('test') + extra)); return 0; }
  if (r) { say(W.blocked(r.refusal, stepCommand('connect') + extra)); return 1; }
  say(runningNow(c, account) ? W.notConnected(stepCommand('wait') + extra) : W.codeExpired(stepCommand('connect') + extra));
  return 1;
}

/** Test message through the same path the agents use: proves Python, the queue and sending at once. */
export function stepTest({ dir, account = null, say = console.log } = {}) {
  const c = paths(dir);
  const L = localeFor(readJson(c.config));
  const r = runPython('client/courier.py', ['--agent', L.setup.agentName, '--project', 'whatsapp-agent-courier', 'notify', '--now', ...(account ? ['--to', account] : []), L.setup.testMessage],
    { env: { ...process.env, COURIER_DIR: c.dir }, encoding: 'utf8', timeout: 120_000 });
  if (!r) { say(L.setup.check.python(null)); say(L.setup.next.python); return 2; }
  say((r.stdout || r.stderr || L.setup.testTimeout).trim());
  return r.status ?? 1;
}

// ---------------------------------------------------------------- groups and people

/** Fixes up a conversation written by a person or an agent: numbers in the file format and the owner already inside the group. */
function tidyConversation(c, { alias, ...x }) {
  const number = (n) => { const l = cleanNumber(n); return l ? numberForFile(l) : n; };
  const owner = readContacts(c.contacts, x.account).notifyTo;
  if (x.type === 'person') return { ...x, number: number(x.number), permission: x.permission ?? 'read' };
  if (x.type !== 'group') return x;
  const people = (Array.isArray(x.participants) ? x.participants : []).filter((p) => p && typeof p === 'object')
    .map((p) => ({ ...p, number: number(p.number), ...(p.role === 'owner' ? {} : { permission: p.permission ?? 'read' }) }));
  if (owner && !people.some((p) => sameNumber(cleanNumber(p.number), owner))) people.unshift({ alias: readList(c.contacts).owner ?? DEFAULT_OWNER, number: numberForFile(owner), role: 'owner' });
  return { ...x, participants: people };
}

/** Registers a conversation. It takes effect immediately, without restarting. */
export function register(c, conversation) {
  const L = localeFor(readJson(c.config));
  const E = L.setup.conversation.errors;
  const accounts = readAccounts(c.contacts).accounts ?? [];
  // On Telegram a person is an id, which only a message from them gives: it is not something to type.
  const { network } = accounts.find((a) => a.alias === conversation.account) ?? {};
  if (['telegram', 'teams'].includes(network)) return E[network];
  const people = conversation.type === 'group' && Array.isArray(conversation.participants) ? conversation.participants : [conversation];
  if (['person', 'group'].includes(conversation.type) && people.some((p) => (conversation.type === 'person' || p) && !cleanNumber(p.number))) return E.phone;
  const result = saveConversation(c.contacts, conversation.alias, tidyConversation(c, conversation));
  if (!result) return null;
  if (result.reason === 'contacts') return E.contacts;
  if (result.reason === 'alias') return E.alias;
  if (result.reason === 'field') return E.field(result.detail);
  return E.groupTaken;
}

export function stepConversation({ dir, input = '', say = console.log } = {}) {
  const c = paths(dir);
  const L = localeFor(readJson(c.config));
  let x;
  try { x = JSON.parse(input); } catch { /* falls back to help */ }
  if (!x || typeof x !== 'object' || Array.isArray(x)) {
    say(L.setup.conversation.help(L.setup.conversation.example));
    return 2;
  }
  const error = register(c, x);
  say(error ? L.setup.conversation.notSaved(error) : L.setup.conversation.saved(x.alias));
  return error ? 2 : 0;
}

// ---------------------------------------------------------------- conversation with the person

/** Step by step in a terminal. `ask(sentence)` returns what the person typed; `actions` is replaced in tests. */
export async function talk({ dir, ask, say = console.log, actions = {} }) {
  const a = { connect: stepConnect, wait: stepWait, test: stepTest, listGroups: async (c) => (await askCourier(c, 'groups', c.groups))?.groups ?? [], register: registerInAgents, ...actions };
  const c = paths(dir);
  const L = localeFor(readJson(c.config));
  const T = L.setup.talk;
  const yes = async (sentence, fallback = true) => { const r = (await ask(`${sentence} [${T.yesNo(fallback)}] `)).trim().toLowerCase(); return r ? r.startsWith('s') || r.startsWith('y') : fallback; };
  const until = async (sentence, accept, help) => { for (;;) { const r = (await ask(sentence)).trim(); if (accept(r)) return r; say(help); } };
  const nextPrefix = L.setup.check.nextStep('');
  const withoutHint = (t) => {
    if (t.startsWith(nextPrefix)) return;
    const i = t.indexOf(` ${nextPrefix}`);
    say(i >= 0 ? t.slice(0, i) : t);
  };

  say(T.title);
  let s = setupStatus(c);
  for (const [which, name] of [['node', 'Node 22.16+'], ['python', 'Python 3.10+']]) {
    if (!s[which]) { say(T.missingRuntime(nextOf(L, which), 'npm run setup')); return 2; }
    say(T.nodeLine(name));
  }

  if (s.numbers && !await yes(T.keepNumbers, false)) say(T.numbersKept);
  else {
    say(`\n${L.whyTwoNumbers}\n`);
    for (;;) {
      const send = await until(T.sendPrompt, cleanNumber, T.badPhone);
      const notify = await until(T.yourPrompt, cleanNumber, T.badPhone);
      say(understood(L, 'send_from', send));
      say(understood(L, 'notify_to', notify));
      if (!await yes(T.confirmNumbers, false)) { say(T.again); continue; }
      const alias = await until(T.aliasPrompt, (r) => !r || isAlias(r), T.aliasHelp);
      if (stepNumbers({ dir, confirm: true, input: JSON.stringify({ send_from: send, notify_to: notify, ...(alias ? { owner_alias: alias } : {}) }), say: withoutHint }) === 0) break;
      say(T.again);
    }
  }

  say(T.connectionHeading);
  for (;;) {
    if (await a.connect({ dir, say: withoutHint }) === 0 && (!setupStatus(c).missing || await a.wait({ dir, say: withoutHint }) === 0)) break;
    if (!await yes(T.tryAgain)) { say(T.stoppedHere); return 1; }
  }

  if (await yes(T.testQuestion)) {
    if (await a.test({ dir, say }) === 0) say(T.testSent);
  }

  s = setupStatus(c);
  if (await yes(T.registerQuestion(s.conversations.join(', ')), false)) {
    say(L.permissions);
    do { await registerTalking({ c, a, say, yes, until, L }); } while (await yes(T.registerAnother, false));
  }

  const registered = await talkAboutAgents({ L, say, yes, register: a.register });

  say(T.done);
  say(T.leftToDo);
  if (!registered) say(T.registerAgents);
  say(T.openSession);
  if (process.platform === 'win32') say(T.wslRegister);
  say(T.openWhatsappWeekly);
  say(T.checkAnytime);
  return 0;
}

export const registerInAgents = (args) => runPython('client/register.py', args, { stdio: 'inherit' })?.status ?? 2;

/** Offers to record the courier in the agents. The same for WhatsApp and Telegram. */
export async function talkAboutAgents({ L, say, yes, register: run }) {
  const T = L.setup.talk;
  say(T.agentsHeading);
  if (!await yes(T.agentsQuestion)) return false;
  const args = [];
  if (await yes(T.skillQuestion)) args.push('--skill');
  say(T.codexNotice);
  if (await yes(T.codexQuestion, false)) args.push('--codex-headless');
  if (run(args) !== 0) say(T.registerFailed);
  return true;
}

async function registerTalking({ c, a, say, yes, until, L }) {
  const T = L.setup.talk;
  const helpAlias = T.aliasHelp;
  const phone = async (sentence) => {
    for (;;) {
      const r = await until(sentence, cleanNumber, T.badPhone);
      say(understood(L, 'number', r));
      if (await yes(T.confirmNumber, false)) return r;
    }
  };
  const permission = async () => {
    const r = await until(T.permissionPrompt, (v) => ['', 'read', 'execute', 'leitura', 'execucao', 'execução'].includes(v), T.permissionHelp);
    return ['execute', 'execucao', 'execução'].includes(r) ? 'execute' : 'read';
  };
  const project = () => until(T.projectPrompt, (r) => r.length > 0, T.projectHelp);
  let conversation;
  if (await yes(T.isGroup)) {
    const list = await a.listGroups(c);
    fs.rmSync(c.groups, { force: true }); // brings group names: it does not stay on disk
    if (!list.length) { say(T.noGroups); return; }
    list.forEach((g, i) => say(T.groupItem(i + 1, g.name, g.alias)));
    const n = Number(await until(T.which, (r) => /^\d+$/.test(r) && Number(r) >= 1 && Number(r) <= list.length, T.whichHelp));
    const alias = await until(T.groupAlias, isAlias, helpAlias);
    conversation = { alias, type: 'group', id: list[n - 1].id, project: await project(), participants: [] };
    say(T.participantsIntro);
    while (await yes(T.addPerson, !conversation.participants.length)) {
      conversation.participants.push({ alias: await until(T.personAlias, isAlias, helpAlias), number: await phone(T.personNumber), permission: await permission() });
    }
  } else {
    conversation = { alias: await until(T.personAlias, isAlias, helpAlias), type: 'person', number: await phone(T.personNumber), project: await project(), permission: await permission() };
  }
  const error = register(c, conversation);
  say(error ? L.setup.conversation.notSaved(error) : L.setup.conversation.savedImmediately(conversation.alias));
}

// ---------------------------------------------------------------- input

async function main(args) {
  const i = args.indexOf('--step');
  const p = args.indexOf('--dir');
  const a = args.indexOf('--account');
  const account = a >= 0 ? args[a + 1] : undefined;
  const takesAccount = a < 0 || (isAlias(account) && ['numbers', 'connect', 'wait', 'test', 'groups'].includes(args[i + 1]));
  const dir = p >= 0 ? args[p + 1] : undefined;
  const L = localeFor(readJson(path.join(dir ?? defaultDir(), 'config.json')));
  const confirm = i >= 0 && args[i + 1] === 'numbers' && args.includes(CONFIRM);
  // Only what is known: a number written as an argument is refused, without being repeated.
  if (args.some((x, n) => !(confirm && x === CONFIRM) && !(i >= 0 && (n === i || n === i + 1)) && !(p >= 0 && (n === p || n === p + 1)) && !(a >= 0 && (n === a || n === a + 1))) || !takesAccount) {
    console.error(L.setup.talk.unknownArg);
    return 2;
  }
  if (i >= 0) {
    const name = args[i + 1];
    if (name === 'check') return stepCheck({ dir });
    if (name === 'numbers') return stepNumbers({ dir, account, confirm, input: await readStdin(2000) });
    if (name === 'connect') return stepConnect({ dir, account });
    if (name === 'wait') return stepWait({ dir, account });
    if (name === 'test') return stepTest({ dir, account });
    if (name === 'groups') return groups({ dir, account });
    if (name === 'conversation') return stepConversation({ dir, input: await readStdin(50_000) });
    console.error('Steps: check, numbers, connect, wait, test, groups, conversation.');
    return 2;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) return stepCheck({ dir });
  if (wrongSide()) return stepConnect({ dir });
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  // Ctrl+C and Ctrl+D in the middle of a question: exits without an ugly error, and nothing already done is lost.
  const closed = new Promise((_, reject) => { rl.on('close', () => reject(Object.assign(new Error('closed'), { code: 'closed' }))); });
  closed.catch(() => {});
  const ask = (t) => Promise.race([rl.question(t), closed]);
  try {
    // From zero, the first thing is which of the two.
    if (!fs.existsSync(path.join(dir ?? defaultDir(), 'contacts.json')) && /^t/i.test((await ask(L.setup.talk.whichNetwork)).trim())) {
      rl.removeAllListeners('close');
      rl.close();
      return await (await import('./telegramsetup.mjs')).run({ dir });
    }
    return await talk({ dir, ask });
  } catch (e) {
    if (e.code !== 'closed') throw e;
    console.log(L.setup.talk.stoppedHereNoReturn);
    return 1;
  } finally { rl.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
