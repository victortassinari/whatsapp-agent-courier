/**
 * Setup of a Microsoft Teams account: `npm run teams`. In a terminal it talks to the person: it registers a NEW bot, in the organization the
 * person logs in to, and links the owner. Nothing is created in Azure, and no other app of the organization is touched. In steps:
 *
 *   npm run teams -- --step check       the Teams accounts and what is missing
 *   npm run teams -- --step register    registers a new bot, with the Teams CLI of Microsoft; the login happens in the browser
 *   npm run teams -- --step login       saves a bot registered by hand: JSON on STANDARD INPUT
 *   npm run teams -- --step renew       makes a new secret for the bot, before the old one ends
 *   npm run teams -- --step owner       gives the code that makes whoever sends it to the bot the owner
 *   npm run teams -- --step person      gives the code that registers a person: JSON on standard input
 *   npm run teams -- --step group       gives the code that registers a group chat or a channel: JSON on standard input
 *   npm run teams -- --step wait        waits for the last code given to be used
 *
 * All of them take `--account <alias>` (default: `teams`). The secret is never accepted as an argument, and never shown.
 * Exit 0: done. 1: not done yet. 2: something missing.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAlias, readAccounts, saveAccount } from './contacts.mjs';
import { readStdin } from './courier.mjs';
import { accountPaths, readJson, writeJson } from './files.mjs';
import { check, commandOf, contextOf, inTerminal, link, LINK_MINUTES, quietWith, talkLinks, wait, yesWith } from './linksteps.mjs';
import { registerInAgents, stepTest, wrongSide } from './setup.mjs';
import { isLogin, TeamsBot } from './teams.mjs';

export const DEFAULT_ACCOUNT = 'teams';
/** Exact version: it is a program of Microsoft that runs with the login of the person. */
const CLI = '@microsoft/teams.cli@3.1.0';
/** What the CLI gives a secret. */
const SECRET_YEARS = 2;
const NET = {
  network: 'teams', login: 'register', texts: (L) => ({ ...L.telegram.setup, ...L.teams.setup }), ready: (own) => { const login = readJson(own.teams); return isLogin(login) ? login : null; },
  // Socket mode takes about a minute to start working in a new bot: it is waited for.
  fatal: ['login_refused', 'no_login'], patience: 150,
  show: (T, kind, { app_id: app, name }, code) => T.links[kind](`https://teams.microsoft.com/l/chat/0/0?users=28:${app}`, kind === 'group' ? `@${name ?? 'bot'} ${code}` : code, LINK_MINUTES),
};

export const stepCheck = (o) => check(NET, 'register', o);
export const stepLink = (o) => link(NET, o);
export const stepWait = (o) => wait(NET, o);

/** Runs the Teams CLI. `quiet` returns what it wrote, as JSON; otherwise it talks straight to the person. */
function runCli(args, { quiet = false } = {}) {
  const near = path.dirname(process.execPath);
  const npm = [process.env.npm_execpath, path.join(near, 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(near, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')]
    .find((p) => /npm-cli\.js$/.test(p ?? '') && fs.existsSync(p));
  if (!npm) return { status: 127, data: null };
  const r = spawnSync(process.execPath, [npm, 'exec', '--yes', `--package=${CLI}`, '--', 'teams', '--disable-auto-update', ...args], { cwd: os.homedir(), stdio: quiet ? ['ignore', 'pipe', 'inherit'] : 'inherit', encoding: 'utf8' });
  let data = null;
  try { data = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'))); } catch { /* it said nothing that can be read */ }
  return { status: r.status ?? 1, data };
}

/** Checks the login of a bot with Microsoft and saves it, with the same protection as the others. `bot` is for tests. */
async function save({ c, own, T, account, login, bot, say, tries = 1 }) {
  const others = (readAccounts(c.contacts).accounts ?? []).filter((a) => a.network === 'teams' && a.alias !== account);
  if (others.some((a) => readJson(accountPaths(c, a.alias).teams)?.app_id === login.app_id)) { say(T.sameBot); return 2; }
  for (let i = 1; ; i++) {
    try { await new TeamsBot(login, bot).token(); break; } catch (e) {
      // A secret that was just made takes some seconds to be known.
      if (i < tries) { await new Promise((r) => { setTimeout(r, 5000); }); continue; }
      say(e.code === 'login_refused' ? T.loginRefused : T.noAnswer(e.code));
      return 2;
    }
  }
  writeJson(own.teams, login, 0o600);
  if (!saveAccount(c.contacts, account, { type: 'teams' })) { fs.rmSync(own.teams, { force: true }); say(T.accountNotSaved(account)); return 2; }
  say(T.loginSaved(login.name ?? account));
  return 0;
}

/** A bot registered by hand in the Developer Portal: `{ tenant_id, app_id, secret, name, expires }`. */
export async function stepLogin({ dir, account = DEFAULT_ACCOUNT, input = '', bot, say = console.log } = {}) {
  const { c, own, T } = contextOf(NET, dir, account);
  let given = null;
  try { given = JSON.parse(input); } catch { /* said below */ }
  if (!isLogin(given)) { say(T.notLogin); return 2; }
  const login = Object.fromEntries(['tenant_id', 'app_id', 'secret', 'name', 'expires'].filter((k) => typeof given[k] === 'string').map((k) => [k, k.endsWith('_id') ? given[k].toLowerCase() : given[k]]));
  const r = await save({ c, own, T, account, login, bot, say });
  if (r === 0) say(T.next(commandOf(NET, 'owner', account)));
  return r;
}

/**
 * The person logs in to Microsoft, in the browser, and confirms the organization before anything is made there. `work` runs with that login, which is
 * closed at the end if it was not there before.
 */
async function withLogin({ T, yes, say, cli, tenant = null }, work) {
  const now = () => cli(['status', '--json'], { quiet: true }).data;
  say(T.opening);
  let who = now();
  const before = who?.loggedIn === true;
  if (!before) {
    say(T.howLogin);
    cli(['login']);
    who = now();
  }
  if (who?.loggedIn !== true) { say(T.noLogin); return 1; }
  try {
    if (tenant && String(who.tenantId).toLowerCase() !== tenant) { say(T.otherOrg(who.username)); return 1; }
    if (!await yes(T.isThisOrg(who.username, String(who.username).split('@').at(-1)), false)) { say(T.wrongOrg(before)); return 1; }
    return await work(who);
  } finally { if (!before) cli(['logout'], { quiet: true }); }
}

/** The file the CLI writes the secret in, read and deleted. */
function takeSecret(file) {
  try { return readJson(file)?.Teams ?? null; } finally { fs.rmSync(file, { force: true }); }
}
const expiry = () => { const d = new Date(); d.setFullYear(d.getFullYear() + SECRET_YEARS); return d.toISOString(); };

/** Registers a new bot. Always a new one: an app that already exists is never looked at nor changed. */
export async function stepRegister({ dir, account = DEFAULT_ACCOUNT, ask, say = console.log, cli = runCli, bot, tries = 12 } = {}) {
  const { c, own, T } = contextOf(NET, dir, account);
  if (wrongSide()) { say(T.wrongDisk); return 2; }
  const yes = yesWith(ask, T);
  if (NET.ready(own) && !await yes(T.changeBot, false)) return 1;
  say(T.howRegister);
  return withLogin({ T, yes, say, cli }, async () => {
    let name;
    do name = (await ask(T.namePrompt)).trim() || 'Courier'; while (!/^[\p{L}\d][\p{L}\d .-]{0,29}$/u.test(name));
    const all = await yes(T.hearAll, false);
    const file = path.join(own.session, 'teams-new.json');
    fs.rmSync(file, { force: true });
    const made = cli(['app', 'create', '--name', name, '--teams-managed', '--messaging-mode', 'socket', '--sign-in-audience', 'myOrg', '--env', file, '--json'], { quiet: true });
    const given = takeSecret(file);
    const id = made.data?.teamsAppId;
    if (!given || !id) { say(T.notMade(made.data?.error?.message ?? null)); return 1; }
    // Saved first: what comes next can be done again, and a secret that was lost cannot.
    const login = { tenant_id: String(given.TenantId).toLowerCase(), app_id: String(given.ClientId).toLowerCase(), secret: given.ClientSecret, name, teams_app_id: id, expires: expiry() };
    const saved = await save({ c, own, T, account, login, bot, say, tries });
    if (saved !== 0) return saved;
    const missed = [];
    const more = (args) => { if (cli([...args, '--json'], { quiet: true }).status !== 0) missed.push(`teams ${args.join(' ')}`); };
    if (made.data.socketMode !== true) more(['app', 'update', id, '--messaging-mode', 'socket']);
    more(['--yes', 'app', 'manifest', 'update', id, '--set-json', 'bots[0].supportsFiles=true']);
    if (all) for (const p of ['ChatMessage.Read.Chat', 'ChannelMessage.Read.Group']) more(['app', 'rsc', 'add', id, p]);
    if (missed.length) say(T.missed(missed.join('\n  ')));
    say(T.install(`https://teams.microsoft.com/l/app/${id}?installAppPackage=true&appTenantId=${login.tenant_id}`));
    say(T.next(commandOf(NET, 'owner', account)));
    return 0;
  });
}

/** Another secret for the same bot. The old one goes on working until it ends, or until it is deleted in Microsoft Entra. */
export async function stepRenew({ dir, account = DEFAULT_ACCOUNT, ask, say = console.log, cli = runCli, bot, tries = 12 } = {}) {
  const { c, own, T } = contextOf(NET, dir, account);
  const login = NET.ready(own);
  if (!login?.teams_app_id) { say(login ? T.renewByHand : T.none(commandOf(NET, 'register', account))); return 2; }
  return withLogin({ T, yes: yesWith(ask, T), say, cli, tenant: login.tenant_id }, async () => {
    const file = path.join(own.session, 'teams-new.json');
    fs.rmSync(file, { force: true });
    const made = cli(['app', 'auth', 'secret', 'create', login.teams_app_id, '--env', file, '--json'], { quiet: true });
    const given = takeSecret(file);
    if (!given?.ClientSecret) { say(T.notMade(made.data?.error?.message ?? null)); return 1; }
    return save({ c, own, T, account, login: { ...login, secret: given.ClientSecret, expires: expiry() }, bot, say, tries });
  });
}

/** Step by step in a terminal. `actions` is replaced in tests. */
export async function talk({ dir, account = DEFAULT_ACCOUNT, ask, say = console.log, actions = {} }) {
  const a = { registerBot: stepRegister, link: stepLink, wait: stepWait, test: stepTest, register: registerInAgents, ...actions };
  const { c, own, T } = contextOf(NET, dir, account);
  say(T.title);
  if (!NET.ready(own) || !readAccounts(c.contacts).accounts?.some((x) => x.alias === account)) {
    while (await a.registerBot({ dir, account, ask, say: quietWith(say, T) }) !== 0) if (!await yesWith(ask, T)(T.tryAgain)) return 1;
    await ask(T.installed);
  }
  return talkLinks(NET, { dir, account, ask, say, a });
}

async function main(args) {
  const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const [step, dir, account] = [value('--step'), value('--dir'), value('--account')];
  const { T } = contextOf(NET, dir, DEFAULT_ACCOUNT);
  // Anything else is refused without being repeated: it may be the secret.
  const known = ['--step', '--dir', '--account'];
  if (args.some((x, i) => !known.includes(x) && !known.includes(args[i - 1])) || (account !== undefined && !isAlias(account))) { console.error(T.unknownArg); return 2; }
  const terminal = process.stdin.isTTY && process.stdout.isTTY;
  if (!step) return terminal ? inTerminal(({ ask }) => talk({ dir, account, ask })) : stepCheck({ dir });
  if (step === 'check') return stepCheck({ dir });
  if (step === 'login') return stepLogin({ dir, account, input: await readStdin(5000) });
  if (['register', 'renew'].includes(step)) {
    if (!terminal) { console.error(T.onlyTerminal); return 2; }
    return inTerminal(({ ask }) => (step === 'register' ? stepRegister : stepRenew)({ dir, account, ask }));
  }
  if (step === 'owner') return stepLink({ dir, account });
  if (step === 'wait') return stepWait({ dir, account });
  if (['person', 'group'].includes(step)) {
    let asked = null;
    try { asked = JSON.parse(await readStdin(5000)); } catch { /* said below, with an example */ }
    return stepLink({ dir, account, kind: step, asked: asked ?? {} });
  }
  console.error('Steps: check, register, login, renew, owner, person, group, wait.');
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
