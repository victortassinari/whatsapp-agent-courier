/**
 * A fake Bot API, in a local HTTP server: the channel, `fetch` and the uploads are the real ones, only the address changes.
 * Shapes copied from https://core.telegram.org/bots/api. Nothing goes to the internet.
 */
import http from 'node:http';

/** Assembled in pieces: no text in the repository looks like a token. */
export const TOKEN = ['1000000001', 'A'.repeat(35)].join(':');
export const BOT = { id: 1000000001, is_bot: true, first_name: 'Courier', username: 'courier_test_bot' };

export class FakeTelegram {
  constructor() {
    this.token = TOKEN;
    this.me = BOT;
    this.webhook = '';
    this.readsGroups = false;
    this.updates = [];
    this.waiting = [];
    this.calls = []; // { method, params, file }
    this.files = new Map(); // file_id -> content
    this.members = new Map(); // `${chat}/${user}` -> status
    this.chats = new Set(); // whom the bot can reach
    this.failures = []; // { method, status, description, parameters } answered once each, in order
    this.before = null; // async function called with the method and its parameters before each answer, to hold one
    this.n = 0;
  }

  async listen() {
    this.server = http.createServer((q, r) => { this.#answer(q, r).catch(() => r.destroy()); });
    await new Promise((r) => { this.server.listen(0, '127.0.0.1', r); });
    this.base = `http://127.0.0.1:${this.server.address().port}`;
    return this;
  }

  close() { this.server.closeAllConnections(); this.server.close(); }

  /** What the bot wrote or sent, in order. */
  get sent() { return this.calls.filter((x) => x.method.startsWith('send')); }

  async #answer(q, r) {
    const chunks = [];
    for await (const c of q) chunks.push(c);
    const body = Buffer.concat(chunks);
    const [, kind, token, rest] = /^\/(bot|file\/bot)([^/]+)\/(.+)$/.exec(q.url) ?? [];
    const reply = (status, data) => { r.writeHead(status, { 'content-type': 'application/json' }); r.end(JSON.stringify(data)); };
    const refuse = (status, description, parameters) => reply(status, { ok: false, error_code: status, description, ...(parameters ? { parameters } : {}) });
    if (token !== this.token) { refuse(401, 'Unauthorized'); return; }
    if (kind !== 'bot') { r.writeHead(200); r.end(this.files.get(rest)); return; }
    let params;
    let file = null;
    if (q.headers['content-type'].startsWith('multipart/')) {
      const form = await new Response(body, { headers: { 'content-type': q.headers['content-type'] } }).formData();
      params = {};
      for (const [k, v] of form) {
        if (typeof v !== 'string') file = { field: k, name: v.name, mime: v.type, content: await v.text() };
        else { try { params[k] = JSON.parse(v); } catch { params[k] = v; } }
      }
    } else params = JSON.parse(body);
    if (rest !== 'getUpdates') this.calls.push({ method: rest, params, file });
    await this.before?.(rest, params);
    const i = this.failures.findIndex((f) => f.method === rest);
    if (i >= 0) { const [f] = this.failures.splice(i, 1); refuse(f.status, f.description ?? 'failure', f.parameters); return; }
    const ok = (result) => reply(200, { ok: true, result });
    if (rest === 'getMe') ok({ ...this.me, can_read_all_group_messages: this.readsGroups });
    else if (rest === 'getWebhookInfo') ok({ url: this.webhook });
    else if (rest === 'getUpdates') {
      if (params.offset) this.updates = this.updates.filter((u) => u.update_id >= params.offset);
      if (this.webhook) { refuse(409, 'Conflict: can\'t use getUpdates method while webhook is active'); return; }
      if (!this.updates.length && params.timeout) await new Promise((next) => { this.waiting.push(next); setTimeout(next, params.timeout * 1000).unref(); });
      // What was not asked for is not given.
      ok(this.updates.filter((u) => params.allowed_updates.some((k) => u[k])));
    } else if (rest === 'getFile') ok({ file_id: params.file_id, file_path: params.file_id });
    else if (rest === 'getChat') { if (this.chats.has(params.chat_id)) ok({ id: params.chat_id }); else refuse(400, 'Bad Request: chat not found'); }
    else if (rest === 'getChatMember') ok({ status: this.members.get(`${params.chat_id}/${params.user_id}`) ?? 'member' });
    else if (['setMessageReaction', 'answerCallbackQuery', 'editMessageReplyMarkup'].includes(rest)) ok(true);
    else ok({ message_id: 500 + ++this.n, chat: { id: params.chat_id }, date: 1 });
  }

  /** Delivers an update, as the server would. */
  push(update) {
    this.updates.push({ update_id: 9000 + ++this.n, ...update });
    this.waiting.splice(0).forEach((next) => next());
  }

  /** A message from someone. `chat`: a negative number for a group. */
  receive(from, text, { chat = from, date = Math.floor(Date.now() / 1000), user = {}, title = 'Team', ...more } = {}) {
    const message = {
      message_id: 100 + ++this.n, date, from: { id: from, is_bot: false, first_name: 'Someone', ...user },
      chat: chat < 0 ? { id: chat, type: 'supergroup', title } : { id: chat, type: 'private' }, ...(text === null ? {} : { text }), ...more,
    };
    this.push({ message });
    return message;
  }

  /** Someone presses a button of a message of the bot. `message`: what changes in it, or null when the server leaves it out. */
  press(from, data, message = {}, { chat = from, user = {}, ...more } = {}) {
    const query = {
      id: String(4_000_000 + ++this.n), from: { id: from, is_bot: false, first_name: 'Someone', ...user }, chat_instance: '1', data,
      ...(message && { message: { message_id: 1, date: 1, from: this.me, chat: chat < 0 ? { id: chat, type: 'supergroup' } : { id: chat, type: 'private' }, text: 'A or B?', ...message } }), ...more,
    };
    this.push({ callback_query: query });
    return query;
  }
}
