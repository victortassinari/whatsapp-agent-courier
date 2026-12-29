/** Where an outside program is. None is called by bare name: see `findProgram`. */
import fs from 'node:fs';
import path from 'node:path';

const WINDOWS = process.platform === 'win32';

/** Real address of the folder, for comparison, or null if it does not exist. */
function real(folder) {
  try { const r = fs.realpathSync.native(folder); return WINDOWS ? r.toLowerCase() : r; } catch { return null; }
}

function isExecutable(file) {
  try {
    if (!fs.statSync(file).isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch (e) {
    // Windows Store programs are a shortcut that opens but cannot be read.
    if (!WINDOWS || e.code === 'ENOENT') return false;
    try { return fs.lstatSync(file).isSymbolicLink(); } catch { return false; }
  }
}

/**
 * Absolute path of a program in PATH, or null. Same rule as `find_program`, in the client.
 *
 * Windows looks for a bare name first in the folder where the program will run, which may be a cloned repository: a `python.exe` left there
 * would run in place of the real one. That is why the current folder, the folder of whoever called npm (`INIT_CWD`) and empty or relative
 * PATH entries are left out. On Windows only `.exe` counts, the only kind that opens without an interpreter.
 */
export function findProgram(name, env = process.env) {
  const file = WINDOWS && !path.extname(name) ? `${name}.exe` : name;
  const forbidden = [real('.'), env.INIT_CWD ? real(env.INIT_CWD) : null];
  for (const raw of (env.PATH ?? '').split(path.delimiter)) {
    const folder = raw.trim().replace(/^"|"$/g, '');
    if (!path.isAbsolute(folder) || forbidden.includes(real(folder))) continue;
    const candidate = path.join(folder, file);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}
