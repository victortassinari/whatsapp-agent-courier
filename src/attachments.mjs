/** Files going out and coming in: clean name, type, limits and where to keep them. Nothing here opens or runs a file. */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { findSecret } from './secrets.mjs';

const RULES = JSON.parse(fs.readFileSync(new URL('../shared/files.json', import.meta.url), 'utf8'));
const REFUSED_NAMES = RULES.refusedNames.map((r) => new RegExp(r, 'i'));
const MB = 1024 * 1024;

const MIMES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  mp4: 'video/mp4', mov: 'video/quicktime', '3gp': 'video/3gpp', m4v: 'video/x-m4v', webm: 'video/webm',
  ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav',
  pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', md: 'text/markdown', json: 'application/json', zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export const extension = (name) => path.extname(name).slice(1).toLowerCase();
/** The file's type, judged only by the extension in its name. */
export const mimeOf = (name) => MIMES[extension(name)] ?? 'application/octet-stream';

/** 'image', 'video' or 'document': how the file goes to WhatsApp. */
export function sendingKind(name, asDocument = false) {
  if (asDocument) return 'document';
  const e = extension(name);
  return Object.keys(RULES.media).find((k) => RULES.media[k].includes(e)) ?? 'document';
}

/** File limits in force, in bytes (except `perRequest`). */
export function fileLimits(raw) {
  const r = {};
  for (const [k, limit] of Object.entries(RULES.limits)) {
    const v = raw?.files?.[k];
    r[k] = (Number.isFinite(v) ? Math.min(limit.max, Math.max(1, v)) : limit.default) * (k === 'perRequest' ? 1 : MB);
  }
  return r;
}

/** A name that looks like a secret. */
export const isRefusedName = (name) => [name, name.replace(/[. ]+$/, '')].some((n) => REFUSED_NAMES.some((r) => r.test(n)));

/**
 * A harmless file name: no folder, no control character (including the one that reverses text and disguises the extension), no name reserved
 * by Windows, and a limited size.
 */
export function cleanName(raw, fallback = 'file') {
  let n = String(raw ?? '').normalize('NFC').replace(/[\p{Cc}\p{Cf}]/gu, '').split(/[\\/]/).at(-1);
  n = n.replace(/[<>:"|?*]/g, '_').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '');
  // Counts whole characters, like Python: an emoji must not be cut in half.
  const ext = [...path.extname(n)].slice(0, 12).join('');
  let base = [...(ext ? n.slice(0, -path.extname(n).length) : n)].slice(0, 80).join('').trim();
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(base)) base = `_${base}`;
  return base ? base + ext : fallback + ext;
}

/** Checks the temporary copy before sending. Returns the reason for refusing it, or null. */
export function checkCopy(file, { name, size, asDocument }, limits, { noFilter = false } = {}) {
  if (name !== cleanName(name)) return 'unreadable_request';
  if (isRefusedName(name)) return 'secret: credential file name';
  let info;
  // Only "does not exist" is final; a busy file is a passing failure, and the caller tries again.
  try { info = fs.lstatSync(file); } catch (e) { if (e.code === 'ENOENT') return 'file_missing'; throw e; }
  if (!info.isFile() || info.size !== size) return 'unreadable_request';
  if (!info.size) return 'file_empty';
  if (info.size > (sendingKind(name, asDocument) === 'document' ? limits.documentMB : limits.mediaMB)) return 'file_too_large';
  // Second content check, only for text that fits in memory; the full one is in the client.
  if (info.size <= 5 * MB) {
    const b = fs.readFileSync(file);
    if (!b.includes(0)) {
      const s = findSecret(b.toString('utf8'), { file: true, noFilter });
      if (s) return `secret: ${s}`;
    }
  }
  return null;
}

/** Does it start like an Ogg/Opus audio, the only format of a voice message? */
export function isVoice(file) {
  const b = Buffer.alloc(512);
  const f = fs.openSync(file, 'r');
  try { fs.readSync(f, b, 0, b.length, 0); } finally { fs.closeSync(f); }
  return b.toString('latin1', 0, 4) === 'OggS' && b.includes('OpusHead');
}

/** Is the copy still, byte by byte, the one the client checked? Returns the reason for refusing it, or null. */
export async function checkDigest(file, { size, sha256 }) {
  const digest = createHash('sha256');
  let read = 0;
  try {
    if (!fs.lstatSync(file).isFile()) return 'file_changed';
    for await (const chunk of fs.createReadStream(file, { highWaterMark: 4 * MB })) { digest.update(chunk); read += chunk.length; }
  } catch (e) {
    if (e.code === 'ENOENT') return 'file_missing';
    throw e;
  }
  return read === size && digest.digest('hex') === sha256 ? null : 'file_changed';
}

/**
 * The name a received file is kept with. The sender chooses it, and an agent may put the path in a command line: only letters, numbers, space and
 * `. _ - + , @ ( )` stay, so no name closes a quote or calls another command in any shell. Files going out keep the name they have.
 */
const shellSafe = (name) => name.replace(/[^\p{L}\p{M}\p{N} ._+,@()-]/gu, '_');

const TYPES = [['image/', 'photo'], ['video/', 'video'], ['audio/', 'audio']];

/**
 * Keeps a received file in `received/YYYY-MM-DD/`, named `Type - WhatsApp (YYYY-MM-DD) - NN name.ext` (or `Telegram`), never overwriting. The start of the name
 * keeps it from being one reserved by Windows, and the number, from being one that already exists. Marks the file as
 * coming from the internet, so Windows warns before opening it.
 */
export function keepReceived(temporary, suggested, { received, day, label = 'WhatsApp' }) {
  const name = shellSafe(cleanName(suggested));
  const mime = mimeOf(name);
  const type = TYPES.find(([p]) => mime.startsWith(p))?.[1] ?? 'document';
  const folder = path.join(received, day);
  fs.mkdirSync(folder, { recursive: true });
  for (let n = 1; n < 10_000; n++) {
    const number = `(${day}) - ${String(n).padStart(2, '0')} `;
    const final = `${type[0].toUpperCase()}${type.slice(1)} - ${label} ${number}${name}`;
    // The number belongs to the whole day: if any file already has it, move on to the next.
    if (fs.readdirSync(folder).some((x) => x.includes(number))) continue;
    const target = path.join(folder, final);
    if (path.dirname(path.resolve(target)) !== path.resolve(folder)) throw new Error('name outside the folder');
    try {
      fs.copyFileSync(temporary, target, fs.constants.COPYFILE_EXCL);
    } catch (e) {
      if (e.code === 'EEXIST') continue;
      fs.rmSync(target, { force: true });
      throw e;
    }
    // Only on Windows: elsewhere this would create an ordinary file next to it.
    if (process.platform === 'win32') try { fs.writeFileSync(`${target}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n'); } catch { /* a disk without this feature */ }
    return { type, mime, size: fs.statSync(target).size, file: `${day}/${final}` };
  }
  throw new Error('folder full');
}
