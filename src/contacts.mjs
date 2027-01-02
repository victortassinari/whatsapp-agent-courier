/**
 * Which number sends and which number receives. The only source is `contacts.json`, in the data folder:
 *   { "notify_to": "+<country><number>", "send_from": "+<country><number>", "owner_alias": "rita" }
 * More accounts, and Telegram, go in `accounts` (see `accountsIn`). In the rest of the courier, "number" is whatever identifies a person on
 * the account's network: on Telegram, the user id; on Teams, the id of Microsoft Entra.
 * A number never goes to the log, the state, a receipt, a command argument or the repository.
 */
import { createHash } from 'node:crypto';
import { readOrFail, readWithStatus, writeJson } from './files.mjs';

/**
 * Reserved name of the conversation with the owner, the one in `notify_to`: always valid as a target, and the owner's alias until another is
 * chosen. Everything that names no target goes there.
 */
export const DEFAULT_OWNER = 'owner';
/** Alias: lowercase letters without accents, digits and hyphens. It is all that leaves this file for the log, the queue and the agents. */
export const isAlias = (a) => typeof a === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(a);

/**
 * The digits of a phone number, country code first. The `+` is required: without it there is no telling the country, and a guess would send the
 * notices to a stranger, who would answer with the owner's authority. Returns null for anything else.
 */
export function cleanNumber(raw) {
  const text = String(raw ?? '').trim();
  const n = text.replace(/[\s().+-]/g, '');
  return text.startsWith('+') && /^[1-9]\d{7,14}$/.test(n) ? n : null;
}

/** How a clean number goes into the file. */
export const numberForFile = (n) => `+${n}`;

/** Country codes with one and two digits; all the others have three (ITU-T E.164). */
const SHORT_COUNTRY = /^(?:[17]|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58])/;
/** Splits a clean number into country code and the rest, so a person can check how it was understood. */
export function splitCountry(n) {
  const country = SHORT_COUNTRY.exec(n)?.[0] ?? n.slice(0, 3);
  return { country, rest: n.slice(country.length) };
}

const numbersOf = (c) => ({ notifyTo: cleanNumber(c?.notify_to), sendFrom: cleanNumber(c?.send_from) });
const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);

/** The account of the two numbers at the top of the file. It is the only one in a simple installation, which never has to name it. */
export const MAIN_ACCOUNT = 'whatsapp';

/** A Telegram user id, as text; null for anything else. It is the number the server gives, never the @username, which can change hands. */
export const cleanUserId = (raw) => (['string', 'number'].includes(typeof raw) && /^[1-9]\d{0,15}$/.test(String(raw)) ? String(raw) : null);

/** The id that Microsoft Entra gives a person, which never changes; null for anything else. Never the e-mail, which can change hands. */
export const cleanEntraId = (raw) => (/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(raw ?? '') ? String(raw).toLowerCase() : null);

/** An alias the courier makes for a guest. Nobody registered may have one. */
export const isGuest = (alias) => typeof alias === 'string' && /^guest-[0-9a-f]{12}$/.test(alias);

/**
 * Whether an account talks to people who are not registered, `"guests": { "enabled": true, "messages_per_day": 30, "people_per_day": 20 }`:
 * `{ messages, people }`, or null. Only `true`, spelled like that, turns it on. For the main account it goes at the top of the file.
 */
function guestsOf(x) {
  if (!isObject(x?.guests) || x.guests.enabled !== true) return null;
  const limit = (v, fallback) => (Number.isFinite(v) ? Math.min(1000, Math.max(0, Math.floor(v))) : fallback);
  return { messages: limit(x.guests.messages_per_day, 30), people: limit(x.guests.people_per_day, 20) };
}

/** The owner's alias: `owner_alias`, or `owner`. */
export const ownerAlias = (c) => (isAlias(c?.owner_alias) ? c.owner_alias : DEFAULT_OWNER);

/** A Brazilian mobile number can appear with or without the ninth digit: both are the same number. */
export const sameNumber = (a, b) => { const short = (x) => x?.replace(/^(55\d{2})9(\d{8})$/, '$1$2'); return !!a && short(a) === short(b); };

/** How each network names a person and a group in the file. */
const NETWORKS = {
  whatsapp: { field: 'number', clean: cleanNumber, same: sameNumber, group: /^[\d-]{5,40}@g\.us$/, hint: 'it needs + and the country code', find: 'npm run groups' },
  telegram: { field: 'user_id', clean: cleanUserId, same: (a, b) => !!a && a === b, group: /^-\d{1,16}$/, hint: 'link it with npm run telegram', find: 'npm run telegram' },
  teams: { field: 'user_id', clean: cleanEntraId, same: (a, b) => !!a && a === b, group: /^19:[^\s;/]{5,200}@(?:thread\.(?:v2|tacv2|skype)|unq\.gbl\.spaces)$/i, hint: 'link it with npm run teams', find: 'npm run teams' },
};
/** Networks where a bot speaks: the owner is an `owner_id`, which only a message from them gives. */
const BOTS = ['telegram', 'teams'];
/** How the id of a person goes into the file. */
export const idForFile = (network, id) => (network === 'telegram' ? Number(id) : id);

/**
 * The accounts in the file: the main one, from the numbers at the top, and those in `accounts`, by alias:
 *   "accounts": { "telegram": { "type": "telegram", "owner_id": 1000000000 },
 *                 "work": { "type": "whatsapp", "send_from": "+...", "notify_to": "+..." } }, "default_account": "telegram"
 * The bot token and the WhatsApp login never go here. `notify_to` may be left out: it is the one at the top. `primary` is the account that
 * notices without a target go through. One bad entry is left out, and the others go on.
 */
function accountsIn(c) {
  const accounts = [];
  const errors = [];
  const main = numbersOf(c);
  if (main.notifyTo) accounts.push({ alias: MAIN_ACCOUNT, network: 'whatsapp', contacts: main, guests: guestsOf(c) });
  for (const [alias, x] of Object.entries(isObject(c.accounts) ? c.accounts : {})) {
    const error = (reason) => errors.push({ alias: isAlias(alias) ? `(account ${alias})` : '(invalid account alias)', reason });
    if (!isAlias(alias) || isGuest(alias) || [MAIN_ACCOUNT, DEFAULT_OWNER, ownerAlias(c)].includes(alias)) { error('alias'); continue; }
    if (BOTS.includes(x?.type)) {
      const owner = NETWORKS[x.type].clean(x.owner_id);
      if (x.owner_id !== undefined && !owner) { error('owner_id'); continue; }
      accounts.push({ alias, network: x.type, contacts: { notifyTo: owner, sendFrom: null }, guests: guestsOf(x) });
    } else if (x?.type === 'whatsapp') {
      const contacts = { notifyTo: cleanNumber(x.notify_to ?? c.notify_to), sendFrom: cleanNumber(x.send_from) };
      if (!contacts.notifyTo || !contacts.sendFrom || sameNumber(contacts.notifyTo, contacts.sendFrom)) { error('send_from or notify_to'); continue; }
      if (accounts.some((a) => sameNumber(contacts.sendFrom, a.contacts.sendFrom))) { error('send_from (another account already has it)'); continue; }
      accounts.push({ alias, network: 'whatsapp', contacts, guests: guestsOf(x) });
    } else error('type');
  }
  if (c.default_account !== undefined && !accounts.some((a) => a.alias === c.default_account)) errors.push({ alias: '(default_account)', reason: 'default_account' });
  const primary = accounts.find((a) => a.alias === c.default_account) ?? accounts[0];
  for (const a of accounts) a.primary = a === primary;
  return { accounts, errors };
}

/** Does the file say anything at all about the main account? If it does and it is wrong, the whole file waits for a fix. */
const hasMain = (c) => c.notify_to !== undefined || c.send_from !== undefined || !Object.keys(isObject(c.accounts) ? c.accounts : {}).length;

/** The whole content, checked: `{ owner, accounts: [{ alias, network, primary, contacts, conversations, names }], errors }`, or null. */
function readAll(c) {
  if (!isObject(c) || !isObject(c.conversations ?? {}) || !isObject(c.accounts ?? {}) || (hasMain(c) && !cleanNumber(c.notify_to))) return null;
  const { accounts, errors } = accountsIn(c);
  if (!accounts.length) return null;
  for (const a of accounts) {
    const r = conversationsOf(c, a, accounts);
    a.conversations = r.conversations;
    a.errors = r.errors;
  }
  const taken = accounts.flatMap((a) => a.conversations.map((x) => x.alias));
  // The account's alias is also the name of the conversation with the owner there.
  for (const a of accounts) a.names = taken.includes(a.alias) ? [] : [a.alias];
  return { owner: ownerAlias(c), accounts, errors };
}

/** The accounts of the file, `{ accounts: [{ alias, network, primary }] }`, or `{ reason }`, as in `readList`. */
export function readAccounts(file) {
  const { data, missing, busy } = readWithStatus(file, 20);
  const all = !missing && !busy && readAll(data);
  return all ? { accounts: all.accounts.map(({ alias, network, primary }) => ({ alias, network, primary })) }
    : { reason: missing ? 'contacts_missing' : busy ? 'contacts_busy' : 'contacts_invalid' };
}

/** The numbers of an account; null for what is missing or wrong. */
export function readContacts(file, account = MAIN_ACCOUNT) {
  const c = readOrFail(file);
  if (account === MAIN_ACCOUNT) return numbersOf(c);
  const x = c?.accounts?.[account];
  return BOTS.includes(x?.type) ? { notifyTo: NETWORKS[x.type].clean(x.owner_id), sendFrom: null } : numbersOf({ notify_to: x?.notify_to ?? c?.notify_to, send_from: x?.send_from });
}

/**
 * What one account needs from the file: `{ contacts, guests, owner, conversations, errors, account, elsewhere }`, or `{ reason }` when it cannot serve
 * as the list of who may talk. Without a list there is no way to know what to discard, so "it did not open" must never become "nobody".
 * `elsewhere`: targets that belong to the other accounts. Without `alias`: the main account or, if there is none, the primary one.
 */
export function readList(file, alias = null) {
  const { data: c, missing, busy } = readWithStatus(file, 20);
  if (missing) return { reason: 'contacts_missing' };
  if (busy) return { reason: 'contacts_busy' };
  const all = readAll(c);
  if (!all) return { reason: 'contacts_invalid' };
  const account = alias ? all.accounts.find((a) => a.alias === alias) : all.accounts.find((a) => a.alias === MAIN_ACCOUNT) ?? all.accounts.find((a) => a.primary);
  if (!account) return { reason: 'account_missing' };
  return {
    contacts: account.contacts, guests: account.guests, owner: all.owner, conversations: account.conversations,
    // An error that belongs to no account is told by the primary one, once.
    errors: [...(account.primary ? all.errors : []), ...account.errors],
    account: { alias: account.alias, network: account.network, primary: account.primary, names: account.names },
    elsewhere: all.accounts.filter((a) => a !== account).flatMap((a) => [...a.names, ...a.conversations.map((x) => x.alias)]),
  };
}

/** Which account a conversation belongs to, by its alias; null if there is none. */
export function accountOfConversation(file, alias) {
  const all = readAll(readWithStatus(file, 20).data);
  return all?.accounts.find((a) => a.conversations.some((x) => x.alias === alias))?.alias ?? null;
}

/** Only 'execute', spelled like that, grants execution. Anything else, or nothing, is read. */
const permissionOf = (p) => (p === 'execute' ? 'execute' : 'read');

/**
 * Conversations of an account besides the owner's, by alias, and the entries with errors (`{ alias, reason }`):
 *   "conversations": { "team": { "type": "group", "id": "1203...@g.us", "project": "my-project", "participants": [
 *     { "alias": "rita", "number": "+...", "role": "owner" }, { "alias": "ana", "number": "+...", "permission": "read" } ] },
 *     "bia": { "type": "person", "number": "+...", "project": "my-project", "permission": "read" } }
 * On Telegram and Teams, `account` says which one it is, and `user_id` takes the place of `number`. A group is found by its `id`, which never changes and
 * nobody chooses; `npm run groups` shows them. The owner role only counts for the owner's own number.
 */
export function conversationsOf(c, account = { alias: MAIN_ACCOUNT, network: 'whatsapp', contacts: numbersOf(c), primary: true }, accounts = [account]) {
  const { field, clean, same, group, hint, find } = NETWORKS[account.network];
  const owner = account.contacts.notifyTo;
  const ownerOnly = [DEFAULT_OWNER, ownerAlias(c)];
  const known = accounts.map((a) => a.alias);
  // Without `account`, it is the main one; without a main one, the primary.
  const fallback = known.includes(MAIN_ACCOUNT) ? MAIN_ACCOUNT : accounts.find((a) => a.primary)?.alias;
  const conversations = [];
  const errors = [];
  if (account.primary && c.owner_alias !== undefined && !isAlias(c.owner_alias)) errors.push({ alias: '(owner)', reason: 'owner_alias' });
  const groups = new Set();
  for (const [alias, x] of Object.entries(c.conversations ?? {})) {
    const error = (reason) => errors.push({ alias: isAlias(alias) ? alias : '(invalid alias)', reason });
    const mine = x?.account ?? fallback;
    if (mine !== account.alias) {
      if (account.primary && !known.includes(mine)) error('account');
      continue;
    }
    if (!isAlias(alias) || isGuest(alias) || ownerOnly.includes(alias) || Object.hasOwn(c.accounts ?? {}, alias)) { error('alias'); continue; }
    if (typeof x?.project !== 'string' || !x.project.trim()) { error('project'); continue; }
    const label = typeof x.name === 'string' ? x.name.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, 100) : '';
    const base = { alias, type: x.type, project: x.project.replace(/\s+/g, ' ').trim().slice(0, 60), ...(label ? { label } : {}) };
    if (x.type === 'person') {
      const number = clean(x[field]);
      if (!number || same(number, owner)) { error(number ? field : `${field} (${hint})`); continue; }
      // A contact is someone outside, that the owner let an agent write to: it answers, and never asks for anything.
      const who = x.permission === 'contact' ? { role: 'contact', permission: null } : { role: 'participant', permission: permissionOf(x.permission) };
      conversations.push({ ...base, number, participants: [{ alias, ...who }] });
    } else if (x.type === 'group') {
      const id = typeof x.id === 'number' ? String(x.id) : x.id;
      if (typeof id !== 'string' || !group.test(id) || groups.has(id)) { error(`id (${find})`); continue; }
      groups.add(id);
      const read = (Array.isArray(x.participants) ? x.participants : []).map((p) => ({ p, number: clean(p?.[field]) }));
      const repeated = (a, equal) => read.some((o) => o !== a && equal(o));
      const participants = [];
      for (const item of read) {
        const { p, number } = item;
        // Repeated number or alias, or a bad alias: there is no telling who it is, so the person stays unknown.
        if (!number || !isAlias(p.alias) || repeated(item, (o) => same(o.number, number) || o.p?.alias === p.alias)
          // The owner's alias is the owner's alone: with another number, the message would arrive under the wrong name.
          || (ownerOnly.includes(p.alias) && !same(number, owner))) { error(number ? 'participants' : `participants (${account.network === 'whatsapp' ? 'a number needs + and the country code' : `${field}: ${hint}`})`); continue; }
        const role = p.role === 'owner' && same(number, owner) ? 'owner' : 'participant';
        participants.push({ alias: p.alias, number, role, permission: role === 'owner' ? 'execute' : permissionOf(p.permission) });
      }
      conversations.push({ ...base, id, participants });
    } else error('type');
  }
  return { conversations, errors };
}

/** Changes only the given fields and keeps the rest of a JSON file. Returns false, untouched, if it exists and cannot be read: writing would erase the rest. */
export function changeFile(file, fields) {
  const r = readWithStatus(file, 20);
  if (!r.missing && !isObject(r.data)) return false;
  writeJson(file, { ...r.data, ...fields });
  return true;
}

/** Changes only the target. */
export const saveTarget = (file, number, account = MAIN_ACCOUNT) => (account === MAIN_ACCOUNT ? changeFile(file, { notify_to: numberForFile(number) })
  : saveAccount(file, account, { notify_to: numberForFile(number) }));

/** Adds an account or changes fields of one. Returns false, untouched, if the file cannot be read or the alias cannot be used. */
export function saveAccount(file, alias, fields) {
  const { data: c = {}, busy, damaged } = readWithStatus(file, 20);
  if (busy || damaged || !isObject(c) || !isObject(c.accounts ?? {})) return false;
  if (!isAlias(alias) || [MAIN_ACCOUNT, DEFAULT_OWNER, ownerAlias(c)].includes(alias) || Object.hasOwn(c.conversations ?? {}, alias)) return false;
  const before = c.accounts?.[alias];
  if (before && fields.type && before.type !== fields.type) return false;
  writeJson(file, { ...c, accounts: { ...c.accounts, [alias]: { ...before, ...fields } } });
  return true;
}

/** A Telegram group that became a supergroup has a new id, given by the server. */
export function moveGroup(file, account, from, to) {
  const c = readWithStatus(file, 20).data;
  const [alias, x] = Object.entries(c?.conversations ?? {}).find(([, y]) => y?.type === 'group' && String(y.id) === from && [undefined, account].includes(y.account)) ?? [];
  return !!alias && saveConversation(file, alias, { ...x, id: to }) === null;
}

/** Puts a person in a group's `participants`, or replaces the one with the same alias. Same answers as `saveConversation`. */
export function saveParticipant(file, group, person) {
  const x = readWithStatus(file, 20).data?.conversations?.[group];
  if (x?.type !== 'group') return { reason: 'group' };
  return saveConversation(file, group, { ...x, participants: [...(x.participants ?? []).filter((p) => p?.alias !== person.alias), person] });
}

/**
 * Adds or replaces a conversation, only if it passes the whole check. Returns null if saved, or `{ reason, detail }`: nothing is saved
 * halfway, and the previous list stays in force.
 */
export function saveConversation(file, alias, conversation) {
  const c = readWithStatus(file, 20).data;
  if (!readAll(c)) return { reason: 'contacts' };
  if (!isAlias(alias)) return { reason: 'alias' };
  const conversations = { ...(isObject(c.conversations) ? c.conversations : {}), [alias]: conversation };
  const next = { ...c, conversations };
  const mine = readAll({ ...next, conversations: { [alias]: conversation } }).accounts.flatMap((a) => a.errors).find((e) => e.alias === alias);
  if (mine) return { reason: 'field', detail: mine.reason };
  if (conversation.type === 'group' && Object.entries(conversations).some(([a, x]) => a !== alias && x?.id !== undefined && String(x.id) === String(conversation.id) && x.account === conversation.account)) return { reason: 'group_taken' };
  writeJson(file, next);
  return null;
}

/** Says what prevents a new group from being saved under this alias (`alias`, `alias_taken`, `name`, `project` or `contacts`), or null. */
export function checkNewGroup(file, { alias, name, project } = {}, account = MAIN_ACCOUNT) {
  const c = readWithStatus(file, 20).data;
  if (!readAll(c)?.accounts.some((a) => a.alias === account)) return 'contacts';
  if (!isAlias(alias) || alias === DEFAULT_OWNER || alias === ownerAlias(c) || Object.hasOwn(c.accounts ?? {}, alias)) return 'alias';
  if (Object.hasOwn(c.conversations ?? {}, alias)) return 'alias_taken';
  if (typeof name !== 'string' || !name.trim() || name.length > 100) return 'name';
  return typeof project === 'string' && project.trim() ? null : 'project';
}

/** Adds a new group that has only the owner. Returns false, untouched, if it cannot: the alias may have been taken in the meantime. */
export function saveNewGroup(file, { alias, name, project, id }, account = MAIN_ACCOUNT) {
  if (checkNewGroup(file, { alias, name, project }, account)) return false;
  const c = readWithStatus(file, 20).data;
  const { network, contacts } = readAll(c).accounts.find((a) => a.alias === account);
  const number = BOTS.includes(network) ? { user_id: idForFile(network, contacts.notifyTo) } : { number: account === MAIN_ACCOUNT ? c.notify_to : numberForFile(contacts.notifyTo) };
  const participants = [{ alias: ownerAlias(c), ...number, role: 'owner' }];
  return saveConversation(file, alias, { ...(account === MAIN_ACCOUNT ? {} : { account }), type: 'group', name, id, project, participants }) === null;
}

/** Salted digest, to notice that the target changed without repeating the number in another file. */
export const numberDigest = (salt, number) => createHash('sha256').update(`${salt}|target|${number}`).digest('hex');
