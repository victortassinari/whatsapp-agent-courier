/**
 * What each number in `contacts.json` is on WhatsApp. The server answers, never a guess: a Brazilian mobile number may be registered without
 * the ninth digit, and the two spellings could, in theory, belong to different people.
 *
 * The answers stay in `session/numbers.json`, next to the login, which already has the same numbers.
 */
import fs from 'node:fs';
import path from 'node:path';
import { sameNumber } from './contacts.mjs';
import { readJson, writeJson } from './files.mjs';

const VALID_FOR = 24 * 3_600_000;

export class Addresses {
  constructor({ dir, now = Date.now }) {
    Object.assign(this, { dir, now, file: path.join(dir, 'numbers.json') });
    this.list = readJson(this.file, {}) ?? {}; // { number as written: { canonical, at } }
    this.retryAt = 0;
    this.failures = 0;
  }

  /** The number as it is on WhatsApp; null if it is not there; undefined if not known yet. */
  canonical(number) { return this.list[number]?.canonical; }

  /**
   * Is `seen`, the number the server gave for the author, the registered one? true or false; null while only the ninth digit separates them
   * and the server has not answered yet. Always compares the whole number.
   */
  matches(seen, registered) {
    if (!seen || !registered) return false;
    if (seen === registered) return true;
    if (!sameNumber(seen, registered)) return seen === this.canonical(registered);
    const canonical = this.canonical(registered);
    return canonical === undefined ? null : canonical === seen;
  }

  /** Asks the server about the numbers that are missing or expired. If it fails, it tries again later, and what was known stays valid. */
  async refresh(engine, numbers) {
    if (this.now() < this.retryAt) return;
    const missing = numbers.filter((n) => !(this.now() - this.list[n]?.at < VALID_FOR));
    if (!missing.length) return;
    try {
      for (const n of missing) this.list[n] = { canonical: await engine.checkNumber(n), at: this.now() };
      this.failures = 0;
      // A number that left contacts.json is not kept.
      this.list = Object.fromEntries(Object.entries(this.list).filter(([n]) => numbers.includes(n)));
      fs.mkdirSync(this.dir, { recursive: true });
      writeJson(this.file, this.list);
    } catch (e) {
      this.failures = Math.min(this.failures + 1, 5);
      this.retryAt = this.now() + 5000 * 3 ** (this.failures - 1);
      throw e;
    }
  }
}
