/**
 * The WhatsApp login on disk. The Baileys documentation advises against `useMultiFileAuthState` in real use and points to
 * `useSqliteAuthState`: a SQLite database, with each write in a single transaction. Here it uses Node's own SQLite.
 *
 * Nothing is deleted: a damaged database or an old login are set aside, under another name.
 */
import { useSqliteAuthState } from 'baileys';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MAIN = 'login.db';
const COPY = 'login.copy.db';
/** SQLite codes that mean "the file is damaged". The others (busy, no access) are passing. */
const DAMAGED = [11, 26];

/** Moves a database out of the way without deleting it, with the two files SQLite leaves next to it. */
function setAside(folder, name, reason) {
  const base = path.join(folder, name);
  const next = path.join(folder, `${reason}-${Date.now()}-${name}`);
  for (const suffix of ['', '-wal', '-shm']) if (fs.existsSync(base + suffix)) fs.renameSync(base + suffix, next + suffix);
}

/** Opens a login database; null if it is damaged. A passing failure (busy file) goes up to the caller. */
async function open(file) {
  let db;
  try {
    db = new DatabaseSync(file);
    if (Object.values(db.prepare('PRAGMA quick_check(1)').get())[0] !== 'ok') { db.close(); return null; }
    const r = await useSqliteAuthState({ database: db });
    // The package default may lose the last write on a power failure; this way each one really reaches the disk.
    db.exec('PRAGMA synchronous = FULL');
    return { ...r, db };
  } catch (e) {
    try { db?.close(); } catch { /* already closed */ }
    if (DAMAGED.includes(e.errcode & 0xff) || e instanceof SyntaxError) return null;
    throw e;
  }
}

/** Only after pairing does the server sign the account. `creds.me` does not count: it is already written when asking for the code. */
const isPaired = (r) => !!r?.state.creds.account;

/** Sets aside the current login and the copy, to pair again from scratch. */
export function setAsideOldSession(folder) {
  for (const name of [MAIN, COPY]) setAside(folder, name, 'old');
}

/**
 * Opens the login. If the database got damaged or vanished and there is a copy with a login, uses the copy.
 * @returns {Promise<{ state: object, saveCreds: Function, paired: () => boolean, copy: () => void, close: () => void, restored: boolean }>}
 */
export async function openSession(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const main = path.join(folder, MAIN);
  const copy = path.join(folder, COPY);
  const existed = fs.existsSync(main);
  let r = await open(main);
  let restored = false;
  if (!isPaired(r) && fs.existsSync(copy)) {
    // Checks the copy in a copy of it, so the only one left is never touched.
    const trial = path.join(folder, `trial-${process.pid}.db`);
    fs.copyFileSync(copy, trial);
    const p = await open(trial);
    const good = isPaired(p);
    p?.close();
    if (good) {
      r?.close();
      setAside(folder, MAIN, 'damaged');
      fs.renameSync(trial, main);
      r = await open(main);
      restored = true;
    }
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(trial + suffix, { force: true });
  }
  if (!r) {
    if (existed) setAside(folder, MAIN, 'damaged');
    r = await open(main);
  }
  const { db } = r;
  let open_ = true;
  return {
    state: r.state,
    saveCreds: async () => { if (open_) await r.saveCreds(); },
    paired: () => isPaired(r),
    restored,
    /** Whole and consistent copy, checked before taking the place of the previous one. Only a valid login gets a copy. */
    copy() {
      if (!open_ || !isPaired(r)) return;
      const tmp = `${copy}.${process.pid}.tmp`;
      fs.rmSync(tmp, { force: true });
      db.prepare('VACUUM INTO ?').run(tmp);
      const checked = new DatabaseSync(tmp);
      const ok = Object.values(checked.prepare('PRAGMA quick_check(1)').get())[0] === 'ok';
      checked.close();
      if (!ok) { fs.rmSync(tmp, { force: true }); throw new Error('damaged copy'); }
      const fd = fs.openSync(tmp, 'r+');
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, copy);
    },
    close() {
      if (!open_) return;
      open_ = false;
      r.close();
    },
  };
}
