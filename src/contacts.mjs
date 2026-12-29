/**
 * Which number sends and which number receives. The only source is `contacts.json`, in the data folder:
 *   { "notify_to": "+<country><number>", "send_from": "+<country><number>", "owner_alias": "rita" }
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

/** The numbers in the file; null for what is missing or wrong. */
export const readContacts = (file) => numbersOf(readOrFail(file));

/**
 * The whole file: `{ contacts, owner, conversations, errors }`, or `{ reason }` when it cannot serve as the list of who may talk. Without a
 * list there is no way to know what to discard, so "it did not open" must never become "nobody".
 */
export function readList(file) {
  const { data: c, missing, busy } = readWithStatus(file, 20);
  if (missing) return { reason: 'contacts_missing' };
  if (busy) return { reason: 'contacts_busy' };
  const contacts = numbersOf(c);
  if (!isObject(c) || !contacts.notifyTo || !isObject(c.conversations ?? {})) return { reason: 'contacts_invalid' };
  return { contacts, owner: ownerAlias(c), ...conversationsOf(c) };
}

/** The owner's alias: `owner_alias`, or `owner`. */
export const ownerAlias = (c) => (isAlias(c?.owner_alias) ? c.owner_alias : DEFAULT_OWNER);

/** A Brazilian mobile number can appear with or without the ninth digit: both are the same number. */
export const sameNumber = (a, b) => { const short = (x) => x?.replace(/^(55\d{2})9(\d{8})$/, '$1$2'); return !!a && short(a) === short(b); };
/** Only 'execute', spelled like that, grants execution. Anything else, or nothing, is read. */
const permissionOf = (p) => (p === 'execute' ? 'execute' : 'read');

/**
 * Conversations allowed besides the owner's, by alias, and the entries with errors (`{ alias, reason }`):
 *   "conversations": { "team": { "type": "group", "id": "1203...@g.us", "project": "my-project", "participants": [
 *     { "alias": "rita", "number": "+...", "role": "owner" }, { "alias": "ana", "number": "+...", "permission": "read" } ] },
 *     "bia": { "type": "person", "number": "+...", "project": "my-project", "permission": "read" } }
 * A group is found by its `id`, which never changes and nobody chooses; `npm run groups` shows them. The owner role only counts for the
 * number in `notify_to`.
 */
export function conversationsOf(c) {
  const owner = cleanNumber(c.notify_to);
  const ownerOnly = [DEFAULT_OWNER, ownerAlias(c)];
  const conversations = [];
  const errors = [];
  if (c.owner_alias !== undefined && !isAlias(c.owner_alias)) errors.push({ alias: '(owner)', reason: 'owner_alias' });
  const groups = new Set();
  for (const [alias, x] of Object.entries(c.conversations ?? {})) {
    const error = (reason) => errors.push({ alias: isAlias(alias) ? alias : '(invalid alias)', reason });
    if (!isAlias(alias) || ownerOnly.includes(alias)) { error('alias'); continue; }
    if (typeof x?.project !== 'string' || !x.project.trim()) { error('project'); continue; }
    const base = { alias, type: x.type, project: x.project.replace(/\s+/g, ' ').trim().slice(0, 60) };
    if (x.type === 'person') {
      const number = cleanNumber(x.number);
      if (!number || sameNumber(number, owner)) { error(number ? 'number' : 'number (it needs + and the country code)'); continue; }
      conversations.push({ ...base, number, participants: [{ alias, role: 'participant', permission: permissionOf(x.permission) }] });
    } else if (x.type === 'group') {
      if (typeof x.id !== 'string' || !/^[\d-]{5,40}@g\.us$/.test(x.id) || groups.has(x.id)) { error('id (npm run groups)'); continue; }
      groups.add(x.id);
      const read = (Array.isArray(x.participants) ? x.participants : []).map((p) => ({ p, number: cleanNumber(p?.number) }));
      const repeated = (a, same) => read.some((o) => o !== a && same(o));
      const participants = [];
      for (const item of read) {
        const { p, number } = item;
        // Repeated number or alias, or a bad alias: there is no telling who it is, so the person stays unknown.
        if (!number || !isAlias(p.alias) || repeated(item, (o) => sameNumber(o.number, number) || o.p?.alias === p.alias)
          // The owner's alias is the owner's alone: with another number, the message would arrive under the wrong name.
          || (ownerOnly.includes(p.alias) && !sameNumber(number, owner))) { error(number ? 'participants' : 'participants (a number needs + and the country code)'); continue; }
        const role = p.role === 'owner' && sameNumber(number, owner) ? 'owner' : 'participant';
        participants.push({ alias: p.alias, number, role, permission: role === 'owner' ? 'execute' : permissionOf(p.permission) });
      }
      conversations.push({ ...base, id: x.id, participants });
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
export const saveTarget = (file, number) => changeFile(file, { notify_to: numberForFile(number) });

/**
 * Adds or replaces a conversation, only if it passes the whole check. Returns null if saved, or `{ reason, detail }`: nothing is saved
 * halfway, and the previous list stays in force.
 */
export function saveConversation(file, alias, conversation) {
  const c = readWithStatus(file, 20).data;
  if (!isObject(c) || !cleanNumber(c.notify_to)) return { reason: 'contacts' };
  if (!isAlias(alias)) return { reason: 'alias' };
  const conversations = { ...(isObject(c.conversations) ? c.conversations : {}), [alias]: conversation };
  const next = { ...c, conversations };
  const mine = conversationsOf({ ...next, conversations: { [alias]: conversation } }).errors.find((e) => e.alias === alias);
  if (mine) return { reason: 'field', detail: mine.reason };
  if (conversation.type === 'group' && Object.entries(conversations).some(([a, x]) => a !== alias && x?.id === conversation.id)) return { reason: 'group_taken' };
  writeJson(file, next);
  return null;
}

/** Says what prevents a new group from being saved under this alias (`alias`, `alias_taken`, `name`, `project` or `contacts`), or null. */
export function checkNewGroup(file, { alias, name, project } = {}) {
  const c = readWithStatus(file, 20).data;
  if (!isObject(c) || !cleanNumber(c.notify_to) || !isObject(c.conversations ?? {})) return 'contacts';
  if (!isAlias(alias) || alias === DEFAULT_OWNER || alias === ownerAlias(c)) return 'alias';
  if (Object.hasOwn(c.conversations ?? {}, alias)) return 'alias_taken';
  if (typeof name !== 'string' || !name.trim() || name.length > 100) return 'name';
  return typeof project === 'string' && project.trim() ? null : 'project';
}

/** Adds a new group that has only the owner. Returns false, untouched, if it cannot: the alias may have been taken in the meantime. */
export function saveNewGroup(file, { alias, name, project, id }) {
  if (checkNewGroup(file, { alias, name, project })) return false;
  const c = readWithStatus(file, 20).data;
  const participants = [{ alias: ownerAlias(c), number: c.notify_to, role: 'owner' }];
  return saveConversation(file, alias, { type: 'group', name, id, project, participants }) === null;
}

/** Salted digest, to notice that the target changed without repeating the number in another file. */
export const numberDigest = (salt, number) => createHash('sha256').update(`${salt}|target|${number}`).digest('hex');
