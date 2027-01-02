/**
 * What the setup of a bot is, whatever the network: the one-time links that make the owner, a person or a group, and the questions in the
 * terminal. Each network says the rest in `net`:
 *   `{ network, texts: (L) => texts, ready: (own) => the login or null, fatal: [reasons that end the wait], show: (T, kind, login, code) => phrase }`
 */
import { randomInt } from 'node:crypto';
import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { checkNewGroup, isAlias, readAccounts, readContacts, readList } from './contacts.mjs';
import { use } from './courier.mjs';
import { accountPaths, paths, readJson, writeJson } from './files.mjs';
import { localeFor } from './locales.mjs';
import { openCourier, runningNow, talkAboutAgents, waitFor, wrongSide } from './setup.mjs';

/** How long a link to the bot works. */
export const LINK_MINUTES = 15;
const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789';

export function contextOf(net, dir, account) {
  const c = paths(dir);
  const L = localeFor(readJson(c.config));
  return { c, own: accountPaths(c, account), L, T: net.texts(L) };
}

/** The command of a step. The default account has the name of its network. */
export const commandOf = (net, name, account) => `npm run ${net.network} -- --step ${name}${account === net.network ? '' : ` --account ${account}`}`;

/** The accounts of this network, and what is missing in each. `login`: the step that gives the login. */
export function check(net, login, { dir, say = console.log } = {}) {
  const { c, T } = contextOf(net, dir, net.network);
  const list = (readAccounts(c.contacts).accounts ?? []).filter((a) => a.network === net.network);
  if (!list.length) { say(T.none(commandOf(net, login, net.network))); return 1; }
  let missing = 0;
  for (const { alias } of list) {
    const own = accountPaths(c, alias);
    const token = !!net.ready(own);
    const owner = !!readContacts(c.contacts, alias).notifyTo && fs.existsSync(own.pairing);
    const connection = runningNow(c, alias)?.connection;
    say(T.state(alias, token, owner, connection?.status === 'connected' ? 'connected' : connection?.reason ?? null));
    if (!token || !owner) { missing = 1; say(T.next(commandOf(net, token ? 'owner' : login, alias))); }
  }
  return missing;
}

/** The courier has to be running to see the code arrive. It keeps running afterwards. */
async function ensureRunning(net, c, account) {
  if (!runningNow(c)) openCourier(c, []);
  return await waitFor(c, net.patience ?? 60, (e) => (e.connection?.status === 'connected' ? 'ok' : net.fatal.includes(e.connection?.reason) ? e.connection.reason : null), account)
    ?? runningNow(c, account)?.connection?.reason;
}

/** Gives a one-time link. `kind`: 'owner', 'person' or 'group'; `asked`: `{ alias, project, permission, group }`. */
export async function link(net, { dir, account = net.network, kind = 'owner', asked = {}, say = console.log } = {}) {
  const { c, own, T } = contextOf(net, dir, account);
  if (wrongSide()) { say(T.wrongDisk); return 2; }
  const login = net.ready(own);
  if (!login) { say(T.none(commandOf(net, net.login, account))); return 2; }
  const data = { kind };
  if (kind !== 'owner') {
    if (!readContacts(c.contacts, account).notifyTo) { say(T.ownerFirst(commandOf(net, 'owner', account))); return 2; }
    const { alias, project, group, permission = 'read' } = asked ?? {};
    const inGroup = kind === 'person' && group !== undefined;
    const list = readList(c.contacts, account);
    const problem = inGroup ? (!isAlias(alias) || alias === list.owner ? 'alias' : list.conversations?.some((x) => x.type === 'group' && x.alias === group) ? null : 'group')
      : checkNewGroup(c.contacts, { alias, name: 'x', project }, account);
    if (problem || !['read', 'execute'].includes(permission)) { say(T.notAsked(T.problems[problem ?? 'permission'], T.examples[kind])); return 2; }
    Object.assign(data, { alias, permission, ...(inGroup ? { group } : { project: project.trim() }) });
  }
  const state = await ensureRunning(net, c, account);
  if (state !== 'ok') { say(T.notRunning(state)); return 1; }
  const code = Array.from({ length: 12 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
  fs.rmSync(own.linked, { force: true });
  writeJson(own.link, { ...data, code, until: Date.now() + LINK_MINUTES * 60_000 }, 0o600);
  say(net.show(T, kind, login, code));
  say(T.next(commandOf(net, 'wait', account)));
  return 0;
}

/** Waits for the last link to be used. */
export async function wait(net, { dir, account = net.network, seconds = 180, say = console.log } = {}) {
  const { c, own, T } = contextOf(net, dir, account);
  const done = await waitFor(c, seconds, () => readJson(own.linked), account);
  if (!done) { say(fs.existsSync(own.link) ? T.notUsed(commandOf(net, 'wait', account)) : T.noLink); return 1; }
  fs.rmSync(own.linked, { force: true });
  say(done.refused ? T.linkRefused(T.refusals[done.refused]) : T.linked);
  return done.refused ? 1 : 0;
}

/** A yes or no in the terminal. */
export const yesWith = (ask, T) => async (t, fallback = true) => { const r = (await ask(`${t} [${T.yesNo(fallback)}] `)).trim().toLowerCase(); return r ? /^[sy]/.test(r) : fallback; };
/** The steps in a conversation do not say which command comes next. */
export const quietWith = (say, T) => (t) => { if (!t.startsWith(T.next(''))) say(t); };

/** With the login in place, the rest of the conversation: the owner, the default account, groups and people, and the agents. `a`: `{ link, wait, test, register }`. */
export async function talkLinks(net, { dir, account, ask, say, a }) {
  const { c, own, L, T } = contextOf(net, dir, account);
  const yes = yesWith(ask, T);
  const quiet = quietWith(say, T);
  const until = async (t, accept, help) => { for (;;) { const r = (await ask(t)).trim(); if (accept(r)) return r; say(help); } };
  const linkUp = async (kind, asked) => {
    while (await a.link({ dir, account, kind, asked, say: quiet }) !== 0 || await a.wait({ dir, account, say: quiet }) !== 0) if (!await yes(T.tryAgain)) return false;
    return true;
  };
  if (!readContacts(c.contacts, account).notifyTo || !fs.existsSync(own.pairing) || await yes(T.changeOwner, false)) {
    if (!await linkUp('owner')) return 1;
  }
  const all = readAccounts(c.contacts).accounts ?? [];
  if (all.length > 1 && !all.find((x) => x.alias === account)?.primary && await yes(T.makeDefault, false)) use({ dir, account, say });
  if (await yes(T.testQuestion)) await a.test({ dir, account, say });
  while (await yes(T.registerQuestion, false)) {
    const group = await yes(T.isGroup);
    const alias = await until(T.aliasPrompt, isAlias, T.problems.alias);
    const into = group ? '' : (await ask(T.groupPrompt)).trim();
    const project = into ? undefined : await until(T.projectPrompt, (r) => !!r, T.problems.project);
    const permission = group ? undefined : (await until(T.permissionPrompt, (r) => ['', 'read', 'execute'].includes(r), T.problems.permission)) || 'read';
    await linkUp(group ? 'group' : 'person', { alias, project, permission, ...(into ? { group: into } : {}) });
  }
  await talkAboutAgents({ L, say, yes, register: a.register });
  say(T.done);
  return 0;
}

/** Runs `talk` asking in the terminal; what is typed after `askSecret` does not appear. */
export async function inTerminal(talk) {
  let hidden = false;
  const output = new Writable({ write(chunk, encoding, done) { if (!hidden) process.stdout.write(chunk, encoding); done(); } });
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  const closed = new Promise((_, reject) => { rl.on('close', () => reject(Object.assign(new Error('closed'), { code: 'closed' }))); });
  closed.catch(() => {});
  const ask = (t) => Promise.race([new Promise((r) => { rl.question(t, r); }), closed]);
  const askSecret = async (t) => {
    process.stdout.write(t);
    hidden = true;
    try { return await ask(''); } finally { hidden = false; process.stdout.write('\n'); }
  };
  try { return await talk({ ask, askSecret }); } catch (e) {
    if (e.code !== 'closed') throw e;
    return 1;
  } finally { rl.close(); }
}
