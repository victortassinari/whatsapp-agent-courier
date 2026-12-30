/**
 * Setup of a Telegram account: `npm run telegram`. In a terminal it talks to the person. Without one (an agent setting it up), each step runs by
 * itself, with no questions:
 *
 *   npm run telegram -- --step check       the Telegram accounts and what is missing
 *   npm run telegram -- --step token       checks the bot token that comes on STANDARD INPUT and saves it
 *   npm run telegram -- --step owner       gives the link that makes whoever opens it the owner
 *   npm run telegram -- --step person      gives the link that registers a person: JSON on standard input
 *   npm run telegram -- --step group       gives the link that registers a group: JSON on standard input
 *   npm run telegram -- --step wait        waits for the last link given to be used
 *
 * All of them take `--account <alias>` (default: `telegram`), for more than one bot. The token is never accepted as an argument, never shown
 * and never repeated in an error. Exit 0: done. 1: not done yet. 2: something missing.
 */
import { randomInt } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { checkNewGroup, isAlias, readAccounts, readContacts, readList, saveAccount } from './contacts.mjs';
import { readStdin, use } from './courier.mjs';
import { accountPaths, paths, readJson, writeJson } from './files.mjs';
import { localeFor } from './locales.mjs';
import { openCourier, registerInAgents, runningNow, stepTest, talkAboutAgents, waitFor, wrongSide } from './setup.mjs';
import { BotApi, isToken } from './telegram.mjs';

export const DEFAULT_ACCOUNT = 'telegram';
/** How long a link to the bot works. */
const LINK_MINUTES = 15;
const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789';

const context = (dir, account) => {
  const c = paths(dir);
  const L = localeFor(readJson(c.config));
  return { c, own: accountPaths(c, account), L, T: L.telegram.setup };
};
const stepCommand = (name, account) => `npm run telegram -- --step ${name}${account === DEFAULT_ACCOUNT ? '' : ` --account ${account}`}`;

export function stepCheck({ dir, say = console.log } = {}) {
  const { c, T } = context(dir, DEFAULT_ACCOUNT);
  const list = (readAccounts(c.contacts).accounts ?? []).filter((a) => a.network === 'telegram');
  if (!list.length) { say(T.none(stepCommand('token', DEFAULT_ACCOUNT))); return 1; }
  let missing = 0;
  for (const { alias } of list) {
    const own = accountPaths(c, alias);
    const token = isToken(readJson(own.bot)?.token);
    const owner = !!readContacts(c.contacts, alias).notifyTo && fs.existsSync(own.pairing);
    const connection = runningNow(c, alias)?.connection;
    say(T.state(alias, token, owner, connection?.status === 'connected' ? 'connected' : connection?.reason ?? null));
    if (!token || !owner) { missing = 1; say(T.next(stepCommand(token ? 'owner' : 'token', alias))); }
  }
  return missing;
}

/** Checks the token with Telegram and saves it next to the WhatsApp login, with the same protection. `base` is for tests. */
export async function stepToken({ dir, account = DEFAULT_ACCOUNT, input = '', base, say = console.log } = {}) {
  const { c, own, T } = context(dir, account);
  const token = input.trim();
  if (!isToken(token)) { say(T.notToken); return 2; }
  let bot;
  try {
    const api = new BotApi(token, base);
    bot = await api.call('getMe');
    if ((await api.call('getWebhookInfo')).url) { say(T.hasWebhook); return 2; }
  } catch (e) { say(e.code === 'token_refused' ? T.tokenRefused : T.noAnswer(e.code)); return 2; }
  const others = (readAccounts(c.contacts).accounts ?? []).filter((a) => a.network === 'telegram' && a.alias !== account);
  // Two readers of the same bot take each other's messages.
  if (others.some((a) => readJson(accountPaths(c, a.alias).bot)?.token?.split(':')[0] === token.split(':')[0])) { say(T.sameBot); return 2; }
  writeJson(own.bot, { token, username: bot.username }, 0o600);
  if (!saveAccount(c.contacts, account, { type: 'telegram' })) { fs.rmSync(own.bot, { force: true }); say(T.accountNotSaved(account)); return 2; }
  say(T.tokenSaved(bot.username));
  if (!bot.can_read_all_group_messages) say(T.privacy);
  say(T.next(stepCommand('owner', account)));
  return 0;
}

/** The courier has to be running to see the code arrive. It keeps running afterwards. */
async function ensureRunning(c, account) {
  if (!runningNow(c)) openCourier(c, []);
  return waitFor(c, 60, (e) => (e.connection?.status === 'connected' ? 'ok' : ['token_refused', 'webhook_set', 'bot_in_use', 'no_login'].includes(e.connection?.reason) ? e.connection.reason : null), account);
}

/** Gives a one-time link. `kind`: 'owner', 'person' or 'group'; `asked`: `{ alias, project, permission, group }`. */
export async function stepLink({ dir, account = DEFAULT_ACCOUNT, kind = 'owner', asked = {}, say = console.log } = {}) {
  const { c, own, T } = context(dir, account);
  if (wrongSide()) { say(T.wrongDisk); return 2; }
  const { username } = readJson(own.bot) ?? {};
  if (!username) { say(T.none(stepCommand('token', account))); return 2; }
  const link = { kind };
  if (kind !== 'owner') {
    if (!readContacts(c.contacts, account).notifyTo) { say(T.ownerFirst(stepCommand('owner', account))); return 2; }
    const { alias, project, group, permission = 'read' } = asked ?? {};
    const inGroup = kind === 'person' && group !== undefined;
    const list = readList(c.contacts, account);
    const problem = inGroup ? (!isAlias(alias) || alias === list.owner ? 'alias' : list.conversations?.some((x) => x.type === 'group' && x.alias === group) ? null : 'group')
      : checkNewGroup(c.contacts, { alias, name: 'x', project }, account);
    if (problem || !['read', 'execute'].includes(permission)) { say(T.notAsked(T.problems[problem ?? 'permission'], T.examples[kind])); return 2; }
    Object.assign(link, { alias, permission, ...(inGroup ? { group } : { project: project.trim() }) });
  }
  const state = await ensureRunning(c, account);
  if (state !== 'ok') { say(T.notRunning(state)); return 1; }
  const code = Array.from({ length: 12 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
  fs.rmSync(own.linked, { force: true });
  writeJson(own.link, { ...link, code, until: Date.now() + LINK_MINUTES * 60_000 }, 0o600);
  say(T.links[kind](`https://t.me/${username}?${kind === 'group' ? 'startgroup' : 'start'}=${code}`, `/start@${username} ${code}`, LINK_MINUTES));
  say(T.next(stepCommand('wait', account)));
  return 0;
}

/** Waits for the last link to be used. */
export async function stepWait({ dir, account = DEFAULT_ACCOUNT, seconds = 180, say = console.log } = {}) {
  const { c, own, T } = context(dir, account);
  const done = await waitFor(c, seconds, () => readJson(own.linked), account);
  if (!done) { say(fs.existsSync(own.link) ? T.notUsed(stepCommand('wait', account)) : T.noLink); return 1; }
  fs.rmSync(own.linked, { force: true });
  say(done.refused ? T.linkRefused(T.refusals[done.refused]) : T.linked);
  return done.refused ? 1 : 0;
}

/** Step by step in a terminal. `ask` returns what was typed; `askSecret` does the same without showing it. `actions` is replaced in tests. */
export async function talk({ dir, account = DEFAULT_ACCOUNT, ask, askSecret, say = console.log, base, actions = {} }) {
  const a = { link: stepLink, wait: stepWait, test: stepTest, register: registerInAgents, ...actions };
  const { c, own, L, T } = context(dir, account);
  const yes = async (t, fallback = true) => { const r = (await ask(`${t} [${T.yesNo(fallback)}] `)).trim().toLowerCase(); return r ? /^[sy]/.test(r) : fallback; };
  const until = async (t, accept, help) => { for (;;) { const r = (await ask(t)).trim(); if (accept(r)) return r; say(help); } };
  const { next } = T;
  const quiet = (t) => { if (!t.startsWith(next(''))) say(t); };
  const linkUp = async (kind, asked) => {
    while (await a.link({ dir, account, kind, asked, say: quiet }) !== 0 || await a.wait({ dir, account, say: quiet }) !== 0) if (!await yes(T.tryAgain)) return false;
    return true;
  };

  say(T.title);
  if (!isToken(readJson(own.bot)?.token) || !readAccounts(c.contacts).accounts?.some((x) => x.alias === account) || await yes(T.changeToken, false)) {
    say(T.howToken);
    while (await stepToken({ dir, account, base, input: await askSecret(T.tokenPrompt), say: quiet }) !== 0) if (!await yes(T.tryAgain)) return 1;
  }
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

/** Asks in the terminal; what is typed after `askSecret` does not appear. */
export async function run({ dir, account } = {}) {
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
  try { return await talk({ dir, account, ask, askSecret }); } catch (e) {
    if (e.code !== 'closed') throw e;
    return 1;
  } finally { rl.close(); }
}

async function main(args) {
  const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const [step, dir, account] = [value('--step'), value('--dir'), value('--account')];
  const { T } = context(dir, DEFAULT_ACCOUNT);
  // Anything else is refused without being repeated: it may be the token.
  const known = ['--step', '--dir', '--account'];
  if (args.some((x, i) => !known.includes(x) && !known.includes(args[i - 1])) || (account !== undefined && !isAlias(account))) { console.error(T.unknownArg); return 2; }
  if (!step) return process.stdin.isTTY && process.stdout.isTTY ? run({ dir, account }) : stepCheck({ dir });
  if (step === 'check') return stepCheck({ dir });
  if (step === 'token') return stepToken({ dir, account, input: await readStdin(500) });
  if (step === 'owner') return stepLink({ dir, account });
  if (step === 'wait') return stepWait({ dir, account });
  if (['person', 'group'].includes(step)) {
    let asked = null;
    try { asked = JSON.parse(await readStdin(5000)); } catch { /* said below, with an example */ }
    return stepLink({ dir, account, kind: step, asked: asked ?? {} });
  }
  console.error('Steps: check, token, owner, person, group, wait.');
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
