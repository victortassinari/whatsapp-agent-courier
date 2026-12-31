/**
 * One account of the courier lost its connection: the owner is told through another one, and told when it is back. Off with a single account.
 *
 * Time counts only while the courier is running and the computer is awake. What was announced, and what still has to be said, stays on disk: a
 * restart in the middle neither repeats a notice nor loses it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readOrFail, writeJson } from './files.mjs';
import { locale } from './locales.mjs';
import { inQuietHours, localDay } from './rules.mjs';
import { noticeId } from './service.mjs';

/** Without a connection for this long in a row, it is an outage. */
const DOWN = 5 * 60_000;
/** Connected for this long in a row, it is back. */
const UP = 60_000;
/** An account that comes and goes is announced once in this time: one notice that it is out, and one that it is back. */
const PAIR = 30 * 60_000;
/** Nobody looked for this long: the computer slept. Whatever was counting starts again. */
const GAP = 30_000;
/** A notice that the account chosen for it does not manage to send goes through another one after this long. */
const STUCK_FOR = 2 * 60_000;
const STUCK = ['send_problem', 'bot_blocked', 'bot_not_started', 'number_not_on_whatsapp'];
/** Later than this, that an account was out is not news anymore. */
const OLD = 24 * 3_600_000;
/** After a failure of the disk. */
const RETRY = 60_000;

/** 14:05, with the day when it is not today. */
function timeOf(at, now, language) {
  const d = new Date(at);
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (localDay(d) === localDay(new Date(now))) return time;
  return `${d.toLocaleDateString(language === 'pt-BR' ? 'pt-BR' : 'en-US', language === 'pt-BR' ? { day: '2-digit', month: '2-digit' } : { day: 'numeric', month: 'short' })}, ${time}`;
}

export class BackupNotice {
  /**
   * @param {{ c: object, log: Function, config: () => object, listed: () => string[], accounts: () => object[], receipts: () => object[], now?: () => number, down?: number, up?: number }} o
   * `listed`: the aliases in `contacts.json`. `accounts`: the ones running, `{ alias, primary, service }`. `down` and `up` are for tests.
   */
  constructor({ c, log, config, listed, accounts, receipts, now = Date.now, down = DOWN, up = UP }) {
    Object.assign(this, { c, log, config, listed, accounts, receipts, now, down, up });
    this.timers = new Map(); // alias -> { since, down, upSince, up, waiting }: only what is happening now
    this.retryAt = 0;
    /**
     * alias -> { from, to, waiting, announced, last, before, note, tried }. `from`: when the outage started; without it there is none to talk about.
     * `to`: when it ended. `last`: when the last pair of notices started. `note`: `{ id, via, at }`, the notice still in the queue.
     */
    this.records = null;
  }

  /** Called all the time. Never throws. */
  look() {
    const now = this.now();
    const passed = now - (this.lastLook ?? now);
    this.lastLook = now;
    const step = { now, passed, gap: passed < 0 || passed > GAP };
    try {
      const listed = this.listed();
      const config = this.config();
      const on = config.backupNotice && listed.length > 1;
      const accounts = on ? this.accounts().map((a) => ({ ...a, health: a.service.health })) : [];
      if (!on) this.timers.clear();
      // First the time of all of them: whether one may speak depends on how the others are.
      for (const a of accounts) this.#count(a, step);
      if (now < this.retryAt) return;
      this.records ??= readOrFail(this.c.backupNotice, {}) ?? {};
      const kept = Object.entries(this.records).filter(([a]) => on && listed.includes(a));
      if (kept.length < Object.keys(this.records).length) this.#save(Object.fromEntries(kept));
      for (const a of accounts) if (!a.health.ignored) this.#follow(a, accounts, config, now);
    } catch (e) {
      this.retryAt = now + RETRY;
      this.log('passing_failure', { where: 'backup_notice', code: e?.code ?? e?.name ?? 'unknown' });
    }
  }

  /** The file first: if the disk refuses it, nothing changed. */
  #save(records) {
    writeJson(this.c.backupNotice, records);
    this.records = records;
  }

  #set(alias, changes) {
    this.#save({ ...this.records, [alias]: { ...this.records[alias], ...changes } });
    return this.records[alias];
  }

  /** The outage is over and said, or not worth saying: only the time of the last pair stays. */
  #close(alias) { this.#save({ ...this.records, [alias]: { last: this.records[alias]?.last ?? 0 } }); }

  #count({ alias, health }, { now, passed, gap }) {
    if (health.ignored) { this.timers.delete(alias); return; }
    const t = this.timers.get(alias) ?? { since: null, down: 0, upSince: null, up: 0, waiting: 0 };
    this.timers.set(alias, t);
    if (health.connected) {
      Object.assign(t, { since: null, down: 0 });
      if (t.upSince === null) Object.assign(t, { upSince: now, up: 0 }); else t.up = gap ? 0 : t.up + passed;
      return;
    }
    Object.assign(t, { upSince: null, up: 0, waiting: health.waiting });
    if (t.since === null || gap) Object.assign(t, { since: now, down: 0 }); else if (!health.starting) t.down += passed;
  }

  #follow(a, accounts, config, now) {
    const { alias, health } = a;
    const t = this.timers.get(alias);
    let r = this.records[alias] ?? {};
    if (r.note) r = this.#noteOf(a, accounts, now);
    if (r.note) return;
    // One that dropped again before the owner heard it was back: from here on it is about this new time.
    if (!health.connected && t.down >= this.down && (!r.from || r.to)) r = this.#set(alias, { from: t.since, to: null, tried: [] });
    if (health.connected && t.up >= this.up && r.from && !r.to) r = this.#set(alias, { to: t.upSince, waiting: t.waiting, tried: [] });
    if (!r.from || inQuietHours(config.quietHours, new Date(now))) return;
    const recent = now - (r.last ?? 0) < PAIR;
    if (!r.to) {
      if (!r.announced && !recent && !health.connected) this.#tell(a, this.#speaker(a, accounts, r), config, now);
    } else if ((recent && !r.announced) || now - r.to > OLD) this.#close(alias);
    else if (health.connected) this.#tell(a, this.#speaker(a, accounts, r), config, now);
  }

  /** Who tells: about being back, the account itself; otherwise the default one first. One that has just connected may be followed by the others. */
  #speaker(a, accounts, { to, tried = [] }) {
    const able = accounts.filter((x) => x.health.reachesOwner && !x.health.ignored && !tried.includes(x.alias) && this.timers.get(x.alias).up >= this.up && (to || x !== a));
    return (to && able.find((x) => x === a)) || able.find((x) => x.primary) || able[0] || null;
  }

  #tell(a, speaker, config, now) {
    if (!speaker) return;
    const r = this.records[a.alias];
    const { language } = config;
    const L = locale(language).backup;
    const { network } = a.health;
    const of = { account: a.alias, network, from: timeOf(r.from, now, language), to: r.to && timeOf(r.to, now, language) };
    const waiting = r.to ? r.waiting : a.health.waiting;
    const lines = !r.to ? [L.down(of), a.health.reason, waiting && L.waiting(waiting)]
      : speaker.alias === a.alias ? [L.backHere(of), waiting && L.waitedHere(waiting)] : [L.backThere(of), waiting && L.waitedThere(waiting)];
    const id = noticeId(now);
    // Written down before it goes to the queue. If the courier ends between the two, #noteOf sees that it never got there.
    this.#set(a.alias, { note: { id, via: speaker.alias, at: now }, announced: r.announced || !r.to, last: r.announced ? r.last : now, before: r.announced ? r.before : r.last ?? 0 });
    speaker.service.tellOwner(lines.filter(Boolean).join('\n'), { project: 'connection', account: speaker.alias }, id);
    this.log('backup_notice', { about: a.alias, via: speaker.alias, back: !!r.to });
  }

  /** How the notice in the queue is doing. Taken back if it is not true anymore or cannot go out, so that it does not arrive as old news. */
  #noteOf(a, accounts, now) {
    const { alias, health } = a;
    const r = this.records[alias];
    const { id, via, at } = r.note;
    const receipt = this.receipts().find((x) => x.id === id);
    // One that is leaving may still go back to the queue. Without an answer for long, it may have arrived: it is not repeated.
    const leaving = receipt?.state === 'sending' && now - (receipt.triedAt ?? at) < STUCK_FOR;
    if (receipt && receipt.state !== 'queued' && !leaving) {
      if (r.to) this.#close(alias); else this.#set(alias, { note: null });
      return this.records[alias];
    }
    const speaker = accounts.find((x) => x.alias === via);
    const lost = !receipt && !fs.existsSync(path.join(this.c.outbox, `${id}.json`));
    const tried = [...(r.tried ?? []), via];
    const stuck = STUCK.includes(receipt?.reason) && now - at > STUCK_FOR && !!this.#speaker(a, accounts, { ...r, tried });
    const untrue = !r.to && health.connected;
    if (!lost && !(speaker && (stuck || untrue || !speaker.health.connected) && speaker.service.withdraw(id))) return r;
    return this.#set(alias, { note: null, ...(stuck ? { tried } : {}), ...(r.to && r.announced ? {} : { announced: false, last: r.before }) });
  }
}
