/** Single instance: a lock file with the PID, which recovers when the owner died. */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { findProgram } from './programs.mjs';

/** Full path: by name alone, Windows would look in the current folder first. */
export const POWERSHELL = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

/** Does the process exist? (EPERM means it exists, but belongs to another user.) */
export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** Time when the process started (ms), or null if it could not be found out. */
export function processStart(pid) {
  try {
    if (process.platform !== 'win32') {
      const output = execFileSync(findProgram('ps') ?? '/bin/ps', ['-o', 'lstart=', '-p', String(Number(pid))], { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, LC_ALL: 'C' } });
      return Date.parse(output.trim()) || null;
    }
    const cmd = `([DateTimeOffset](Get-Process -Id ${Number(pid)}).StartTime).ToUnixTimeMilliseconds()`;
    const output = execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', cmd], {
      encoding: 'utf8', windowsHide: true, timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    return Number(output.trim()) || null;
  } catch {
    return null;
  }
}

/** Is the lock's owner still the same process? Windows reuses PIDs: whoever was born after the lock is not the owner. */
function ownerAlive(data, startOf) {
  if (!Number.isInteger(data?.pid) || !isAlive(data.pid)) return false;
  if (data.pid === process.pid) return true;
  const start = startOf(data.pid);
  return start === null || start <= data.created + 2000;
}

const verdicts = new Map(); // `pid/created` -> the same process? Finding out costs a second on Windows, and the setup asks several times a second

/** PID of the courier that holds this lock, or null: nobody, one that died, or another program that got its number. */
export function runningOwner(data, startOf = processStart) {
  if (!Number.isInteger(data?.pid) || !isAlive(data.pid)) return null;
  const key = `${data.pid}/${data.created}`;
  if (!verdicts.has(key)) verdicts.set(key, ownerAlive(data, startOf));
  return verdicts.get(key) ? data.pid : null;
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

/** Only deletes the lock if it is still ours. */
function release(file, token) {
  try {
    if (JSON.parse(fs.readFileSync(file, 'utf8')).token === token) fs.rmSync(file);
  } catch { /* already gone */ }
}

/**
 * Deletes an abandoned lock, one process at a time. The `.recovering` folder is the turn: creating a folder is atomic, and whoever
 * has the turn rereads the lock before deleting it, so it never takes the lock of someone who just entered.
 */
function deleteAbandoned(file, raw) {
  const turn = `${file}.recovering`;
  try {
    fs.mkdirSync(turn);
  } catch {
    // Another one is recovering. If the turn was left behind by a crash, release it after 30 seconds.
    try { if (Date.now() - fs.statSync(turn).mtimeMs > 30_000) fs.rmdirSync(turn); } catch { /* already released */ }
    return;
  }
  try {
    if (readText(file) === raw) fs.rmSync(file, { force: true });
  } finally {
    fs.rmdirSync(turn);
  }
}

/**
 * Tries to take the lock. Returns `{ release }` or `null` when another live courier owns it.
 * The file is born complete (temporary + link), so nobody reads half a lock.
 */
export function takeLock(file, startOf = processStart) {
  const token = randomBytes(8).toString('hex');
  const tmp = `${file}.${token}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ pid: process.pid, created: Date.now(), token }), 'utf8');
  try {
    for (let i = 0; i < 40; i++) {
      try {
        fs.linkSync(tmp, file);
        return { release: () => release(file, token) };
      } catch (error) {
        // EPERM: Windows is still finishing deleting the previous file.
        if (!['EEXIST', 'EPERM', 'EBUSY'].includes(error.code)) throw error;
      }
      const raw = readText(file);
      if (raw !== null) {
        let data = null;
        try { data = JSON.parse(raw); } catch { /* a damaged lock counts as abandoned */ }
        if (ownerAlive(data, startOf)) return null;
        deleteAbandoned(file, raw);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
    return null;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
