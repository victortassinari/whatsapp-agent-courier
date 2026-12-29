/**
 * Finds the system Python, which has a different name on each system, and runs a client script with it.
 *
 * Usage: node src/python.mjs <script.py> [arguments]
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultDir, readJson } from './files.mjs';
import { localeFor } from './locales.mjs';
import { findProgram } from './programs.mjs';

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CANDIDATES = process.platform === 'win32' ? [['python'], ['py', '-3']] : [['python3'], ['python']];
let found;

/** `{ command, version }` of the first Python 3.10 or newer, or null; `command[0]` is the full path. On Windows the Store shortcut exists without Python: that is why it is run. */
export function findPython() {
  if (found !== undefined) return found;
  found = null;
  for (const [name, ...options] of CANDIDATES) {
    const program = findProgram(name);
    if (!program) continue;
    const command = [program, ...options];
    const r = spawnSync(command[0], [...command.slice(1), '-c', 'import sys; print("%d.%d.%d" % sys.version_info[:3])'], {
      cwd: ROOT, encoding: 'utf8', timeout: 15_000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    });
    const [, major, minor] = /^(\d+)\.(\d+)/.exec(r.stdout?.trim() ?? '') ?? [];
    if (r.status === 0 && Number(major) === 3 && Number(minor) >= 10) { found = { command, version: r.stdout.trim() }; break; }
  }
  return found;
}

/** Runs a repository Python script. Returns the `spawnSync` result, or null if there is no Python. */
export function runPython(script, args = [], options = {}) {
  const p = findPython();
  return p && spawnSync(p.command[0], [...p.command.slice(1), path.join(ROOT, script), ...args], { cwd: ROOT, windowsHide: true, ...options });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [script, ...args] = process.argv.slice(2);
  // Python was already found, by its full path: only then does the caller's folder count, which npm keeps in INIT_CWD. From there come the project name and the file paths to send.
  const r = runPython(script, args, { stdio: 'inherit', cwd: process.env.INIT_CWD || process.cwd() });
  if (!r) console.error(localeFor(readJson(path.join(defaultDir(), 'config.json'))).python.missing);
  process.exitCode = r?.status ?? 2;
}
