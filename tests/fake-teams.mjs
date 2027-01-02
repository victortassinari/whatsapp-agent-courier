/** Microsoft on this computer: the login, the connect request, SignalR, and the address that takes messages. */
import http from 'node:http';
import { WebSocketServer } from 'ws';

const END = '\u001e';
export const LOGIN = { tenant_id: '00000000-0000-4000-8000-00000000000a', app_id: '00000000-0000-4000-8000-00000000000b', secret: 'made-up-secret' };

export class FakeTeams {
  constructor() {
    Object.assign(this, { sockets: [], sent: [], replaced: [], answers: new Map(), refuse: {}, reactions: [], uploads: [], members: [], expiresIn: 3600, tokens: 0, count: 0 });
    this.server = http.createServer(async (q, r) => {
      let body = '';
      for await (const c of q) body += c;
      const say = (status, data = {}, headers = {}) => { r.writeHead(status, { 'content-type': 'application/json', ...headers }); r.end(JSON.stringify(data)); };
      const allowed = q.headers.authorization === 'Bearer bot-token';
      if (q.url.endsWith('/oauth2/v2.0/token')) {
        this.tokens++;
        return new URLSearchParams(body).get('client_secret') === LOGIN.secret ? say(200, { access_token: 'bot-token', expires_in: 3600 }) : say(401, { error_description: LOGIN.secret });
      }
      if (q.url.startsWith('/connect/')) {
        const region = q.url.split('/')[2];
        if (this.refuse[region]) return say(this.refuse[region]);
        if (!allowed) return say(401);
        if (q.headers['x-ms-socket-replaces-connection-id']) this.replaced.push(q.headers['x-ms-socket-replaces-connection-id']);
        return say(200, { url: `${this.base}/client/?hub=bothub&region=${region}`, accessToken: `once-${++this.count}`, expiresIn: this.expiresIn, protocolVersion: 1 });
      }
      if (q.url.startsWith('/client/negotiate')) return say(200, { connectionId: 'seen', connectionToken: `t-${this.count}` });
      if (q.url === '/file') { r.writeHead(200); return r.end(q.headers.authorization ? 'with the token' : 'the plan'); }
      if (q.url === '/v3/attachments/1') { r.writeHead(allowed ? 200 : 401); return r.end('a picture'); }
      if (q.url === '/upload') { this.uploads.push({ body, range: q.headers['content-range'], auth: q.headers.authorization }); return say(201); }
      if (q.url.startsWith('/v3/conversations/')) {
        if (!allowed) return say(401);
        if (q.url.includes('/pagedmembers')) return say(200, { members: this.members.map((id) => ({ id: `29:${id}`, aadObjectId: id })) });
        if (q.url.includes('/reactions/')) { this.reactions.push(`${q.method} ${decodeURIComponent(q.url.split('/').slice(3).join('/'))}`); return say(200); }
        if (this.refuse.send) return say(this.refuse.send, { error: 'words of the server' }, { 'retry-after': '7' });
        if (this.refuseQuotes && body.includes('quotedReply')) return say(400);
        this.sent.push({ to: decodeURIComponent(q.url.split('/')[3]), ...JSON.parse(body) });
        return say(201, { id: `m-${this.sent.length}` });
      }
      return say(404);
    });
    this.wss = new WebSocketServer({ server: this.server });
    this.wss.on('connection', (ws, q) => {
      const s = { ws, region: new URL(q.url, 'http://x').searchParams.get('region'), id: `c-${++this.count}`, auth: q.headers.authorization };
      this.sockets.push(s);
      s.say = (x) => ws.send(JSON.stringify(x) + END);
      ws.on('message', (data) => {
        for (const part of String(data).split(END).filter(Boolean)) {
          const f = JSON.parse(part);
          if (f.protocol) { ws.send(`{}${END}`); if (!this.silent) s.say({ type: 1, target: 'SocketReady', arguments: [{ protocolVersion: 1, connectionId: s.id }] }); }
          if (f.type === 3) this.answers.get(f.invocationId)?.(f.result);
        }
      });
      ws.on('close', () => { this.sockets = this.sockets.filter((x) => x !== s); });
    });
  }

  async listen() { await new Promise((r) => { this.server.listen(0, '127.0.0.1', r); }); this.base = `http://127.0.0.1:${this.server.address().port}`; return this; }

  /** Someone writes; returns what the courier answered to Teams. */
  deliver(region, payload) {
    const s = this.sockets.findLast((x) => x.region === region);
    const invocationId = String(++this.count);
    return new Promise((r) => {
      this.answers.set(invocationId, r);
      const text = JSON.stringify({ type: 1, invocationId, target: 'Activity', arguments: [{ protocolVersion: 1, type: 'activity', envelopeId: `e-${invocationId}`, ackRequired: true, payload }] }) + END;
      s.ws.send(text.slice(0, 20)); // cut in two: a frame may come in pieces
      s.ws.send(text.slice(20));
    });
  }

  close() { for (const s of this.sockets) s.ws.terminate(); this.wss.close(); this.server.close(); this.server.closeAllConnections(); }
}
