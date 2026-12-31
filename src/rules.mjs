/** Sending rules, without disk or network: configuration, quiet hours, daily limit, repetition, final text and who owns the reply. */
import { createHash } from 'node:crypto';
import { isAlias, DEFAULT_OWNER, isGuest } from './contacts.mjs';
import { fileLimits } from './attachments.mjs';
import { readTranscription } from './transcription.mjs';
import { locale } from './locales.mjs';

/** Defaults. The `config.json` in the data folder can change any of them. */
export const DEFAULT_CONFIG = {
  minIntervalSeconds: 20,
  /** Messages per day. null: no limit. */
  dailyLimit: null,
  /** How many urgent notices still go through after the limit. */
  urgentReserve: 10,
  quietHours: { start: '22:00', end: '07:00' },
  /** The same text, from the same agent and project, inside this window counts as repeated. */
  repeatMinutes: 30,
  /** A notice that did not go out within this time loses its meaning and is discarded, with a receipt. */
  expireHours: 24,
  maxLength: 1500,
  keepDays: 14,
  /** React with 👍 to the delivered message, as a sign of seen. */
  react: true,
  /** Refuse a message that looks like a secret also in the owner's conversation. In the others the check is never turned off. */
  filterOwnerSecrets: true,
  /** Let web links through in every conversation, even with a long code inside. Never in voice messages or in the content of files. */
  allowLinks: false,
  /** With more than one account: tell the owner, through another one, that an account lost its connection, and that it is back. */
  backupNotice: true,
  /** Language of the messages people read: `en` or `pt-BR`. */
  language: 'en',
  /** Aliases of the conversations agents answer by voice. Only the client uses it, to fill in `reply_with`. */
  replyWithVoice: [],
};

/** Characters spoken in one voice message. The same number is in `client/voice.py`. */
const MAX_SPOKEN = 1000;

const numberIn = (v, fallback, min, max) => (Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback);
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Joins the file with the defaults, with limits that protect the account even if someone gets a value wrong. */
export function readConfig(raw) {
  const b = raw && typeof raw === 'object' ? raw : {};
  const p = DEFAULT_CONFIG;
  const s = b.quietHours === null ? null : { ...p.quietHours, ...b.quietHours };
  return {
    minIntervalSeconds: numberIn(b.minIntervalSeconds, p.minIntervalSeconds, 10, 3600),
    dailyLimit: numberIn(b.dailyLimit, p.dailyLimit, 1, Infinity),
    urgentReserve: numberIn(b.urgentReserve, p.urgentReserve, 0, 30),
    quietHours: s && TIME.test(s.start) && TIME.test(s.end) ? { start: s.start, end: s.end } : (s && p.quietHours),
    repeatMinutes: numberIn(b.repeatMinutes, p.repeatMinutes, 0, 1440),
    expireHours: numberIn(b.expireHours, p.expireHours, 1, 72),
    maxLength: numberIn(b.maxLength, p.maxLength, 100, 3000),
    keepDays: numberIn(b.keepDays, p.keepDays, 1, 90),
    react: b.react !== false,
    // Only `false`, spelled like that, turns it off: a wrong value or a damaged file leaves it on.
    filterOwnerSecrets: b.filterOwnerSecrets !== false,
    // Only `true`, spelled like that, turns it on.
    allowLinks: b.allowLinks === true,
    backupNotice: b.backupNotice !== false,
    language: b.language === 'pt-BR' ? 'pt-BR' : 'en',
    replyWithVoice: Array.isArray(b.replyWithVoice) ? b.replyWithVoice.filter(isAlias) : p.replyWithVoice,
    /** In bytes; in the configuration file, in MB: { "files": { "mediaMB": 64, "documentMB": 100, "receivedMB": 200 } }. */
    files: fileLimits(b),
    /** Local command that turns audio into text; null: the audio is delivered without text. */
    transcription: readTranscription(b.transcription),
  };
}

const minutesOf = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

/** Is it inside the quiet hours? Accepts a range that crosses midnight. */
export function inQuietHours(quietHours, now = new Date()) {
  if (!quietHours) return false;
  const m = now.getHours() * 60 + now.getMinutes();
  const start = minutesOf(quietHours.start);
  const end = minutesOf(quietHours.end);
  return start <= end ? m >= start && m < end : m >= start || m < end;
}

/** Day on the computer clock (the limit resets at local midnight). */
export function localDay(d = new Date()) {
  const n = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${n(d.getMonth() + 1)}-${n(d.getDate())}`;
}

/** Daily count; resets when the day changes, but keeps the time of the last send. */
export function counterOfDay(counter, now = new Date()) {
  const day = localDay(now);
  return counter?.day === day ? counter : { day, sent: 0, lastSent: counter?.lastSent ?? 0 };
}

/** Can it send now? Returns null if it can, or the reason for waiting. */
export function waitReason(item, { config, counter, now = new Date() }) {
  const c = counterOfDay(counter, now);
  // Someone waits for it: it passes like an urgent one, without being called urgent.
  const passes = item.urgent || item.now;
  const limit = config.dailyLimit === null ? Infinity : config.dailyLimit + (passes ? config.urgentReserve : 0);
  if (c.sent >= limit) return 'daily_limit';
  if (!passes && inQuietHours(config.quietHours, now)) return 'quiet_hours';
  // Files of the same request go out almost together, as a person would; the limit counts each one.
  const interval = item.batch && item.batch === c.lastBatch ? 3 : config.minIntervalSeconds;
  // The clock module covers the case of the computer time going back.
  if (Math.abs(now.getTime() - c.lastSent) < interval * 1000) return 'interval';
  return null;
}

const clean = (t, max) => String(t ?? '').replace(/[\p{Cc}\p{Cf}*_~`#[\]]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** Most buttons under one message, and the longest label, in characters. The same numbers are in `client/core.py`. */
const MAX_BUTTONS = 8;
const MAX_LABEL = 40;
/** Bytes of what a press sends back: the limit is of Telegram. */
const MAX_REPLY = 64;

/** The buttons of a request, `[{ label, reply }]`: empty without any, null if one of them is not valid. */
export function readButtons(raw) {
  if (raw == null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_BUTTONS) return null;
  const clean = (t) => (typeof t === 'string' && t.isWellFormed() && !/\p{Cc}/u.test(t) ? t.trim() : '');
  const buttons = raw.map((b) => ({ label: clean(b?.label), reply: clean(b?.reply) }));
  return buttons.every((b) => b.label && [...b.label].length <= MAX_LABEL && b.reply && Buffer.byteLength(b.reply) <= MAX_REPLY) ? buttons : null;
}

/** Checks and cleans a request from the queue. `owner`: the owner's alias, which as a target is the same as none. `ownerToo`: other targets that
 *  are also a conversation with the owner. Returns `{ item }` or `{ error }`. */
export function validateRequest(p, fileName, config, owner = DEFAULT_OWNER, ownerToo = []) {
  if (!p || typeof p !== 'object') return { error: 'unreadable_request' };
  if (!/^\d{13}-[0-9a-f]{8}$/.test(p.id) || `${p.id}.json` !== fileName) return { error: 'unreadable_request' };
  if (!/^#[a-z2-9]{4}$/.test(p.tag) || !['notice', 'question', 'file', 'voice'].includes(p.type)) return { error: 'unreadable_request' };
  // In a voice message, the text is what was spoken: it comes along to go through the same checks.
  const voice = p.type === 'voice';
  const hasFile = voice || p.type === 'file';
  const file = hasFile ? p.file : null;
  if (hasFile && !(file && typeof file.name === 'string' && Number.isInteger(file.size) && /^[0-9a-f]{64}$/.test(file.sha256))) {
    return { error: 'unreadable_request' };
  }
  if (p.to != null && !isAlias(p.to)) return { error: 'unknown_recipient' };
  // Text only, without signature, to copy and paste: only to the owner, because in a group the signature says who wrote it.
  const plain = p.plain === true;
  const to = p.to == null || [DEFAULT_OWNER, owner].includes(p.to) ? null : p.to;
  if (plain && (p.type !== 'notice' || (to && !ownerToo.includes(to)))) return { error: 'plain_owner_only' };
  // The received message this one answers, by the `id` the agent saw.
  if (p.replyTo != null && !/^\d{13}-[0-9a-f]{16}$/.test(p.replyTo)) return { error: 'unreadable_request' };
  if (typeof p.text !== 'string' || (!p.text.trim() && (voice || !file))) return { error: 'empty_text' };
  // Removes control characters, except line break (and tab, when the text is for copying).
  const withoutCr = p.text.replace(/\r\n?/g, '\n');
  const text = (plain ? withoutCr.replace(/[^\P{Cc}\n\t]/gu, '') : withoutCr.replace(/\t/g, ' ').replace(/[^\P{Cc}\n]/gu, '')).trim();
  if (text.length > Math.min(config.maxLength, voice ? MAX_SPOKEN : Infinity)) return { error: 'text_too_long' };
  const buttons = readButtons(p.buttons);
  if (!buttons || (buttons.length && p.type !== 'notice')) return { error: 'invalid_buttons' };
  // Who to mention in the text that follows the audio. The courier checks later that they are in the group.
  const mention = voice ? p.mention ?? [] : [];
  if (!Array.isArray(mention) || mention.length > 20 || !mention.every(isAlias)) return { error: 'unreadable_request' };
  return {
    item: {
      id: p.id, tag: p.tag, type: p.type, text, urgent: p.urgent === true, now: p.now === true || (!!p.replyTo && !isGuest(p.to)),
      agent: clean(p.agent, 40) || 'Agent', project: clean(p.project, 60) || 'no project',
      created: Number(p.id.slice(0, 13)),
      ...(to ? { to } : {}),
      ...(plain ? { plain } : {}),
      ...(p.replyTo ? { replyTo: p.replyTo } : {}),
      // The answer to the owner, or to a guest, leaves by the account they wrote to, whatever the default is now.
      ...(isAlias(p.account) && (!to || isGuest(to)) ? { account: p.account } : {}),
      ...(mention.length ? { mention } : {}),
      ...(buttons.length ? { buttons } : {}),
      ...(file && {
        file: { name: file.name, size: file.size, sha256: file.sha256, asDocument: file.asDocument === true },
        batch: /^[0-9a-f]{8}$/.test(p.batch) ? p.batch : null,
        part: /^\d{1,2} of \d{1,2}$/.test(p.part) ? p.part : null,
      }),
    },
  };
}

/** Content fingerprint, to find repetition without keeping the text. */
export function repeatKey(item) {
  // In a code to copy, uppercase and space make a difference: two similar ones are not the same.
  const t = item.plain ? `plain\n${item.text}` : item.text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
  // The same speech comes out different every time it is generated: in a voice message only the text counts. `_already_spoken`, in client/core.py,
  // does this same calculation.
  const file = item.type === 'voice' ? null : item.file;
  return createHash('sha256').update([item.type, item.agent, item.project, t, file?.sha256 ?? '', file?.name ?? '', file?.asDocument ?? '',
    ...(item.to ? [item.to] : []), ...(item.mention ? [`@${item.mention.join(' ')}`] : []), ...(item.replyTo ? [`^${item.replyTo}`] : []),
    ...(item.buttons ? [JSON.stringify(item.buttons)] : [])].join('\n')).digest('hex').slice(0, 32);
}

/**
 * Message as it goes out on WhatsApp. The tag is on the first line: long text is folded with "Read more" and the quote only
 * shows the beginning, and it is by the tag that the courier confirms the send and links the reply to the question.
 */
export function buildMessage(item, times = 1, inGroup = false, L = locale('en')) {
  // No tag in sight: the reply that quotes this message is found by its id, kept in the receipt.
  if (item.plain) return item.text;
  const header = `*[${item.agent} · ${item.project}]* ${item.tag}`;
  const lines = [header + (item.part ? ` (${item.part})` : '') + (item.urgent ? L.message.urgent : '')];
  if (item.text) lines.push(item.text);
  if (times > 1) lines.push(L.message.repeated(times));
  // In a group there is loose conversation: only the quote or the tag says it is a reply.
  if (item.type === 'question' && inGroup) lines.push(L.message.replyQuote(item.tag));
  else if (item.type === 'question') lines.push(L.message.replyHere(item.tag));
  return lines.join('\n');
}

/** A voice message has no caption: who sent it and the tag to answer with go in this text, right after it. With `plain`, only that the voice is generated. */
export const buildSignature = ({ agent, project, tag, mention = [] }, L = locale('en'), plain = false) =>
  [`${plain ? '' : `*[${agent} · ${project}]* ${tag}\n`}${L.message.voiceAbove}`, ...mention.map((x) => `@${x}`)].join(' ');

/** `@alias` in a text. Before the @ there cannot be a letter, digit or dot: otherwise an e-mail would become a mention. */
export const MENTION = /(?<![\p{L}\p{N}_.@+-])@([a-z0-9][a-z0-9-]*)(?![\p{L}\p{N}_@]|\.[\p{L}\p{N}])/giu;

/**
 * `@alias` of a group participant becomes a real mention: the person's phone rings and their name appears in place. `canonical` gives the number
 * as it is on WhatsApp; without it, or with an alias that is not from the group, the text stays as written. Returns `{ text, numbers }`. The number
 * only exists in what goes to WhatsApp: queue, receipt and log keep the alias.
 */
export function mentionPeople(text, participants, canonical) {
  const numbers = new Set();
  const next = text.replace(MENTION, (all, alias) => {
    const number = canonical(participants.find((p) => p.alias === alias.toLowerCase())?.number);
    if (!number) return all;
    numbers.add(number);
    return `@${number}`;
  });
  return { text: next, numbers: [...numbers] };
}

/**
 * The way back: in a received message, the mention arrives as `@` and the person's number (or internal code). Replaces each one with what
 * `aliasOf` answers, or with `@unknown`. Also works for an `@` that looks like a phone number that the person wrote by hand. When in doubt it replaces: a
 * number cannot pass from here to the agent.
 */
export async function replaceMentions(text, mentions, aliasOf) {
  const user = (jid) => jid.split('@')[0];
  const found = [...text.matchAll(/@\+?(\d+)/g)].map((m) => m[1]).filter((d) => d.length >= 8 || mentions.some((j) => user(j) === d));
  const names = new Map();
  for (const d of new Set(found)) names.set(d, await aliasOf(mentions.find((j) => user(j) === d) ?? null, d) ?? 'unknown');
  return text.replace(/@\+?(\d+)/g, (all, d) => (names.has(d) ? `@${names.get(d)}` : all));
}

/**
 * Which send is this reply to?
 * 1. It carries (or quotes) a tag: it belongs to the tag's owner, or to nobody if the tag is unknown or there are two. 2. Only one open question: it is that one. 3. None open, but one was
 * answered less than 5 minutes ago: it is a continuation. 4. Otherwise, it has no owner.
 */
export function requestAnswered(tags, receipts, now = Date.now()) {
  // Also what is in the middle of sending, or ended without certainty: the person may have seen it and replied.
  const sent = receipts.filter((r) => r.state === 'sent' || (r.attempts > 0
    && (r.state === 'sending' || (r.state === 'failed' && r.reason === 'unconfirmed'))));
  if (tags.length) {
    const owners = sent.filter((r) => tags.includes(r.tag));
    return owners.length === 1 && tags.length === 1 ? owners[0].id : null;
  }
  const questions = sent.filter((r) => r.type === 'question' && now - r.updated < 24 * 3_600_000);
  const open = questions.filter((r) => !r.answered);
  if (open.length === 1) return open[0].id;
  if (open.length) return null;
  const recent = questions.filter((r) => now - r.answered < 5 * 60_000);
  return recent.length === 1 ? recent[0].id : null;
}

/**
 * With what authority a received message reaches the agent: 'owner', 'execute', 'read' or null. `who` is the participant found
 * by number, with the role and permission from contacts.json, or null for unknown. Forwarded brings someone else's words, and one from a doubtful author may not be
 * theirs: both go without authority. So does a contact, always. The text is not looked at, on purpose: nothing written in a message changes this value.
 */
export function authorityOf({ forwarded, uncertain }, who) {
  if (!who || who.role === 'contact' || forwarded || uncertain) return null;
  return who.role === 'owner' ? 'owner' : who.permission === 'execute' ? 'execute' : 'read';
}

/** Only letters and digits, without accents: "Café Station" and "cafe-station" are the same. */
const simplify = (t) => String(t ?? '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Who does the text call by name at the beginning ("cafe: go ahead")? The project, the agent or both together count, whole or
 * by the start (4 letters or more). Returns the agent, 'inbox' (called on purpose, or a name that serves more than one) or
 * null when there is no known name.
 */
function calledByName(text, known, now) {
  const name = simplify(/^\s*([^:\n]{2,60}):/.exec(text)?.[1]);
  if (!name) return null;
  if (name === 'inbox' || name === 'recepcao') return 'inbox'; // the second one is the same word, for whoever writes in Portuguese
  const names = (k) => [simplify(k.project), simplify(k.agent), simplify(k.agent + k.project), simplify(k.project + k.agent)];
  let found = known.filter((k) => names(k).includes(name));
  if (!found.length && name.length >= 4) found = known.filter((k) => names(k).some((n) => n.startsWith(name)));
  const unique = (list) => [...new Map(list.map((k) => [`${k.agent}\n${k.project}`, k])).values()];
  if (!found.length) return null;
  for (const list of [unique(found), unique(found.filter((k) => Math.abs(now - (k.heartbeat ?? 0)) < 30_000))]) {
    if (list.length === 1) return { agent: list[0].agent, project: list[0].project };
  }
  return 'inbox';
}

/**
 * Where a received message goes. `inReplyTo`: the question (or notice) it answers, or null. `to`: { agent, project }
 * or 'inbox'. Order: tag, name at the start of the text, only open question, inbox.
 * @param {{text: string, tags: string[]}} m
 * @param {{agent: string, project: string, inbox?: boolean, heartbeat?: number}[]} listeners
 */
export function route(m, receipts, listeners = [], now = Date.now()) {
  const owner = (id) => {
    const r = receipts.find((x) => x.id === id);
    return r ? { inReplyTo: id, to: { agent: r.agent, project: r.project } } : { inReplyTo: null, to: 'inbox' };
  };
  if (m.tags.length) return owner(requestAnswered(m.tags, receipts, now));
  const called = calledByName(m.text, [...receipts, ...listeners.filter((o) => !o.inbox)], now);
  if (!called) return owner(requestAnswered([], receipts, now));
  if (called === 'inbox') return { inReplyTo: null, to: 'inbox' };
  // Only the questions from whoever was called count.
  const theirs = receipts.filter((r) => r.agent === called.agent && r.project === called.project);
  return { inReplyTo: requestAnswered([], theirs, now), to: called };
}

/** All sessions of the project, when there is no telling which agent. */
export const ANY_AGENT = '*';

/**
 * Where a message from another conversation goes: always someone from the project that owns it, never the inbox nor another project. In a group only
 * the tag links the message to a question, and only to a question asked there. An unknown sender answers no question and chooses no agent.
 */
export function routeFromConversation(m, conversation, known, receipts, listeners = [], now = Date.now()) {
  const everyone = { agent: ANY_AGENT, project: conversation.project };
  if (!known) return { inReplyTo: null, to: everyone };
  const fromProject = (x) => simplify(x.project) === simplify(conversation.project);
  const here = receipts.filter((r) => r.to === conversation.alias);
  const inReplyTo = m.tags.length || conversation.type === 'person' ? requestAnswered(m.tags, here, now) : null;
  const r = here.find((x) => x.id === inReplyTo);
  // The question may have come from another project, with an explicit target: the reply goes back to whoever asked.
  if (r) return { inReplyTo, to: { agent: r.agent, project: r.project } };
  const called = calledByName(m.text, [...receipts, ...listeners.filter((o) => !o.inbox)].filter(fromProject), now);
  return { inReplyTo: null, to: called && called !== 'inbox' ? called : everyone };
}