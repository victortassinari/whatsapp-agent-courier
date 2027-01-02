/**
 * All the accounts of the courier, in one process: one service for each, over the same queue. An account that fails, or has no login, does not
 * hold up the others. The list comes from `contacts.json` and is read again all the time: an account added or removed there starts or stops by
 * itself.
 */
import { BackupNotice } from './backup.mjs';
import { MAIN_ACCOUNT, readAccounts } from './contacts.mjs';
import { Engine } from './engine.mjs';
import { accountPaths, readJson, writeJson } from './files.mjs';
import { readConfig } from './rules.mjs';
import { Service, readReceipts } from './service.mjs';
import { Teams } from './teamschannel.mjs';
import { Telegram } from './telegram.mjs';

export class Hub {
  /**
   * @param {{ c: object, log: Function, notify: Function, say?: Function, package?: object, telegram?: object, teams?: object, step?: number, account?: string,
   *   pair?: boolean, saveTarget?: boolean, onCode?: Function, backup?: object }} o
   * `package`, `telegram` and `teams` (options of the channels) and `backup` (times of the notice) are replaced in tests. `pair`, `saveTarget` and `onCode` are for `account` only.
   */
  constructor({ c, log, notify, say = console.log, package: pkg, telegram = {}, teams = {}, step = 1500, account = MAIN_ACCOUNT, onCode = null, backup = {}, ...asked }) {
    Object.assign(this, { c, log, notify, say, package: pkg, telegram, teams, step, account, onCode, asked });
    this.running = new Map(); // alias -> { service, done, network }
    this.listed = []; // aliases of the file: one that is still starting, or down for a moment, keeps what is in the queue for it
    this.shared = { receipts: readReceipts(c), live: () => [...new Set([...this.listed, ...this.running.keys()])] };
    this.states = new Map();
    this.before = readJson(c.state, {});
    this.exitCode = 0;
    this.stopping = false;
    this.backup = new BackupNotice({
      c, log, config: () => readConfig(readJson(c.config)), listed: () => this.listed, receipts: () => this.shared.receipts,
      accounts: () => [...this.running].map(([alias, { service }]) => ({ alias, primary: alias === this.primary, service })), ...backup,
    });
  }

  /** Starts what is missing and stops what left the file. With a bad file, what is running goes on. */
  #sync() {
    const { accounts, reason } = readAccounts(this.c.contacts);
    // With no list at all, the main one starts anyway: it is what says that contacts.json is missing.
    const list = accounts ?? (this.running.size ? null : [{ alias: MAIN_ACCOUNT, network: 'whatsapp', primary: true }]);
    if (!list) return;
    if (reason !== this.reason) { this.reason = reason; this.log('accounts', { count: list.length, ...(reason ? { reason } : {}) }); }
    this.primary = list.find((a) => a.primary)?.alias;
    this.listed = list.map((a) => a.alias);
    for (const [alias, x] of this.running) {
      const now = list.find((a) => a.alias === alias);
      if (now?.network === x.network) continue;
      x.removed = true;
      x.service.finish();
    }
    for (const a of list) {
      if (this.running.has(a.alias)) continue;
      try { this.#start(a); } catch (e) { this.log('account_failed', { account: a.alias, code: e?.code ?? e?.name ?? 'unknown' }); }
    }
  }

  #start({ alias, network }) {
    const c = accountPaths(this.c, alias);
    // With more than one account, whoever reads needs to know which one is speaking.
    const named = (text) => (this.running.size > 1 ? `[${alias}] ${text}` : text);
    const log = (event, fields = {}) => this.log(event, alias === MAIN_ACCOUNT ? fields : { account: alias, ...fields });
    const engine = network === 'telegram' ? new Telegram({ file: c.bot, log, ...this.telegram }) : network === 'teams' ? new Teams({ file: c.teams, log, ...this.teams })
      : new Engine({ dir: c.session, log, package: this.package });
    const asked = alias === this.account ? this.asked : {};
    if (alias === this.account) this.asked = {}; // only the first time
    const service = new Service({
      c, engine, log, account: alias, shared: this.shared, say: (t) => this.say(named(t)), notify: (title, text) => this.notify(title, named(text)),
      before: this.before.accounts?.find((x) => x.alias === alias) ?? (alias === MAIN_ACCOUNT ? this.before : {}),
      save: (state) => { this.states.set(alias, state); this.#save(); }, onStop: () => this.finish(), ...asked, onCode: asked.pair ? this.onCode : null,
    });
    const x = { service, network };
    this.running.set(alias, x);
    x.done = service.run({ step: this.step })
      .catch((e) => { this.log('account_failed', { account: alias, code: e?.code ?? e?.name ?? 'unknown' }); return 1; })
      .then((code) => {
        this.running.delete(alias);
        // Whoever left the file leaves the state. If it stopped by itself (a pairing code that expired), the others go on, and it starts again.
        if (x.removed && !this.stopping) { this.states.delete(alias); this.#save(); }
        if (!this.running.size && !x.removed) { this.stopping = true; this.exitCode = code; }
        this.wake?.();
      });
  }

  /** `state.json`: the primary account's fields at the top, as with a single one, all the conversations, and what is of each one in `accounts`. */
  #save() {
    const list = [...this.states];
    const [, top] = list.find(([alias]) => alias === this.primary) ?? list[0];
    writeJson(this.c.state, {
      ...top,
      conversations: list.flatMap(([alias, s]) => s.conversations.map((x) => (alias === MAIN_ACCOUNT ? x : { ...x, account: alias }))),
      accounts: list.map(([alias, s]) => ({
        alias, network: s.network, primary: alias === this.primary, names: s.names, heartbeat: s.heartbeat, connection: s.connection, everConnected: s.everConnected, paired: s.paired,
        sentToday: s.sentToday, lastSent: s.lastSent, problem: s.problem, guests: s.guests,
      })),
    });
  }

  /** Runs until someone asks it to stop. Returns the exit code. */
  async run() {
    while (!this.stopping) {
      try { this.#sync(); } catch (e) { this.log('passing_failure', { where: 'accounts', code: e?.code ?? e?.name ?? 'unknown' }); }
      if (!this.stopping && !this.reason) this.backup.look(); // with a bad file there is no telling which accounts exist
      await new Promise((r) => { const t = setTimeout(r, this.step); this.wake = () => { clearTimeout(t); r(); }; });
    }
    await Promise.all([...this.running.values()].map((x) => x.done));
    return this.exitCode;
  }

  /** The owner asked: each account has a while to end the send in progress. */
  finish() {
    this.stopping = true;
    for (const x of this.running.values()) x.service.finish();
    this.wake?.();
  }

  /** The system asked, or the terminal closed: every account closes its connection now, even one that was finishing. */
  stop() {
    this.stopping = true;
    for (const x of this.running.values()) x.service.stop();
    this.wake?.();
  }
}
