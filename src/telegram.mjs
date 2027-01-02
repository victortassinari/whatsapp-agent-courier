/**
 * Everything that talks to Telegram, through the official Bot API, with the same functions as `engine.mjs`. The rest of the courier (queue,
 * limits, quiet hours, authority, transcription) does not know which of the two it is using.
 *
 * It asks for new messages by long polling: no address of this computer is exposed, and no webhook is set. The bot token is part of every
 * address of the API: no error, log line or state leaves here with an address or with a phrase from the server, only with a code.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EngineError, imageSize } from './engine.mjs';
import { FIRST_BOT, readJson, readOrFail, writeJson } from './files.mjs';
import { MENTION } from './rules.mjs';

const API = 'https://api.telegram.org';
const MB = 1024 * 1024;
/** Limits of the Bot API. */
export const TELEGRAM_LIMITS = { upload: 50 * MB, photo: 10 * MB, photoSides: 10_000, download: 20 * MB, caption: 1024 };
/** How long each question for new messages stays open. */
const POLL_SECONDS = 50;
/** Stopping: how long the message that is going out has to finish. Windows gives little more when the terminal closes. */
const LAST_SEND_WAIT = 3000;
/** Failures before the request left: nothing was sent, for sure. */
const NOT_CONNECTED = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'UND_ERR_CONNECT_TIMEOUT'];

export const isToken = (t) => typeof t === 'string' && /^\d{6,12}:[A-Za-z0-9_-]{30,50}$/.test(t);

/** The server's refusal as one of our codes. The phrase it sent stays here. */
function codeOf(status, phrase, group) {
  if (status === 401 || status === 404) return 'token_refused';
  if (status === 409) return /webhook/i.test(phrase) ? 'webhook_set' : 'bot_in_use';
  if (status === 429) return 'rate_limited';
  if (/blocked by the user|user is deactivated/i.test(phrase)) return 'bot_blocked';
  if (/kicked|not a member|not enough rights|have no rights|CHAT_WRITE_FORBIDDEN/i.test(phrase)) return 'group_no_access';
  if (/chat not found|initiate conversation|PEER_ID_INVALID/i.test(phrase)) return group ? 'group_no_access' : 'bot_not_started';
  if (status === 403) return group ? 'group_no_access' : 'bot_blocked';
  if (/file is too big/i.test(phrase)) return 'too_large';
  return `send_${status}`;
}

/** The API itself: one function per call, and errors that never carry the address. */
export class BotApi {
  #token;

  constructor(token, base = API) { this.#token = token; this.base = base; }

  /** `file`: `{ field, path, name, mime }`, to upload. Throws EngineError, with `retryAfter` (seconds) and `movedTo` when the server says so. */
  async call(method, params = {}, { file = null, timeout = 60_000, signal = null } = {}) {
    let request = { headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) };
    if (file) {
      const form = new FormData();
      for (const [k, v] of Object.entries(params)) if (v !== undefined) form.set(k, typeof v === 'string' ? v : JSON.stringify(v));
      form.set(file.field, await fs.openAsBlob(file.path, { type: file.mime }), file.name);
      request = { body: form };
    }
    const answer = await this.#fetch(`/bot${this.#token}/${method}`, { method: 'POST', ...request }, timeout, signal);
    let data;
    try { data = await answer.json(); } catch { throw new EngineError('no_answer', { left: true }); }
    if (data?.ok === true) return data.result;
    const status = data?.error_code ?? answer.status;
    const code = codeOf(status, String(data?.description ?? ''), Number(params.chat_id) < 0);
    const error = new EngineError(data?.parameters?.migrate_to_chat_id ? 'group_moved' : code, { left: status >= 500 });
    if (status === 429) error.retryAfter = Math.max(1, Number(data.parameters?.retry_after) || 30);
    if (data?.parameters?.migrate_to_chat_id) error.movedTo = String(data.parameters.migrate_to_chat_id);
    throw error;
  }

  /** The content of a file, as a stream. */
  async file(filePath, signal) {
    const answer = await this.#fetch(`/file/bot${this.#token}/${filePath}`, {}, 30 * 60_000, signal);
    if (!answer.ok) throw new EngineError(`file_${answer.status}`);
    return answer.body;
  }

  async #fetch(address, options, timeout, signal) {
    if (signal?.aborted) throw new EngineError('disconnected'); // nothing left
    try {
      // A redirect would take the token to another address.
      return await fetch(this.base + address, { redirect: 'error', ...options, signal: AbortSignal.any([AbortSignal.timeout(Math.ceil(timeout)), ...(signal ? [signal] : [])]) });
    } catch (e) {
      // A new error on purpose: the original has the address inside.
      const left = !NOT_CONNECTED.includes(e?.cause?.code);
      throw new EngineError(left ? 'no_answer' : 'disconnected', { left });
    }
  }
}

// ---------------------------------------------------------------- translation

const MEDIA = {
  animation: ['animation', 'mp4'], photo: ['photo', 'jpg'], video: ['video', 'mp4'], video_note: ['video', 'mp4'], voice: ['audio', 'ogg'], audio: ['audio', 'mp3'],
  sticker: ['sticker', 'webp'], document: ['document', 'bin'],
};
/** What somebody sent and has no text the courier knows. Anything outside these lists is a service notice, which is nobody's words. */
const NO_TEXT = ['location', 'venue', 'contact', 'poll', 'dice', 'story', 'paid_media', 'live_photo', 'checklist', 'rich_message', 'game', 'invoice'];

/** The buttons under a message, as the server takes them. A long label needs the whole row; short ones share it. */
export function keyboardOf(buttons) {
  const longest = Math.max(...buttons.map((b) => [...b.label].length));
  const perRow = longest > 18 ? 1 : longest > 10 || buttons.length === 4 ? 2 : 3;
  const rows = [];
  for (let i = 0; i < buttons.length; i += perRow) rows.push(buttons.slice(i, i + perRow).map((b) => ({ text: b.label, callback_data: b.reply })));
  return { inline_keyboard: rows };
}

/**
 * A press on a button of ours as the message the person would have typed, quoting the one with the buttons. Null if anything is missing or is not
 * what the server promises. The data is no proof of anything: an altered app can send whatever it likes there, as in a typed message. There is no
 * date: the server does not say when the press was, and the date of the message is another thing.
 */
export function readPress(query, bot = null) {
  const { id, from, data, message: m } = query ?? {};
  if (typeof id !== 'string' || !id || typeof data !== 'string' || !data.trim() || Buffer.byteLength(data) > 64) return null;
  if (!Number.isSafeInteger(from?.id) || !Number.isSafeInteger(m?.chat?.id) || !(Number.isSafeInteger(m.message_id) && m.message_id > 0)) return null;
  // One the bot can no longer open comes without the author: it is still known by its number.
  if (bot && m.from && m.from.id !== bot.id) return null;
  return {
    pressed: id, message_id: m.message_id, chat: { id: m.chat.id }, from: { id: from.id, is_bot: from.is_bot === true, first_name: from.first_name, last_name: from.last_name },
    text: data, reply_to_message: { message_id: m.message_id, text: String(m.text ?? m.caption ?? '') },
  };
}

/** In a supergroup the server numbers the messages for everyone. In private and in a basic group, each bot has a count of its own. */
const isSupergroup = (chat) => Number(chat) < -1_000_000_000_000;

/**
 * Id of a message. In private the chat is the person's own number, which must not reach receipts: `p` is enough, since the bot numbers all of
 * them together. `other` is the id of the bot, when it is not the first one of the account: `p<bot>:<id>`, `<chat>b<bot>:<id>`.
 */
const idIn = (chat, id, other = null) => {
  const group = String(chat).startsWith('-');
  return `${group ? chat : 'p'}${other && !isSupergroup(chat) ? `${group ? 'b' : ''}${other}` : ''}:${id}`;
};
const idOf = (msg) => idIn(msg.chat.id, msg.message_id, msg.otherBot);
const numberOf = (jid) => (/^[1-9]\d*$/.test(jid ?? '') ? jid : null);

/** Text with each mention as `@<user id>`: whoever delivers it swaps the id for the alias. `/ask@this_bot` counts as a mention of the bot. */
function readText(msg, bot) {
  const entities = msg.entities ?? msg.caption_entities ?? [];
  let text = msg.text ?? msg.caption ?? '';
  const mentions = [];
  const mine = `@${bot?.username ?? ''}`.toLowerCase();
  for (const e of [...entities].sort((a, b) => b.offset - a.offset)) {
    const piece = text.slice(e.offset, e.offset + e.length);
    let id = null;
    if (e.type === 'text_mention' && e.user?.id) id = String(e.user.id);
    else if (bot && mine.length > 1 && ((e.type === 'mention' && piece.toLowerCase() === mine) || (e.type === 'bot_command' && piece.toLowerCase().endsWith(mine)))) id = String(bot.id);
    if (!id) continue;
    mentions.unshift(id);
    text = `${text.slice(0, e.offset)}@${id}${text.slice(e.offset + e.length)}`;
  }
  return { text: text.trim(), mentions: [...new Set(mentions)] };
}

/** The file a message carries, or null. */
function mediaOf(msg) {
  const kind = Object.keys(MEDIA).find((k) => msg[k]);
  if (!kind) return null;
  const body = kind === 'photo' ? msg.photo.at(-1) : msg[kind];
  const [name, extension] = MEDIA[kind];
  return { name: body.file_name || `${name}.${kind === 'sticker' && body.is_animated ? 'tgs' : kind === 'sticker' && body.is_video ? 'webm' : extension}`, size: body.file_size ?? null, content: { file_id: body.file_id } };
}

/** The message being answered, as the server gives it. */
function quotedOf(quoted, msg, bot) {
  const { text, mentions } = readText(quoted, bot);
  return {
    id: idOf({ chat: msg.chat, ...quoted, otherBot: msg.otherBot }), text, mentions, author: quoted.from && !quoted.sender_chat ? String(quoted.from.id) : null,
    // A press only happens on a message of ours.
    mine: !!msg.pressed || (!!bot && quoted.from?.id === bot.id), media: mediaOf(quoted),
  };
}

/** The same shape as `translate`, in message.mjs, or null for what is nobody's words. `bot`: `{ id, username }`. */
export function translate(msg, bot = null) {
  const media = mediaOf(msg);
  if (msg.text === undefined && msg.caption === undefined && !media && !NO_TEXT.some((k) => msg[k])) return null;
  const { text, mentions } = readText(msg, bot);
  // In a group with topics, every message "answers" the one that opened the topic.
  const quoted = msg.reply_to_message?.forum_topic_created ? null : msg.reply_to_message;
  const edited = !!msg.edit_date && msg.edited === true;
  return {
    type: edited ? 'edit' : 'message', ...(edited ? { target: idOf(msg) } : {}),
    writtenAt: (msg.edit_date ?? msg.date) * 1000 || null, tampered: false, replaced: edited,
    text, mentions, mentionsMe: !!bot && mentions.includes(String(bot.id)),
    quoted: quoted ? quotedOf(quoted, msg, bot) : null,
    // Words that are not the sender's: forwarded, from a channel, or written by another bot in the sender's name.
    forwarded: !!(msg.forward_origin || msg.is_automatic_forward || msg.via_bot),
    // The file of an edited message was already delivered with the original.
    media: edited ? null : media,
  };
}

// ---------------------------------------------------------------- the channel

const pause = (ms, signal) => new Promise((r) => { const t = setTimeout(r, ms); signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); });

export class Telegram {
  network = 'telegram';

  label = 'Telegram';

  limits = TELEGRAM_LIMITS;

  /** The server gives a message again until it is told it was kept: one that could not be saved is asked for again, even after a restart. */
  redelivers = true;

  /** @param {{ file: string, log: Function, base?: string, pollSeconds?: number, retry?: number, lastSendWait?: number }} o `file`: where the token is. The last four are for tests. */
  constructor({ file, log, base = API, pollSeconds = POLL_SECONDS, retry = 2000, lastSendWait = LAST_SEND_WAIT }) {
    Object.assign(this, { file, log, base, pollSeconds, retry, lastSendWait });
    this.state = { status: 'disconnected', reason: 'opening' };
    this.handlers = { receive() {}, confirm() {}, changed() {}, moved() {} };
    this.bot = null;
    this.other = null; // id of the bot, if it is not the first one of this account
    this.offset = undefined;
    this.notKept = 0; // times in a row that a message could not be saved
    this.cut = new AbortController(); // ends a send when stopping
    this.leaving = null; // the send in progress
  }

  listen(handlers) { Object.assign(this.handlers, handlers); }

  // ---------------------------------------------------------------- what is particular to this network

  /** On Telegram whoever says who somebody is is the server, by a number that never changes: there is nothing to look up. */
  addressOf(number) { return number; }

  isGroup(jid) { return String(jid).startsWith('-'); }

  numberOf(jid) { return numberOf(jid); }

  addresses() { return { canonical: (n) => n, matches: (seen, registered) => !!seen && seen === registered, refresh: async () => {} }; }

  translate(msg) { return translate(msg, this.bot); }

  /** The name the person chose to show. It proves nothing. */
  publicName(msg) { return [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' '); }

  groupName(msg) { return msg.chat.title; }

  pack(msg) { return JSON.stringify(msg); }

  unpack(text) { return JSON.parse(text); }

  /**
   * Text without any markup, and the formatting apart: nothing somebody writes can break it. The signature goes in bold, and `@alias` of a group
   * participant becomes a mention, which rings for them.
   */
  compose(text, participants, canonical, { plain = false } = {}) {
    const mentions = [];
    const header = plain ? null : /^\*(\[[^\]\n]*\])\*/.exec(text);
    if (header) mentions.push({ type: 'bold', offset: 0, length: header[1].length });
    const next = header ? header[1] + text.slice(header[0].length) : text;
    for (const m of next.matchAll(MENTION)) {
      const p = participants.find((x) => x.alias === m[1].toLowerCase());
      if (p) mentions.push({ type: 'text_mention', offset: m.index, length: m[0].length, user: { id: Number(p.number), is_bot: false, first_name: p.alias } });
    }
    return { text: next, mentions };
  }

  /** The one-time code in a message: alone, or after `/start` or `/link`, which is how a link to the bot delivers it. */
  codeIn(msg) { return msg.pressed ? null : /^(?:\/(?:start|link)(?:@\w+)?\s+)?([a-z0-9]{12})$/.exec(String(msg.text ?? '').trim())?.[1] ?? null; }

  get paired() { return isToken(readJson(this.file)?.token); }

  get running() { return !!this.loop; }

  get me() { return this.bot ? [String(this.bot.id)] : []; }

  /** There is no phone number to compare. */
  get account() { return null; }

  #change(status, reason) {
    if (this.state.status === status && this.state.reason === reason) return;
    this.state = { status, reason };
    this.handlers.changed();
  }

  // ---------------------------------------------------------------- connection

  #stamp() { try { return fs.statSync(this.file).mtimeMs; } catch { return null; } }

  async start() {
    if (this.loop) return;
    this.stamp = this.#stamp();
    const { token } = readJson(this.file) ?? {};
    if (!isToken(token)) { this.#change('disconnected', 'no_login'); return; }
    this.api = new BotApi(token, this.base);
    this.bot = null;
    this.#change('disconnected', 'connecting');
    this.abort = new AbortController();
    this.loop = this.#run(this.abort.signal);
  }

  async #run(signal) {
    let failures = 0;
    while (!signal.aborted) {
      try {
        if (!this.bot) {
          const bot = await this.#identify(signal);
          this.other = this.#otherThanFirst(bot.id);
          this.bot = bot;
        }
        await this.#poll(signal);
        failures = 0;
        this.#change('connected', 'connected');
      } catch (e) {
        if (signal.aborted) return;
        failures++;
        const code = e instanceof EngineError ? e.code : 'no_answer';
        if (failures === 1 || failures % 20 === 0) this.log('telegram_failure', { code });
        // Insisting does not help: it waits for another token.
        if (code === 'token_refused') { this.#change('disconnected', code); return; }
        if (e.retryAfter) { await pause(e.retryAfter * 1000, signal); continue; }
        // The question left open by a courier that just stopped answers "in use" once.
        if (code !== 'bot_in_use' || failures > 2) this.#change('disconnected', ['bot_in_use', 'webhook_set'].includes(code) ? code : 'no_network');
        await pause(Math.min(this.retry * 2 ** (failures - 1), 60_000), signal);
      }
    }
  }

  async #identify(signal) {
    const { id, username, can_read_all_group_messages: readsGroups } = await this.api.call('getMe', {}, { signal });
    return { id, username, readsGroups: readsGroups === true };
  }

  /**
   * With another bot in the account the count of messages starts again, and a new one would look like one already delivered, or like the answer to
   * an old question. The first bot keeps the ids as they always were, so what is already on disk stays valid.
   */
  #otherThanFirst(id) {
    const file = path.join(path.dirname(this.file), FIRST_BOT);
    const first = readOrFail(file)?.id;
    if (!first) writeJson(file, { id });
    return first && first !== id ? String(id) : null;
  }

  /** Can this bot quote, or react to, the message with this id? Not to one that another bot of the account received or sent. */
  reaches(id) {
    const [chat] = id.split(':');
    return isSupergroup(chat) || (/^(?:p|-\d+b)(\d+)$/.exec(chat)?.[1] ?? null) === this.other;
  }

  /** One question for new messages. The next one, with a higher `offset`, is what tells the server these were kept: they are already on disk. */
  async #poll(signal) {
    const timeout = this.state.status === 'connected' ? this.pollSeconds : 0; // the first one answers right away, and says it is connected
    const updates = await this.api.call('getUpdates', { offset: this.offset, timeout, allowed_updates: ['message', 'edited_message', 'callback_query'] }, { timeout: (timeout + 20) * 1000, signal });
    for (const u of updates) {
      let kept = true;
      try { kept = this.#arrived(u) !== false; } catch (e) { this.log('passing_failure', { where: 'incoming', code: e?.code ?? e?.name ?? 'unknown' }); }
      if (!kept) {
        // The disk is full, or refused: neither this one nor the next ones are confirmed, so the server keeps them, in order.
        if (this.notKept++ % 20 === 0) this.log('incoming_not_saved');
        await pause(this.retry, signal);
        return;
      }
      this.notKept = 0;
      this.offset = u.update_id + 1;
      if (u.callback_query) this.#endPress(u.callback_query.id);
    }
  }

  /** The button stops spinning on the phone. Nobody waits for it, and it says nothing to whoever pressed. */
  #endPress(id) {
    const { signal } = this.abort;
    this.api.call('answerCallbackQuery', { callback_query_id: id }, { timeout: 15_000, signal })
      .catch((e) => { if (!signal.aborted) this.log('press_not_answered', { code: e?.code ?? 'unknown' }); });
  }

  /** The owner chose: the buttons leave the message. If it fails they stay there, and one more press is one more message. */
  chosen({ remoteJid, id }, msg) {
    if (!msg.pressed || this.state.status !== 'connected' || !this.reaches(id)) return;
    const { signal } = this.abort;
    this.api.call('editMessageReplyMarkup', { chat_id: Number(remoteJid), message_id: msg.message_id, reply_markup: { inline_keyboard: [] } }, { timeout: 15_000, signal })
      .catch((e) => { if (!signal.aborted) this.log('buttons_not_removed', { code: e?.code ?? 'unknown' }); });
  }

  /** Returns false if it must come again. */
  #arrived(update) {
    const raw = update.message ?? (update.edited_message && { ...update.edited_message, edited: true }) ?? readPress(update.callback_query, this.bot);
    const msg = raw && this.other ? { ...raw, otherBot: this.other } : raw; // saved with it: whoever reads it later may be another bot
    // An edit without text is a live location moving, or a poll: nobody said anything new.
    if (!msg?.chat || (msg.edited && msg.text === undefined && msg.caption === undefined)) return;
    const chat = String(msg.chat.id);
    if (msg.migrate_to_chat_id) { this.handlers.moved(chat, String(msg.migrate_to_chat_id)); return; }
    const group = this.isGroup(chat);
    // A message in the name of a chat (anonymous admin, channel) brings a made-up sender: there is no telling who wrote it.
    const author = msg.sender_chat || !msg.from || msg.from.is_bot ? null : String(msg.from.id);
    if (!group && author !== chat) return;
    // A press has no number of its own: the id of the press comes after that of the message with the buttons, which is the one to quote and react to.
    const version = msg.edited ? `:${msg.edit_date}` : msg.pressed ? `:press-${msg.pressed}` : '';
    return this.handlers.receive([{ key: { remoteJid: chat, ...(group ? { participant: author } : {}), id: `${idOf(msg)}${version}` }, msg }]);
  }

  /** Called on each cycle: with another token in the file, starts over with it. */
  maintain() {
    if (this.stopping || this.#stamp() === this.stamp) return;
    this.stamp = this.#stamp();
    this.abort?.abort();
    this.loop = null;
    this.offset = undefined;
    this.#change('disconnected', 'connecting');
  }

  async stop() {
    this.stopping = true;
    this.abort?.abort();
    if (this.leaving) await Promise.race([this.leaving.catch(() => {}), pause(this.lastSendWait, this.cut.signal)]);
    this.cut.abort();
    await this.loop;
    this.loop = null;
    return true;
  }

  // ---------------------------------------------------------------- receiving

  /** By the id the server gives. The @username and the name are not looked at. */
  async authorNumber({ remoteJid, participant }) { return numberOf(this.isGroup(remoteJid) ? participant : remoteJid); }

  async download(_, { file_id: id }, file, limit) {
    if (!this.api) throw new EngineError('disconnected');
    const { signal } = this.abort;
    const { file_path: filePath } = await this.api.call('getFile', { file_id: id }, { signal });
    if (!filePath) throw new EngineError('no_file');
    const out = fs.openSync(file, 'w');
    let size = 0;
    try {
      for await (const chunk of await this.api.file(filePath, signal)) {
        size += chunk.length;
        if (size > limit) throw new EngineError('too_large');
        fs.writeSync(out, chunk);
      }
    } catch (e) { throw e instanceof EngineError ? e : new EngineError('no_answer'); } finally { fs.closeSync(out); }
  }

  // ---------------------------------------------------------------- sending

  /** Only for us: the server gives the real id with the answer. */
  newId() { return `telegram-${randomBytes(8).toString('hex')}`; }

  /** Same answers as in `engine.mjs`. `mentions` are entities, from `compose`. 'confirmed' means the API accepted it, not that anyone received or read it. */
  sendText(jid, text, id, mentions = [], quote = null, buttons = []) {
    return this.#send('sendMessage', jid, { text, entities: mentions, link_preview_options: { is_disabled: true }, ...(buttons.length ? { reply_markup: keyboardOf(buttons) } : {}) }, id, quote);
  }

  sendFile(jid, { path: file, kind, name, mime, caption, mentions = [] }, id, quote = null) {
    const { size } = fs.statSync(file);
    const { width = 0, height = 0 } = kind === 'image' ? imageSize(file) : {};
    // What the server does not take as a photo goes as a document, whole.
    const photo = kind === 'image' && ['image/jpeg', 'image/png', 'image/webp'].includes(mime) && size <= this.limits.photo && width + height <= this.limits.photoSides
      && Math.max(width, height) <= 20 * Math.max(1, Math.min(width, height));
    const field = photo ? 'photo' : kind === 'video' ? 'video' : 'document';
    return this.#send({ photo: 'sendPhoto', video: 'sendVideo', document: 'sendDocument' }[field], jid, { caption, caption_entities: mentions }, id, quote, { field, path: file, name, mime });
  }

  sendVoice(jid, file, id, quote = null) {
    return this.#send('sendVoice', jid, {}, id, quote, { field: 'voice', path: file, name: path.basename(file), mime: 'audio/ogg' });
  }

  async #send(method, jid, params, id, quote, file = null) {
    // Stopping, it would be cut halfway, and nobody would know whether it went out.
    if (this.state.status !== 'connected' || this.stopping) throw new EngineError('disconnected');
    const { other } = this;
    const all = { chat_id: Number(jid), ...params, ...(quote ? { reply_parameters: { message_id: Number(quote.id.split(':')[1]), allow_sending_without_reply: true } } : {}) };
    // Half an hour at most, counting on a 50 KB per second internet.
    const timeout = file ? Math.min(2 * 60_000 + fs.statSync(file.path).size / 50, 30 * 60_000) : 60_000;
    try {
      this.leaving = this.api.call(method, all, { file, timeout, signal: this.cut.signal });
      const sent = await this.leaving;
      this.handlers.confirm(id, 'confirmed', idIn(jid, sent.message_id, other));
      return 'confirmed';
    } catch (e) {
      if (!(e instanceof EngineError)) throw new EngineError(`send_${e?.code ?? 'failed'}`);
      if (e.left) return 'uncertain';
      if (e.movedTo) this.handlers.moved(jid, e.movedTo);
      throw e;
    } finally { this.leaving = null; }
  }

  /** Telegram has a closed list of reactions for bots, and ✅ is not in it. */
  marks = { read: '👀', done: '👌' };

  /** Reacts to a received message. Another reaction of ours takes the place of the one before. */
  async react({ remoteJid, id }, symbol = '👍') {
    if (this.state.status !== 'connected') throw new EngineError('disconnected');
    if (!this.reaches(id)) throw new EngineError('other_bot');
    await this.api.call('setMessageReaction', { chat_id: Number(remoteJid), message_id: Number(id.split(':')[1]), reaction: [{ type: 'emoji', emoji: symbol }] }, { timeout: 30_000 });
  }

  // ---------------------------------------------------------------- lookups

  /** What the API does not let a bot do: list its groups, create one or add someone. The command says so, instead of trying. */
  managesGroups = false;

  /** Can the bot write to this person? Null if so, or the reason: a bot only writes to whoever pressed Start. */
  async unreachable(number) {
    try { await this.api.call('getChat', { chat_id: Number(number) }); return null; } catch (e) { return e.code; }
  }

  /** Aliases of who is seen out of the group. Without being an admin, the bot may not get the answer: then nothing is said. */
  async missing(id, people) {
    await this.api.call('getChat', { chat_id: Number(id) }); // throws if the bot is not there
    const out = [];
    for (const p of people) {
      const member = await this.api.call('getChatMember', { chat_id: Number(id), user_id: Number(p.number) }).catch(() => null);
      if (['left', 'kicked'].includes(member?.status)) out.push(p.alias);
    }
    return out;
  }

  /** Does it receive every message of the group? If not, only the ones addressed to it (privacy mode). Asks again: the person may have just changed it. */
  async hearsAll(id) {
    this.bot = await this.#identify(this.abort.signal);
    if (this.bot.readsGroups) return true;
    const own = await this.api.call('getChatMember', { chat_id: Number(id), user_id: this.bot.id }).catch(() => null);
    return ['administrator', 'creator'].includes(own?.status);
  }
}
