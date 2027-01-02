/**
 * The protocol of Microsoft Teams: what comes in, and the requests of the bot. `teamschannel.mjs` is who makes an account of the courier of it.
 *
 * It uses socket mode: this computer opens the connection, so no address of it is exposed. The protocol is the public one, "Connect an agent to
 * Teams without an SDK", over the JSON protocol of SignalR, of which only what Teams uses is here. The secret of the bot, the tokens and the
 * addresses that carry them never leave here: an error is only a code.
 */
import { EngineError } from './engine.mjs';

/** Teams keeps each conversation in one region, and only tells who is connected there. */
export const REGIONS = ['amer', 'emea', 'apac'];
const LOGIN = 'https://login.microsoftonline.com';
const SCOPE = 'https://api.botframework.com/.default';
/** Where the token of the bot may go: the address to answer at comes inside each message. Anybody can have a name in trafficmanager.net. */
const SERVICE = /^https:\/\/(?:smba\.trafficmanager\.net|(?:[a-z0-9-]+\.)+(?:botframework\.com|teams\.microsoft\.com))(?:\/|$)/i;
const END = '\u001e';
const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const TIMES = { ping: 15_000, silence: 30_000, ready: 30_000, renew: 60_000, overlap: 5000, retry: 1000, longest: 15_000 };
const NOT_CONNECTED = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'UND_ERR_CONNECT_TIMEOUT'];

export const isLogin = (x) => GUID.test(x?.tenant_id ?? '') && GUID.test(x?.app_id ?? '') && typeof x?.secret === 'string' && x.secret.length > 0;

/** A request whose failure never says the address nor what the server wrote. */
async function ask(url, options, timeout = 30_000) {
  try {
    return await fetch(url, { redirect: 'error', ...options, signal: AbortSignal.any([AbortSignal.timeout(timeout), ...(options.signal ? [options.signal] : [])]) });
  } catch (e) {
    const left = !NOT_CONNECTED.includes(e?.cause?.code);
    throw new EngineError(left ? 'no_answer' : 'disconnected', { left });
  }
}

const jsonOf = async (answer) => { try { return await answer.json(); } catch { throw new EngineError('no_answer', { left: true }); } };

// ---------------------------------------------------------------- the bot

/** The identity of the bot: gets its token, and sends with it. */
export class TeamsBot {
  #secret;

  #token = null;

  constructor({ tenant_id: tenant, app_id: app, secret }, { login = LOGIN, service = SERVICE } = {}) {
    Object.assign(this, { tenant, app, login, service });
    this.#secret = secret;
  }

  async token(signal) {
    if (this.#token && this.#token.until > Date.now()) return this.#token.value;
    const answer = await ask(`${this.login}/${this.tenant}/oauth2/v2.0/token`, {
      method: 'POST', signal, body: new URLSearchParams({ grant_type: 'client_credentials', client_id: this.app, client_secret: this.#secret, scope: SCOPE }),
    });
    if ([400, 401, 403].includes(answer.status)) throw new EngineError('login_refused');
    if (!answer.ok) throw new EngineError('no_answer');
    const { access_token: value, expires_in: seconds } = await jsonOf(answer);
    if (typeof value !== 'string' || !value) throw new EngineError('no_answer');
    this.#token = { value, until: Date.now() + Math.max(0, (Number(seconds) || 0) - 300) * 1000 };
    return value;
  }

  /** Sends text, without any markup, to a conversation: `{ id, serviceUrl }`. Returns the id that Teams gave it. */
  async sendText(place, text, signal) { return this.send(place, { type: 'message', textFormat: 'plain', text }, signal); }

  async send(place, activity, signal) { return (await jsonOf(await this.request(place, 'activities', { method: 'POST', body: activity, signal }))).id ?? null; }

  /** One request about a conversation. Returns the answer, already accepted. */
  async request({ id, serviceUrl }, what, { method = 'GET', body, signal } = {}) {
    if (!this.service.test(serviceUrl ?? '')) throw new EngineError('strange_address');
    const answer = await ask(`${serviceUrl.replace(/\/+$/, '')}/v3/conversations/${encodeURIComponent(id)}/${what}`, {
      method, signal, headers: { authorization: `Bearer ${await this.token(signal)}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
    }, 60_000);
    if (answer.ok) return answer;
    if (answer.status === 401) this.#token = null;
    const error = new EngineError({ 401: 'login_refused', 403: 'bot_blocked', 404: 'group_no_access', 429: 'rate_limited' }[answer.status] ?? `send_${answer.status}`, { left: answer.status >= 500 });
    error.retryAfter = Number(answer.headers.get('retry-after')) || undefined;
    throw error;
  }
}

/** The content of a file somebody sent. The token only goes along to an address of the bot service: a document has an address of its own, already signed. */
export async function openFile(bot, url, signal, allowed = /^https:\/\//i) {
  const own = bot.service.test(url ?? '');
  if (!own && !allowed.test(url ?? '')) throw new EngineError('strange_address');
  const answer = await ask(url, { signal, ...(own ? { headers: { authorization: `Bearer ${await bot.token(signal)}` } } : { redirect: 'follow' }) }, 30 * 60_000);
  if (!answer.ok) throw new EngineError(`file_${answer.status}`);
  return answer.body;
}

/** Puts a file where Teams said, after the person accepted it. The address is already signed: no token goes along. */
export async function putFile(url, blob, signal, allowed = /^https:\/\//i) {
  if (!allowed.test(url ?? '')) throw new EngineError('strange_address');
  const answer = await ask(url, { method: 'PUT', body: blob, signal, headers: { 'content-range': `bytes 0-${blob.size - 1}/${blob.size}` } }, 30 * 60_000);
  if (!answer.ok) throw new EngineError(`file_${answer.status}`);
}

// ---------------------------------------------------------------- what comes in

/** The conversation, without the thread that a channel puts at the end. */
export const conversationOf = (activity) => String(activity?.conversation?.id ?? '').split(';')[0];

/**
 * Who wrote, by the id that Microsoft Entra gives each person, which never changes; null if there is no telling. Someone from another
 * organization, a guest included, has an id that means nothing in this one. The name and the e-mail are not looked at.
 */
export function authorOf(activity, tenant) {
  const from = activity?.from;
  const theirs = [activity?.channelData?.tenant?.id, activity?.conversation?.tenantId, from?.tenantId].filter((t) => t !== undefined && t !== null);
  if (!theirs.length || theirs.some((t) => String(t).toLowerCase() !== tenant.toLowerCase())) return null;
  return from?.role !== 'bot' && GUID.test(from?.aadObjectId ?? '') ? from.aadObjectId.toLowerCase() : null;
}

/** The same shape as `translate`, in message.mjs, or null for what is nobody's words. `app`: the id of our bot. */
export function translate(activity, app) {
  if (activity?.type === 'messageDelete') return { type: 'deleted', target: String(activity.id), writtenAt: null };
  const edited = activity?.type === 'messageUpdate' && activity.channelData?.eventType === 'editMessage';
  if (activity?.type !== 'message' && !edited) return null;
  const entities = Array.isArray(activity.entities) ? activity.entities : [];
  const attachments = Array.isArray(activity.attachments) ? activity.attachments : [];
  const isBot = (id) => String(id ?? '').split(':').at(-1).toLowerCase() === app.toLowerCase();
  const mentions = [];
  let text = String(activity.text ?? '');
  for (const e of entities.filter((x) => x?.type === 'mention' && x.mentioned?.id)) {
    const id = isBot(e.mentioned.id) ? app : String(e.mentioned.aadObjectId ?? e.mentioned.id);
    mentions.push(id);
    if (typeof e.text === 'string' && e.text) text = text.replace(e.text, () => `@${id}`);
  }
  const quote = entities.find((x) => x?.type === 'quotedReply')?.quotedReply;
  const html = attachments.filter((a) => a?.contentType === 'text/html').map((a) => String(a.content ?? '')).join('\n');
  const file = attachments.find((a) => a?.contentType === 'application/vnd.microsoft.teams.file.download.info' && a.content?.downloadUrl);
  const picture = attachments.find((a) => /^image\//i.test(a?.contentType ?? '') && /^https?:/i.test(a.contentUrl ?? ''));
  // A button of ours: it arrives as what the person would have typed, about the message that had it. An altered app can send anything here, as in a typed message.
  const pressed = activity.value?.courier === 'button' && activity.replyToId ? String(activity.replyToId) : null;
  return {
    type: edited ? 'edit' : 'message', ...(edited ? { target: String(activity.id) } : {}),
    writtenAt: Date.parse(activity.timestamp) || null, tampered: false, replaced: edited,
    text: text.replace(/<quoted [^>]*\/>/g, '').trim(), mentions: [...new Set(mentions)], mentionsMe: mentions.includes(app),
    quoted: quote?.messageId ? { id: String(quote.messageId), text: String(quote.preview ?? ''), mentions: [], author: null, mine: isBot(quote.senderId), media: null }
      : pressed ? { id: pressed, text: '', mentions: [], author: null, mine: true, media: null } : null,
    // A block of someone else's words that is not an answer. To confirm with a real one: when in doubt, it counts as forwarded.
    forwarded: [...html.matchAll(/<blockquote\b[^>]*\bitemtype\s*=\s*["']([^"']*)["']/gi)].some((m) => !/\/reply$/i.test(m[1])),
    media: edited ? null : file ? { name: String(file.name ?? 'document'), size: null, content: { url: file.content.downloadUrl } }
      : picture ? { name: `photo.${/^image\/(png|jpe?g|gif|webp)$/i.exec(picture.contentType)?.[1].toLowerCase() ?? 'png'}`, size: null, content: { url: picture.contentUrl } } : null,
  };
}

// ---------------------------------------------------------------- socket mode

const wait = (ms, signal) => new Promise((r) => {
  if (signal.aborted) { r(); return; }
  const done = () => { clearTimeout(t); signal.removeEventListener('abort', done); r(); };
  const t = setTimeout(done, ms);
  signal.addEventListener('abort', done);
});

/** One connection: opens, waits until Teams says it is ready, and answers each activity. */
class Socket {
  constructor({ receive, times }) {
    Object.assign(this, { receive, times, busy: 0, id: null, again: true });
    this.closed = new Promise((r) => { this.end = r; });
  }

  async open({ url, accessToken }, signal) {
    const authorization = `Bearer ${accessToken}`;
    const first = new URL(url);
    const at = new URL(first);
    at.pathname = `${at.pathname.replace(/\/?$/, '/')}negotiate`;
    at.searchParams.set('negotiateVersion', '1');
    const answer = await ask(at, { method: 'POST', headers: { authorization }, signal });
    if (!answer.ok) throw new EngineError('no_answer');
    const { connectionToken, connectionId } = await jsonOf(answer);
    first.protocol = first.protocol === 'http:' ? 'ws:' : 'wss:';
    first.searchParams.set('id', connectionToken ?? connectionId);
    const ready = new Promise((yes) => { this.ready = yes; });
    this.ws = new WebSocket(first, { headers: { authorization } });
    this.ws.onopen = () => this.ws.send(`${JSON.stringify({ protocol: 'json', version: 1 })}${END}`);
    this.ws.onmessage = ({ data }) => this.#read(String(data));
    this.ws.onerror = () => this.close();
    this.ws.onclose = () => this.close();
    this.pings = setInterval(() => this.#say({ type: 6 }), this.times.ping);
    this.#heard();
    const stop = () => this.close();
    signal.addEventListener('abort', stop, { once: true });
    this.closed.then(() => signal.removeEventListener('abort', stop));
    const late = setTimeout(stop, this.times.ready);
    await Promise.race([ready, this.closed]);
    clearTimeout(late);
    if (!this.id) throw new EngineError('no_answer');
  }

  #heard() {
    clearTimeout(this.silence);
    if (!this.over) this.silence = setTimeout(() => this.close(), this.times.silence);
  }

  #say(frame) { if (this.ws?.readyState === 1) this.ws.send(`${JSON.stringify(frame)}${END}`); }

  #read(data) {
    this.#heard();
    const parts = ((this.rest ?? '') + data).split(END);
    this.rest = parts.pop();
    for (const part of parts) {
      let frame;
      try { frame = JSON.parse(part); } catch { this.close(); return; }
      if (frame.error || frame.type === 7) { this.close(); return; }
      if (frame.type === 1) this.#called(frame);
    }
  }

  #called({ target, arguments: [x] = [], invocationId }) {
    if (target === 'SocketReady') { this.id = String(x?.connectionId ?? 'unknown'); this.ready(); return; }
    if (target === 'SocketClosing') { this.again = x?.reconnect !== false || x?.code === 'Replaced'; return; }
    if (target !== 'Activity') { if (invocationId) this.#say({ type: 3, invocationId, error: 'unknown' }); return; }
    this.busy++;
    // Teams waits 25 seconds for this answer, and does not send the message again: `receive` only saves it.
    Promise.resolve().then(() => this.receive(x.payload)).then((kept) => (kept === false ? 500 : 200), () => 500).then((status) => {
      this.busy--;
      if (invocationId) this.#say({ type: 3, invocationId, result: { protocolVersion: 1, envelopeId: x?.envelopeId, status } });
    });
  }

  close() {
    if (this.over) return;
    this.over = true;
    clearInterval(this.pings);
    clearTimeout(this.silence);
    try { this.ws?.close(); } catch { /* it did not even open */ }
    this.end();
  }
}

/** Listens in every region, and connects again by itself. `receive` gets each activity; false, or an error, says that it was not kept. */
export class TeamsListener {
  constructor({ bot, receive, log = () => {}, changed = () => {}, regions = REGIONS, connect = (r) => `https://${r}.botapi.skype.com/v3/websockets/connect`, times = {} }) {
    Object.assign(this, { bot, receive, log, changed, regions, connect, times: { ...TIMES, ...times } });
    this.states = Object.fromEntries(regions.map((r) => [r, 'connecting']));
    this.abort = new AbortController();
  }

  /** `connected` only with all the regions: with one out, somebody may be writing and nobody hears. */
  get status() {
    const all = Object.values(this.states);
    return all.every((s) => s === 'connected') ? 'connected' : all.find((s) => !['connected', 'connecting'].includes(s)) ?? 'connecting';
  }

  start() { this.loops ??= this.regions.map((r) => this.#region(r)); }

  async stop() { this.abort.abort(); await Promise.all(this.loops ?? []); }

  #set(region, state) {
    if (this.states[region] === state) return;
    this.states[region] = state;
    this.changed(this.status);
  }

  async #open(region, replaces, signal) {
    const answer = await ask(this.connect(region), {
      method: 'POST', signal, headers: { authorization: `Bearer ${await this.bot.token(signal)}`, ...(replaces ? { 'x-ms-socket-replaces-connection-id': replaces } : {}) },
    });
    if (!answer.ok) {
      const error = new EngineError({ 401: 'login_refused', 403: 'socket_mode_off', 429: 'bot_in_use' }[answer.status] ?? 'no_answer');
      error.retryAfter = Number(answer.headers.get('retry-after')) || undefined;
      throw error;
    }
    const session = await jsonOf(answer);
    const socket = new Socket({ receive: this.receive, times: this.times });
    try { await socket.open(session, signal); } catch (e) { socket.close(); throw e; }
    socket.until = Date.now() + (Number(session.expiresIn) || 3600) * 1000;
    return socket;
  }

  async #region(region) {
    const { signal } = this.abort;
    const { times } = this;
    let now = null;
    let failures = 0;
    while (!signal.aborted) {
      let next;
      try { next = await this.#open(region, now && !now.over ? now.id : null, signal); } catch (e) {
        if (signal.aborted) break;
        const code = e instanceof EngineError ? e.code : 'no_answer';
        if (failures++ % 20 === 0) this.log('teams_failure', { region, code });
        // Insisting does not help: someone has to fix the login, or turn socket mode on.
        if (['login_refused', 'socket_mode_off'].includes(code)) { now?.close(); this.#set(region, code); return; }
        if (!now || now.over) this.#set(region, 'no_network');
        await wait(e.retryAfter ? e.retryAfter * 1000 : Math.min(times.retry * 2 ** (failures - 1), times.longest) * (0.8 + Math.random() * 0.4), signal);
        continue;
      }
      failures = 0;
      if (now) this.#retire(now);
      now = next;
      this.#set(region, 'connected');
      const turn = new AbortController();
      const both = AbortSignal.any([signal, turn.signal]);
      await Promise.race([now.closed, wait(Math.max(0, now.until - Date.now() - times.renew), both)]);
      turn.abort();
      if (!now.over) continue;
      if (!now.again) { this.#set(region, 'socket_mode_off'); return; }
      this.#set(region, 'connecting');
      await wait(times.retry * Math.random(), signal);
    }
    now?.close();
  }

  /** The one that was replaced still finishes what it had begun. */
  async #retire(old) {
    const { signal } = this.abort;
    await wait(this.times.overlap, signal);
    for (const end = Date.now() + 25_000; old.busy && !old.over && !signal.aborted && Date.now() < end;) await wait(100, signal);
    old.close();
  }
}
