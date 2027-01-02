/** What the documents name exists in the code: commands, options, settings, files, links and MCP tools. No network. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/rules.mjs';
import { ROOT } from '../src/python.mjs';

const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
// Which files belong to the repository. Without git (a copy), the folders where the documents are.
const listed = () => {
  try { return execFileSync('git', ['ls-files', '-z', '*.md'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean); } catch { /* no git */ }
  return ['.', 'docs', 'skill', 'snippets'].flatMap((d) => fs.readdirSync(path.join(ROOT, d)).filter((n) => n.endsWith('.md')).map((n) => path.posix.join(d, n)));
};
const DOCS = listed().map((file) => ({ file, text: read(file) }));
const optionsOf = (file) => new Set([...read(file).matchAll(/["'](--[a-z][a-z-]*)["']/g)].map((m) => m[1]));
const all = (re) => DOCS.flatMap(({ file, text }) => [...text.matchAll(re)].map((m) => ({ file, m })));

test('documents: every npm command exists, with the options it takes', () => {
  const { scripts } = JSON.parse(read('package.json'));
  const uses = all(/npm (?:--prefix <[^>]+> )?run ([a-z:-]+)(?: -- ([^`\n#]*))?/g);
  assert.ok(uses.length > 30);
  // The migration guide also sends the person to the old program, which has its own names.
  const OLD_PROGRAM = ['desligar', 'ligar'];
  for (const { file, m: [line, name, rest = ''] } of uses) {
    if (file === 'docs/migrate.md' && OLD_PROGRAM.includes(name)) continue;
    assert.ok(scripts[name], `${file}: ${line}`);
    const program = /(src|client)\/[\w]+\.(mjs|py)/.exec(scripts[name].replace('src/start.mjs setup', 'src/setup.mjs').replace('src/start.mjs telegram', 'src/telegramsetup.mjs').replace('src/start.mjs teams', 'src/teamssetup.mjs').replace('src/python.mjs ', ''))[0];
    for (const [option] of rest.matchAll(/--[a-z][a-z-]*/g)) assert.ok(optionsOf(program).has(option), `${file}: ${line}`);
  }
});

test('documents: the Python programs are called with options and commands that exist', () => {
  const uses = all(/client\/(courier|register)\.py"?((?:[ \t]+(?:"[^"\n]*"|[^\s`#"]+))*)/g);
  assert.ok(uses.length > 10);
  const commands = [...read('client/courier.py').matchAll(/add_parser\("([a-z-]+)"/g)].map((m) => m[1]);
  for (const { file, m: [line, name, rest] } of uses) {
    for (const [option] of rest.matchAll(/--[a-z][a-z-]*/g)) assert.ok(optionsOf(`client/${name}.py`).has(option), `${file}: ${line}`);
  }
  for (const { file, m: [line, command] } of all(/npm run courier -- ([a-z][a-z-]*)/g)) assert.ok(commands.includes(command), `${file}: ${line}`);
  for (const command of ['listen', 'clean-received']) assert.ok(commands.includes(command));
});

test('documents: every setup step exists', () => {
  const steps = new Set(all(/npm run (setup|telegram|teams) --[^`\n#]*? --step ([a-z]+)/g).map(({ m }) => `${m[1]} ${m[2]}`));
  assert.ok(steps.size >= 12);
  for (const x of steps) {
    const [command, step] = x.split(' ');
    assert.match(read(command === 'setup' ? 'src/setup.mjs' : `src/${command}setup.mjs`), new RegExp(`^ \\*   npm run ${command} -- --step ${step} `, 'm'));
  }
});

test('reference: config.json shows every setting, with the default values', () => {
  const blocks = [...read('docs/reference.md').matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
  const { files, ...shown } = blocks.find((b) => 'dailyLimit' in b);
  assert.deepEqual(shown, DEFAULT_CONFIG);
  const { limits } = JSON.parse(read('shared/files.json'));
  assert.deepEqual(files, Object.fromEntries(Object.entries(limits).map(([k, v]) => [k, v.default])));
  assert.deepEqual(Object.keys(blocks.find((b) => b.transcription).transcription), ['command', 'timeoutSeconds']);
  assert.match(read('src/transcription.mjs'), /timeoutSeconds/);
});

test('documents: links, anchors and files named in backticks exist', () => {
  const slug = (title) => title.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
  for (const { file, text } of DOCS) {
    for (const [, link] of text.matchAll(/\]\((?!https?:)([^)]+)\)/g)) {
      const [to, anchor] = link.split('#');
      const target = to ? path.join(path.dirname(file), to) : file;
      assert.ok(fs.existsSync(path.join(ROOT, target)), `${file}: ${link}`);
      if (anchor) assert.ok([...read(target).matchAll(/^#+ (.+)$/gm)].some((m) => slug(m[1]) === anchor), `${file}: ${link}`);
    }
    for (const [, name] of text.matchAll(/`((?:src|client|tests|shared|docs|skill|snippets)\/[\w./-]*)`/g)) assert.ok(fs.existsSync(path.join(ROOT, name)), `${file}: ${name}`);
  }
  const inside = read('docs/reference.md').split('## Inside')[1].split('###')[0];
  for (const [, folder, rest] of inside.matchAll(/^\| `(src|client)\/([^|]+)\|/gm)) {
    for (const [name] of rest.matchAll(/[\w-]+\.(?:mjs|py)/g)) assert.ok(fs.existsSync(path.join(ROOT, folder, name)), name);
  }
});

test('documents: data files and folders are the ones the code uses', () => {
  const code = read('src/files.mjs') + read('src/session.mjs') + read('src/engine.mjs');
  const table = read('docs/reference.md').split('### What stays on disk')[1];
  const names = [...table.matchAll(/^\| ([^|]+)\|/gm)].flatMap(([, cell]) => [...cell.matchAll(/`([a-z][\w.-]*)\/?`/g)].map((m) => m[1]));
  assert.ok(names.length > 10);
  for (const name of names) assert.ok(code.includes(`'${name}'`), name);
});

test('documents: tools and message fields have the names of the MCP server', () => {
  const server = read('client/courier_mcp.py');
  const tools = [...server.matchAll(/^ {8}"name": "([a-z_]+)"/gm)].map((m) => m[1]);
  assert.deepEqual(tools, ['notify', 'ask', 'send_file', 'speak', 'read_replies', 'status']);
  for (const { file, m: [name, tool] } of all(/mcp__whatsapp-agent-courier__([a-z_]+)/g)) assert.ok(tools.includes(tool), `${file}: ${name}`);
  for (const file of ['skill/SKILL.md', 'snippets/global.md', 'snippets/project.md']) assert.match(read(file), /`notify`[\s\S]*`ask`/, file);
  const core = read('client/core.py');
  const fields = read('docs/reference.md').split('Each received message is one JSON line:')[1].split('\n\n')[1];
  for (const [, cell] of fields.matchAll(/^\| (`[^|]+)\|/gm)) for (const [, field] of cell.matchAll(/`(\w+)`/g)) assert.ok(core.includes(`"${field}"`), field);
});
