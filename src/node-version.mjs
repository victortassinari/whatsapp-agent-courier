/** Does this Node version work? This file imports nothing, so an old Node can read it. */

export const NEEDS_NODE = 'This project needs Node 22.16 or newer: https://nodejs.org/';

/** The courier uses the SQLite that comes with Node (`node:sqlite`). */
export function isNodeOk(version = process.versions.node) {
  const [major, minor] = version.split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 16);
}
