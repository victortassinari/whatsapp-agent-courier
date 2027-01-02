/**
 * Entry point for the `npm run` commands: checks the Node version and only then opens the program. An old Node has no `node:sqlite` and would stop at the
 * import, with an error that does not say what to do. That is why only what any Node can open comes in at the top; the rest comes through `import()`.
 *
 * Usage: node src/start.mjs <courier|setup|telegram|teams> [options]
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isNodeOk, NEEDS_NODE } from './node-version.mjs';

/** Opens `src/<name>.mjs` as if it had been called directly. Returns 2 if it cannot; otherwise the program decides the exit. */
export async function start([name, ...args], { version = process.versions.node, open = (url) => import(url) } = {}) {
  if (!isNodeOk(version)) {
    console.error(`${NEEDS_NODE} The installed one is ${version}.`);
    return 2;
  }
  if (!['courier', 'setup', 'telegram', 'teams'].includes(name)) {
    console.error('Usage: node src/start.mjs <courier|setup|telegram|teams> [options]');
    return 2;
  }
  const file = { courier: 'courier', setup: 'setup', telegram: 'telegramsetup', teams: 'teamssetup' }[name];
  const program = path.join(path.dirname(fileURLToPath(import.meta.url)), `${file}.mjs`);
  process.argv = [process.argv[0], program, ...args];
  await open(pathToFileURL(program).href);
  return undefined;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const exit = await start(process.argv.slice(2));
  if (exit !== undefined) process.exitCode = exit;
}
