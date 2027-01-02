/**
 * The exchange folder and atomic writes.
 *
 * The rule that prevents races: each file has a single owner. The client writes `outbox/`, `attachments/`, `read/`, `listeners/`,
 * `commands/` and `voice-usage.json`; the courier writes everything else. Nobody edits the other side's files, only reads or deletes them.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Name of the data folder, in the user's home. */
export const DATA_FOLDER = '.whatsapp-agent-courier';

/** The data folder: `COURIER_DIR`, or one in the user's home, outside the repository. `data_dir`, in the client, has the same rule. */
export function defaultDir(home = os.homedir(), fixed = process.env.COURIER_DIR) {
  return fixed?.trim() ? path.resolve(fixed.trim()) : path.join(home, DATA_FOLDER);
}

/** The account that lives in the root of the folder. Same value as `MAIN_ACCOUNT`, in contacts.mjs. */
const MAIN = 'whatsapp';

/** Builds the paths the courier uses and creates the folders (the login folder is created only by the engine). */
export function paths(dir = defaultDir()) {
  const c = {
    dir,
    // The WhatsApp login (the account keys). Only the courier touches it.
    session: path.join(dir, 'session'),
    // Messages written as soon as they arrive, before anything else, waiting to be delivered.
    incoming: path.join(dir, 'incoming'),
    outbox: path.join(dir, 'outbox'),
    receipts: path.join(dir, 'receipts'),
    replies: path.join(dir, 'replies'),
    // Messages with audio, already downloaded, waiting for the transcript before going to `replies/`.
    transcribe: path.join(dir, 'transcribe'),
    read: path.join(dir, 'read'),
    // One file per agent that is (or was) listening for messages.
    listeners: path.join(dir, 'listeners'),
    // Temporary copies of what is going out (one folder per request), and files that arrived.
    attachments: path.join(dir, 'attachments'),
    received: path.join(dir, 'received'),
    commands: path.join(dir, 'commands'),
    // One file per message that an agent read or finished, until its reaction goes out. The client writes it.
    reactions: path.join(dir, 'reactions'),
    state: path.join(dir, 'state.json'),
    config: path.join(dir, 'config.json'),
    counter: path.join(dir, 'counter.json'),
    pairing: path.join(dir, 'pairing.json'),
    // Digests of the last messages delivered, so none is delivered twice.
    seen: path.join(dir, 'seen.json'),
    // The answer to `npm run groups`, deleted as soon as it is shown.
    groups: path.join(dir, 'groups.json'),
    // The answer to `npm run create-group`, deleted as soon as it is read.
    groupCreated: path.join(dir, 'group-created.json'),
    // The answer to `npm run add-members`, with aliases only, deleted as soon as it is read.
    membersAdded: path.join(dir, 'members-added.json'),
    // The answer to `npm run make-admin`, deleted as soon as it is read.
    adminMade: path.join(dir, 'admin-made.json'),
    // The answers to `npm run group-picture` and `npm run group-invite`, deleted as soon as they are read: the second has a link that lets anybody in.
    pictureSet: path.join(dir, 'picture-set.json'),
    groupInvite: path.join(dir, 'group-invite.json'),
    // Where each of the last messages delivered came from, by its id, so an answer can quote it. Addresses only, never the text.
    quotes: path.join(dir, 'quotes.json'),
    // What people who are not registered wrote, apart from `replies/`, so only `listen --account` sees it. It only exists if some account takes guests.
    guestReplies: path.join(dir, 'guest-replies'),
    guests: path.join(dir, 'guests.json'),
    // Who agents asked to write to, waiting for the owner's yes: number and first message.
    contactRequests: path.join(dir, 'contact-requests.json'),
    // Which account is out, since when, and what the owner already heard about it. Aliases and times only.
    backupNotice: path.join(dir, 'backup-notice.json'),
    contacts: path.join(dir, 'contacts.json'),
    // The voice key, written by the owner, and what the voice cost. Only the client opens them; here, only the migration carries them along.
    voice: path.join(dir, 'voice.env'),
    voiceUsage: path.join(dir, 'voice-usage.json'),
    stopped: path.join(dir, 'stopped-by-owner'),
    diagnosis: path.join(dir, 'diagnosis.json'),
    lock: path.join(dir, 'lock.json'),
    // The pairing code, only while the setup assistant is waiting for it.
    code: path.join(dir, 'code.json'),
    log: path.join(dir, 'courier.log'),
  };
  fs.mkdirSync(dir, { recursive: true });
  // Only the user can read it: the login and the numbers live there. On Windows, the user's home is already like that.
  if (process.platform !== 'win32') try { fs.chmodSync(dir, 0o700); } catch { /* a disk without permissions, like the Windows one seen from WSL */ }
  for (const d of [c.outbox, c.receipts, c.replies, c.transcribe, c.read, c.listeners, c.commands, c.reactions, c.attachments, c.received, c.incoming]) fs.mkdirSync(d, { recursive: true });
  return c;
}

/**
 * The paths of one account. The main one uses the folder as it always was; each other keeps its login, its counters and its incoming messages
 * in `accounts/<alias>/`. The queue, the receipts, the replies and the settings are the same for all.
 */
export function accountPaths(c, alias) {
  if (alias === MAIN) return { ...c, bot: path.join(c.session, 'bot.json'), teams: path.join(c.session, 'teams.json'), link: path.join(c.dir, 'link.json'), linked: path.join(c.dir, 'linked.json') };
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(alias)) throw new Error('invalid account alias'); // it becomes a folder name
  const dir = path.join(c.dir, 'accounts', alias);
  const own = {
    session: path.join(dir, 'session'), incoming: path.join(dir, 'incoming'), transcribe: path.join(dir, 'transcribe'), commands: path.join(dir, 'commands'),
    counter: path.join(dir, 'counter.json'), pairing: path.join(dir, 'pairing.json'), seen: path.join(dir, 'seen.json'), code: path.join(dir, 'code.json'),
    groups: path.join(dir, 'groups.json'), groupCreated: path.join(dir, 'group-created.json'), membersAdded: path.join(dir, 'members-added.json'),
    adminMade: path.join(dir, 'admin-made.json'), pictureSet: path.join(dir, 'picture-set.json'), groupInvite: path.join(dir, 'group-invite.json'),
    diagnosis: path.join(dir, 'diagnosis.json'), quotes: path.join(dir, 'quotes.json'), guests: path.join(dir, 'guests.json'),
    // The Telegram bot token, which is the whole login of that account. Only the setup writes it, and only the courier reads it.
    bot: path.join(dir, 'session', 'bot.json'),
    // The login of the Teams bot, with its secret. The same goes for it.
    teams: path.join(dir, 'session', 'teams.json'),
    // The one-time code somebody has to send to the bot, and how it ended.
    link: path.join(dir, 'link.json'), linked: path.join(dir, 'linked.json'),
  };
  for (const d of [own.session, own.incoming, own.transcribe, own.commands]) fs.mkdirSync(d, { recursive: true });
  return { ...c, ...own, accountDir: dir };
}

/** Next to `bot.json`: the first bot of the account. The messages of any other carry its id, because each bot counts them from the start. */
export const FIRST_BOT = 'first-bot.json';

/** A short synchronous pause, only to retry a file swap refused by Windows. */
function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Writes JSON through a temporary file and a rename, so nobody reads half of it.
 * On Windows the rename fails while another process has the file open, hence the retries.
 */
export function writeJson(target, data, mode = 0o666) {
  const tmp = `${target}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1), { encoding: 'utf8', mode });
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, target);
      return;
    } catch (error) {
      if (i >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) {
        fs.rmSync(tmp, { force: true });
        throw error;
      }
      pause(25);
    }
  }
}

/** Another process (or the antivirus) has the file open: it goes away by itself. */
const BUSY = ['EPERM', 'EACCES', 'EBUSY', 'EMFILE', 'ENFILE'];

/**
 * Reads JSON and says how it went: `{ data }`, `{ missing: true }`, `{ damaged: true }` or `{ busy: code }`.
 * Retries while the file is busy, for up to `attempts` x 25 ms.
 */
export function readWithStatus(file, attempts = 8) {
  for (let i = 1; ; i++) {
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return { missing: true };
      if (BUSY.includes(e.code) && i < attempts) { pause(25); continue; }
      return { busy: e.code ?? 'unknown' };
    }
    try { return { data: JSON.parse(raw.replace(/^\ufeff/, '')) }; } catch { return { damaged: true }; }
  }
}

/** Reads JSON; returns `fallback` if the file does not exist, is unreadable or does not open. */
export function readJson(file, fallback = null) {
  const r = readWithStatus(file);
  return 'data' in r ? r.data : fallback;
}

/** Like `readJson`, but fails when the file exists and does not open: for what must not be mistaken for "does not exist". */
export function readOrFail(file, fallback = null) {
  const r = readWithStatus(file, 20);
  if (r.busy) throw Object.assign(new Error('file busy'), { code: r.busy });
  return 'data' in r ? r.data : fallback;
}

/** Names of the `.json` files in a folder, in order (the name starts with the time). */
export function listJson(folder) {
  try {
    return fs.readdirSync(folder).filter((n) => n.endsWith('.json')).sort();
  } catch {
    return [];
  }
}

/**
 * Event log. It only takes an event code and short fields chosen by the caller: never pass message text, a contact's name or the whole
 * WhatsApp error.
 */
export function createLog(file, echo = false) {
  return (event, fields = {}) => {
    const extras = Object.entries(fields).map(([k, v]) => `${k}=${String(v).slice(0, 80)}`).join(' ');
    const line = `${new Date().toISOString()} ${event}${extras ? ` ${extras}` : ''}`;
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 1_000_000) fs.renameSync(file, `${file}.1`);
      fs.appendFileSync(file, `${line}\n`, 'utf8');
    } catch {
      // A log failure never takes the courier down.
    }
    if (echo) console.log(line);
  };
}

/** Ending of an incoming message whose file was damaged. It may hold the sender's address, so it expires like everything else. */
export const DAMAGED = '.damaged';

/**
 * Deletes old receipts, replies, read marks and damaged incoming messages, plus temporary files a crash left behind. It only looks at the
 * folders in the list and never goes down into them: the login and the received files are never included.
 */
export function cleanOld(c, days, now = Date.now()) {
  let deleted = 0;
  const clean = (folder, matches, maxAge) => {
    let names = [];
    try { names = fs.readdirSync(folder).filter(matches); } catch { /* next time */ }
    for (const name of names) {
      const file = path.join(folder, name);
      try {
        const info = fs.lstatSync(file);
        if (info.isFile() && now - info.mtimeMs > maxAge) { fs.rmSync(file); deleted++; }
      } catch { /* still in use, or already gone: next time */ }
    }
  };
  for (const folder of [c.receipts, c.replies, c.guestReplies, c.read, c.listeners]) clean(folder, (n) => n.endsWith('.json'), days * 86_400_000);
  clean(c.incoming, (n) => n.endsWith(DAMAGED), days * 86_400_000);
  for (const folder of [c.dir, ...(c.accountDir ? [c.accountDir, c.session] : []), c.outbox, c.receipts, c.replies, c.guestReplies, c.transcribe, c.read, c.listeners, c.incoming]) clean(folder, (n) => n.endsWith('.tmp'), 3_600_000);
  return deleted;
}
