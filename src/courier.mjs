#!/usr/bin/env node
/**
 * Entry of the courier.
 *
 *   node src/courier.mjs              starts (stays running in this terminal)
 *   node src/courier.mjs --pair       connects the second number: shows a code here to type on its phone
 *   node src/courier.mjs --target     saves where notices go: the number from standard input or, without it, the one in contacts.json
 *   node src/courier.mjs --stop       asks it to stop and waits for the connection to close
 *   node src/courier.mjs --doctor     says whether login, target and conversations are right, without sending anything
 *   node src/courier.mjs --groups     shows the groups the second number is in, with the id for contacts.json
 *   node src/courier.mjs --create-group <alias> <project> <name>   creates a group with only the owner and adds it to contacts.json
 *   node src/courier.mjs --add-members <alias>   puts in the group whoever is in its participants, in contacts.json
 *   node src/courier.mjs --make-admin <group> <person>   makes someone in the group an admin; without the person, the owner
 *   node src/courier.mjs --group-picture <group> <image>   changes the photo of the group
 *   node src/courier.mjs --group-invite <group>   shows the link that lets people into the group; it is sent to nobody
 *   node src/courier.mjs --use <account>   chooses the account that notices without a target go through; without a name, shows the accounts
 *   node src/courier.mjs --auto       used by clients when they find the courier stopped
 *   node src/courier.mjs --install [--pair]   used by `npm run setup`: starts, saves the target and, with --pair, asks for the code
 *
 * --pair, --target, --groups, --create-group and --install take --account <alias>, for an account other than the main one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { accountPaths, paths, createLog, writeJson, readJson, readOrFail } from './files.mjs';
import { MAIN_ACCOUNT, accountOfConversation, changeFile, saveTarget, readAccounts, readContacts, readList, cleanNumber } from './contacts.mjs';
import { Hub } from './hub.mjs';
import { notify } from './notify.mjs';
import { takeLock, runningOwner } from './lock.mjs';
import { locale, localeFor } from './locales.mjs';
import { groupPicture } from './package.mjs';

/**
 * Starts the courier. Tests pass the folder, a fake `package` and the options of the Telegram and Teams channels, so nothing uses the network. With `codeInFile`, the connection code also goes
 * to `code.json`, from where the setup assistant reads it; the file disappears on connecting or stopping. Returns the exit code.
 */
export async function start({ dir, account = MAIN_ACCOUNT, package: pkg, telegram, teams, notify: send = notify, say, auto = false, pair = false, saveTarget: save = false, codeInFile = false, step } = {}) {
  const c = paths(dir);
  const L = localeFor(readJson(c.config));
  const log = createLog(c.log);
  if (auto && fs.existsSync(c.stopped)) return 0;
  // The lock guarantees a single process per login: two at the same time bring each other down and may damage the keys.
  const lock = takeLock(c.lock);
  if (!lock) {
    console.log(L.courier.alreadyRunning);
    return 0;
  }
  if (!auto) fs.rmSync(c.stopped, { force: true });
  const accounts = [...new Set([MAIN_ACCOUNT, account, ...accountsOf(c).map((a) => a.alias)])].map((alias) => accountPaths(c, alias));
  for (const a of accounts) {
    for (const n of ['stop', 'doctor', 'groups', 'create-group', 'add-members', 'make-admin', 'group-picture', 'group-invite']) fs.rmSync(path.join(a.commands, n), { force: true });
    for (const file of [a.code, a.groupInvite]) fs.rmSync(file, { force: true });
  }
  const { code } = accountPaths(c, account);
  log('started', { auto });
  const onCode = codeInFile ? (text) => writeJson(code, { code: text, at: Date.now() }) : null;
  const hub = new Hub({ c, log, notify: send, say, package: pkg, telegram, teams, step, account, pair, saveTarget: save, onCode });
  // Ctrl+C, closing the terminal and ending the process all go through the same clean exit.
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'];
  const stop = () => hub.stop();
  for (const s of signals) process.on(s, stop);
  try {
    return await hub.run();
  } finally {
    for (const s of signals) process.off(s, stop);
    for (const a of accounts) fs.rmSync(a.code, { force: true });
    lock.release();
  }
}

/** The accounts in `contacts.json`; with a bad file, the main one, which is the one that says what is wrong. */
const accountsOf = (c) => readAccounts(c.contacts).accounts ?? [{ alias: MAIN_ACCOUNT, network: 'whatsapp', primary: true }];

/** The account a command is about: the one asked for, the main one or, without it, the primary one. Null if the one asked for does not exist. */
const pickAccount = (c, alias) => {
  const all = accountsOf(c);
  return (alias ? all.find((a) => a.alias === alias) : all.find((a) => a.alias === MAIN_ACCOUNT) ?? all.find((a) => a.primary)) ?? null;
};

/** Asks for the stop through a file and waits for the process to exit on its own. Never kills anything. */
export async function stop({ dir, final = true, say = console.log } = {}) {
  const c = paths(dir);
  const L = localeFor(readJson(c.config));
  // Marks that it was the owner who stopped it: clients do not start it again on their own.
  if (final) fs.writeFileSync(c.stopped, '');
  if (!runningOwner(readOrFail(c.lock))) {
    say(L.courier.notRunning);
    return 0;
  }
  fs.writeFileSync(path.join(c.commands, 'stop'), '');
  for (let i = 0; i < 180; i++) {
    if (!fs.existsSync(c.lock)) {
      say(L.courier.stopped);
      return 0;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  console.error(L.courier.stopTimeout);
  return 1;
}

/** Leaves a request for the running courier and waits for the answer, which is the newest answer file after the request. */
export async function request(c, command, reply, body = '') {
  const L = localeFor(readJson(c.config));
  if (!runningOwner(readJson(c.lock))) {
    console.error(L.courier.startFirst);
    return null;
  }
  const asked = Date.now();
  const file = path.join(c.commands, command);
  // Through a rename: the courier never reads half a request.
  fs.writeFileSync(`${file}.tmp`, body);
  fs.renameSync(`${file}.tmp`, file);
  for (let i = 0; i < 180; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const d = readJson(reply);
    if (d?.at >= asked) return d;
  }
  fs.rmSync(file, { force: true });
  console.error(L.courier.noAnswer);
  return null;
}

/** Turns the diagnosis into lines for the terminal and into the list of what is missing. Only aliases, never numbers. */
export function readDiagnosis(d, L = locale('en')) {
  const D = L.courier.diagnosis;
  const missing = [];
  const lines = [];
  const show = (name, ok, value) => { lines.push(`  ${name.padEnd(24)} ${value}`); if (!ok) missing.push(name); };
  show(D.login, d.login, d.login ? D.ok : D.missingLogin);
  show(D.connection, d.connection.status === 'connected', d.connection.status === 'connected' ? D.ok : D.disconnected(d.connection.reason));
  if (d.rightAccount !== null) show(D.connectedAccount, d.rightAccount, d.rightAccount ? D.ok : D.wrongAccount);
  show(D.target, d.target === 'ok', d.target);
  for (const x of d.conversations) {
    show(D.conversation(x.alias), x.status === 'ok', x.status === 'group_no_access' ? D.groupNoAccess : x.status);
    if (x.partial) lines.push(L.telegram.courier.hearsOnlyAddressed);
    if (x.missing.length) lines.push(D.missingFromGroup(x.missing.join(', ')));
  }
  lines.push(missing.length ? D.missing(missing.join(', ')) : D.allGood);
  return { lines, missing };
}

/** Asks the running courier for the diagnosis of each account. Exits with 1 if something is missing in any. */
export async function doctor({ dir, say = console.log } = {}) {
  const c = paths(dir);
  const L = localeFor(readJson(c.config));
  const accounts = accountsOf(c);
  const answers = await Promise.all(accounts.map(({ alias }) => { const a = accountPaths(c, alias); return request(a, 'doctor', a.diagnosis); }));
  let exit = 0;
  accounts.forEach(({ alias, network, primary }, i) => {
    if (accounts.length > 1) say(L.courier.accounts.heading(alias, network, primary));
    if (!answers[i]) { exit = 2; return; }
    const { lines, missing } = readDiagnosis(answers[i], L[network] ? { ...L, courier: { ...L.courier, diagnosis: { ...L.courier.diagnosis, ...L[network].diagnosis } } } : L);
    say(lines.join('\n'));
    if (missing.length && !exit) exit = 1;
  });
  return exit;
}

/** Shows the groups in the terminal, to copy the id into contacts.json. The answer carries group names: it is deleted right away. */
export async function groups({ dir, account, say = console.log } = {}) {
  const c = paths(dir);
  const L = localeFor(readJson(c.config));
  const chosen = pickAccount(c, account);
  if (!chosen) { say(L.courier.accounts.unknown(account)); return 2; }
  if (L[chosen.network]) { say(L[chosen.network].courier.noGroupList); return 1; }
  const a = accountPaths(c, chosen.alias);
  const d = await request(a, 'groups', a.groups);
  if (!d) return 2;
  fs.rmSync(a.groups, { force: true });
  if (!d.groups.length) say(L.courier.groupsNone);
  for (const g of d.groups) say(`${g.id}  ${g.name}${g.alias ? L.courier.groupsAlias(g.alias) : ''}`);
  return 0;
}

/** Chooses the account of the notices without a target. Without a name, shows the accounts. It takes effect right away, without restarting. */
export function use({ dir, account, say = console.log } = {}) {
  const c = paths(dir);
  const A = localeFor(readJson(c.config)).courier.accounts;
  const all = accountsOf(c);
  if (account) {
    if (!all.some((a) => a.alias === account)) { say(A.unknown(account)); return 2; }
    if (!changeFile(c.contacts, { default_account: account })) { say(A.notSaved); return 2; }
    say(A.using(account));
    return 0;
  }
  for (const a of all) say(A.heading(a.alias, a.network, a.primary));
  return 0;
}

/** Creates a group with only the second number and the owner, and adds it to `contacts.json`. */
export async function createGroup({ dir, account, alias, project, name, say = console.log } = {}) {
  const root = paths(dir);
  const L = localeFor(readJson(root.config));
  const chosen = pickAccount(root, account);
  if (!chosen) { say(L.courier.accounts.unknown(account)); return 2; }
  if (L[chosen.network]) { say(L[chosen.network].courier.cannotCreateGroup); return 1; }
  const c = accountPaths(root, chosen.alias);
  const d = await request(c, 'create-group', c.groupCreated, JSON.stringify({ alias, project, name }));
  if (!d) return 2;
  fs.rmSync(c.groupCreated, { force: true });
  const G = localeFor(readJson(c.config)).courier.createGroup;
  if (d.refused) { say(G.refused(G.reasons[d.refused])); return 1; }
  if (d.error) { say(G.notConfirmed(d.error)); return 1; }
  say(d.saved ? G.saved(alias) : G.notSaved);
  if (!d.ownerIn) say(G.ownerOut);
  else if (!d.ownerAdmin) say(G.ownerNotAdmin(alias));
  return d.saved && d.ownerIn ? 0 : 1;
}

/** The paths of the account a group belongs to, or null, after saying that a bot cannot do this. */
function accountOfGroup(dir, alias, say) {
  const c = paths(dir);
  const chosen = pickAccount(c, accountOfConversation(c.contacts, alias));
  const bot = localeFor(readJson(c.config))[chosen.network];
  if (!bot) return accountPaths(c, chosen.alias);
  say(bot.courier.cannotManageGroup);
  return null;
}

/** Puts in the group whoever is in its `participants` in `contacts.json` and is not there yet. The number never goes through an argument. */
export async function addMembers({ dir, alias, say = console.log } = {}) {
  const c = accountOfGroup(dir, alias, say);
  if (!c) return 1;
  const d = await request(c, 'add-members', c.membersAdded, JSON.stringify({ alias }));
  if (!d) return 2;
  fs.rmSync(c.membersAdded, { force: true });
  const M = localeFor(readJson(c.config)).courier.addMembers;
  if (d.refused) { say(M.refused[d.refused]); return 1; }
  for (const m of d.members) say(`${m.alias}: ${M.results[m.result]}`);
  if (d.error) say(M.notConfirmed(d.error));
  return !d.error && d.members.every((m) => ['added', 'already'].includes(m.result)) ? 0 : 1;
}

/** Makes a participant of the group an admin of it: the owner, or whoever the alias names. */
export async function makeAdmin({ dir, alias, person, say = console.log } = {}) {
  const c = accountOfGroup(dir, alias, say);
  if (!c) return 1;
  const d = await request(c, 'make-admin', c.adminMade, JSON.stringify({ alias, person }));
  if (!d) return 2;
  fs.rmSync(c.adminMade, { force: true });
  const A = localeFor(readJson(c.config)).courier.makeAdmin;
  say(d.error ? A.notConfirmed(d.error) : A.results[d.result]);
  return d.result === 'done' ? 0 : 1;
}

/** Changes the photo of a group. The image is opened and cut here, so a bad file is told before anything is asked of WhatsApp. */
export async function setPicture({ dir, alias, file, say = console.log } = {}) {
  const c = accountOfGroup(dir, alias, say);
  if (!c) return 1;
  const P = localeFor(readJson(c.config)).courier.groupPicture;
  let picture;
  // `npm run` changes the folder: a relative path is from where the person typed it.
  try { picture = await groupPicture(path.resolve(process.env.INIT_CWD ?? '.', file)); } catch { say(P.badImage); return 2; }
  const d = await request(c, 'group-picture', c.pictureSet, JSON.stringify({ alias, picture: picture.toString('base64') }));
  if (!d) return 2;
  fs.rmSync(c.pictureSet, { force: true });
  say(d.error ? P.errors[d.error] ?? P.notConfirmed(d.error) : P.done);
  return d.error ? 1 : 0;
}

/** Shows the link that lets people into a group. It is not sent: who gets it is for the owner to decide, each time. */
export async function inviteLink({ dir, alias, say = console.log } = {}) {
  const c = accountOfGroup(dir, alias, say);
  if (!c) return 1;
  const d = await request(c, 'group-invite', c.groupInvite, JSON.stringify({ alias }));
  if (!d) return 2;
  fs.rmSync(c.groupInvite, { force: true });
  const I = localeFor(readJson(c.config)).courier.groupInvite;
  if (d.error) { say(I.errors[d.error] ?? I.notConfirmed(d.error)); return 1; }
  say(d.link);
  say(I.careful);
  return 0;
}

/** Reads standard input without hanging: in the terminal, or if nothing arrives in 2 seconds, returns empty. */
export async function readStdin(maxLength = 200) {
  if (process.stdin.isTTY) return '';
  let all = '';
  return new Promise((ok) => {
    const end = () => { clearTimeout(t); process.stdin.destroy(); ok(all.trim()); };
    let t = setTimeout(end, 2000);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => { all = (all + d).slice(0, maxLength); clearTimeout(t); t = setTimeout(end, 500); });
    process.stdin.on('end', end);
    process.stdin.on('error', end);
  });
}

/**
 * Connects the second number (`send_from`) by code. The previous login, if any, is set aside, never deleted. After connecting, the
 * courier stays running in this terminal.
 */
export async function pair({ dir, account = MAIN_ACCOUNT, ...rest } = {}) {
  const c = paths(dir);
  const L = localeFor(readJson(c.config));
  const bot = L[pickAccount(c, account)?.network];
  if (bot) {
    console.error(bot.courier.noPairing);
    return 2;
  }
  if (!readContacts(c.contacts, account).sendFrom) {
    console.error(L.courier.pairMissingSendFrom(c.contacts));
    return 2;
  }
  if (readList(c.contacts, account).reason) {
    console.error(L.courier.pairInvalid(c.contacts));
    return 2;
  }
  if (await stop({ dir, final: false }) !== 0) return 1;
  return start({ dir, account, pair: true, ...rest });
}

/**
 * Saves the target and starts. The number comes from standard input (and moves into contacts.json) or from contacts.json itself. It never comes by
 * argument, which would appear in the process list. The WhatsApp server has to say it exists; no message is sent.
 */
export async function target({ dir, account = MAIN_ACCOUNT, typed = '', ...rest } = {}) {
  const c = paths(dir);
  const L = localeFor(readJson(c.config));
  const bot = L[pickAccount(c, account)?.network];
  if (bot) {
    console.error(bot.courier.noPairing);
    return 2;
  }
  const number = typed ? cleanNumber(typed) : readContacts(c.contacts, account).notifyTo;
  if (!number) {
    console.error(typed ? L.courier.targetNotPhone : L.courier.targetMissingNotifyTo(c.contacts));
    return 2;
  }
  // With another courier still running, touching the target would leave the two disagreeing.
  if (await stop({ dir, final: false }) !== 0) return 1;
  if (typed && !saveTarget(c.contacts, number, account)) {
    console.error(L.courier.writeError(c.contacts));
    return 2;
  }
  fs.rmSync(accountPaths(c, account).pairing, { force: true });
  return start({ dir, account, saveTarget: true, ...rest });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--dir');
  const dir = i >= 0 ? args[i + 1] : undefined;
  const at = args.indexOf('--account');
  const account = at >= 0 ? args[at + 1] : undefined;
  const command = [['--stop', stop], ['--doctor', doctor], ['--groups', groups], ['--pair', pair]].find(([n]) => args.includes(n));
  const g = args.indexOf('--create-group');
  if (g >= 0) process.exitCode = await createGroup({ dir, account, alias: args[g + 1], project: args[g + 2], name: args[g + 3] });
  else if (args.includes('--add-members')) process.exitCode = await addMembers({ dir, alias: args[args.indexOf('--add-members') + 1] });
  else if (args.includes('--make-admin')) process.exitCode = await makeAdmin({ dir, alias: args[args.indexOf('--make-admin') + 1], person: args[args.indexOf('--make-admin') + 2] });
  else if (args.includes('--group-picture')) process.exitCode = await setPicture({ dir, alias: args[args.indexOf('--group-picture') + 1], file: args[args.indexOf('--group-picture') + 2] ?? '' });
  else if (args.includes('--group-invite')) process.exitCode = await inviteLink({ dir, alias: args[args.indexOf('--group-invite') + 1] });
  else if (args.includes('--install')) process.exitCode = await start({ dir, account, pair: args.includes('--pair'), saveTarget: true, codeInFile: true });
  else if (command) process.exitCode = await command[1]({ dir, account });
  else if (args.includes('--use')) process.exitCode = use({ dir, account: args[args.indexOf('--use') + 1] });
  else if (args.includes('--target')) process.exitCode = await target({ dir, account, typed: await readStdin() });
  else process.exitCode = await start({ dir, auto: args.includes('--auto') });
}
