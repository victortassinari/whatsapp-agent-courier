/** Locale keys agree, English is the default, and the config chooses the language people read. */
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { LOCALES, locale, normalizeLanguage } from '../src/locales.mjs';
import { readConfig, buildMessage } from '../src/rules.mjs';
import { paths, writeJson } from '../src/files.mjs';
import { stepCheck } from '../src/setup.mjs';
import { OWNER, ACCOUNT, writeContacts, newDir, deleteDir } from './helpers.mjs';

let dir;
afterEach(async () => { if (dir) await deleteDir(dir); });

const keysOf = (value, prefix = '') => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [prefix];
  return Object.keys(value).sort().flatMap((k) => keysOf(value[k], prefix ? `${prefix}.${k}` : k));
};

test('every locale has the same keys', () => {
  assert.deepEqual(keysOf(LOCALES.en), keysOf(LOCALES['pt-BR']));
  assert.ok(keysOf(LOCALES.en).length > 40);
});

test('English is the default; config language picks the texts', () => {
  assert.equal(normalizeLanguage(undefined), 'en');
  assert.equal(normalizeLanguage('fr'), 'en');
  assert.equal(normalizeLanguage('pt-BR'), 'pt-BR');
  assert.deepEqual(readConfig({}).language, 'en');
  assert.deepEqual(readConfig({ language: 'pt-BR' }).language, 'pt-BR');
  assert.deepEqual(readConfig({ language: 'other' }).language, 'en');
  assert.equal(locale('pt-BR').setup.talk.sendPrompt, 'Número que ENVIA (o segundo), com + e o código do país: ');
  assert.equal(locale().setup.talk.sendPrompt, 'Number that SENDS (the second one), with + and the country code: ');
});

test('messages and setup follow the configured language', () => {
  const item = { agent: 'Codex', project: 'demo', tag: '#abcd', type: 'question', text: 'A or B?', urgent: true };
  const en = buildMessage(item, 2, false, locale('en'));
  assert.match(en, / \*🚨 URGENT\*\n/);
  assert.match(en, /\(repeated 2 times\)/);
  assert.match(en, /Reply here\. If another question is open, start with #abcd/);
  const pt = buildMessage(item, 2, false, locale('pt-BR'));
  assert.match(pt, / \*🚨 URGENTE\*\n/);
  assert.match(pt, /\(repetido 2 vezes\)/);
  assert.match(pt, /Responda por aqui\./);
  assert.match(locale('en').message.replyQuote('#abcd'), /Reply by quoting this message/);

  dir = newDir();
  const c = paths(dir);
  writeContacts(c);
  writeJson(c.config, { language: 'en' });
  let said = [];
  stepCheck({ dir, say: (t) => said.push(t) });
  assert.match(said.join('\n'), /Next step:/);
  writeJson(c.config, { language: 'pt-BR' });
  said = [];
  stepCheck({ dir, say: (t) => said.push(t) });
  assert.match(said.join('\n'), /Próximo passo:/);
  assert.ok(OWNER && ACCOUNT);
});
