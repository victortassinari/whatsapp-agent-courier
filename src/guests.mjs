/**
 * People who are not in `contacts.json` and talk to an account in private. Off by default; `guests` in the account turns it on.
 *
 * A guest is known by an alias made from their number and a secret that stays on this computer: the same person always has the same one, and
 * the alias does not give the number away. The number itself stays in `guests.json` only while they can still be answered.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { readJson, writeJson } from './files.mjs';
import { localDay } from './rules.mjs';

/** For how long after a guest's message it can be answered. */
export const ANSWER_WINDOW = 24 * 3_600_000;
/** For how long after a guest's message the answer does not wait for the end of the quiet hours. */
const JUST_WROTE = 3_600_000;
/** Longest text of a guest that reaches the agents. */
export const GUEST_TEXT = 4000;

/** The public name, which anyone can write as they like: without formatting, line breaks or anything that looks like a phone number. Null if nothing is left. */
export function cleanName(name) {
  const text = String(name ?? '').normalize('NFKC').replace(/[\p{Cc}\p{Cf}\p{Co}*_~`#[\]<>@]/gu, ' ').replace(/\+?\p{Nd}(?:[\s().-]*\p{Nd}){5,}/gu, ' ');
  return [...text.replace(/\s+/g, ' ').trim()].slice(0, 40).join('').trim() || null;
}

export class Guests {
  constructor({ file, account, now = Date.now, log = () => {} }) {
    Object.assign(this, { file, account, now, log, limits: null, retryAt: null });
    this.data = { secret: null, people: {}, ...readJson(file, {}) };
  }

  /** `limits`: `{ messages, people }` a day, or null when it is off. Off, the numbers are forgotten; the secret stays, so the aliases are the same later. */
  configure(limits) {
    this.limits = limits;
    this.#forget();
    if (this.retryAt !== null && this.now() >= this.retryAt) this.#save();
  }

  /** Never throws: a guest must not hold up the messages of the owner. What the disk refused counts in memory, and is written later. */
  #save() {
    if (this.retryAt !== null && this.now() < this.retryAt) return; // each refusal may take half a second of insisting
    try { writeJson(this.file, this.data, 0o600); this.retryAt = null; } catch (e) {
      if (this.retryAt === null) this.log('guests_not_saved', { code: e?.code ?? 'unknown' });
      this.retryAt = this.now() + 60_000;
    }
  }

  #forget() {
    const { people } = this.data;
    const old = Object.keys(people).filter((a) => !this.limits || (this.now() - people[a].last > ANSWER_WINDOW && people[a].day !== localDay(new Date(this.now()))));
    if (!old.length) return;
    for (const a of old) delete people[a];
    this.#save();
  }

  /** The alias of a number, or null when it is off. */
  aliasOf(number) {
    if (!this.limits) return null;
    if (!this.data.secret) { this.data.secret = randomBytes(32).toString('hex'); this.#save(); }
    return `guest-${createHmac('sha256', this.data.secret).update(`${this.account}|${number}`).digest('hex').slice(0, 12)}`;
  }

  /** The conversation of a guest who wrote lately, or null. */
  find(alias) {
    const p = this.limits && Object.hasOwn(this.data.people, alias ?? '') ? this.data.people[alias] : null;
    return p ? { alias, type: 'guest', number: p.number, label: p.label, participants: [] } : null;
  }

  justWrote(alias) { return this.now() - (this.data.people[alias]?.last ?? 0) < JUST_WROTE; }

  /** Counts one more message. Returns false if it is beyond what the day allows. */
  admit(alias, number, name) {
    const day = localDay(new Date(this.now()));
    const { people } = this.data;
    const p = people[alias];
    const count = p?.day === day ? p.count : 0;
    if (count >= this.limits.messages || (!count && Object.values(people).filter((x) => x.day === day).length >= this.limits.people)) return false;
    people[alias] = { number, label: cleanName(name) ?? p?.label ?? null, last: this.now(), day, count: count + 1 };
    this.#save();
    return true;
  }

  /** True once a day: it is time to tell the owner that messages are being left out. */
  firstRefusalToday() {
    const day = localDay(new Date(this.now()));
    if (this.data.told === day) return false;
    this.data.told = day;
    this.#save();
    return true;
  }
}
