/**
 * Everything that talks to WhatsApp, behind a few functions: `start`, `sendText`, `sendFile`, `sendVoice`, `react`, `download`, `state` and
 * `stop`, plus the number and group lookups. What arrives and what the server confirms go out through the functions passed to `listen`.
 *
 * It is one of the two networks: `telegram.mjs` has the same functions, and the service only knows these.
 *
 * No function here writes a number, name or text to the log: errors go out with a code only.
 */
import {
  areJidsSameUser, generateMessageIDV2, getAudioDuration, isJidBroadcast, isJidGroup, isJidNewsletter, isJidStatusBroadcast, isLidUser, isPnUser, jidDecode,
  jidNormalizedUser, proto, WAMessageStatus,
} from 'baileys';
import fs from 'node:fs';
import { Addresses } from './addresses.mjs';
import { translate } from './message.mjs';
import { PACKAGE } from './package.mjs';
import { mentionPeople } from './rules.mjs';
import { openSession, setAsideOldSession } from './session.mjs';

/** Drops where insisting does not help, or makes it worse: stops and warns. The login stays saved in all of them. */
const FINAL = { 401: 'session_ended', 403: 'account_blocked', 411: 'session_ended', 440: 'replaced' };
const VERSION_REFUSED = 405;
const RESTART = 515;
/** How long to wait for the server's confirmation before answering that it is not known yet. */
const SERVER_WAIT = 30_000;
const MEDIA_WAIT = 60_000;
/** How long the package has to build and deliver a message, not counting the file size. */
const SEND_WAIT = 2 * 60_000;
const BETWEEN_COPIES = 15 * 60_000;

/** The package logger carries numbers and names: it stays silent. */
const SILENT = { level: 'silent', child: () => SILENT, trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} };

/** `left` says whether the message may have left the computer: false is certainty that it did not. */
export class EngineError extends Error {
  constructor(code, { left = false } = {}) {
    super(code);
    Object.assign(this, { code, left });
  }
}

export const addressOf = (number) => `${number}@s.whatsapp.net`;
export const isGroup = (jid) => isJidGroup(jid) === true;
/** Digits only, from an address with a number; null for an internal code or third-party hosted accounts. */
export const numberOf = (jid) => (isPnUser(jid) ? jidDecode(jid)?.user ?? null : null);

const httpCode = (e) => e?.output?.statusCode;
const defer = (ms) => { let t; const p = new Promise((r) => { t = setTimeout(r, ms, 'timeout'); }); return { p, stop: () => clearTimeout(t) }; };

/** Width and height of PNG and JPEG, so the photo appears in the right proportion: without an image library, the package does not calculate it. */
export function imageSize(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const b = Buffer.alloc(256 * 1024);
    const n = fs.readSync(fd, b, 0, b.length, 0);
    if (n > 24 && b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    if (n > 4 && b.readUInt16BE(0) === 0xffd8) {
      for (let i = 2; i + 9 < n && b[i] === 0xff;) {
        const m = b[i + 1];
        if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
        i += 2 + b.readUInt16BE(i + 2);
      }
    }
    return {};
  } finally { fs.closeSync(fd); }
}

export class Engine {
  /** @param {{ dir: string, log: Function, package?: object, now?: () => number, serverWait?: number }} o `dir` is the login folder. */
  constructor({ dir, log, package: pkg = PACKAGE, now = Date.now, serverWait = SERVER_WAIT }) {
    Object.assign(this, { dir, log, package: pkg, now, serverWait });
    this.state = { status: 'disconnected', reason: 'opening' };
    this.waitingServer = new Map(); // message id -> function that receives the result
    this.sent = new Map(); // the last ones, so the recipient's phone can ask again for one that did not open
    this.handlers = { receive() {}, confirm() {}, changed() {}, ignore: () => false };
    this.downloading = new Set(); // downloads in progress, so stopping does not wait for them
    this.opening = new Set(); // functions that give up on the ones the server has not answered yet
    this.lastCopy = 0;
    this.needsSaving = false;
  }

  /**
   * `receive(items)`: new messages, `{ key, msg, update }`. It is called once, without waiting, so the receiver writes to disk right away. The same
   * message may come twice (see `#beforeHeld`): the first one is the one that counts.
   * `confirm(id, 'confirmed' | 'refused')`: server answer, which may come much later. `changed()`: the state changed.
   * `ignore(jid)`: group that is not interesting, so it is not even decrypted.
   */
  listen(handlers) { Object.assign(this.handlers, handlers); }

  // ---------------------------------------------------------------- what is particular to this network

  network = 'whatsapp';

  label = 'WhatsApp';

  addressOf(number) { return addressOf(number); }

  isGroup(jid) { return isGroup(jid); }

  numberOf(jid) { return numberOf(jid); }

  addresses() { return new Addresses({ dir: this.dir, now: this.now }); }

  translate(msg) { return translate(msg, this.me); }

  /** The name the person chose to show. It proves nothing. */
  publicName(msg) { return msg.pushName ?? ''; }

  /** The message as text, to wait on disk, and back. */
  pack(msg) { return Buffer.from(proto.WebMessageInfo.encode(proto.WebMessageInfo.fromObject(msg)).finish()).toString('base64'); }

  unpack(text) { return proto.WebMessageInfo.decode(Buffer.from(text, 'base64')); }

  /** The final text and what `mentions` takes, in the sending functions. */
  compose(text, participants, canonical) {
    const r = mentionPeople(text, participants, canonical);
    return { text: r.text, mentions: r.numbers.map(addressOf) };
  }

  /** Aliases of who is not in the group. */
  async missing(id, people, addresses) {
    const numbers = await this.participants(id);
    return people.filter((p) => !numbers.some((n) => addresses.matches(n, p.number) === true)).map((p) => p.alias);
  }

  get paired() { return this.session?.paired() ?? false; }

  get running() { return !!this.socket; }

  /** Our addresses, with number and with internal code. */
  get me() {
    const me = this.session?.state.creds.me;
    return [me?.id, me?.lid].filter(Boolean).map((j) => jidNormalizedUser(j));
  }

  /** The connected account's number, or null. */
  get account() { return this.me.map(numberOf).find(Boolean) ?? null; }

  #change(status, reason) {
    if (this.state.status === status && this.state.reason === reason) return;
    this.state = { status, reason };
    this.handlers.changed();
  }

  // ---------------------------------------------------------------- connection

  /**
   * Opens the login and starts connecting; does not wait for the connection. Without a login, only connects with `pair: { number, show }`: asks
   * for the 8-letter code and hands it to `show`. The code never goes to the log.
   */
  async start({ pair: pairing = null } = {}) {
    if (this.socket) return;
    if (pairing && !this.setAside) { setAsideOldSession(this.dir); this.setAside = true; }
    this.session = await openSession(this.dir);
    if (this.session.restored) this.log('login_restored_from_copy');
    if (!this.paired && !pairing) {
      this.session.close();
      this.#change('disconnected', 'no_login');
      return;
    }
    this.pairing = pairing;
    this.stopping = false;
    this.#change('disconnected', pairing ? 'pairing' : 'connecting');
    const s = this.package.createSocket({
      auth: this.session.state,
      logger: SILENT,
      autoConnect: false,
      reconnect: (x) => this.#reconnectDelay(x),
      // Discreet presence: the account does not appear online, and its phone keeps receiving notifications.
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      shouldIgnoreJid: (jid) => this.#isIgnored(jid),
      getMessage: async (key) => this.sent.get(key.id),
      // Called when building the message: before that, a failure is certainty that nothing left.
      patchMessageBeforeSending: (m) => { if (!m.reactionMessage) this.built = true; return m; },
    });
    this.socket = s;
    const emit = s.ev.emit;
    s.ev.emit = (event, data) => { this.#beforeHeld(event, data); return emit.call(s.ev, event, data); };
    s.ev.on('creds.update', () => { this.#saveLogin(); });
    s.ev.on('connection.update', (x) => { this.#onConnection(x); });
    s.ev.on('messages.upsert', ({ messages }) => { this.#arrived(messages.map((msg) => ({ key: msg.key, msg }))); });
    s.ev.on('messages.update', (list) => { this.#updated(list); });
    s.ev.on('message-receipt.update', (list) => { for (const { key } of list) if (key.fromMe) this.#serverSaid(key.id, 'confirmed'); });
    // The package does not warn when the server accepts a common message, only when it refuses: reads the answer directly.
    s.ws.on('CB:ack,class:message', ({ attrs }) => { this.#serverSaid(attrs.id, attrs.error ? 'refused' : 'confirmed', attrs.error); });
    s.connect().catch(() => {}); // the reason arrives through connection.update
  }

  #isIgnored(jid) {
    if (!jid) return false;
    if (isJidStatusBroadcast(jid) || isJidBroadcast(jid) || isJidNewsletter(jid)) return true;
    return isJidGroup(jid) ? this.handlers.ignore(jid) : false;
  }

  /** Milliseconds until trying again, each time longer, up to 5 minutes; false to stop. */
  #reconnectDelay({ statusCode, attempt }) {
    if (this.stopping || FINAL[statusCode]) return false;
    if (statusCode === RESTART) return 0; // part of pairing
    if (!this.paired) return false;
    if (statusCode === VERSION_REFUSED) return 5 * 60_000;
    // A bit of randomness, so it does not always come back to the same beat.
    return Math.round(Math.min(2000 * 2 ** (attempt - 1), 5 * 60_000) * (0.8 + Math.random() * 0.4));
  }

  #onConnection({ connection, lastDisconnect, qr, isNewLogin }) {
    // The first QR code says the server is ready to give the code. It is not shown itself.
    if (qr && this.pairing && !this.codeRequested) {
      this.codeRequested = true;
      this.socket.requestPairingCode(this.pairing.number).then(
        (code) => { this.log('code_requested'); this.pairing?.show(code); },
        (e) => { this.log('code_refused', { code: httpCode(e) ?? 'no_answer' }); this.#stopPairing('code_refused'); },
      );
    }
    if (isNewLogin) { this.log('paired'); this.#copy(); }
    if (connection === 'open') {
      this.pairing = null;
      this.#change('connected', 'connected');
      this.#copy();
    }
    if (connection === 'close') {
      for (const respond of [...this.waitingServer.values()]) respond('uncertain');
      const code = httpCode(lastDisconnect?.error);
      this.log('connection_lost', { code: code ?? 'unknown' });
      if (this.stopping) return;
      if (code === RESTART) return;
      if (!this.paired) { this.#stopPairing('code_expired'); return; }
      this.#change('disconnected', FINAL[code] ?? (code === VERSION_REFUSED ? 'version_refused' : 'no_network'));
    }
  }

  #stopPairing(reason) {
    this.pairing = null;
    this.#change('disconnected', reason);
  }

  #saveLogin() {
    // Failed (disk busy): `maintain` tries again on each cycle.
    this.saving = this.session.saveCreds().then(() => { this.needsSaving = false; }, () => {
      if (!this.needsSaving) this.log('login_not_saved');
      this.needsSaving = true;
    });
  }

  #copy() {
    try {
      this.session.copy();
      this.lastCopy = this.now();
    } catch (e) { this.log('login_copy_failed', { code: e.code ?? e.errcode ?? 'unknown' }); this.lastCopy = this.now() - BETWEEN_COPIES + 60_000; }
  }

  /** Routine care, called on each cycle. */
  maintain() {
    if (!this.socket) return;
    if (this.needsSaving) this.#saveLogin();
    if (this.paired && this.now() - this.lastCopy > BETWEEN_COPIES) this.#copy();
  }

  /** Closes the connection and the login database. Whatever the package still held back is delivered first. */
  async stop() {
    this.stopping = true;
    const s = this.socket;
    this.socket = null;
    // Also without a connection: a download goes on by itself after a drop.
    for (const giveUp of this.opening) giveUp();
    for (const stream of this.downloading) stream.destroy(new EngineError('disconnected'));
    if (!s) return true;
    let clean = true;
    const deadline = defer(8000);
    try {
      if (await Promise.race([s.disconnect().then(() => s.destroy()), deadline.p]) === 'timeout') clean = false;
      this.cutSend?.(clean ? 'stopped' : 'timeout');
      await this.saving;
      this.#copy();
    } catch { clean = false; }
    deadline.stop();
    this.session.close();
    return clean;
  }

  // ---------------------------------------------------------------- receiving

  /**
   * Sees each message at the instant the package opens it. Coming back from a drop it holds events for up to 30 seconds, after already having
   * confirmed receipt to the server, and merges those with the same conversation and the same id, without looking at whose they are: a power
   * failure would lose everything, and a message could vanish or change content because of someone else. The normal event is still heard: if a
   * new version of the package stops passing through here, nothing stops arriving, and `8-contract.test.mjs` catches it.
   */
  #beforeHeld(event, data) {
    try {
      // Copies: the package changes the held message.
      if (event === 'messages.upsert') this.#arrived(data.messages.map((msg) => ({ key: { ...msg.key }, msg: { ...msg } })));
      if (event === 'messages.update') this.#edits(data);
    } catch (e) { this.log('passing_failure', { where: 'incoming', code: e?.code ?? e?.name ?? 'unknown' }); }
  }

  #arrived(items) {
    const ours = items.filter(({ key }) => key?.id && key.remoteJid && !key.fromMe && !this.#isIgnored(key.remoteJid));
    if (ours.length) this.handlers.receive(ours);
  }

  #updated(list) {
    for (const { key, update } of list) {
      if (!key.fromMe) continue;
      if (update.status === WAMessageStatus.ERROR) this.#serverSaid(key.id, 'refused', update.messageStubParameters?.[0]);
      else if (update.status >= WAMessageStatus.SERVER_ACK) this.#serverSaid(key.id, 'confirmed');
    }
    this.#edits(list);
  }

  #edits(list) {
    this.#arrived(list.filter(({ update }) => update.message?.editedMessage)
      .map(({ key, update }) => ({ key: { ...key }, msg: { key, message: update.message, messageTimestamp: update.messageTimestamp }, update: true })));
  }

  /**
   * The sender's number, as the server delivers it: directly, in the alternate address or through the internal code mapping. Null without a
   * number, or if two of them disagree. The profile name is not looked at.
   */
  async authorNumber(key) {
    const sides = isGroup(key.remoteJid) ? [key.participant, key.participantAlt] : [key.remoteJid, key.remoteJidAlt];
    const numbers = sides.map(numberOf);
    for (const lid of sides.filter((j) => isLidUser(j))) {
      // Stopping: not knowing now is not the same as the server not saying.
      if (!this.socket) throw new EngineError('disconnected');
      numbers.push(numberOf(await this.socket.signalRepository.lidMapping.getPNForLID(lid) ?? ''));
    }
    const unique = [...new Set(numbers.filter(Boolean))];
    return unique.length === 1 ? unique[0] : null;
  }

  /** Saves a media file to `file`. Above the limit throws `too_large` without downloading the rest. The content is not opened. */
  async download({ key, msg }, content, file, limit, onProgress = () => {}) {
    if (!this.socket) throw new EngineError('disconnected');
    // A video note is a common video with another name, which the package does not know how to download.
    const { ptvMessage, ...rest } = content;
    const target = { ...msg, key, message: ptvMessage ? { videoMessage: ptvMessage } : rest };
    const opening = this.package.downloadMedia(target, { logger: SILENT, requestAgain: this.socket.updateMediaMessage });
    let giveUp;
    const stopped = new Promise((_, no) => { giveUp = () => no(new EngineError('disconnected')); });
    this.opening.add(giveUp);
    let stream;
    try {
      stream = await Promise.race([this.#withTimeout(opening), stopped]);
      if (this.stopping) throw new EngineError('disconnected');
    } catch (e) {
      opening.then((late) => late.destroy(), () => {}); // nobody will read it
      throw e;
    } finally { this.opening.delete(giveUp); }
    this.downloading.add(stream);
    let stalled;
    const watch = () => { clearTimeout(stalled); stalled = setTimeout(() => stream.destroy(new EngineError('media_stalled')), MEDIA_WAIT); };
    const out = fs.openSync(file, 'w');
    let size = 0;
    try {
      watch();
      for await (const chunk of stream) {
        size += chunk.length;
        if (size > limit) throw new EngineError('too_large');
        fs.writeSync(out, chunk);
        watch();
        onProgress();
      }
    } finally {
      clearTimeout(stalled);
      fs.closeSync(out);
      stream.destroy();
      this.downloading.delete(stream);
    }
  }

  async #withTimeout(promise, ms = MEDIA_WAIT) {
    const deadline = defer(ms);
    try {
      const r = await Promise.race([promise, deadline.p]);
      if (r === 'timeout') throw new EngineError('no_answer');
      return r;
    } finally { deadline.stop(); }
  }

  // ---------------------------------------------------------------- sending

  #serverSaid(id, signal, error) {
    if (!id) return;
    if (error) this.log('server_refused', { code: error });
    this.waitingServer.get(id)?.(signal);
    this.handlers.confirm(id, signal);
  }

  /** Id for the next message. The caller saves it before sending, to recognize a confirmation that arrives after a drop. */
  newId() { return generateMessageIDV2(this.session?.state.creds.me?.id); }

  /** @returns {Promise<'confirmed'|'refused'|'uncertain'>} Throws EngineError when it is certain that nothing left. */
  /** `mentions`: addresses of the mentioned people, whose number is already in the text after the @. `quote`: `{ id, participant, text }`, what is being answered. */
  sendText(jid, text, id, mentions = [], quote = null) {
    // No link preview: it would make the computer open the address in the text.
    return this.#send(jid, { text, linkPreview: null, ...(mentions.length ? { mentions } : {}) }, id, SEND_WAIT, quote);
  }

  /** `kind`: 'image', 'video' or 'document'. */
  sendFile(jid, { path: file, kind, name, mime, caption, mentions = [] }, id, quote = null) {
    const common = { mimetype: mime, caption, ...(mentions.length ? { mentions } : {}) };
    // Half an hour at most, counting on a 50 KB per second internet.
    const limit = Math.min(SEND_WAIT + fs.statSync(file).size / 50, 30 * 60_000);
    // `jpegThumbnail` null: the package would call outside programs (ffmpeg) to make the thumbnail.
    if (kind === 'image') return this.#send(jid, { image: { url: file }, jpegThumbnail: null, ...imageSize(file), ...common }, id, limit, quote);
    if (kind === 'video') return this.#send(jid, { video: { url: file }, jpegThumbnail: null, ...common }, id, limit, quote);
    return this.#send(jid, { document: { url: file }, fileName: name, ...common }, id, limit, quote);
  }

  /** Voice message, from an Ogg/Opus file. It takes no caption. It goes without the drawing of the sound wave: making it would need one more dependency. */
  async sendVoice(jid, file, id, quote = null) {
    const duration = await getAudioDuration(file);
    return this.#send(jid, { audio: { url: file }, ptt: true, ...(duration ? { seconds: Math.ceil(duration) } : {}), mimetype: 'audio/ogg; codecs=opus' }, id, SEND_WAIT, quote);
  }

  async #send(jid, content, id, limit = SEND_WAIT, quote = null) {
    if (this.state.status !== 'connected' || this.stopping) throw new EngineError('disconnected');
    const server = new Promise((r) => { this.waitingServer.set(id, r); });
    // Stopping does not wait for an upload: with the connection closed, it would be for nothing.
    const stopped = new Promise((r) => { this.cutSend = r; });
    this.built = false;
    let deadline = defer(limit);
    try {
      const quoted = quote && { key: { remoteJid: jid, fromMe: false, id: quote.id, ...(quote.participant ? { participant: quote.participant } : {}) }, message: { conversation: quote.text } };
      const sending = this.socket.sendMessage(jid, content, { messageId: id, ...(quoted ? { quoted } : {}) });
      const msg = await Promise.race([sending, deadline.p, stopped]);
      if (msg === 'stopped') {
        sending.catch(() => {});
        // Not even built when the connection closed: it cannot leave anymore.
        if (!this.built) throw new EngineError('disconnected');
        return 'uncertain';
      }
      // Past the deadline, but it may still leave at any moment: there is no telling that it did not leave.
      if (msg === 'timeout') { sending.catch(() => {}); return 'uncertain'; }
      deadline.stop();
      this.sent.set(id, msg?.message);
      if (this.sent.size > 50) this.sent.delete(this.sent.keys().next().value);
      deadline = defer(this.serverWait);
      const r = await Promise.race([server, deadline.p]);
      return r === 'timeout' ? 'uncertain' : r;
    } catch (e) {
      if (e instanceof EngineError) throw e;
      // Nothing left if the message was not even built, or if the package refused before writing. Timed out and network error after that are doubt.
      const http = httpCode(e);
      if (this.built && (!e?.isBoom || http === 408)) return 'uncertain';
      throw new EngineError([403, 404].includes(http) && isGroup(jid) ? 'group_no_access' : http === 428 ? 'disconnected' : `send_${http ?? e?.code ?? 'failed'}`);
    } finally {
      deadline.stop();
      this.cutSend = null;
      this.waitingServer.delete(id);
    }
  }

  /** What is shown on a message that an agent read, and on one it finished. */
  marks = { read: '👀', done: '✅' };

  /** Reacts to a received message. Another reaction of ours takes the place of the one before. */
  async react({ remoteJid, id, participant }, symbol = '👍') {
    if (this.state.status !== 'connected') throw new EngineError('disconnected');
    const key = { remoteJid, id, fromMe: false, ...(participant ? { participant } : {}) };
    await this.#withTimeout(this.socket.sendMessage(remoteJid, { react: { text: symbol, key } }), 30_000);
  }

  // ---------------------------------------------------------------- lookups

  /**
   * Asks the server what number this is on WhatsApp: a Brazilian mobile may be there without the ninth digit. One at a time, because the answer does
   * not repeat the question. Null: it is not on WhatsApp. On the way, the server gives the number's internal code, and the package keeps the pair.
   */
  async checkNumber(number) {
    if (this.state.status !== 'connected') throw new EngineError('disconnected');
    const r = await this.#withTimeout(this.socket.onWhatsApp(number));
    if (!r) throw new EngineError('no_answer');
    const canonical = r.length === 1 && r[0].exists ? numberOf(r[0].jid) : null;
    if (canonical) await this.#withTimeout(this.socket.signalRepository.lidMapping.getLIDForPN(addressOf(canonical)));
    return canonical;
  }

  /** Groups the account is in: `{ id, name }`. Only to show in the terminal. */
  async groups() {
    if (this.state.status !== 'connected') throw new EngineError('disconnected');
    const all = await this.#withTimeout(this.socket.groupFetchAllParticipating());
    return Object.values(all).map((g) => ({ id: g.id, name: g.subject }));
  }

  /** Creates a group with these addresses and returns `{ id }`. Whoever does not let contacts add them stays out: see `participants`. */
  async createGroup(name, addresses) {
    if (this.state.status !== 'connected') throw new EngineError('disconnected');
    const g = await this.#withTimeout(this.socket.groupCreate(name, addresses));
    return { id: g.id };
  }

  /** Adds people to a group. Returns the server's answer for each address: `200`, or the reason (`403`: their privacy requires an invite). */
  async addToGroup(id, addresses) {
    if (this.state.status !== 'connected') throw new EngineError('disconnected');
    const r = await this.#withTimeout(this.socket.groupParticipantsUpdate(id, addresses, 'add'));
    return addresses.map((_, i) => String(r[i]?.status ?? 'no_answer'));
  }

  /** Makes someone who is in the group an admin of it. Returns the server's answer: `200`, or the reason. */
  async makeAdmin(id, address) {
    if (this.state.status !== 'connected') throw new EngineError('disconnected');
    const r = await this.#withTimeout(this.socket.groupParticipantsUpdate(id, [address], 'promote'));
    return String(r[0]?.status ?? 'no_answer');
  }

  /** Changes the photo of a group, for everyone in it. `picture`: the bytes of a JPEG. */
  setPicture(id, picture) { return this.#manage(() => this.socket.updateProfilePicture(id, picture)); }

  /** The link that lets whoever has it into the group. It is the one already in use, not a new one. */
  async inviteLink(id) {
    const code = await this.#manage(() => this.socket.groupInviteCode(id));
    if (!/^[\w-]{10,60}$/.test(code ?? '')) throw new EngineError('no_answer');
    return `https://chat.whatsapp.com/${code}`;
  }

  /** What only some can do in a group: the server answers 401 or 403 to who is not an admin, or is not there. */
  async #manage(ask) {
    if (this.state.status !== 'connected') throw new EngineError('disconnected');
    try { return await this.#withTimeout(ask()); } catch (e) {
      if (e instanceof EngineError) throw e;
      throw new EngineError([401, 403, 404].includes(e?.data) ? 'not_allowed' : Number.isInteger(e?.data) ? `refused_${e.data}` : 'no_answer');
    }
  }

  /** Numbers of a group's participants; null in place of whoever the server does not give the number for. */
  async participants(id) {
    if (this.state.status !== 'connected') throw new EngineError('disconnected');
    const g = await this.#withTimeout(this.socket.groupMetadata(id)).catch((e) => { throw [403, 404].includes(httpCode(e)) ? new EngineError('group_no_access') : e; });
    return Promise.all(g.participants.filter((p) => !this.me.some((j) => areJidsSameUser(j, p.id)))
      .map((p) => this.authorNumber({ remoteJid: id, participant: p.id, participantAlt: p.phoneNumber ?? p.lid })));
  }
}
