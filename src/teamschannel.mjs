/**
 * An account of Microsoft Teams, with the same functions as `engine.mjs` and `telegram.mjs`. The rest of the courier does not know which one it is using.
 *
 * A person is the id that Microsoft Entra gives them. A private chat has another id, and every chat has an address to answer at; both only come
 * inside a message, so the ones of who is registered stay in `teams-places.json`, for the courier to be able to write after a restart.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EngineError } from './engine.mjs';
import { readJson, writeJson } from './files.mjs';
import { smallPicture } from './package.mjs';
import { MENTION } from './rules.mjs';
import { authorOf, conversationOf, isLogin, openFile, putFile, TeamsBot, TeamsListener, translate } from './teams.mjs';

const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const PLACES = 'teams-places.json';
/** Files waiting for the person to accept them. */
const OFFERS = 'offers';
const OFFER_TIME = 24 * 3_600_000;
const LAST_SEND_WAIT = 3000;
const DAY = 86_400_000;
/** Teams takes a while to know a new secret, or that socket mode was turned on: it tries again by itself. */
const FATAL_RETRY = 60_000;
const FATAL = ['login_refused', 'socket_mode_off'];

const isChannel = (jid) => /@thread\.(?:tacv2|skype)$/i.test(jid);
const numberOf = (jid) => (GUID.test(jid ?? '') ? jid : null);
const escape = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const pause = (ms, signal) => new Promise((r) => { const t = setTimeout(r, ms); signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); });

/** Buttons under a message. What is pressed is sent as a message of the person. */
const buttonsCard = (buttons) => ({
  contentType: 'application/vnd.microsoft.card.adaptive',
  content: {
    type: 'AdaptiveCard', version: '1.4', $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', body: [],
    actions: buttons.map((b) => ({ type: 'Action.Submit', title: b.label, data: { msteams: { type: 'messageBack', displayText: b.label, text: b.reply, value: { courier: 'button' } } } })),
  },
});

export class Teams {
  network = 'teams';

  label = 'Teams';

  /** What is sent is measured by the configuration alone: documents go to the person's OneDrive. */
  limits = { upload: Infinity, caption: Infinity, download: Infinity };

  /** What was not kept does not come again. */
  redelivers = false;

  managesGroups = false;

  marks = { read: '1f440_eyes', done: '2705_whiteheavycheckmark' };

  /** @param {{ file: string, log: Function, bot?: object, listener?: object, files?: RegExp, now?: Function }} o `file`: where the login is. The last four are for tests. */
  constructor({ file, log, bot = {}, listener = {}, files, now = Date.now }) {
    Object.assign(this, { file, log, options: { bot, listener }, files, now });
    this.dir = path.dirname(file);
    this.state = { status: 'disconnected', reason: 'opening' };
    this.handlers = { receive() {}, confirm() {}, changed() {}, warn() {} };
    this.seen = new Map(); // places of who wrote since it started, known or not: only in memory
    this.cut = new AbortController();
    this.leaving = null;
  }

  listen(handlers) { Object.assign(this.handlers, handlers); }

  // ---------------------------------------------------------------- what is particular to this network

  addressOf(number) { return number; }

  isGroup(jid) { return String(jid).startsWith('19:'); }

  numberOf(jid) { return numberOf(jid); }

  addresses() { return { canonical: (n) => n, matches: (seen, registered) => !!seen && seen === registered, refresh: async () => {} }; }

  /** Id of a message: the bot, the message and, in a channel, the thread. */
  #idIn(jid, id, thread = '') { return `${this.app.slice(0, 8)}:${id}:${isChannel(jid) ? thread || id : ''}`; }

  #idOf(activity, id = activity.id) { return this.#idIn(conversationOf(activity), id, /;messageid=(\d+)/.exec(activity.conversation?.id)?.[1]); }

  get app() { return String(this.bot?.app ?? readJson(this.file)?.app_id ?? '').toLowerCase(); }

  translate(activity) {
    const m = translate(activity, this.app);
    if (m?.target) m.target = this.#idOf(activity, m.target);
    if (m?.quoted) m.quoted.id = this.#idOf(activity, m.quoted.id);
    return m;
  }

  /** The name the organization shows. It proves nothing. */
  publicName(activity) { return String(activity.from?.name ?? ''); }

  groupName(activity) { return [activity.channelData?.team?.name, activity.channelData?.channel?.name ?? activity.conversation?.name].filter(Boolean).join(' / '); }

  pack(activity) { return JSON.stringify(activity); }

  unpack(text) { return JSON.parse(text); }

  /** HTML of our own, where nothing that somebody writes is markup. The signature goes in bold, and `@alias` of a participant rings for them. */
  compose(text, participants, canonical, { plain = false } = {}) {
    const header = plain ? null : /^\*(\[[^\]\n]*\])\*/.exec(text);
    const users = this.#places().users;
    const mentions = [];
    const rest = escape(header ? text.slice(header[0].length) : text).replace(MENTION, (all, alias) => {
      const p = participants.find((x) => x.alias === alias.toLowerCase());
      if (!p) return all;
      const tag = `<at>${p.alias}</at>`;
      if (!mentions.some((m) => m.text === tag)) mentions.push({ type: 'mention', text: tag, mentioned: { id: this.seen.get(p.number)?.user ?? users[p.number] ?? p.number, name: p.alias } });
      return all.slice(0, all.lastIndexOf('@')) + tag;
    });
    return { text: `${header ? `<b>${escape(header[1])}</b>` : ''}${rest}`.replace(/\r?\n/g, '<br>'), mentions };
  }

  /** The one-time code, alone or after the mention that a group needs for the bot to hear. */
  codeIn(activity) { return activity.value ? null : /^(?:@\S+\s+)?([a-z0-9]{12})$/.exec(translate(activity, this.app)?.text ?? '')?.[1] ?? null; }

  get paired() { return isLogin(readJson(this.file)); }

  get running() { return !!this.ear; }

  get me() { return this.app ? [this.app] : []; }

  get account() { return null; }

  #change(status, reason) {
    if (this.state.status === status && this.state.reason === reason) return;
    this.state = { status, reason };
    this.handlers.changed();
  }

  // ---------------------------------------------------------------- where each one is

  #places() {
    const kept = readJson(path.join(this.dir, PLACES));
    // The chats of another bot are not of this one.
    return kept?.app === this.app ? { chats: {}, users: {}, ...kept } : { app: this.app, chats: {}, users: {} };
  }

  /** Keeps where a registered conversation is, and the id that a mention of its author needs. The courier calls it, once it knows who it is. */
  keep({ remoteJid, participant }, activity) {
    const all = this.#places();
    const chat = { id: conversationOf(activity), serviceUrl: activity.serviceUrl };
    const who = participant ?? numberOf(remoteJid);
    const user = activity.from?.id;
    if (JSON.stringify(all.chats[remoteJid]) === JSON.stringify(chat) && (!who || all.users[who] === user)) return;
    writeJson(path.join(this.dir, PLACES), { ...all, chats: { ...all.chats, [remoteJid]: chat }, users: { ...all.users, ...(who && user ? { [who]: user } : {}) } }, 0o600);
  }

  #placeOf(jid) {
    const { chats } = this.#places();
    const place = this.seen.get(jid)?.chat ?? chats[jid];
    if (place) return place;
    if (!this.isGroup(jid)) throw new EngineError('bot_not_started');
    // The address is of the region of the organization: that of any other chat serves.
    const [other] = Object.values(chats);
    if (!other) throw new EngineError('group_no_access');
    return { id: jid, serviceUrl: other.serviceUrl };
  }

  // ---------------------------------------------------------------- connection

  #stamp() { try { return fs.statSync(this.file).mtimeMs; } catch { return null; } }

  async start() {
    if (this.ear) return;
    this.stamp = this.#stamp();
    const login = readJson(this.file);
    if (!isLogin(login)) { this.#change('disconnected', 'no_login'); return; }
    this.bot = new TeamsBot(login, this.options.bot);
    this.#change('disconnected', 'connecting');
    this.#hear();
  }

  #hear() {
    this.failedAt = null;
    const ear = new TeamsListener({
      bot: this.bot, log: this.log, receive: (activity) => this.#arrived(activity), ...this.options.listener,
      changed: (status) => {
        if (this.ear !== ear) return;
        if (FATAL.includes(status)) this.failedAt ??= this.now();
        // Trying again what was refused is not news until it works.
        else if (status === 'connecting' && FATAL.includes(this.state.reason)) return;
        this.#change(status === 'connected' ? status : 'disconnected', status);
      },
    });
    this.ear = ear;
    ear.start();
  }

  /** Called on each cycle: with another login in the file, starts over with it. */
  maintain() {
    if (this.stopping) return;
    if (this.#stamp() !== this.stamp) {
      this.ear?.stop();
      this.ear = null;
      this.seen.clear();
      this.#change('disconnected', 'connecting');
      return;
    }
    if (this.ear && this.failedAt && this.now() - this.failedAt > FATAL_RETRY) { this.ear.stop(); this.#hear(); }
    if (this.state.status === 'connected' && !(this.now() - this.looked < DAY)) { this.looked = this.now(); this.#lookAtSecret(); this.#dropOldOffers(); }
  }

  /** The secret of the bot ends one day, and then nothing arrives: the owner hears it a month before, once a week. */
  #lookAtSecret() {
    const left = Math.floor((Date.parse(readJson(this.file)?.expires) - this.now()) / DAY);
    const all = this.#places();
    if (!(left <= 30) || this.now() - (all.warned ?? 0) < 7 * DAY) return;
    writeJson(path.join(this.dir, PLACES), { ...all, warned: this.now() }, 0o600);
    this.handlers.warn('secretEnding', Math.max(0, left));
  }

  async stop() {
    this.stopping = true;
    if (this.leaving) await Promise.race([this.leaving.catch(() => {}), pause(LAST_SEND_WAIT, this.cut.signal)]);
    this.cut.abort();
    await this.ear?.stop();
    this.ear = null;
    return true;
  }

  // ---------------------------------------------------------------- receiving

  #arrived(activity) {
    const author = authorOf(activity, this.bot.tenant);
    if (activity?.type === 'invoke') { if (activity.name === 'fileConsent/invoke') this.#answered(activity, author); return true; }
    const m = translate(activity, this.app);
    if (!m || !activity.id) return true;
    const chat = { id: conversationOf(activity), serviceUrl: activity.serviceUrl };
    const group = activity.conversation?.conversationType !== 'personal';
    // In private, without a proven author there is nobody to answer to.
    if (group ? !this.isGroup(chat.id) : !author) return true;
    const jid = group ? chat.id : author;
    this.#see(jid, { chat });
    if (author) this.#see(author, { user: activity.from.id });
    const version = m.type === 'edit' ? `:edit-${Date.parse(activity.timestamp) || this.now()}` : m.type === 'deleted' ? ':deleted' : '';
    return this.handlers.receive([{ key: { remoteJid: jid, ...(group ? { participant: author } : {}), id: `${this.#idOf(activity)}${version}` }, msg: activity }]);
  }

  #see(who, what) {
    this.seen.set(who, { ...this.seen.get(who), ...what });
    if (this.seen.size > 1000) this.seen.delete(this.seen.keys().next().value);
  }

  async authorNumber({ remoteJid, participant }) { return numberOf(this.isGroup(remoteJid) ? participant : remoteJid); }

  async download(_, { url }, file, limit) {
    if (!this.bot) throw new EngineError('disconnected');
    const out = fs.openSync(file, 'w');
    let size = 0;
    try {
      for await (const chunk of await openFile(this.bot, url, this.cut.signal, this.files)) {
        size += chunk.length;
        if (size > limit) throw new EngineError('too_large');
        fs.writeSync(out, chunk);
      }
    } catch (e) { throw e instanceof EngineError ? e : new EngineError('no_answer'); } finally { fs.closeSync(out); }
  }

  // ---------------------------------------------------------------- sending

  newId() { return `teams-${randomBytes(8).toString('hex')}`; }

  /** In a group Teams takes pictures from a bot, and no other file. */
  refuses({ kind, mime }, inGroup) { return inGroup && !this.#isPicture(kind, mime) ? 'no_files_in_group' : null; }

  #isPicture(kind, mime) { return kind === 'image' && ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mime); }

  /** Same answers as in `engine.mjs`. 'confirmed' means that Teams took it, not that anyone read it. */
  sendText(jid, text, id, mentions = [], quote = null, buttons = []) {
    return this.#send(jid, { text, entities: mentions, ...(buttons.length ? { attachments: [buttonsCard(buttons)] } : {}) }, id, quote);
  }

  async sendFile(jid, { path: file, kind, name, mime, caption, mentions = [] }, id, quote = null) {
    if (this.#isPicture(kind, mime)) {
      const picture = await smallPicture(file).catch(() => { throw new EngineError('send_bad_picture'); });
      return this.#send(jid, { text: caption, entities: mentions, attachments: [{ contentType: 'image/jpeg', contentUrl: `data:image/jpeg;base64,${picture.toString('base64')}`, name }] }, id, quote);
    }
    if (this.isGroup(jid)) throw new EngineError('no_files_in_group');
    return this.#offer(jid, { file, name, caption, mentions }, id, quote);
  }

  sendVoice(jid, file, id, quote = null) { return this.sendFile(jid, { path: file, name: 'voice.ogg', caption: '' }, id, quote); }

  /** A document only goes after the person accepts it in Teams. Until then a copy waits here, for a day. */
  async #offer(jid, { file, name, caption, mentions }, id, quote) {
    const offer = randomBytes(16).toString('hex');
    const copy = path.join(this.dir, OFFERS, offer);
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.copyFileSync(file, copy);
    writeJson(`${copy}.json`, { to: jid, name, at: this.now() }, 0o600);
    const card = { contentType: 'application/vnd.microsoft.teams.card.file.consent', name, content: { description: name, sizeInBytes: fs.statSync(copy).size, acceptContext: { offer }, declineContext: { offer } } };
    let signal;
    try {
      signal = await this.#send(jid, { text: caption, entities: mentions, attachments: [card] }, id, quote);
      return signal;
    } finally { if (!signal) this.#dropOffer(offer); }
  }

  #dropOffer(offer) { for (const end of ['', '.json']) fs.rmSync(path.join(this.dir, OFFERS, `${offer}${end}`), { force: true }); }

  #dropOldOffers() {
    let names = [];
    try { names = fs.readdirSync(path.join(this.dir, OFFERS)); } catch { return; }
    for (const n of names.filter((x) => x.endsWith('.json'))) if (!(this.now() - readJson(path.join(this.dir, OFFERS, n))?.at < OFFER_TIME)) this.#dropOffer(n.slice(0, -5));
  }

  /** The person answered about a document. Teams waits little for an answer: the upload goes on apart. */
  #answered({ value }, author) {
    const offer = value?.context?.offer;
    if (!/^[0-9a-f]{32}$/.test(offer ?? '')) return;
    const copy = path.join(this.dir, OFFERS, offer);
    const about = readJson(`${copy}.json`);
    if (!about || about.to !== author) return;
    if (value.action !== 'accept') { this.#dropOffer(offer); this.log('file_declined'); return; }
    const { uploadUrl, contentUrl, uniqueId, fileType } = value.uploadInfo ?? {};
    this.uploading = (async () => {
      await putFile(uploadUrl, await fs.openAsBlob(copy), this.cut.signal, this.files);
      await this.bot.send(this.#placeOf(author), { type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.teams.card.file.info', contentUrl, name: about.name, content: { uniqueId, fileType } }] }, this.cut.signal);
      this.#dropOffer(offer);
      this.log('file_accepted');
    })().catch((e) => this.log('file_not_sent', { code: e?.code ?? 'unknown' }));
  }

  async #send(jid, activity, id, quote) {
    if (this.state.status !== 'connected' || this.stopping) throw new EngineError('disconnected');
    const place = this.#placeOf(jid);
    const [, quoted, thread] = quote?.id.split(':') ?? [];
    const message = { type: 'message', textFormat: 'xml', ...activity };
    // In a channel the answer goes in the thread; in a chat, it quotes.
    const to = isChannel(jid) && thread ? { ...place, id: `${jid};messageid=${thread}` } : place;
    const quoting = /^\d+$/.test(quoted ?? '') && !isChannel(jid)
      ? { ...message, text: `<quoted messageId="${quoted}"/> ${message.text ?? ''}`, entities: [...message.entities, { type: 'quotedReply', quotedReply: { messageId: quoted } }] } : null;
    const { signal } = this.cut;
    try {
      this.leaving = this.bot.send(to, quoting ?? message, signal).catch((e) => {
        if (!quoting || e.code !== 'send_400') throw e;
        this.log('quote_refused'); // nothing went out: the message matters more than the quote
        return this.bot.send(to, message, signal);
      });
      const sent = await this.leaving;
      this.handlers.confirm(id, 'confirmed', this.#idIn(jid, sent ?? id, thread));
      return 'confirmed';
    } catch (e) {
      if (!(e instanceof EngineError)) throw new EngineError('send_failed');
      if (e.left) return 'uncertain';
      throw this.#explained(e, jid);
    } finally { this.leaving = null; }
  }

  /** The same refusal means one thing of a person and another of a group. */
  #explained(e, jid) {
    const code = this.isGroup(jid) ? { bot_blocked: 'group_no_access' }[e.code] : { group_no_access: 'bot_not_started' }[e.code];
    return code ? new EngineError(code) : e;
  }

  /** Was this message received or sent by this bot? */
  reaches(id) { return String(id).split(':')[0] === this.app.slice(0, 8); }

  async react({ remoteJid, id }, symbol = 'like') {
    if (this.state.status !== 'connected') throw new EngineError('disconnected');
    if (!this.reaches(id)) throw new EngineError('other_bot');
    await this.bot.request(this.#placeOf(remoteJid), `activities/${encodeURIComponent(id.split(':')[1])}/reactions/${symbol}`, { method: 'PUT', signal: this.cut.signal });
  }

  // ---------------------------------------------------------------- lookups

  /** A bot only writes to who already wrote to it. */
  async unreachable(number) { try { this.#placeOf(number); return null; } catch (e) { return e.code; } }

  /** Aliases of who is not in the chat or team. */
  async missing(id, people) {
    const inside = new Set();
    let next = '';
    do {
      let page;
      try { page = await (await this.bot.request(this.#placeOf(id), `pagedmembers?pageSize=500${next && `&continuationToken=${encodeURIComponent(next)}`}`, { signal: this.cut.signal })).json(); } catch (e) { throw this.#explained(e, id); }
      for (const m of page.members ?? []) inside.add(String(m.aadObjectId ?? m.objectId ?? '').toLowerCase());
      next = page.continuationToken ?? '';
    } while (next);
    return people.filter((p) => !inside.has(p.number)).map((p) => p.alias);
  }
}
