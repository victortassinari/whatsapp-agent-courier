/**
 * The courier of one account: a single cycle, one step at a time, with state always saved to disk. Only a long send and the downloads go on apart,
 * so one does not hold up the other, nor the cycle. The engine is what talks to WhatsApp or to
 * Telegram. With more than one account there is one of these for each, over the same queue, receipts and replies (see `hub.mjs`).
 */
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sendingKind, checkCopy, checkDigest, isVoice, keepReceived, mimeOf } from './attachments.mjs';
import { DAMAGED, writeJson, readWithStatus, readJson, readOrFail, cleanOld, listJson } from './files.mjs';
import {
  idForFile, DEFAULT_OWNER, MAIN_ACCOUNT, checkNewGroup, isGuest, moveGroup, numberDigest, readList, sameNumber, saveAccount, saveConversation, saveNewGroup, saveParticipant,
} from './contacts.mjs';
import { EngineError } from './engine.mjs';
import { cleanRequest, contactRefusal, answerOf } from './outreach.mjs';
import { ANSWER_WINDOW, GUEST_TEXT, Guests } from './guests.mjs';
import {
  authorityOf, repeatKey, counterOfDay, localDay, inQuietHours, route, routeFromConversation, readConfig, buildMessage, buildSignature, waitReason,
  replaceMentions, validateRequest,
} from './rules.mjs';
import { findSecret } from './secrets.mjs';
import { transcribeAll } from './transcription.mjs';
import { localeFor } from './locales.mjs';

/** After this, a message without confirmation leaves the queue with a receipt saying it is unknown whether it went out. */
const CONFIRM_TIMEOUT = 10 * 60_000;
/** A message that has not opened yet, or whose author has not been verified yet: wait this long before proceeding without it. */
const OPEN_TIMEOUT = 2 * 60_000;
/** An edit without proof of who made it waits for the version with proof to go ahead. */
const UNPROVEN_DELAY = 5000;
/** Failures while delivering the same message before giving up on it and notifying. */
const MAX_FAILURES = 5;
/** How long a cycle waits for a send or a delivery it started. After that they go on apart, and the cycle takes care of the rest. */
const PATIENCE = 5000;
/** Files being downloaded at once, each of another conversation. */
const MAX_DOWNLOADS = 3;
/**
 * A file that does not download is tried again for this long, waiting 5 seconds, then 10, 20... The rest of the conversation waits with it, so not
 * for more: the time is of the conversation, and past it each of the next files has a single try.
 */
const DOWNLOAD_TIMEOUT = 2 * 60_000;
/** Nobody looked for this long: the computer was suspended. What waits for the network starts counting again. */
const SUSPENDED = 2 * 60_000;
/** Without a connection there is no trying: after this long the text is delivered without its file. */
const OFFLINE_TIMEOUT = 10 * 60_000;
/** The client writes the files of one request in a row. If some do not show up in this time (it crashed halfway), the others go without them. */
const BATCH_WAIT = 10_000;
/** Attempts in a row in which the disk refused what arrived, before saying it on the computer. */
const DISK_FAILURES = 5;
/** Asked to stop in the middle of a send: how long it has to finish before the connection closes. `--stop` waits 90 seconds in all. */
const LAST_SEND_WAIT = 30_000;

/** Agent-facing notes for messages the courier could not turn into a person's text. */
const TEXTS = {
  noText: '[message with no text the courier recognizes; see it on your phone]',
  undecrypted: '[a message arrived that the courier could not open; see it on your phone]',
  gone: '[a message was deleted before the courier read it]',
  deleted: '[the person deleted a message that had already been delivered]',
  failed: '[a message arrived that the courier could not deliver; see it on your phone]',
};

const NOT_DOWNLOADED = 'could not download it; see it on your phone';
/** Longest text of a message being answered that goes along with the answer. */
const QUOTED_TEXT = 4000;
/** The file of the message being answered downloads apart from the file of the message itself. */
const quotedSlot = (name) => `${name}#quoted`;

const isAudio = (a) => !!a.file && a.mime?.startsWith('audio/');
/** The audios of a message without a transcript, also those of the message it answers. */
const audiosOf = (message) => [...message.attachments, ...(message.quoted?.attachments ?? [])].filter((a) => isAudio(a) && a.transcript === undefined && a.noTranscript === undefined);
const digest = (...parts) => createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);
/** Someone outside has nothing to do with the names of the owner's agents and projects: only the words go to them, without signature or tag. */
const isOutside = (conv) => conv?.type === 'guest' || isContact(conv);
/** A person whom the owner allowed an agent to write to. */
const isContact = (conv) => conv?.type === 'person' && conv.participants[0].role === 'contact';
const tagsOf = (text) => text.toLowerCase().match(/#[a-z2-9]{4}(?![a-z0-9])/g) ?? [];

/** All the receipts on disk, of every account. */
export const readReceipts = (c) => listJson(c.receipts).map((n) => readJson(path.join(c.receipts, n))).filter(Boolean);

/** Short error name for the log and state. The error message does not go in: it may carry a number or text. */
const errorCode = (e) => (e instanceof EngineError ? e.code : `error_${e?.output?.statusCode ?? e?.code ?? e?.name ?? 'unknown'}`);

/** Name of a new request in the queue: the time it was made, and something random. */
export const noticeId = (now) => `${String(now).padStart(13, '0')}-${randomBytes(4).toString('hex')}`;

export class Service {
  /**
   * @param {{ c: object, engine: object, log: Function, notify: Function, say?: Function, now?: () => number }} o
   * `say` writes to the owner's terminal (never the number or message text). `pair`: ask for the code to connect the second number.
   * `saveTarget`: the owner asked to save the number from `contacts.json` as the only valid one. `onCode` receives the connection code, so the
   * setup assistant can show it in another terminal.
   * With more than one account: `account` is this one's alias, `c` has its paths, `shared` has what all of them use (`receipts` and `live()`, the
   * aliases running now), `save` receives the state instead of the file, and `onStop` is called when the owner asks the courier to stop.
   * `patience` is for tests.
   */
  constructor({ c, engine, log, notify, say = console.log, now = Date.now, pair = false, saveTarget = false, onCode = null,
    account = MAIN_ACCOUNT, shared = null, save = (state) => writeJson(c.state, state), before = readJson(c.state, {}), onStop = () => {}, patience = PATIENCE }) {
    Object.assign(this, { c, engine, log, notify, say, now, onCode, pairRequested: pair, targetRequested: saveTarget, account, save, onStop, patience });
    this.started = now();
    this.lastCycle = now();
    this.diskFailures = 0; // attempts in a row in which the disk refused what arrived
    this.awake = 0; // when the computer came back from being suspended
    this.everConnected = before.everConnected === true;
    // A drop that crosses a restart keeps the time it started.
    this.connection = { status: 'disconnected', reason: 'opening', since: (before.connection?.status === 'disconnected' && before.connection.since) || now() };
    this.pairing = readOrFail(c.pairing);
    this.addresses = engine.addresses();
    this.seen = new Set(readOrFail(c.seen, []));
    this.unsorted = []; // arrived and not yet known which conversation: memory only, because they may belong to none allowed
    this.deliveryFailures = new Map(); // how many times each arrived message could not be delivered
    this.sendFailures = new Map(); // per request: { times, until }
    this.markFailures = new Map(); // per message: { times, until }
    this.toReact = []; // delivered messages that have not received 👍 yet; memory only, one attempt each
    this.delivering = null; // the delivery in progress, one at a time
    this.stuck = new Set(); // conversations whose turn failed: tried again on the next cycle, never at once
    this.downloading = new Map(); // name of the message -> its download in progress
    this.downloaded = new Map(); // name of the message -> its attachments, until it is delivered
    this.downloadFailures = new Map(); // name of the message -> { times, until }
    // Conversation -> { first, last, times }: failures in a row, of any file of it. `drops` are the ones where the connection fell.
    this.downloadRows = { failures: new Map(), drops: new Map() };
    this.fileEnded = false; // a download ended since the last look at the messages
    this.batches = new Map(); // batch with files still missing in the queue -> when it was first seen
    this.sending = null; // the send in progress, one at a time
    this.leaving = null; // id of the request in it
    /** Calls running, names of the messages in them, and messages ready whose turn has not come. */
    this.transcriptions = new Set();
    this.beingTranscribed = new Set();
    this.transcribed = new Map();
    this.abort = new AbortController(); // stops the transcription when stopping
    this.problem = null;
    this.problemNotified = null;
    this.outageNotified = false;
    this.conversationErrors = '';
    this.contacts = null; // the last good list; null: none so far
    this.owner = DEFAULT_OWNER; // owner's alias, from contacts.json
    this.conversations = [];
    this.primary = account === MAIN_ACCOUNT; // whose is a notice without a target
    this.names = []; // targets that also mean the owner, on this account
    this.elsewhere = []; // targets of the other accounts
    this.guests = new Guests({ file: c.guests, account, now, log });
    this.pausedUntil = 0; // the server asked for a pause
    this.badList = null; // why the current file does not serve
    this.unreadable = new Map(); // since when each queue request does not open
    this.retry = { until: 0, failures: 0 };
    this.lastCleanup = 0;
    this.lastOrder = 0;
    this.stopping = false;
    this.exitCode = 0;
    this.shared = shared ?? { receipts: readReceipts(c), live: () => [account] };
    this.#attempt('contacts', () => this.#readContacts());
    engine.listen({
      receive: (items) => this.#arrived(items.filter((x) => !this.#attempt('link', () => this.#link(x))).map(({ key, msg, update }) => ({ key, msg, update: !!update }))),
      confirm: (id, signal, realId) => this.#attempt('confirmation', () => this.#confirmed(id, signal, realId)),
      moved: (from, to) => this.#attempt('group_moved', () => this.#groupMoved(from, to)),
      changed: () => this.wake?.(),
      warn: (what, n) => this.#attempt('warning', () => this.tellOwner(this.#L().service.warnings[what](n), { project: this.engine.network, account: this.account })),
      ignore: (jid) => !this.conversations.some((x) => x.id === jid),
    });
  }

  /**
   * Allowed numbers and conversations. A bad entry is left out, and the owner is warned in the terminal once. If the whole file cannot be used
   * (vanished, saved halfway), the last good list applies: with an empty list, everything that arrived would be discarded.
   */
  #readContacts() {
    const { reason = null, contacts, guests, owner, conversations, errors, account, elsewhere } = readList(this.c.contacts, this.account);
    if (reason === 'account_missing') return; // it left the file, and whoever started it is about to stop it
    if (reason !== this.badList) {
      this.badList = reason;
      this.log(reason ? 'contacts_list_bad' : 'contacts_list_ok', reason ? { reason, usingPrevious: !!this.contacts } : {});
      // Busy goes away by itself. With no good list at all, the connection warns, since it does not open.
      if (reason && reason !== 'contacts_busy' && this.contacts && this.primary) {
        const L = this.#L();
        const phrase = L.service.badListPhrase(L.service.badList[reason]);
        this.say(phrase);
        Promise.resolve(this.notify(L.service.badListTitle, phrase)).catch(() => {});
      }
    }
    if (reason) return;
    this.contacts = contacts;
    this.owner = owner;
    this.conversations = conversations;
    this.elsewhere = elsewhere;
    this.guests.configure(guests);
    Object.assign(this, { primary: account.primary, names: account.names });
    const list = JSON.stringify(errors);
    if (list === this.conversationErrors) return;
    this.conversationErrors = list;
    for (const e of errors) {
      this.log('conversation_invalid', e);
      this.say(this.#L().service.conversationError(e.alias, e.reason));
    }
  }

  get config() { return readConfig(readJson(this.c.config)); }

  /** The texts of the configured language. */
  #L() {
    const L = localeFor(this.config);
    return L[this.engine.network]?.service ? { ...L, service: { ...L.service, ...L[this.engine.network].service } } : L;
  }

  /** The receipts of this account. */
  get receipts() { return this.shared.receipts.filter((r) => (r.account ?? MAIN_ACCOUNT) === this.account); }

  /** A conversation by its alias, a guest's included; null if there is none. */
  #conv(alias) { return this.conversations.find((x) => x.alias === alias) ?? this.guests.find(alias); }

  /** Is this target the owner's conversation? */
  #toOwner(to) { return !to || this.names.includes(to); }

  get connected() { return this.engine.state.status === 'connected'; }

  // ---------------------------------------------------------------- state

  /** Saves the state with the heartbeat. If the cycle hung, the heartbeat stops, and clients notice. */
  writeState() {
    if (this.now() - this.lastCycle > 150_000) return;
    const config = this.config;
    const counter = counterOfDay(readJson(this.c.counter), new Date(this.now()));
    try {
      this.state = {
        network: this.engine.network,
        guests: !!this.guests.limits,
        names: this.names,
        pid: process.pid,
        started: this.started,
        heartbeat: this.now(),
        connection: this.connection,
        everConnected: this.everConnected,
        paired: !!this.pairing,
        queue: listJson(this.c.outbox).length,
        sentToday: counter.sent,
        dailyLimit: config.dailyLimit,
        lastSent: counter.lastSent || null,
        quietHours: config.quietHours,
        quietNow: inQuietHours(config.quietHours, new Date(this.now())),
        owner: this.owner,
        conversations: this.conversations.map((x) => ({ alias: x.alias, type: x.type, project: x.project, ...(x.label ? { label: x.label } : {}), ready: typeof this.#addressFor(x) === 'string',
          ...(x.type === 'group' ? { participants: x.participants.map((p) => p.alias) } : {}),
          people: x.participants.map(({ alias, role, permission }) => ({ alias, role, permission })) })),
        problem: this.problem ?? this.badList,
        voice: true, // this courier can send a voice message: the client checks before paying for one
        contacts: this.badList ? (this.contacts ? 'using_previous_list' : 'no_list') : 'ok',
      };
      this.save(this.state);
    } catch (e) {
      this.log('state_not_saved', { error: errorCode(e) });
    }
  }

  async #changeConnection({ status, reason }) {
    const before = this.connection;
    if (before.status !== status || before.reason !== reason) {
      this.connection = { status, reason, since: before.status === status ? before.since : this.now() };
      this.log('connection', { status, reason });
      if (status === 'connected') {
        this.everConnected = true;
        this.outageNotified = false;
        this.say(this.#L().service.connected);
      }
      this.writeState();
    }
    if (status === 'connected' || this.outageNotified || this.pairRequested || this.stopping) return;
    const tooLong = this.everConnected && this.now() - this.connection.since > 10 * 60_000;
    const L = this.#L();
    if (!L.service.outages[reason] && !tooLong) return;
    this.outageNotified = true;
    const phrase = L.service.outages[reason] ?? L.service.outageLong;
    this.say(phrase);
    this.log('outage_notice', { reason, shown: await this.notify(L.service.outageTitle, L.service.outageBody(phrase)) });
  }

  // ---------------------------------------------------------------- cycle

  /** One step. Never throws: logs, waits and moves on. */
  async cycle() {
    if (this.now() - this.lastCycle > SUSPENDED) {
      this.awake = this.now();
      this.#forgetDownloadFailures();
    }
    this.lastCycle = this.now();
    // A passing disk failure must not bring down the courier or stop the rest of the cycle.
    if (this.#attempt('stop', () => this.#stopRequested())) { this.finish(); this.onStop(); return; }
    this.#attempt('contacts', () => this.#readContacts());
    this.#attempt('contact_requests', () => this.#contactsIfAsked());
    this.#attempt('queue', () => this.#receiveRequests());
    this.#attempt('cleanup', () => this.#cleanup());
    this.#attempt('transcription', () => this.#transcribeNext());
    // Each part on its own: one failure does not hold up the others.
    await this.#attemptAsync('connection', () => this.#connect());
    this.#attempt('sort', () => this.#sort());
    if (this.connected) await this.#attemptAsync('numbers', () => this.addresses.refresh(this.engine, this.#numbers()));
    await this.#attemptAsync('delivery', () => this.#deliverSome());
    await this.#attemptAsync('doctor', () => this.#doctorIfAsked());
    await this.#attemptAsync('groups', () => this.#groupsIfAsked());
    await this.#attemptAsync('create_group', () => this.#createGroupIfAsked());
    await this.#attemptAsync('add_members', () => this.#addMembersIfAsked());
    await this.#attemptAsync('make_admin', () => this.#makeAdminIfAsked());
    await this.#attemptAsync('group_picture', () => this.#askedOfGroup('group-picture', this.c.pictureSet, async (id, { picture }) => { await this.engine.setPicture(id, Buffer.from(picture, 'base64')); }));
    await this.#attemptAsync('group_invite', () => this.#askedOfGroup('group-invite', this.c.groupInvite, async (id) => ({ link: await this.engine.inviteLink(id) })));
    if (!this.connected) {
      const opening = ['connecting', 'opening'].includes(this.connection.reason) && this.now() - this.started < 60_000;
      this.#attempt('queue', () => this.#markWaiting(opening ? 'connecting' : ['no_login', 'no_contacts'].includes(this.connection.reason) ? this.connection.reason : 'disconnected'));
      return;
    }
    // A large file can take minutes to go out: what arrives, and a request to stop, are not kept waiting for it.
    if (!this.sending && !this.stopping) {
      this.sending = this.#attemptAsync('sending', () => this.#sendStep()).finally(() => { this.sending = null; });
      await this.#shortly(this.sending);
    }
    this.#reactNext();
    this.writeState();
  }

  /** Runs and returns the result; on failure, logs only the code and returns undefined. */
  #attempt(where, f) {
    try { return f(); } catch (e) { this.log('passing_failure', { where, code: errorCode(e) }); return undefined; }
  }

  async #attemptAsync(where, f) {
    try { return await f(); } catch (e) { this.log('passing_failure', { where, code: errorCode(e) }); return undefined; }
  }

  /** Waits for something, but only for a while. It goes on by itself. */
  async #shortly(work, ms = this.patience) {
    let t;
    await Promise.race([work, new Promise((r) => { t = setTimeout(r, ms); })]);
    clearTimeout(t);
  }

  async #connect() {
    if (!this.contacts) { await this.#changeConnection({ status: 'disconnected', reason: 'no_contacts' }); return; }
    if (!this.stopping && !this.engine.running && this.engine.state.reason !== 'no_login' && this.now() >= this.retry.until) {
      try {
        await this.engine.start(this.pairRequested ? { pair: { number: this.contacts.sendFrom, show: (code) => this.#showCode(code) } } : {});
      } catch (e) {
        // The login file did not open now (antivirus, backup): try again, without touching it.
        const failures = Math.min(this.retry.failures + 1, 5);
        this.retry = { failures, until: this.now() + 3000 * 3 ** (failures - 1) };
        throw e;
      }
    }
    this.engine.maintain();
    const { state } = this.engine;
    if (this.pairRequested && ['code_expired', 'code_refused'].includes(state.reason)) {
      const L = this.#L();
      this.say(state.reason === 'code_expired' ? L.service.codeExpired : L.service.codeMissing);
      this.exitCode = 1;
      this.stopping = true;
    }
    if (state.status === 'connected' && this.pairRequested) {
      this.pairRequested = false;
      fs.rmSync(this.c.code, { force: true }); // served its purpose
    }
    await this.#changeConnection({ status: state.status, reason: state.reason });
  }

  #showCode(code) {
    const L = this.#L();
    this.onCode?.(`${code.slice(0, 4)}-${code.slice(4)}`);
    this.say(L.service.codeLabel(`${code.slice(0, 4)}-${code.slice(4)}`));
    this.say(L.service.codePhone);
  }

  async #sendStep() {
    if (this.targetRequested) this.#saveTarget();
    if (!this.pairing) {
      this.#markWaiting('no_target');
      if (!this.targetSaid) this.say(this.#L().service.targetMissing);
      this.targetSaid = true;
      return;
    }
    if (await this.#targetHasChanged()) return;
    await this.#attemptAsync('signature', () => this.#sign()); // the one missing, for an audio that already went out
    if (this.stopping) return;
    await this.#sendNext();
  }

  #stopRequested() {
    const file = path.join(this.c.dir, 'commands', 'stop'); // one for all the accounts
    if (!fs.existsSync(file)) return false;
    fs.rmSync(file, { force: true });
    this.log('stop_requested');
    return true;
  }

  #cleanup() {
    if (this.now() - this.lastCleanup < 6 * 3_600_000) return;
    this.lastCleanup = this.now();
    const days = this.config.keepDays;
    cleanOld(this.c, days, this.now());
    // Temporary copies left without a request in the queue (the client crashed before asking).
    for (const id of fs.readdirSync(this.c.attachments)) {
      const dir = path.join(this.c.attachments, id);
      try {
        if (!fs.existsSync(path.join(this.c.outbox, `${id}.json`)) && this.now() - fs.statSync(dir).mtimeMs > 3_600_000) this.#deleteCopy(id);
      } catch { /* vanished halfway: nothing to do */ }
    }
    this.shared.receipts = this.shared.receipts.filter((r) => this.now() - r.updated < days * 86_400_000);
  }

  /** `npm run doctor` leaves a request here; the answer goes to `diagnosis.json`, with aliases only. Sends nothing. */
  async #doctorIfAsked() {
    const file = path.join(this.c.commands, 'doctor');
    if (!fs.existsSync(file)) return;
    fs.rmSync(file, { force: true });
    const { notifyTo, sendFrom } = this.contacts ?? {};
    const statusOf = (n) => ({ undefined: 'not_checked', null: 'number_not_on_whatsapp' })[String(this.addresses.canonical(n))] ?? 'ok';
    const reach = async (n) => (this.engine.unreachable && this.connected ? await this.engine.unreachable(n) ?? 'ok' : statusOf(n));
    const conversations = [];
    for (const x of this.conversations) {
      if (x.type === 'person') { conversations.push({ alias: x.alias, status: await reach(x.number), missing: [] }); continue; }
      try {
        const missing = await this.engine.missing(x.id, x.participants, this.addresses);
        const partial = this.engine.hearsAll && !await this.engine.hearsAll(x.id);
        conversations.push({ alias: x.alias, status: 'ok', missing, ...(partial ? { partial } : {}) });
      } catch (e) { conversations.push({ alias: x.alias, status: errorCode(e), missing: [] }); }
    }
    writeJson(this.c.diagnosis, {
      at: this.now(), connection: { status: this.engine.state.status, reason: this.engine.state.reason }, login: this.engine.paired,
      rightAccount: this.connected && sendFrom ? sameNumber(this.engine.account, sendFrom) : null,
      target: !notifyTo ? 'no_contacts' : !this.pairing ? 'no_target' : this.#targetReason() ?? await reach(notifyTo),
      conversations,
    });
  }

  /** `npm run groups`: the list goes to a file that the command deletes when showing. If it vanished in the middle, the courier deletes it later. */
  async #groupsIfAsked() {
    const file = path.join(this.c.commands, 'groups');
    if (fs.existsSync(this.c.groups) && this.now() - readJson(this.c.groups, {})?.at > 60_000) fs.rmSync(this.c.groups, { force: true });
    if (!fs.existsSync(file) || !this.connected) return;
    fs.rmSync(file, { force: true });
    if (this.engine.managesGroups === false) { writeJson(this.c.groups, { at: this.now(), groups: [] }); return; }
    const groups = (await this.engine.groups()).map((g) => ({ ...g, alias: this.conversations.find((x) => x.id === g.id)?.alias ?? null }));
    writeJson(this.c.groups, { at: this.now(), groups });
  }

  /**
   * `npm run create-group`: creates a group with only the owner, as an admin, and adds it to `contacts.json`. The request is deleted before creating,
   * so there are never two groups.
   */
  async #createGroupIfAsked() {
    const file = path.join(this.c.commands, 'create-group');
    if (!fs.existsSync(file) || !this.connected) return;
    const asked = readJson(file, {});
    fs.rmSync(file, { force: true });
    const answer = (r) => writeJson(this.c.groupCreated, { at: this.now(), ...r });
    const { notifyTo } = this.contacts ?? {};
    const owner = this.addresses.canonical(notifyTo);
    const refused = checkNewGroup(this.c.contacts, asked, this.account) ?? (owner ? null : 'owner_unchecked');
    if (refused) { answer({ refused }); return; }
    let id;
    try {
      ({ id } = await this.engine.createGroup(asked.name, [this.engine.addressOf(owner)]));
    } catch (e) {
      // The request left: the group may exist even without an answer.
      this.log('group_not_confirmed', { code: errorCode(e) });
      answer({ error: errorCode(e) });
      return;
    }
    // From here on the group exists: a failure is told as such, never as "nothing was created".
    const saved = this.#attempt('save_group', () => saveNewGroup(this.c.contacts, { ...asked, id }, this.account)) === true;
    const numbers = await this.engine.participants(id).catch(() => []);
    const ownerIn = numbers.some((n) => this.addresses.matches(n, notifyTo) === true);
    // Without this, only the second number could add people. A refusal does not undo the group: `npm run make-admin` tries again.
    const ownerAdmin = ownerIn && (await this.engine.makeAdmin(id, this.engine.addressOf(owner)).catch(errorCode)) === '200';
    if (ownerIn && !ownerAdmin) this.log('owner_not_admin', {});
    answer({ saved, ownerIn, ownerAdmin });
  }

  /**
   * `npm run add-members`: puts in the group whoever is in its `participants`, in `contacts.json`, and is not there yet. One person per call to
   * the server, so a refusal is told for that person. The answer has aliases only.
   */
  async #addMembersIfAsked() {
    const file = path.join(this.c.commands, 'add-members');
    if (!fs.existsSync(file) || !this.connected) return;
    const { alias } = readJson(file, {}) ?? {};
    fs.rmSync(file, { force: true });
    const answer = (r) => writeJson(this.c.membersAdded, { at: this.now(), ...r });
    const { reason, conversations } = readList(this.c.contacts, this.account);
    const group = conversations?.find((x) => x.alias === alias && x.type === 'group');
    if (!group) { answer({ refused: reason ? 'contacts' : 'group' }); return; }
    const members = [];
    try {
      const inside = await this.engine.participants(group.id);
      for (const p of group.participants) {
        const number = this.addresses.canonical(p.number);
        if (inside.some((n) => this.addresses.matches(n, p.number) === true)) members.push({ alias: p.alias, result: 'already' });
        else if (!number) members.push({ alias: p.alias, result: number === null ? 'not_on_whatsapp' : 'not_checked' });
        else {
          const [status] = await this.engine.addToGroup(group.id, [this.engine.addressOf(number)]);
          this.log('member_added', { status });
          members.push({ alias: p.alias, result: { 200: 'added', 409: 'already', 403: 'invite' }[status] ?? 'refused' });
        }
      }
      answer({ members });
    } catch (e) {
      this.log('members_not_confirmed', { code: errorCode(e) });
      answer({ members, error: errorCode(e) });
    }
  }

  /** `npm run make-admin`: only for who is in `contacts.json` as a participant of that group. Without a person, the owner. */
  async #makeAdminIfAsked() {
    const file = path.join(this.c.commands, 'make-admin');
    if (!fs.existsSync(file) || !this.connected) return;
    const { alias, person } = readJson(file, {}) ?? {};
    fs.rmSync(file, { force: true });
    const answer = (r) => writeJson(this.c.adminMade, { at: this.now(), ...r });
    const group = readList(this.c.contacts, this.account).conversations?.find((x) => x.alias === alias && x.type === 'group');
    if (!group) { answer({ result: 'group' }); return; }
    const who = person ? group.participants.find((p) => p.alias === person)?.number : this.contacts.notifyTo;
    const number = who && this.addresses.canonical(who);
    if (!number) { answer({ result: 'person' }); return; }
    try {
      const status = await this.engine.makeAdmin(group.id, this.engine.addressOf(number));
      if (status !== '200') this.log('admin_refused', { status });
      answer({ result: status === '200' ? 'done' : 'refused' });
    } catch (e) {
      answer({ error: errorCode(e) });
    }
  }

  /** `npm run group-picture` and `npm run group-invite`: only for a group that is in `contacts.json`. The link goes only to the answer, never to the log. */
  async #askedOfGroup(command, file, run) {
    const request = path.join(this.c.commands, command);
    if (!fs.existsSync(request) || !this.connected) return;
    const asked = readJson(request, {}) ?? {};
    fs.rmSync(request, { force: true });
    const answer = (r) => writeJson(file, { at: this.now(), ...r });
    const group = readList(this.c.contacts, this.account).conversations?.find((x) => x.alias === asked.alias && x.type === 'group');
    if (!group) { answer({ error: 'group' }); return; }
    try {
      answer(await run(group.id, asked) ?? {});
      this.log(command, { group: group.alias });
    } catch (e) {
      this.log(`${command}_failed`, { code: errorCode(e) });
      answer({ error: errorCode(e) });
    }
  }

  // ---------------------------------------------------------------- queue

  #receipt(item, state, extra = {}) {
    const before = this.shared.receipts.find((r) => r.id === item.id);
    const next = {
      ...(before ?? {
        id: item.id, tag: item.tag, type: item.type, agent: item.agent, project: item.project, ...(item.to ? { to: item.to } : {}),
        ...(item.mention ? { mention: item.mention } : {}), ...(item.batch ? { batch: item.batch } : {}), key: repeatKey(item), times: 1, attempts: 0,
      }),
      reason: null, updated: this.now(), ...extra, state, ...(this.account === MAIN_ACCOUNT ? {} : { account: this.account, network: this.engine.network }),
    };
    if (this.account === MAIN_ACCOUNT) { delete next.account; delete next.network; }
    const { receipts } = this.shared;
    if (before) receipts[receipts.indexOf(before)] = next;
    else receipts.push(next);
    writeJson(path.join(this.c.receipts, `${item.id}.json`), next);
    return next;
  }

  /** Deletes the temporary copy of a request. The id format guarantees the path does not leave `attachments/`. */
  #deleteCopy(id) {
    if (/^\d{13}-[0-9a-f]{8}$/.test(id)) fs.rmSync(path.join(this.c.attachments, id), { recursive: true, force: true });
  }

  #copyOf(item) { return path.join(this.c.attachments, item.id, item.file.name); }

  /** End of a request: saves the receipt and only then deletes the text and the file copy. */
  #finish(item, state, extra) {
    this.#receipt(item, state, extra);
    this.sendFailures.delete(item.id);
    // If it cannot be deleted now, #receiveRequests finishes later: the receipt already says how it ended.
    this.#attempt('delete_request', () => { fs.rmSync(path.join(this.c.outbox, `${item.id}.json`), { force: true }); this.#deleteCopy(item.id); });
    this.log('request', { id: item.id, state, reason: extra?.reason ?? '' });
  }

  /**
   * Is this request for this account to send? The one that already gave it a receipt keeps it, even if `contacts.json` changed meanwhile. A
   * target nobody knows is for the primary one to refuse.
   */
  #isMine(item) {
    const r = this.shared.receipts.find((x) => x.id === item.id);
    const holder = r && (r.account ?? MAIN_ACCOUNT);
    if (holder && this.shared.live().includes(holder)) return holder === this.account;
    if ((!item.to || isGuest(item.to)) && this.shared.live().includes(item.account)) return item.account === this.account;
    if (!item.to) return this.primary;
    if (this.names.includes(item.to) || this.conversations.some((x) => x.alias === item.to)) return true;
    return this.primary && !this.elsewhere.includes(item.to);
  }

  /** Valid requests in the queue for this account: urgent first, then what someone waits for, then in order of arrival. */
  #pending() {
    const config = this.config;
    const items = [];
    for (const name of listJson(this.c.outbox)) {
      const read = readWithStatus(path.join(this.c.outbox, name));
      if (read.missing) continue;
      if (!('data' in read)) {
        if (!this.primary) continue;
        // Busy is temporary. Damaged may be too: only refuse if it stays that way for 10 seconds.
        if (!this.unreadable.has(name)) this.unreadable.set(name, this.now());
        if (read.busy || this.now() - this.unreadable.get(name) < 10_000) continue;
      }
      this.unreadable.delete(name);
      const { item, error } = validateRequest(read.data, name, config, this.owner, [...this.names, ...this.elsewhere]);
      if (item) {
        if (!this.#isMine(item)) continue;
        // A repeated one, already merged, may have brought the hurry. The request itself belongs to the client: only the receipt says it.
        const { urgent, now } = this.shared.receipts.find((r) => r.id === item.id) ?? {};
        items.push({ ...item, urgent: item.urgent || urgent === true, now: item.now || now === true });
      } else if (this.primary) this.#attempt('refuse_request', () => {
        // A name outside the pattern does not become a receipt path: it just leaves the queue.
        const id = name.slice(0, -5);
        if (/^\d{13}-[0-9a-f]{8}$/.test(id)) {
          const batch = /^[0-9a-f]{8}$/.test(read.data?.batch) ? read.data.batch : null;
          const receipt = { id, state: 'refused', reason: error, updated: this.now(), ...(batch ? { batch } : {}) };
          writeJson(path.join(this.c.receipts, name), receipt);
          if (batch) this.shared.receipts.push(receipt); // the other files of the request look for it
        }
        fs.rmSync(path.join(this.c.outbox, name), { force: true });
        this.#deleteCopy(id);
        this.log('request_refused', { reason: error });
      });
    }
    const rank = (x) => (x.urgent ? 2 : x.now ? 1 : 0);
    return items.sort((a, b) => rank(b) - rank(a) || a.id.localeCompare(b.id));
  }

  /** Gives receipts to new requests: refuses secrets, merges repeats, discards expired ones. */
  #receiveRequests() {
    // Each request on its own: one failure does not hold up the others, and it is tried again on the next cycle.
    const items = this.#pending();
    for (const item of items) this.#attempt('receive_request', () => this.#receiveRequest(item, this.config, items));
  }

  #receiveRequest(item, config, items) {
    if (item.id === this.leaving) return; // it is going out now, and whoever sends it says how it ends
    const receipt = this.receipts.find((r) => r.id === item.id);
    if (receipt && ['sent', 'merged', 'refused', 'failed', 'expired'].includes(receipt.state)) {
      // Crashed between saving the receipt and deleting the request. Save again: the failure may have been in the receipt itself.
      writeJson(path.join(this.c.receipts, `${item.id}.json`), receipt);
      fs.rmSync(path.join(this.c.outbox, `${item.id}.json`), { force: true });
      this.#deleteCopy(item.id);
      return;
    }
    // One that already left may have arrived: #sendNext is who ends it, as unconfirmed.
    if (receipt?.state !== 'sending' && this.now() - item.created > config.expireHours * 3_600_000) {
      this.#finish(item, 'expired', { reason: 'expired' });
      return;
    }
    if (receipt) return;
    const batch = this.#batchVerdict(item, config, items);
    if (batch === 'incomplete') return;
    const refusal = this.#refusalOf(item, config) ?? (batch === 'refused' ? 'batch_refused' : null);
    if (refusal) { this.#finish(item, 'refused', { reason: refusal }); return; }
    const key = repeatKey(item);
    // Urgent now, and the first one already left as a common notice: it goes on its own, or the urgency would reach nobody.
    const same = this.receipts.findLast((r) => r.key === key && ['queued', 'sending', 'sent'].includes(r.state) && (!item.urgent || r.urgent || (r.state === 'queued' && r.id !== this.leaving))
      && !r.answered && this.now() - r.created < config.repeatMinutes * 60_000);
    if (same) {
      // Still in the queue: it takes the hurry of the repeated one, and stops waiting for the quiet hours to end.
      this.#receipt(same, same.state, { times: same.times + 1, reason: same.reason, updated: same.updated,
        ...(same.state === 'queued' ? { ...(item.urgent ? { urgent: true } : {}), ...(item.now ? { now: true } : {}) } : {}) });
      this.#finish(item, 'merged', { mergedInto: same.id, created: item.created });
      return;
    }
    this.#receipt(item, 'queued', { created: item.created, ...(item.urgent ? { urgent: true } : {}) });
  }

  /**
   * The files of one request go all or none: before the first is accepted, all of them are checked. Null if this one may go (or is alone),
   * 'refused' if another one was, 'incomplete' while there are files the client has not written yet.
   */
  #batchVerdict(item, config, items) {
    const total = Number(/ of (\d+)$/.exec(item.part ?? '')?.[1]);
    if (!item.batch || !(total > 1)) return null;
    const known = this.shared.receipts.filter((r) => r.batch === item.batch);
    if (known.some((r) => r.state === 'refused')) return 'refused';
    if (known.length) return null; // checked when the first one was accepted
    const others = items.filter((x) => x.batch === item.batch && x.id !== item.id);
    if (others.length + 1 < total) {
      if (!this.batches.has(item.batch)) this.batches.set(item.batch, this.now());
      if (this.now() - this.batches.get(item.batch) < BATCH_WAIT) return 'incomplete';
    }
    this.batches.delete(item.batch);
    return others.some((x) => this.#refusalOf(x, config)) ? 'refused' : null;
  }

  /** Why this request can never go out, or null. */
  #refusalOf(item, config) {
    // Spoken text went through an outside service: there the filter is never off.
    const noFilter = this.#toOwner(item.to) && !config.filterOwnerSecrets && item.type !== 'voice';
    const secret = findSecret([`${item.agent} ${item.project}`, item.text, ...(item.buttons ?? []).flatMap((b) => [b.label, b.reply])].join('\n'), { noFilter, allowLinks: config.allowLinks && item.type !== 'voice' });
    if (secret) return `secret: ${secret}`;
    const conv = this.#conv(item.to);
    const closed = this.#guestRefusal(item);
    if (closed) return closed;
    if (item.account && item.account !== this.account) return 'unknown_recipient';
    if (item.plain && !this.#toOwner(item.to)) return 'plain_owner_only';
    if (item.mention && !(conv?.type === 'group' && item.mention.every((a) => conv.participants.some((p) => p.alias === a)))) return 'unknown_mention';
    return (item.file && (checkCopy(this.#copyOf(item), item.file, config.files, { noFilter })
      ?? (item.type === 'voice' && !isVoice(this.#copyOf(item)) ? 'invalid_voice' : null)
      ?? this.#beyondNetwork(item))) || null;
  }

  /** A guest is only ever answered: why this request is not that, or null. */
  #guestRefusal(item) {
    if (!isGuest(item.to)) return null;
    const x = item.type !== 'question' && item.replyTo && readJson(path.join(this.c.guestReplies, `${item.replyTo}.json`));
    if (!x || x.conversation !== item.to) return 'guest_answer_only';
    return !this.guests.find(item.to) || this.now() - Math.min(x.written ?? x.received, x.received) > ANSWER_WINDOW ? 'guest_closed' : null;
  }

  /** What this network does not carry, whatever the configuration says. */
  #beyondNetwork(item) {
    const { limits } = this.engine;
    if (!limits) return null;
    const refused = this.engine.refuses?.({ kind: item.type === 'voice' ? 'audio' : sendingKind(item.file.name, item.file.asDocument), mime: mimeOf(item.file.name) }, this.#conv(item.to)?.type === 'group');
    if (refused) return refused;
    if (item.file.size > limits.upload) return 'file_too_large_for_bot';
    return item.type === 'file' && buildMessage(isOutside(this.#conv(item.to)) ? { ...item, plain: true } : item, 99, true, this.#L()).length > limits.caption ? 'caption_too_long' : null;
  }

  /** Explains in the receipts why the queue is stopped. */
  #markWaiting(reason) {
    for (const r of this.receipts) {
      if (['queued', 'sending'].includes(r.state) && r.reason !== reason) this.#receipt(r, r.state, { reason });
    }
  }

  // ---------------------------------------------------------------- sending

  /** All numbers in contacts.json that the server needs to check. */
  #numbers() {
    const { notifyTo } = this.contacts;
    return [...new Set([notifyTo, ...this.conversations.flatMap((x) => (x.type === 'person' ? [x.number] : x.participants.map((p) => p.number)))].filter(Boolean))];
  }

  #needsChecking() { return this.#numbers().some((n) => this.addresses.canonical(n) === undefined); }

  /** Address of a conversation (null: the owner's). Returns null if the number is not on WhatsApp, undefined if it is not known yet. */
  #addressFor(conv) {
    if (conv?.type === 'group') return conv.id;
    if (conv?.type === 'guest') return this.engine.addressOf(conv.number); // as the server gave it: nobody typed it
    const canon = this.addresses.canonical(conv ? conv.number : this.contacts.notifyTo);
    return canon ? this.engine.addressOf(canon) : canon;
  }

  async #sendNext() {
    const nowDate = new Date(this.now());
    const config = this.config;
    const counter = counterOfDay(readOrFail(this.c.counter), nowDate);
    const failuresOf = (item) => this.sendFailures.get(item.id) ?? { times: 0, until: 0 };
    // Whoever failed goes to the end: a refused file does not hold up the other notices.
    for (const item of this.#pending().sort((a, b) => failuresOf(a).times - failuresOf(b).times)) {
      const receipt = this.receipts.find((r) => r.id === item.id);
      if (receipt?.state === 'sending') {
        // Already delivered to WhatsApp, and no answer came: repeating could duplicate it. Wait, and in the end say it is unknown.
        const timeout = CONFIRM_TIMEOUT + (item.file?.size ?? 0) / 100;
        if (this.now() - (receipt.triedAt ?? receipt.created ?? 0) > timeout) {
          this.#finish(item, 'failed', { reason: 'unconfirmed' });
          this.#attempt('tell_unconfirmed', () => this.#tellUnconfirmed(item));
        } else if (receipt.reason !== `waiting_for_${this.engine.network}`) this.#receipt(item, 'sending', { reason: `waiting_for_${this.engine.network}` });
        continue;
      }
      // No receipt, just arrived: it goes through the check first. With a final receipt, only deletion is left: never send again.
      if (receipt?.state !== 'queued') continue;
      const conv = item.to ? this.#conv(item.to) : null;
      const closed = this.#guestRefusal(item);
      if (closed) { this.#finish(item, 'refused', { reason: closed }); continue; }
      if (!this.#toOwner(item.to) && !conv) { this.#finish(item, 'refused', { reason: 'unknown_recipient' }); continue; }
      const target = this.#addressFor(conv);
      const wait = target === undefined ? 'connecting' : target === null ? 'number_not_on_whatsapp'
        : this.now() < this.pausedUntil ? 'rate_limited' : this.now() < failuresOf(item).until ? receipt.reason : waitReason(item, { config: conv?.type === 'guest' && this.guests.justWrote(item.to) ? { ...config, quietHours: null } : config, counter, now: nowDate });
      if (wait) {
        if (receipt.reason !== wait) this.#receipt(item, 'queued', { reason: wait });
        continue;
      }
      this.leaving = item.id;
      try { await this.#send(item, receipt, counter, conv, target); } finally { this.leaving = null; }
      return; // one send at a time
    }
  }

  async #send(item, receipt, counter, conv, target) {
    // Again now: the copy may have changed while waiting in the queue.
    const changed = item.file && await checkDigest(this.#copyOf(item), item.file);
    if (changed) { this.#finish(item, 'refused', { reason: changed }); return; }
    if (this.stopping) return; // it stays in the queue, for the next time
    // Count before sending: if it crashes halfway, the limit errs toward fewer messages, never more. The id too, to recognize the confirmation.
    writeJson(this.c.counter, { ...counter, sent: counter.sent + 1, lastSent: this.now(), lastBatch: item.batch ?? null });
    const messageId = this.engine.newId();
    const isSpeech = item.type === 'voice';
    // The missing signature is saved before the audio leaves: if the courier crashes halfway, it still goes. In the owner's conversation there is
    // none: only the owner and the agents are there, and quoting the audio is enough to answer. Someone outside gets only the audio.
    const signs = isSpeech && !!conv && !isOutside(conv);
    this.#receipt(item, 'sending', { attempts: receipt.attempts + 1, triedAt: this.now(), messageId, ...(item.replyTo ? { quoted: !!this.#quoteFor(item, conv) } : {}), ...(signs ? { signature: 'missing' } : {}) });
    const inGroup = conv?.type === 'group';
    const plain = item.plain || isOutside(conv);
    const { text, mentions } = this.engine.compose(buildMessage(plain ? { ...item, plain } : item, receipt.times, inGroup, this.#L()), inGroup ? conv.participants : [], (n) => this.addresses.canonical(n), { plain });
    const quote = this.#quoteFor(item, conv);
    const keepAlive = setInterval(() => { this.lastCycle = this.now(); }, 10_000);
    try {
      const { name, asDocument } = item.file ?? {};
      const signal = isSpeech ? await this.engine.sendVoice(target, this.#copyOf(item), messageId, quote) : item.file
        ? await this.engine.sendFile(target, { path: this.#copyOf(item), kind: sendingKind(name, asDocument), name, mime: mimeOf(name), caption: text, mentions }, messageId, quote)
        : await this.engine.sendText(target, text, messageId, mentions, quote, item.buttons); // WhatsApp has no buttons: the text is enough without them
      this.problem = null;
      this.#confirmed(messageId, signal);
    } catch (e) {
      // The engine guarantees nothing left: it does not use an attempt or the daily limit, and retries later and later until expiry.
      const code = errorCode(e);
      if (e.retryAfter) {
        // The server asked for a pause. It is for the whole account, and it is not a failure of this message.
        this.pausedUntil = this.now() + e.retryAfter * 1000;
        this.#receipt(item, 'queued', { reason: code, attempts: receipt.attempts, messageId: null, ...(signs ? { signature: null } : {}) });
        writeJson(this.c.counter, counter);
        this.log('rate_limited', { seconds: e.retryAfter });
        return;
      }
      const times = (this.sendFailures.get(item.id)?.times ?? 0) + 1;
      this.sendFailures.set(item.id, { times, until: code === 'disconnected' ? 0 : this.now() + Math.min(15_000 * 4 ** (times - 1), 15 * 60_000) });
      this.#receipt(item, 'queued', { reason: ['disconnected', 'group_no_access', 'bot_blocked', 'bot_not_started'].includes(code) ? code : 'send_problem', attempts: receipt.attempts, messageId: null, ...(signs ? { signature: null } : {}) });
      writeJson(this.c.counter, counter);
      this.log('send_failed', { code, times });
      if (code === 'disconnected') return;
      this.problem = code;
      if (times === 3) {
        const L = this.#L();
        await this.notify(L.service.sendFailingTitle, code === 'group_no_access' ? L.service.sendFailingGroup(conv?.alias ?? this.owner) : L.service.sendFailingOther(code));
      }
    } finally { clearInterval(keepAlive); }
    // Outside the block above: a failure here cannot put back in the queue an audio that already went out.
    if (signs) await this.#sign(item.id);
  }

  /**
   * Writes who sent the audio: right after it (`id`) or, on each cycle, for the ones left without. If it does not go out, tries again until expiry,
   * even after a restart. With a doubtful answer from the server, it does not repeat. A conversation that failed does not hold up the others. A
   * reply that quotes the audio or the signature is linked by its id, and also by the tag, if the signature has one.
   */
  async #sign(id = null) {
    if (this.now() < this.pausedUntil) return;
    // 'expired' only has a signature to write if the courier crashed while the audio was leaving and came back after expiry.
    const missing = this.receipts.filter((x) => x.signature === 'missing' && (!id || x.id === id)
      && (['sending', 'sent', 'expired'].includes(x.state) || x.reason === 'unconfirmed'));
    for (const r of missing) {
      const key = `${r.id}/signature`;
      const failures = this.sendFailures.get(key) ?? { times: 0, until: 0 };
      if (this.now() - r.created >= this.config.expireHours * 3_600_000) { this.#closeSignature(r, 'expired'); continue; }
      if (this.now() < failures.until) continue;
      const conv = this.conversations.find((x) => x.alias === r.to);
      const target = conv ? this.#addressFor(conv) : null;
      if (target === undefined) continue;
      if (!target) { this.#closeSignature(r, 'no_target'); continue; } // the conversation left contacts.json
      const keepAlive = setInterval(() => { this.lastCycle = this.now(); }, 10_000);
      const messageId = this.engine.newId();
      let signal;
      try {
        const { text, mentions } = this.engine.compose(buildSignature(r, this.#L()), conv.type === 'group' ? conv.participants : [], (n) => this.addresses.canonical(n));
        signal = await this.engine.sendText(target, text, messageId, mentions);
      } catch (e) {
        const times = failures.times + 1;
        const code = errorCode(e);
        if (e.retryAfter) this.pausedUntil = this.now() + e.retryAfter * 1000;
        this.sendFailures.set(key, { times, until: this.now() + Math.min(5000 * 4 ** (times - 1), 15 * 60_000) });
        this.log('signature_failed', { code, times });
        if (code === 'disconnected') return;
        continue;
      } finally { clearInterval(keepAlive); }
      this.#closeSignature(r, signal === 'refused' ? 'refused' : 'sent', messageId);
      const counter = counterOfDay(readJson(this.c.counter), new Date(this.now()));
      writeJson(this.c.counter, { ...counter, sent: counter.sent + 1, lastSent: this.now() });
      return; // one per cycle
    }
  }

  /** Writes on the receipt how the signature ended. One that reached nobody also goes to the log. */
  #closeSignature(r, how, messageId = null) {
    this.sendFailures.delete(`${r.id}/signature`);
    // Look again: the confirmation of the audio may have replaced the receipt during the wait.
    const current = this.receipts.find((x) => x.id === r.id);
    if (current) this.#receipt(current, current.state, { reason: current.reason, updated: current.updated, signature: how, ...(messageId ? { signatureId: messageId } : {}) });
    if (how !== 'sent') this.log('signature_lost', { id: r.id, reason: how });
  }

  /** The server answered about one of our messages, now or much later, even from another time the courier was running. */
  #confirmed(messageId, signal, realId = null) {
    const r = this.receipts.find((x) => x.messageId === messageId);
    if (!r || signal === 'uncertain') return;
    // Where the server is who gives the id, a reply will quote that one.
    if (r.state === 'sending') this.#finish(r, signal === 'confirmed' ? 'sent' : 'failed', signal === 'confirmed' ? { confirmation: 'confirmed', ...(realId ? { messageId: realId } : {}) } : { reason: `refused_by_${this.engine.network}` });
    // It had left the queue without certainty, and certainty arrived.
    else if (r.state === 'failed' && r.reason === 'unconfirmed' && signal === 'confirmed') this.#receipt(r, 'sent', { confirmation: 'confirmed' });
  }

  // ---------------------------------------------------------------- what arrives

  /**
   * The one-time code from the setup, on Telegram: whoever sends it to the bot becomes the owner, or the person the owner is registering; sent
   * in a group by the owner, it registers the group. Only here does an unknown id gain a place in `contacts.json`. The code works once, for a
   * few minutes, and never when forwarded. Returns true if the message was the code, which then reaches no agent.
   */
  #link({ key, msg }) {
    const link = this.engine.codeIn && readJson(this.c.link);
    if (!link) return false;
    if (!(this.now() < link.until)) { fs.rmSync(this.c.link, { force: true }); return false; }
    const m = this.engine.codeIn(msg) === link.code ? this.engine.translate(msg) : null;
    if (!m || m.type !== 'message' || m.forwarded) return false;
    const inGroup = this.engine.isGroup(key.remoteJid);
    const who = inGroup ? key.participant : this.engine.numberOf(key.remoteJid);
    const file = this.c.contacts;
    let refused = null;
    if (inGroup !== (link.kind === 'group')) refused = 'wrong_place';
    else if (!who || (inGroup && who !== this.contacts?.notifyTo)) refused = 'not_owner';
    else if (link.kind === 'owner') { if (!saveAccount(file, this.account, { owner_id: idForFile(this.engine.network, who) })) refused = 'contacts'; } else if (link.kind === 'group') {
      const name = String(this.engine.groupName(msg) ?? '').trim().slice(0, 100) || link.alias;
      if (this.conversations.some((x) => x.id === key.remoteJid)) refused = 'group_taken';
      else if (!saveNewGroup(file, { alias: link.alias, name, project: link.project, id: key.remoteJid }, this.account)) refused = 'contacts';
    } else {
      const person = { user_id: idForFile(this.engine.network, who), permission: link.permission };
      if (who === this.contacts?.notifyTo) refused = 'is_owner';
      else if (link.group ? saveParticipant(file, link.group, { alias: link.alias, ...person }) : saveConversation(file, link.alias, { account: this.account, type: 'person', ...person, project: link.project })) refused = 'contacts';
    }
    fs.rmSync(this.c.link, { force: true });
    this.#readContacts();
    if (!refused) this.engine.keep?.(key, msg);
    if (!refused && link.kind === 'owner') this.#savePairing(who);
    writeJson(this.c.linked, { at: this.now(), code: link.code, refused });
    this.log('linked', { kind: link.kind, refused: refused ?? '' });
    if (!refused) this.toReact.push(key);
    this.writeState();
    return true;
  }

  /** The server gave the group another id (on Telegram, when it becomes a supergroup). */
  #groupMoved(from, to) {
    if (!this.conversations.some((x) => x.id === from)) return;
    this.log('group_moved', { saved: moveGroup(this.c.contacts, this.account, from, to) });
    this.#readContacts();
  }

  /**
   * Called by the engine the moment a message arrives: waits for nothing, so the message goes to disk right away. Returns false if the disk
   * refused one and the server can give it again: then it is not kept in memory, or it would come twice.
   */
  #arrived(items) {
    const here = items.map((x) => ({ ...x, arrived: this.now() }));
    this.unsorted.push(...here);
    this.#attempt('sort', () => this.#sort());
    this.wake?.();
    const lost = this.engine.redelivers ? here.filter((x) => x.unsaved) : [];
    this.unsorted = this.unsorted.filter((x) => !lost.includes(x));
    return !lost.length;
  }

  /**
   * Saves to disk what belongs to an allowed conversation and forgets the rest, without writing down or logging what it said. What cannot be known yet (the
   * number did not come, or the server has not answered about the ninth digit) stays in memory.
   */
  #sort() {
    const kept = [];
    let saved = false;
    let refused = false;
    for (const x of this.unsorted) {
      try {
        const conversation = this.#conversationOf(x);
        if (conversation === null) continue;
        if (conversation) { this.#saveIncoming(x, conversation); saved = true; continue; }
      } catch (e) {
        x.unsaved = /^E[A-Z0-9]+$/.test(e?.code ?? ''); // the disk, not the message
        refused ||= x.unsaved;
        this.log('passing_failure', { where: 'save_incoming', code: errorCode(e) });
      }
      kept.push(x);
    }
    this.unsorted = kept.slice(-500);
    if (!refused) { if (saved) this.diskFailures = 0; return; }
    // Nothing that arrives reaches the agents, and the phone shows it as delivered. Said once, until it works again.
    if (++this.diskFailures !== DISK_FAILURES) return;
    const { diskTitle, diskBody } = this.#L().service;
    this.say(diskBody);
    this.#attemptAsync('notify', () => this.notify(diskTitle, diskBody));
  }

  /** Conversation alias; null if it belongs to none; undefined if it is not known yet. */
  #conversationOf(x) {
    const { remoteJid, remoteJidAlt } = x.key;
    if (this.engine.isGroup(remoteJid)) return this.conversations.find((c) => c.id === remoteJid)?.alias ?? null;
    const number = this.engine.numberOf(remoteJid) ?? this.engine.numberOf(remoteJidAlt) ?? x.number;
    if (number === null) return null;
    if (number === undefined) {
      if (x.lookingUp) return undefined;
      x.lookingUp = true;
      this.engine.authorNumber(x.key).then((n) => {
        // The internal codes of the registered numbers have not come from the server yet: look again on the next cycle.
        if (n === null && this.#needsChecking()) { x.lookingUp = false; return; }
        x.number = n;
        if (n === null) this.log('conversation_no_number');
        this.#attempt('sort', () => this.#sort());
        this.wake?.();
      }, () => { x.lookingUp = false; });
      return undefined;
    }
    // Without a saved target, the owner's conversation does not exist for the courier yet.
    const people = [...(this.pairing ? [{ alias: this.owner, number: this.contacts.notifyTo }] : []), ...this.conversations.filter((c) => c.type === 'person')];
    let doubt = false;
    for (const p of people) {
      const e = this.addresses.matches(number, p.number);
      if (e) return p.alias;
      doubt ||= e === null;
    }
    if (doubt) return undefined;
    // Nobody from the list. Until the owner is known, it may be them.
    if (!this.pairing || !this.guests.limits || !(this.engine.network !== 'whatsapp' || /^[1-9]\d{7,14}$/.test(number))) return null;
    x.guest = number;
    return this.guests.aliasOf(number);
  }

  /** What distinguishes a message from any other: the conversation, who sent it and the id. The id alone is not enough: in a group, someone else may repeat it. */
  #keyOf(conversation, key, id = key.id) { return digest(conversation, key.participant ?? '', id, ...(this.account === MAIN_ACCOUNT ? [] : [this.account])); }

  #saveIncoming({ key, msg, update = false, arrived, guest = null }, conversation) {
    const m = this.engine.translate(msg);
    const unproven = update || !!m?.tampered;
    const id = update ? digest(this.#keyOf(conversation, key), 'update', m?.text ?? '') : this.#keyOf(conversation, key);
    // Repeated by the server after a drop, or the same one already reported as "did not open".
    if (this.seen.has(id) || (m?.type === 'undecrypted' && this.seen.has(`${id}c`))) return;
    const same = listJson(this.c.incoming).find((n) => n.endsWith(`-${id}.json`));
    if (same && (m?.type === 'undecrypted' || !readJson(path.join(this.c.incoming, same))?.undecrypted)) return;
    if (m?.type === 'deleted') {
      // Deleted before delivery: no agent sees it. The sender's address goes into the key, so nobody deletes someone else's message.
      const target = this.#keyOf(conversation, key, m.target);
      const waiting = listJson(this.c.incoming).find((n) => n.endsWith(`-${target}.json`));
      if (waiting) { this.#done(waiting, target, id); return; }
    }
    // Counted once, even if saving it fails and it comes again.
    if (guest && !same && this.admitted !== id) {
      if (!this.guests.admit(conversation, guest, this.engine.publicName(msg))) { this.#guestLeftOut(); return; }
      this.admitted = id;
    }
    // The name sets the order: messages from the same millisecond must not get mixed up.
    this.lastOrder = Math.max(arrived, this.lastOrder + 1);
    writeJson(path.join(this.c.incoming, same ?? `${this.lastOrder}-${id}.json`), {
      conversation, arrived, update, undecrypted: m?.type === 'undecrypted', after: unproven ? arrived + UNPROVEN_DELAY : 0,
      key: { remoteJid: key.remoteJid, remoteJidAlt: key.remoteJidAlt, participant: key.participant, participantAlt: key.participantAlt, id: key.id, fromMe: false },
      msg: this.engine.pack(msg),
    });
  }

  /** Beyond the day's limit nothing is kept. The owner hears it once a day, through the queue, as any other notice. */
  #guestLeftOut() {
    this.log('guest_left_out');
    if (!this.guests.firstRefusalToday()) return;
    this.#attempt('tell_guest_limit', () => this.tellOwner(this.#L().service.guestLimit(this.account), { project: 'guests' }));
  }

  /**
   * With a bot a send that got no answer never gets one later, as on WhatsApp: the owner is told, on the phone, that a message may be missing.
   * It is not sent again, because it may have arrived. Not about this same notice, or it would never end.
   */
  #tellUnconfirmed(item) {
    if (this.engine.network === 'whatsapp' || (item.agent === 'Courier' && item.project === 'unconfirmed')) return;
    this.tellOwner(this.#L().service.unconfirmed({ agent: item.agent, project: item.project, tag: item.tag, to: item.to }),
      { project: 'unconfirmed', account: this.account, ...(item.urgent || item.now ? { now: true } : {}) });
  }

  /** A notice of the courier itself, through the queue, as any other. */
  tellOwner(text, extra, id = noticeId(this.now())) {
    const tag = `#${[...randomBytes(4)].map((b) => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('')}`;
    writeJson(path.join(this.c.outbox, `${id}.json`), { id, tag, type: 'notice', text, urgent: false, agent: 'Courier', ...extra });
  }

  /**
   * An agent asked to write to someone outside: the owner is asked, in their own conversation, with the number and the exact words. Nothing is saved
   * in `contacts.json` and nothing goes to that person before the yes. The receipt of the question is what tells the agent.
   */
  #contactsIfAsked() {
    if (this.account !== MAIN_ACCOUNT || !this.contacts) return;
    for (const name of listJson(this.c.commands).filter((n) => /^contact-\d{13}-[0-9a-f]{8}\.json$/.test(n))) {
      const file = path.join(this.c.commands, name);
      const { data, busy } = readWithStatus(file);
      if (busy) continue;
      const id = name.slice('contact-'.length, -5);
      const waiting = this.#contactRequests();
      const config = this.config;
      const asked = cleanRequest(data);
      const question = asked && this.#L().service.contactQuestion({ ...asked, number: `+${asked.number}` });
      const refusal = !asked ? 'unreadable_request' : contactRefusal(asked, { file: this.c.contacts, contacts: this.contacts, conversations: this.conversations, waiting, question, config });
      const item = { id, tag: /^#[a-z2-9]{4}$/.test(data?.tag) ? data.tag : '#aaaa', type: 'question', text: question || '', urgent: false, agent: asked?.agent ?? 'Agent', project: asked?.project ?? 'no project' };
      if (refusal) this.#receipt(item, 'refused', { created: this.now(), reason: refusal });
      else {
        writeJson(this.c.contactRequests, { ...waiting, [id]: { ...asked, at: this.now() } });
        writeJson(path.join(this.c.outbox, `${id}.json`), { ...item, account: this.account });
      }
      fs.rmSync(file, { force: true });
      this.log('contact_asked', { id, reason: refusal ?? '' });
    }
  }

  /** The requests still waiting for the owner. After a day, a yes no longer counts. */
  #contactRequests() {
    return Object.fromEntries(Object.entries(readJson(this.c.contactRequests, {}) ?? {}).filter(([, x]) => this.now() - x.at < 86_400_000));
  }

  /** The owner answered the question about a contact. The request leaves the disk first: one yes is worth one contact, and one message. */
  #contactAnswered(id, text) {
    const waiting = this.#contactRequests();
    const asked = Object.hasOwn(waiting, id) ? waiting[id] : null;
    const answer = asked && answerOf(text);
    if (!answer) return;
    delete waiting[id];
    writeJson(this.c.contactRequests, waiting);
    this.log('contact_answered', { id, answer });
    if (answer === 'no') return;
    const { alias, number, name, project, agent, text: first } = asked;
    const failed = contactRefusal(asked, { file: this.c.contacts, contacts: this.contacts, conversations: this.conversations, waiting, question: '', config: this.config })
      ?? saveConversation(this.c.contacts, alias, { type: 'person', name, number: `+${number}`, project, permission: 'contact' })?.reason;
    if (failed) { this.log('contact_not_saved', { reason: failed }); this.tellOwner(this.#L().service.contactFailed(name), { project: 'contacts', account: this.account }); return; }
    this.#readContacts();
    this.tellOwner(first, { agent, project, to: alias });
  }

  /** Takes a notice of the courier itself back from the queue, without a trace. False if it already left, or is leaving. */
  withdraw(id) {
    const receipt = this.shared.receipts.find((r) => r.id === id);
    if (this.leaving === id || (receipt && receipt.state !== 'queued')) return false;
    fs.rmSync(path.join(this.c.outbox, `${id}.json`), { force: true });
    fs.rmSync(path.join(this.c.receipts, `${id}.json`), { force: true });
    this.shared.receipts = this.shared.receipts.filter((r) => r !== receipt);
    this.sendFailures.delete(id);
    return true;
  }

  /** How this account is, for `backup.mjs` to tell the owner about it, or through it. */
  get health() {
    const { reason } = this.connection;
    return {
      network: this.engine.label,
      connected: this.connected,
      // Nobody lost it: it is being set up, or was never finished, or somebody is stopping it.
      ignored: this.stopping || this.pairRequested || !this.everConnected || reason === 'no_contacts',
      starting: ['connecting', 'opening'].includes(reason) && this.now() - this.started < 60_000,
      /** What the person has to do, or null if it comes back by itself. */
      reason: this.#L().service.outages[reason] ?? null,
      reachesOwner: this.connected && !!this.contacts && !!this.pairing && !this.#targetReason() && this.now() >= this.pausedUntil && typeof this.#addressFor(null) === 'string',
      waiting: this.receipts.filter((r) => r.state === 'queued').length,
    };
  }

  /** Without a saved target the owner has not confirmed their own number yet: everything waits on disk. */
  #mayDeliver() { return this.engine.running && !!this.pairing && !this.#targetReason(); }

  /** A large video can take minutes to download: after a while the cycle moves on, and notices go out meanwhile. */
  async #deliverSome() {
    this.stuck.clear();
    // Waiting for a download: it looks again, because something may have arrived in another conversation.
    if (this.delivering) { this.lookAgain?.(); return; }
    if (!this.#mayDeliver()) return;
    this.delivering = this.#deliverIncoming()
      .catch((e) => this.log('passing_failure', { where: 'delivery', code: errorCode(e) }))
      .finally(() => { this.delivering = null; });
    await this.#shortly(this.delivering);
  }

  /** The only one that delivers. Downloads go apart, and each one that ends, or each cycle, makes it look at the messages again. */
  async #deliverIncoming() {
    do {
      this.fileEnded = false;
      await this.#deliverReady();
      if (!this.fileEnded && this.downloading.size) await Promise.race([...this.downloading.values(), new Promise((r) => { this.lookAgain = r; })]);
    } while (this.downloading.size || (this.fileEnded && !this.stopping));
  }

  /** Delivers, in order, what does not depend on a file that is still coming. */
  async #deliverReady() {
    if (!this.#mayDeliver()) return;
    const stopped = new Set(this.stuck); // conversations where a message could not be delivered yet: the following ones wait, so the order is not swapped
    for (const name of listJson(this.c.incoming)) {
      if (this.stopping) return;
      const read = readWithStatus(path.join(this.c.incoming, name));
      if (read.damaged) { this.log('incoming_damaged'); fs.renameSync(path.join(this.c.incoming, name), path.join(this.c.incoming, `${name}${DAMAGED}`)); }
      if (!('data' in read)) continue;
      const x = read.data;
      if (this.now() < x.after || stopped.has(x.conversation)) continue;
      if (this.#isDownloading(name) || this.now() < (this.downloadFailures.get(name)?.until ?? 0)) { stopped.add(x.conversation); continue; }
      const wait = () => { stopped.add(x.conversation); if (!this.#isDownloading(name)) this.stuck.add(x.conversation); };
      try {
        if (!await this.#deliver(name, x)) wait();
        else this.deliveryFailures.delete(name);
      } catch (e) {
        const times = (this.deliveryFailures.get(name) ?? 0) + 1;
        this.deliveryFailures.set(name, times);
        this.log('delivery_failed', { code: errorCode(e), times });
        // A strange message must not silence the conversation forever.
        if (times >= MAX_FAILURES) this.#attempt('delivery', () => { this.#writeReply(name, x, { notice: TEXTS.failed }); this.#done(name); });
        else wait();
      }
    }
  }

  /** Marks as seen and only then removes from disk. */
  #done(name, ...others) {
    const id = name.slice(0, -5).split('-')[1];
    for (const v of others.length ? others : [id]) this.seen.add(v);
    this.seen = new Set([...this.seen].slice(-3000));
    writeJson(this.c.seen, [...this.seen]);
    fs.rmSync(path.join(this.c.incoming, name), { force: true });
    this.downloaded.delete(name);
    this.downloaded.delete(quotedSlot(name));
    this.downloadFailures.delete(name);
    return true;
  }

  #isDownloading(name) { return this.downloading.has(name) || this.downloading.has(quotedSlot(name)); }

  /** Delivers a message. Returns false if it, and the following ones in the same conversation, need to wait. */
  async #deliver(name, x) {
    const id = name.slice(0, -5).split('-')[1];
    if (isGuest(x.conversation)) return this.#deliverGuest(name, id, x);
    const inGroup = this.engine.isGroup(x.key.remoteJid);
    const conv = x.conversation === this.owner ? null : this.conversations.find((c) => c.alias === x.conversation) ?? null;
    // The owner's alias changed while it waited on disk: it may still be theirs, and only the number below says whether it is.
    const maybeOwner = !conv && !inGroup && x.conversation !== this.owner;
    const fromOwner = x.conversation === this.owner || maybeOwner;
    // Already delivered, or the conversation left contacts.json while it waited.
    if (this.seen.has(id) || (!fromOwner && !conv) || inGroup !== (conv?.type === 'group') || (inGroup && conv.id !== x.key.remoteJid)) return this.#done(name);
    const msg = this.engine.unpack(x.msg);
    const m = this.engine.translate(msg);
    if (!m) return this.#done(name);
    const age = this.now() - x.arrived;
    if (maybeOwner && ['undecrypted', 'gone'].includes(m.type)) return this.#done(name); // no way to prove it is theirs
    if (m.type === 'undecrypted') {
      // It usually opens on the second attempt, which the package requests on its own. It does not hold up the others.
      if (age < OPEN_TIMEOUT) return true;
      // With another id: if it ever opens, the real one is still delivered.
      this.#writeReply(name, x, { notice: TEXTS.undecrypted, conv, id: digest(id, 'undecrypted') });
      return this.#done(name, `${id}c`);
    }
    if (m.type === 'gone') { this.#writeReply(name, x, { notice: TEXTS.gone, conv }); return this.#done(name); }

    // Who spoke: only by the number the server gives, in full. The profile name is not looked at.
    const number = await this.engine.authorNumber(x.key);
    const people = fromOwner ? [{ alias: this.owner, role: 'owner', permission: 'execute', number: this.contacts.notifyTo }]
      : conv.type === 'person' ? [{ ...conv.participants[0], number: conv.number }] : conv.participants;
    const who = people.find((p) => this.addresses.matches(number, p.number)) ?? null;
    if (who) this.engine.keep?.(x.key, msg);
    else {
      const doubt = number ? people.some((p) => this.addresses.matches(number, p.number) === null) : this.#needsChecking();
      if (doubt && (!this.connected || age < OPEN_TIMEOUT)) return false;
      if ((number || maybeOwner) && !inGroup) return this.#done(name); // the number left contacts.json
      this.log('author_unproven', { conversation: x.conversation, reason: number ? 'not_listed' : 'no_number' });
    }

    if (m.type === 'deleted') {
      if (this.seen.has(this.#keyOf(x.conversation, x.key, m.target))) this.#writeReply(name, x, { notice: TEXTS.deleted, conv, who });
      return this.#done(name);
    }
    // The same edit can come through two paths. The one proving who edited goes ahead, and the other is discarded. The one with proof is never
    // discarded: the person may have gone back to the earlier text.
    const edited = m.replaced;
    const editId = edited ? `${digest(x.conversation, x.key.participant ?? '', m.target ?? x.key.id, m.text)}e` : null;
    if (m.tampered && this.seen.has(editId)) return this.#done(name);

    m.text = await replaceMentions(m.text, m.mentions, (jid, digits) => this.#mentionAlias(x.key.remoteJid, jid, digits, people));
    const attachments = m.media ? this.#attachmentsOf(name, x, msg, m.media) : [];
    if (!attachments) return false;
    const quoted = m.quoted ? await this.#quotedBy(name, x, msg, m.quoted, people) : null;
    if (m.quoted && !quoted) return false;
    if (!fs.existsSync(path.join(this.c.incoming, name))) return true; // deleted meanwhile
    const authority = this.#writeReply(name, x, { m, conv, who, attachments, quoted, edited, uncertain: m.tampered });
    this.#done(name, id, ...(editId ? [editId] : []));
    if (authority === 'owner') this.engine.chosen?.(x.key, msg);
    // Seen is for what arrived whole: if a file was missing, the person must not think everything is here.
    if (this.config.react && !x.update && !attachments.some((a) => a.error)) this.toReact.push(x.key);
    return true;
  }

  /**
   * Delivers what a guest wrote: only words of theirs, with an authority that nothing in the message changes, linked to no question and to no
   * agent. Files are not downloaded.
   */
  async #deliverGuest(name, id, x) {
    const guest = this.guests.find(x.conversation);
    if (this.seen.has(id) || !guest || this.engine.isGroup(x.key.remoteJid)) return this.#done(name);
    const msg = this.engine.unpack(x.msg);
    const m = this.engine.translate(msg);
    const waiting = this.now() - x.arrived < OPEN_TIMEOUT;
    if (m?.type === 'undecrypted') return waiting ? true : this.#done(name, `${id}c`);
    if (!m || !['message', 'edit'].includes(m.type) || m.tampered || x.update) return this.#done(name);
    const number = await this.engine.authorNumber(x.key);
    if (!number && waiting) return false;
    if (number !== guest.number) return this.#done(name);
    this.engine.keep?.(x.key, msg);
    const text = await replaceMentions(m.text, m.mentions, (jid, digits) => this.#mentionAlias(x.key.remoteJid, jid, digits, []));
    this.lastReply = Math.max(this.now(), (this.lastReply ?? 0) + 1);
    const next = `${this.lastReply}-${id}`;
    fs.mkdirSync(this.c.guestReplies, { recursive: true });
    if (!listJson(this.c.guestReplies).some((n) => n.endsWith(`-${id}.json`))) {
      writeJson(path.join(this.c.guestReplies, `${next}.json`), {
        id: next, received: this.now(), inReplyTo: null, tag: null, to: null, text: text.slice(0, GUEST_TEXT) || (m.media ? '' : TEXTS.noText),
        attachments: m.media ? [{ error: 'a guest sent a file; the courier does not download files from guests' }] : [],
        conversation: guest.alias, conversationType: 'guest', label: guest.label, account: this.account, network: this.engine.network,
        from: guest.alias, role: 'guest', permission: null, authority: 'guest',
        ...(m.writtenAt ? { written: m.writtenAt } : {}), ...(m.forwarded ? { forwarded: true } : {}), ...(m.replaced ? { edited: true } : {}),
      });
      this.#attempt('quotes', () => this.#keepQuote(next, x, m));
    }
    this.log('guest_message');
    this.#done(name);
    if (this.config.react && !m.media) this.toReact.push(x.key);
    return true;
  }

  /**
   * The message being answered, for the agent to know what "this" is; null while its file is not here. What the courier kept is worth more than the
   * copy that came along, which the app of whoever answers can fill as it likes: `verified` tells one from the other. `from` is `courier` for what
   * an agent sent, with its name and project.
   */
  async #quotedBy(name, x, msg, q, people) {
    const cut = (text) => ({ text: text.slice(0, QUOTED_TEXT), ...(text.length > QUOTED_TEXT ? { cut: true } : {}) });
    const receipt = this.#sentAs(q.id);
    const kept = receipt ? null : this.#keptMessage(x.conversation, q.id);
    if (kept) {
      const attachments = kept.attachments.map((a) => (a.file && !fs.existsSync(path.join(this.c.received, ...a.file.split('/'))) ? { error: 'the file was already deleted from this computer' } : a));
      return { id: kept.id, from: kept.from, verified: true, ...cut(kept.text), attachments, ...(kept.forwarded ? { forwarded: true } : {}) };
    }
    const attachments = q.media ? this.#attachmentsOf(name, { ...x, key: { remoteJid: x.key.remoteJid, id: q.id, fromMe: q.mine, ...(q.author ? { participant: q.author } : {}) } }, msg, q.media, quotedSlot(name)) : [];
    if (!attachments) return null;
    const text = await replaceMentions(q.text, q.mentions, (jid, digits) => this.#mentionAlias(x.key.remoteJid, jid, digits, people));
    const mine = !!receipt || q.mine;
    return {
      id: null, from: mine ? 'courier' : (q.author && await this.#mentionAlias(x.key.remoteJid, q.author, null, people)) || 'unknown', verified: false, ...cut(text), attachments,
      ...(receipt ? { tag: receipt.tag, agent: receipt.agent, project: receipt.project } : {}),
    };
  }

  /**
   * What the courier delivered of a message of this conversation, by the id the server gave it; the last version, if it was edited. Null if it is not
   * kept, or if two people used the same id: then there is no telling whose it is.
   */
  #keptMessage(conversation, messageId) {
    const found = Object.entries(readJson(this.c.quotes, {}) ?? {}).filter(([, q]) => q.conversation === conversation && q.id === messageId)
      .map(([id]) => readJson(path.join(this.c.replies, `${id}.json`)) ?? readJson(path.join(this.c.transcribe, `${id}.json`)))
      .filter((r) => r && !r.uncertain && !r.courierNote);
    return new Set(found.map((r) => r.from)).size === 1 ? found.at(-1) : null;
  }

  /** The request that went out as this message, or whose signature did. */
  #sentAs(messageId) { return messageId ? this.receipts.find((r) => [r.messageId, r.signatureId].includes(messageId)) : undefined; }

  /** Alias of whoever was mentioned: from the conversation, `courier` for our account, or null. `jid` is null for what was written by hand. */
  async #mentionAlias(conversation, jid, digits, people) {
    const { me } = this.engine;
    if (jid ? me.includes(jid) : me.some((j) => j.split('@')[0] === digits)) return 'courier';
    let number = digits;
    if (jid) try { number = await this.engine.authorNumber(this.engine.isGroup(conversation) ? { remoteJid: conversation, participant: jid } : { remoteJid: jid }); } catch { return null; }
    return number ? people.find((p) => this.addresses.matches(number, p.number) === true)?.alias ?? null : null;
  }

  /** Saves the message for the agents, and returns its authority. With `notice`, the courier is reporting something, and nobody said anything. */
  #writeReply(name, x, { m = null, notice = null, conv = this.conversations.find((c) => c.alias === x.conversation) ?? null, who = null, attachments = [], quoted: answered = null, edited = false, uncertain = false, id = name.slice(0, -5).split('-')[1] }) {
    // It crashed after saving the reply and before marking as seen: do not save again.
    if ([...listJson(this.c.replies), ...listJson(this.c.transcribe)].some((n) => n.endsWith(`-${id}.json`))) return null;
    const listeners = listJson(this.c.listeners).map((n) => readJson(path.join(this.c.listeners, n))).filter((o) => o?.agent);
    const quoted = m?.quoted && this.#sentAs(m.quoted.id);
    const mentioned = !!m?.mentionsMe && conv?.type === 'group';
    const line = {
      // After the mention comes the agent's name, if any: "@courier codex: stop".
      text: mentioned ? m.text.replace(/^\s*@\S+\s*/, '') : m?.text ?? '',
      // A contact never sees a tag: a `#word` of theirs is only a word.
      tags: isContact(conv) ? (quoted ? [quoted.tag] : []) : [...new Set([...tagsOf(m?.text ?? ''), ...(quoted ? [quoted.tag] : tagsOf(m?.quoted?.text ?? ''))])],
    };
    const authority = m ? authorityOf({ forwarded: m.forwarded, uncertain }, who) : null;
    const unlinked = { inReplyTo: null, to: conv ? routeFromConversation(line, conv, false, [], []).to : 'inbox' };
    const { inReplyTo, to } = !m ? unlinked : conv ? routeFromConversation(line, conv, !!authority || who?.role === 'contact', this.receipts, listeners, this.now())
      : route(line, this.receipts.filter((r) => this.#toOwner(r.to)), listeners, this.now());
    this.lastReply = Math.max(this.now(), (this.lastReply ?? 0) + 1);
    const next = `${this.lastReply}-${id}`;
    // Audio waits for transcription outside the queue: text that comes later is delivered ahead of it, and the audios of a conversation keep
    // their order among themselves.
    const audios = audiosOf({ attachments, quoted: answered });
    const wait = audios.length > 0 && this.config.transcription;
    if (!wait) for (const a of audios) a.noTranscript = 'no transcription command configured';
    writeJson(path.join(wait ? this.c.transcribe : this.c.replies, `${next}.json`), {
      id: next, received: this.now(), inReplyTo, tag: this.receipts.find((r) => r.id === inReplyTo)?.tag ?? null, to,
      text: notice ?? (m.text || (attachments.length ? '' : TEXTS.noText)),
      attachments,
      ...(answered ? { quoted: answered } : {}),
      // The owner's conversation outside the primary account goes by that account's alias, so an answer finds its way back. When a conversation
      // already has that name, `owner@account` is nobody's target: the answer goes with `--reply-to`.
      conversation: conv ? x.conversation : this.primary ? this.owner : this.names[0] ?? `owner@${this.account}`,
      ...(this.account === MAIN_ACCOUNT ? {} : { account: this.account, network: this.engine.network }),
      ...(conv ? { project: conv.project, conversationType: conv.type } : {}),
      from: who?.alias ?? 'unknown', role: who?.role ?? null, permission: who?.permission ?? null, authority,
      ...(m?.writtenAt ? { written: m.writtenAt } : {}),
      ...(notice ? { courierNote: true } : {}),
      ...(m?.forwarded ? { forwarded: true } : {}),
      ...(edited ? { edited: true } : {}),
      ...(uncertain ? { uncertain: true } : {}),
      ...(mentioned ? { mentioned: true } : {}),
    });
    if (wait) this.#attempt('transcription', () => this.#transcribeNext()); // right away, not on the next cycle
    if (m) this.#attempt('quotes', () => this.#keepQuote(next, x, m));
    const receipt = inReplyTo && this.receipts.find((r) => r.id === inReplyTo);
    if (receipt && !receipt.answered) this.#receipt(receipt, receipt.state, { answered: this.now(), reason: receipt.reason });
    this.log('reply', { linked: !!inReplyTo });
    // Only words of the owner, new, in their own conversation, and about that question: quoted or with its tag, never by guess.
    if (authority === 'owner' && !conv && !edited && inReplyTo && line.tags.length) this.#attempt('contact_answer', () => this.#contactAnswered(inReplyTo, line.text));
    return authority;
  }

  #keepQuote(next, x, m) {
    const kept = Object.entries(readJson(this.c.quotes, {}) ?? {}).slice(-299);
    writeJson(this.c.quotes, { ...Object.fromEntries(kept), [next]: { conversation: x.conversation, id: m.target ?? x.key.id, ...(isGuest(x.conversation) ? {} : { jid: x.key.remoteJid }), ...(x.key.participant ? { participant: x.key.participant } : {}) } });
  }

  /** What a request answers, for the engine to quote, or null: too old, from another conversation, or received by another bot. The text goes out anyway. */
  #quoteFor(item, conv) {
    const q = item.replyTo && readJson(this.c.quotes, {})?.[item.replyTo];
    if (!q || q.conversation !== (conv?.alias ?? this.owner) || this.engine.reaches?.(q.id) === false) return null;
    return { ...q, text: String(readJson(path.join(conv?.type === 'guest' ? this.c.guestReplies : this.c.replies, `${item.replyTo}.json`))?.text ?? '').slice(0, 300) };
  }

  /** The list for the reply, or null while the file is not here. The download starts here and goes on apart: only its own conversation waits for it. */
  #attachmentsOf(name, x, msg, { content, name: suggested, size }, slot = name) {
    const ready = this.downloaded.get(slot);
    if (ready) return ready;
    const configured = this.config.files.receivedMB;
    const limit = Math.min(configured, this.engine.limits?.download ?? Infinity);
    const big = { error: limit < configured ? 'larger than 20 MB, the most a Telegram bot can download; see it on your phone' : 'larger than the configured limit; see it on your phone', ...(size ? { size } : {}) };
    if (size > limit) { this.log('attachment_refused', { bytes: size }); return [big]; }
    if (!this.connected) {
      // Counted from the start too: right after turning on, it has not had the chance to connect. `connection` learns of a drop on the next cycle.
      if (this.connection.status === 'connected' || this.now() - Math.max(this.connection.since, this.started, this.awake, x.arrived) < OFFLINE_TIMEOUT) return null;
      this.log('attachment_not_downloaded', { code: 'disconnected' });
      return [{ error: NOT_DOWNLOADED }];
    }
    if (this.downloading.size >= MAX_DOWNLOADS) return null;
    this.downloading.set(slot, this.#download(name, x, msg, { content, suggested, limit, big }, slot)
      .catch((e) => this.log('passing_failure', { where: 'download', code: errorCode(e) }))
      .finally(() => { this.downloading.delete(slot); this.fileEnded = true; }));
    return null;
  }

  /** One more failure in a row in this conversation. A message that arrived well after the last one starts another row. */
  #addToRow(rows, { conversation, arrived }) {
    const now = this.now();
    const row = rows.get(conversation);
    const next = { ...(row && arrived <= row.last + DOWNLOAD_TIMEOUT ? row : { first: now, times: 0 }), last: now };
    next.times++;
    rows.set(conversation, next);
    return next;
  }

  /** Downloading works again, in one conversation or, without it, in all. */
  #forgetDownloadFailures(conversation = null) {
    for (const rows of Object.values(this.downloadRows)) if (conversation) rows.delete(conversation); else rows.clear();
    if (!conversation) this.downloadFailures.clear();
  }

  /**
   * Downloads the file of a message and leaves the list for the reply in `downloaded`; or nothing, to try again later. The file of the message being
   * answered (another `slot`) has a single try: an old one may no longer be on the server, and the answer must not wait for it.
   */
  async #download(name, x, msg, { content, suggested, limit, big }, slot = name) {
    const temporary = path.join(this.c.incoming, `${name}${slot === name ? '' : '.quoted'}.part.tmp`);
    try {
      await this.engine.download({ key: x.key, msg }, content, temporary, limit);
      if (!fs.existsSync(path.join(this.c.incoming, name))) return; // deleted during the download
      const a = keepReceived(temporary, suggested, { received: this.c.received, day: localDay(new Date(this.now())), label: this.engine.label });
      this.log('attachment_received', { type: a.type, bytes: a.size }); // no file name
      this.downloaded.set(slot, [a]);
      this.#forgetDownloadFailures(x.conversation);
    } catch (e) {
      if (e.code === 'too_large') { this.downloaded.set(slot, [big]); return; }
      if (!this.connected || this.stopping) {
        this.stuck.add(x.conversation);
        if (this.stopping) return;
        // Not a failure of the file. But a connection that comes back only to fall again would hold the conversation forever.
        const drops = this.#addToRow(this.downloadRows.drops, x);
        if (drops.times >= 3 && drops.last - drops.first >= OFFLINE_TIMEOUT) this.downloaded.set(slot, [{ error: NOT_DOWNLOADED }]);
        return;
      }
      if (slot !== name) { this.log('quoted_not_downloaded', { code: errorCode(e) }); this.downloaded.set(slot, [{ error: NOT_DOWNLOADED }]); return; }
      const times = (this.downloadFailures.get(name)?.times ?? 0) + 1;
      this.log('attachment_not_downloaded', { code: errorCode(e), times });
      const { first, last } = this.#addToRow(this.downloadRows.failures, x);
      if (last - first >= DOWNLOAD_TIMEOUT) { this.downloaded.set(name, [{ error: NOT_DOWNLOADED }]); return; }
      this.downloadFailures.set(name, { times, until: Math.min(last + 5000 * 2 ** (times - 1), first + DOWNLOAD_TIMEOUT) });
    } finally { fs.rmSync(temporary, { force: true }); }
  }

  /** One reaction at a time, after sending and without the cycle waiting for it. */
  #reactNext() {
    if (this.reacting) return;
    const mark = this.#attempt('marks', () => this.#nextMark());
    if (mark) { this.reacting = this.#mark(mark).finally(() => { this.reacting = null; }); return; }
    if (!this.toReact.length) return;
    const key = this.toReact.shift();
    if (!this.config.react) return;
    this.reacting = this.engine.react(key)
      .then(() => this.log('reacted'), (e) => this.log('reaction_failed', { code: errorCode(e) }))
      .finally(() => { this.reacting = null; });
  }

  /** The oldest message of this account that an agent read or finished, and whose reaction did not go out yet. What cannot go out anymore leaves the disk. */
  #nextMark() {
    const names = listJson(this.c.reactions);
    if (!names.length) return null;
    const quotes = readJson(this.c.quotes, {}) ?? {};
    for (const name of names) {
      const file = path.join(this.c.reactions, name);
      const id = name.slice(0, -5);
      const { state, created = 0 } = readJson(file) ?? {};
      const drop = (reason) => { this.log('mark_dropped', { reason }); fs.rmSync(file, { force: true }); this.markFailures.delete(id); };
      if (this.now() - created > 86_400_000) { drop('too_old'); continue; }
      const q = Object.hasOwn(quotes, id) ? quotes[id] : null;
      if (!q) continue; // of another account
      const conv = this.#conv(q.conversation);
      const remoteJid = conv || q.conversation === this.owner ? q.jid ?? this.#addressFor(conv) : null;
      if (!this.config.react || !Object.hasOwn(this.engine.marks, state) || !remoteJid) { drop(this.config.react ? 'no_target' : 'off'); continue; }
      if (state === 'read' && q.marked === 'done') { fs.rmSync(file, { force: true }); continue; } // it does not go back
      if (this.now() < (this.markFailures.get(id)?.until ?? 0)) continue;
      return { id, file, state, key: { remoteJid, id: q.id, participant: q.participant }, drop };
    }
    return null;
  }

  async #mark({ id, file, state, key, drop }) {
    // The 👍 that did not go out yet would come later and cover this one.
    this.toReact = this.toReact.filter((k) => k.id !== key.id || k.remoteJid !== key.remoteJid);
    try {
      await this.engine.react(key, this.engine.marks[state]);
      this.log('marked', { state });
      this.markFailures.delete(id);
      const quotes = readJson(this.c.quotes, {}) ?? {};
      if (quotes[id]) writeJson(this.c.quotes, { ...quotes, [id]: { ...quotes[id], marked: state } });
      // It may have been finished while this one went out.
      if (readJson(file)?.state === state) fs.rmSync(file, { force: true });
    } catch (e) {
      const code = errorCode(e);
      this.log('mark_failed', { state, code });
      if (code === 'disconnected') return;
      if (code === 'other_bot') { drop(code); return; }
      const times = (this.markFailures.get(id)?.times ?? 0) + 1;
      if (times >= 5) drop('failed'); else this.markFailures.set(id, { times, until: this.now() + times * 30_000 });
    }
  }

  /**
   * Transcribes the audios waiting, oldest first, without holding up the cycle: up to `parallel` calls at once, each with up to `batch` audios.
   * Runs as soon as an audio is downloaded and as soon as a call ends; the cycle only picks up what was left behind. The wait stays on disk: if the
   * courier crashes halfway, it starts over on startup. If it failed or timed out, the audio is delivered without text and saying so.
   */
  #transcribeNext() {
    if (this.stopping) return;
    this.#deliverTranscribed();
    const { batch = 1, parallel = 1 } = this.config.transcription ?? {};
    while (this.transcriptions.size < parallel) {
      const taken = [];
      let audios = 0;
      for (const name of listJson(this.c.transcribe)) {
        if (audios >= batch) break;
        if (this.transcribed.has(name) || this.beingTranscribed.has(name)) continue;
        const message = readOrFail(path.join(this.c.transcribe, name));
        // It crashed after delivering and before removing from the wait.
        if (!message || fs.existsSync(path.join(this.c.replies, name))) { fs.rmSync(path.join(this.c.transcribe, name), { force: true }); continue; }
        taken.push({ name, message });
        audios += audiosOf(message).length;
      }
      if (!taken.length) return;
      for (const { name } of taken) this.beingTranscribed.add(name);
      const call = this.#transcribe(taken)
        .then(() => true, (e) => { this.log('passing_failure', { where: 'transcription', code: errorCode(e) }); return false; })
        .then((ok) => {
          this.transcriptions.delete(call);
          for (const { name } of taken) this.beingTranscribed.delete(name);
          // After an unexpected failure the next cycle tries again, never at once.
          if (ok) this.#attempt('transcription', () => this.#transcribeNext());
        });
      this.transcriptions.add(call);
    }
  }

  /** Ends when the calls running now end. */
  get transcribing() { return Promise.all(this.transcriptions); }

  async #transcribe(taken) {
    const audios = taken.flatMap(({ message }) => audiosOf(message));
    const { transcription } = this.config;
    const results = transcription ? await transcribeAll(transcription, audios.map((a) => path.join(this.c.received, ...a.file.split('/'))), this.abort.signal)
      : audios.map(() => ({ error: 'no transcription command configured' }));
    if (this.stopping) return; // shut down halfway: they stay in the wait
    audios.forEach((a, i) => {
      if (results[i].text) a.transcript = results[i].text; else a.noTranscript = results[i].error;
      this.log('transcription', { ok: !!results[i].text });
    });
    for (const { name, message } of taken) this.transcribed.set(name, message);
  }

  /** Delivers what is ready, except an audio that finished before an earlier one of the same conversation: it waits for its turn. */
  #deliverTranscribed() {
    if (!this.transcribed.size) return;
    const held = new Set();
    for (const name of listJson(this.c.transcribe)) {
      const wait = path.join(this.c.transcribe, name);
      const message = this.transcribed.get(name);
      const conversation = (message ?? readJson(wait))?.conversation;
      if (!message || held.has(conversation)) { held.add(conversation); continue; }
      // The time is that of delivery: the reader discards old messages, and this one may have waited for the computer to turn on.
      writeJson(path.join(this.c.replies, name), { ...message, received: this.now() });
      fs.rmSync(wait, { force: true });
      this.transcribed.delete(name);
    }
  }

  // ---------------------------------------------------------------- target

  /** Why nothing can go out or be read now: the saved target is no longer the one in `contacts.json`, or the connected account is another. */
  #targetReason() {
    if (!this.pairing) return null;
    const { notifyTo, sendFrom } = this.contacts;
    const { salt, target } = this.pairing;
    if (!notifyTo || !target || numberDigest(salt, notifyTo) !== target) return 'target_changed';
    return sendFrom && this.engine.account && !sameNumber(this.engine.account, sendFrom) ? 'wrong_account' : null;
  }

  async #targetHasChanged() {
    const reason = this.#targetReason();
    if (!reason) {
      if (['target_changed', 'wrong_account'].includes(this.problem)) { this.problem = null; this.problemNotified = null; }
      return false;
    }
    this.problem = reason;
    this.#markWaiting(reason);
    if (this.problemNotified !== reason) {
      this.problemNotified = reason;
      this.log('problem', { code: reason });
      const L = this.#L();
      await this.notify(L.service.targetChangedTitle, reason === 'wrong_account' ? L.service.wrongAccountBody : L.service.targetChangedBody);
    }
    return true;
  }

  /** The owner confirmed the number in `contacts.json`. The server must say it is on WhatsApp; nothing is sent. */
  #saveTarget() {
    const { notifyTo, sendFrom } = this.contacts;
    const canon = notifyTo && this.addresses.canonical(notifyTo);
    if (canon === undefined) return; // the server has not answered yet
    this.targetRequested = false;
    const refusal = !notifyTo ? 'no_number'
      : !canon ? 'number_not_on_whatsapp'
        : sendFrom && !sameNumber(this.engine.account, sendFrom) ? 'wrong_account' : null;
    if (refusal) {
      const L = this.#L();
      this.targetSaid = true;
      this.problem = refusal;
      this.log('target_not_saved', { code: refusal });
      this.say(L.service.targetNotSaved(L.service.targetRefusals[refusal]));
      return;
    }
    this.#savePairing(notifyTo);
  }

  #savePairing(number) {
    const salt = randomBytes(16).toString('hex');
    const next = { salt, target: numberDigest(salt, number), created: this.now() };
    writeJson(this.c.pairing, next);
    this.pairing = next;
    this.problem = null;
    this.log('target_saved');
    this.say(this.#L().service.targetSaved);
  }

  // ---------------------------------------------------------------- life

  /** Runs until someone asks it to stop; always closes the connection and the login cleanly at the end. */
  async run({ step = 1500 } = {}) {
    this.writeState();
    const beat = setInterval(() => this.writeState(), 3000);
    try {
      while (!this.stopping) {
        await this.cycle();
        if (!this.stopping) await new Promise((r) => { const t = setTimeout(r, step); this.wake = () => { clearTimeout(t); r(); }; });
      }
    } finally {
      // The owner asked, and nothing is urgent: what is going out ends first, so nobody is left without knowing whether it went out.
      if (!this.closing && this.sending) await this.#shortly(this.sending, LAST_SEND_WAIT);
      clearInterval(beat);
      const clean = await (this.closing ??= this.engine.stop());
      await Promise.all([this.sending, this.delivering, ...this.downloading.values()]);
      this.log('stopped', { clean });
      await this.#changeConnection({ status: 'disconnected', reason: 'courier_stopped' }).catch(() => {});
      this.writeState();
      // Heartbeat zeroed: the client knows right away that nobody is here anymore.
      this.save({ ...this.state, heartbeat: 0 });
    }
    return this.exitCode;
  }

  /** Stops without hurry, because the owner asked or the account left `contacts.json`: `run` waits for the send in progress and only then closes the connection. */
  finish() {
    this.stopping = true;
    this.abort.abort();
    this.wake?.();
  }

  /**
   * Stops right away, also in the middle of `finish`. When the terminal closes, Windows gives a few seconds, so the connection closes immediately,
   * without waiting for the cycle.
   */
  stop() {
    if (this.closing) return;
    this.finish();
    this.closing = this.engine.stop();
  }
}
