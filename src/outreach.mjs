/**
 * Writing first to someone outside: an agent asks, and only the owner allows each person. What is checked here decides whether the owner is asked at
 * all; the yes itself is handled in `service.mjs`, where the author of a message is proven.
 */
import { readWithStatus } from './files.mjs';
import { cleanNumber, isAlias, sameNumber } from './contacts.mjs';
import { findSecret } from './secrets.mjs';

/** Requests waiting for the owner at once: a pile of questions gets a careless yes. */
const MAX_WAITING = 10;
/** Longest first message: the owner reads all of it in the question. */
const MAX_TEXT = 1000;

const oneLine = (t, max) => String(t ?? '').replace(/[\p{Cc}\p{Cf}*_~`#[\]]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
/** Marks that change the direction of the text could show the owner something else than what is sent. */
const readable = (t) => t.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n]/gu, ' ').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();

/** The request of the client, checked and clean, or null. */
export function cleanRequest(x) {
  const number = cleanNumber(x?.number);
  const name = oneLine(x?.name, 60);
  if (!number || !name || !isAlias(x.alias) || typeof x.text !== 'string') return null;
  const text = readable(x.text);
  return text && text.length <= MAX_TEXT ? { alias: x.alias, number, name, text, agent: oneLine(x.agent, 40) || 'Agent', project: oneLine(x.project, 60) || 'no project' } : null;
}

/** Why this person cannot be asked for, or cannot be saved, or null. */
export function contactRefusal({ alias, number, text, name }, { file, contacts, conversations, waiting, question, config }) {
  const { data } = readWithStatus(file, 20);
  if (!data) return 'no_contacts';
  if ([contacts.notifyTo, contacts.sendFrom].some((n) => sameNumber(n, number)) || conversations.some((c) => c.type === 'person' && sameNumber(c.number, number))) return 'contact_known';
  // Also an entry with an error: it is not on the list, and saving would erase it.
  if (Object.hasOwn(data.conversations ?? {}, alias) || Object.hasOwn(data.accounts ?? {}, alias)) return 'contact_alias_taken';
  const others = Object.values(waiting);
  if (others.some((w) => w.alias === alias || sameNumber(w.number, number))) return 'contact_waiting';
  if (others.length >= MAX_WAITING) return 'contact_too_many';
  const secret = findSecret(`${name}\n${text}`, { allowLinks: config.allowLinks });
  if (secret) return `secret: ${secret}`;
  return question.length > config.maxLength ? 'text_too_long' : null;
}

/** 'yes', 'no' or null: only the word alone, with or without the tag. Anything else is conversation, and allows nothing. */
export function answerOf(text) {
  const word = text.replace(/#[a-z2-9]{4}(?![a-z0-9])/gi, '').trim().replace(/[\s.!]+$/, '').toLowerCase().normalize('NFC');
  return ['yes', 'sim'].includes(word) ? 'yes' : ['no', 'não', 'nao'].includes(word) ? 'no' : null;
}
