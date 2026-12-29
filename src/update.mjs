/**
 * Updates baileys (the package that talks to WhatsApp), checks the origin and npm signatures, and runs the tests, without connecting. If anything fails,
 * it goes back to the previous version. No package program runs on install. The login is not touched.
 *
 * Usage: npm run update (with the courier stopped)
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { paths, readJson } from './files.mjs';
import { isAlive } from './lock.mjs';
import { localeFor } from './locales.mjs';

const L = localeFor(readJson(paths().config));
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const FILES = ['package.json', 'package-lock.json'].map((n) => path.join(ROOT, n));
// The very npm that opened this command, by its full path and without an interpreter: nothing is looked up by name.
const NPM = process.env.npm_execpath ?? '';
const npm = (args) => spawnSync(process.execPath, [NPM, ...args.split(' ')], { cwd: ROOT, stdio: 'inherit' }).status === 0;
const currentVersion = () => readJson(FILES[0]).dependencies.baileys;

/** What was installed came from the npm registry, with this name, and declares the usual repository. What proves authorship is the signature, checked afterwards. */
function rightOrigin() {
  const p = readJson(path.join(ROOT, 'node_modules', 'baileys', 'package.json'), {});
  const locked = readJson(FILES[1], {}).packages?.['node_modules/baileys'] ?? {};
  const right = p.name === 'baileys' && p.version === locked.version && !!locked.integrity
    && String(locked.resolved).startsWith('https://registry.npmjs.org/baileys/-/')
    && /^(git\+)?https:\/\/github\.com\/WhiskeySockets\/Baileys(\.git)?$/i.test(p.repository?.url ?? '');
  if (!right) console.error(L.update.wrongPackage);
  return right;
}

if (!path.isAbsolute(NPM) || !/^npm-cli\.c?js$/.test(path.basename(NPM))) {
  console.error(L.update.throughNpm);
  process.exit(2);
}
const owner = readJson(paths().lock)?.pid;
if (owner && isAlive(owner)) {
  console.error(L.update.courierRunning);
  process.exit(2);
}
const before = currentVersion();
const copy = FILES.map((a) => fs.readFileSync(a));
const ok = npm('install --save-exact --ignore-scripts baileys@latest') && rightOrigin() && npm('audit signatures') && npm('audit --audit-level=high') && npm('test');
if (ok) {
  console.log(currentVersion() === before ? L.update.sameVersion(before) : L.update.updated(before, currentVersion()));
} else {
  FILES.forEach((a, i) => fs.writeFileSync(a, copy[i]));
  const restored = npm('ci --ignore-scripts');
  console.error(restored ? L.update.reverted(before) : L.update.revertFailed);
  process.exitCode = 1;
}
