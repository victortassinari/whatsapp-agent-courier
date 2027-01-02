/**
 * A fake WhatsApp, in memory, in place of the baileys package: server and connection. The engine, the SQLite login and the service are the
 * real ones; only `package.mjs` is replaced. The shapes copied from the package (message, event, error) are checked in `8-contract.test.mjs`.
 */
import { Boom } from '@hapi/boom';
import { proto } from 'baileys';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { Readable } from 'node:stream';

export const pn = (number) => `${number}@s.whatsapp.net`;
/** Fake internal code, one for each number. */
export const lid = (number) => `9${number.slice(-8)}00@lid`;
const { StubType } = proto.WebMessageInfo;

export class FakeWhatsapp {
  constructor({ account = '5511933333333' } = {}) {
    this.account = account;
    this.notOnWhatsapp = new Set();
    this.canonicals = new Map(); // number as written -> as it is on the server, when different
    this.groups = new Map(); // id -> { id, subject, participants }
    this.lids = new Map(); // what the server already taught: internal code -> number
    this.sent = []; // { jid, type, text, name, mime, width, content, id, mentions }
    this.reactions = [];
    this.lookups = [];
    this.confirms = 'ok'; // 'ok', 'refuse' or 'silent'
    this.failSend = null; // function that may throw, called before or after building the message
    this.connections = 0;
    this.n = 0;
    const server = this;
    this.package = {
      createSocket: (config) => server.#socket(config),
      downloadMedia: async (msg) => {
        const [m] = Object.values(msg.message).filter((x) => x?.directPath);
        if (!m || m.directPath === 'offline') throw new Error('media offline');
        server.downloads = (server.downloads ?? 0) + 1;
        return Readable.from([Buffer.from(m.directPath.slice(0, 3)), Buffer.from(m.directPath.slice(3))]);
      },
    };
  }

  #socket(config) {
    const server = this;
    const ev = new EventEmitter();
    const ws = new EventEmitter();
    const { creds } = config.auth;
    ev.on('creds.update', (x) => Object.assign(creds, x));
    const s = {
      ev, ws, config, isOpen: false,
      signalRepository: { lidMapping: {
        getPNForLID: async (x) => server.lids.get(x) ?? null,
        getLIDForPN: async (x) => { const l = lid(x.split('@')[0]); server.lids.set(l, x); return l; },
      } },
      connect: async () => { server.connections++; await null; if (server.noNetwork) server.drop(408); else if (creds.account && server.refusesLogin) server.drop(401); else if (creds.account) server.#open(); else ev.emit('connection.update', { qr: 'qr' }); },
      disconnect: async () => { if (s.isOpen) { s.isOpen = false; ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: new Boom('end', { statusCode: 428 }) } }); } },
      destroy: async () => { ev.removeAllListeners(); if (server.s === s) server.s = null; },
      requestPairingCode: async (number) => {
        server.pairing = number;
        if (server.refusesCode) throw new Boom('no', { statusCode: 429 });
        ev.emit('creds.update', { me: { id: pn(number) } });
        return 'ABCD1234';
      },
      onWhatsApp: async (number) => {
        server.lookups.push(number);
        if (server.lookupFails) return undefined;
        return server.notOnWhatsapp.has(number) ? [] : [{ jid: pn(server.canonicals.get(number) ?? number), exists: true }];
      },
      groupMetadata: async (id) => server.groups.get(id) ?? (() => { throw new Boom('forbidden', { statusCode: 403 }); })(),
      groupCreate: async (subject, participants) => {
        if (server.failCreate) throw new Boom('rate', { statusCode: 429 });
        const g = { id: `777-${server.groups.size}@g.us`, subject, participants: server.inviteOnly ? [] : participants.map((p) => ({ id: p, phoneNumber: p })) };
        server.groups.set(g.id, g);
        return g;
      },
      groupParticipantsUpdate: async (id, participants, action) => {
        if (server.failAdd || (action === 'promote' && server.failPromote)) throw new Boom('rate', { statusCode: 429 });
        const g = server.groups.get(id);
        if (action === 'add' && !server.inviteOnly) g.participants.push(...participants.map((p) => ({ id: p, phoneNumber: p })));
        if (action === 'promote') g.participants.filter((p) => participants.includes(p.id)).forEach((p) => { p.admin = 'admin'; });
        return participants.map((jid) => ({ jid, status: server.inviteOnly ? '403' : '200' }));
      },
      updateProfilePicture: async (id, picture) => { if (server.notAdmin) throw new Boom('not-authorized', { data: 401 }); server.groups.get(id).picture = picture; },
      groupInviteCode: async () => { if (server.notAdmin) throw new Boom('not-authorized', { data: 401 }); return server.inviteCode ?? 'AbCdEfGhIjKlMnOpQrStUv'; },
      groupFetchAllParticipating: async () => Object.fromEntries(server.groups),
      updateMediaMessage: async (m) => m,
      sendMessage: async (jid, c, { messageId: id = 'r' } = {}) => {
        if (!s.isOpen) throw new Boom('Connection Closed', { statusCode: 428 });
        if (c.react) { await server.beforeReact?.(); server.reactions.push({ jid, text: c.react.text, id: c.react.key.id, participant: c.react.key.participant }); return {}; }
        server.failSend?.('before', { jid, c });
        if (c.linkPreview === undefined && c.text) throw new Error('would look up the link preview on the internet');
        const [type] = ['image', 'video', 'document', 'audio'].filter((t) => c[t]);
        if (['image', 'video'].includes(type) && c.jpegThumbnail === undefined) throw new Error('would call a program for the thumbnail');
        config.patchMessageBeforeSending({ conversation: c.text });
        server.failSend?.('after', { jid, c });
        server.sent.push({ jid, id, type: type ?? 'text', text: c.text ?? c.caption, name: c.fileName, mime: c.mimetype, width: c.width, content: type && fs.readFileSync(c[type].url, 'utf8'), ...(c.mentions ? { mentions: c.mentions } : {}), ...(c.audio ? { ptt: c.ptt, seconds: c.seconds } : {}) });
        server.onSend?.(server.sent.at(-1));
        // The server answers after sendMessage returns, never before.
        if (server.confirms !== 'silent') setImmediate(() => server.confirm(id, server.confirms === 'refuse' ? '463' : undefined));
        return { key: { remoteJid: jid, id, fromMe: true }, message: { conversation: c.text } };
      },
    };
    this.s = s;
    return s;
  }

  #open() {
    const { s } = this;
    if (!s) return;
    s.isOpen = true;
    s.ev.emit('connection.update', { connection: 'open' });
    for (const x of (this.held ?? []).splice(0)) s.ev.emit('messages.upsert', { messages: [x], type: 'append' });
  }

  /** The phone accepted the code: the package saves the account, drops with 515 and comes back. */
  pair() {
    const { s } = this;
    if (!s) return; // the courier already ended
    s.ev.emit('creds.update', { me: { id: `${this.account}:7@s.whatsapp.net`, lid: `${lid(this.account).replace('@', ':7@')}` }, account: { details: Buffer.from('signed') }, registered: true });
    s.ev.emit('connection.update', { isNewLogin: true });
    this.drop(515);
  }

  /** Drops the connection. If the engine wants to come back, it keeps the requested delay; `comeBack` makes it come back. */
  drop(code) {
    const { s } = this;
    s.isOpen = false;
    this.attempt = (this.attempt ?? 0) + 1;
    const error = new Boom('dropped', { statusCode: code });
    s.ev.emit('connection.update', { connection: 'close', lastDisconnect: { error } });
    this.delay = s.config.reconnect({ error, statusCode: code, attempt: this.attempt, initiatedBy: 'server', isLoggedIn: true });
    if (this.delay === 0) this.comeBack();
  }

  comeBack() { if (this.delay === false) throw new Error('the engine did not want to come back'); this.attempt = 0; this.#open(); }

  confirm(id, error) { this.s?.ws.emit('CB:ack,class:message', { tag: 'ack', attrs: { id, from: 'x', class: 'message', ...(error ? { error } : {}) } }); }

  /** A late receipt: the recipient's phone confirmed. */
  lateReceipt(id) { this.s.ev.emit('messages.update', [{ key: { id, fromMe: true, remoteJid: 'x' }, update: { status: proto.WebMessageInfo.Status.DELIVERY_ACK } }]); }

  /** Message in the package format. `from`: who speaks; `group`: group id. */
  build(from, content, { group, id = `ID${++this.n}`, byLid = false, noNumber = false, fromMe = false, stub, at } = {}) {
    const alt = noNumber ? undefined : pn(from);
    const author = byLid || noNumber ? { a: lid(from), b: alt } : { a: pn(from), b: undefined };
    return {
      key: { remoteJid: group ?? author.a, id, fromMe, ...(group ? { participant: author.a, participantAlt: author.b } : { remoteJidAlt: author.b }) },
      message: typeof content === 'string' ? { conversation: content } : content ?? undefined,
      messageTimestamp: Math.floor((at ?? Date.now()) / 1000),
      pushName: 'Chosen Name Of The Speaker',
      ...(stub ? { messageStubType: stub } : {}),
    };
  }

  /** A message arrives; without connection, the server holds it until it comes back. Returns the id. */
  receive(from, content, extra = {}) {
    const m = this.build(from, content, extra);
    if (this.s?.isOpen) this.s.ev.emit('messages.upsert', { messages: [m], type: 'notify' });
    else (this.held ??= []).push(m);
    return m.key.id;
  }

  edit(from, target, text, extra = {}) {
    return this.receive(from, { protocolMessage: { key: { id: target }, type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT, editedMessage: { conversation: text } } }, extra);
  }

  remove(from, target, extra = {}) { return this.receive(from, { protocolMessage: { key: { id: target }, type: proto.Message.ProtocolMessage.Type.REVOKE } }, extra); }

  /** Could not open. */
  undecrypted(from, extra = {}) { return this.receive(from, null, { ...extra, stub: StubType.CIPHERTEXT }); }

  /** Media; the content is in the path that the fake download returns. */
  file(from, type, content, { name, mime, caption, size, context, ...extra } = {}) {
    return this.receive(from, { [`${type}Message`]: { directPath: content, fileLength: size ?? content.length, mimetype: mime, fileName: name, caption, ...(context ? { contextInfo: context } : {}) } }, extra);
  }
}
