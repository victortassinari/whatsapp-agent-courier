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
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAlias, readAccounts, saveAccount } from './contacts.mjs';
import { readStdin } from './courier.mjs';
import { accountPaths, readJson, writeJson } from './files.mjs';
import { check, commandOf, contextOf, inTerminal, link, LINK_MINUTES, quietWith, talkLinks, wait, yesWith } from './linksteps.mjs';
import { registerInAgents, stepTest } from './setup.mjs';
import { BotApi, isToken } from './telegram.mjs';

export const DEFAULT_ACCOUNT = 'telegram';
const NET = {
  network: 'telegram', login: 'token', texts: (L) => L.telegram.setup, ready: (own) => { const bot = readJson(own.bot); return isToken(bot?.token) ? bot : null; },
  fatal: ['token_refused', 'webhook_set', 'bot_in_use', 'no_login'],
  show: (T, kind, { username }, code) => T.links[kind](`https://t.me/${username}?${kind === 'group' ? 'startgroup' : 'start'}=${code}`, `/start@${username} ${code}`, LINK_MINUTES),
};
const context = (dir, account) => contextOf(NET, dir, account);
const stepCommand = (name, account) => commandOf(NET, name, account);

export const stepCheck = (o) => check(NET, 'token', o);
export const stepLink = (o) => link(NET, o);
export const stepWait = (o) => wait(NET, o);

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

/** Step by step in a terminal. `ask` returns what was typed; `askSecret` does the same without showing it. `actions` is replaced in tests. */
export async function talk({ dir, account = DEFAULT_ACCOUNT, ask, askSecret, say = console.log, base, actions = {} }) {
  const a = { link: stepLink, wait: stepWait, test: stepTest, register: registerInAgents, ...actions };
  const { c, own, T } = context(dir, account);
  const yes = yesWith(ask, T);
  say(T.title);
  if (!isToken(readJson(own.bot)?.token) || !readAccounts(c.contacts).accounts?.some((x) => x.alias === account) || await yes(T.changeToken, false)) {
    say(T.howToken);
    while (await stepToken({ dir, account, base, input: await askSecret(T.tokenPrompt), say: quietWith(say, T) }) !== 0) if (!await yes(T.tryAgain)) return 1;
  }
  return talkLinks(NET, { dir, account, ask, say, a });
}

export const run = ({ dir, account } = {}) => inTerminal((questions) => talk({ dir, account, ...questions }));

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
