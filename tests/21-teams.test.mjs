/** The Teams channel, in the making: over a fake Microsoft on this computer. */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { TeamsBot, TeamsListener, authorOf, conversationOf, isLogin, translate } from '../src/teams.mjs';
import { FakeTeams, LOGIN } from './fake-teams.mjs';

const OWNER = '00000000-0000-4000-8000-0000000000c1';
const ELSEWHERE = '00000000-0000-4000-8000-0000000000ff';
const open = [];
after(async () => { for (const end of open) await end(); });
const until = async (see) => { for (let i = 0; i < 400; i++) { const r = see(); if (r) return r; await new Promise((n) => { setTimeout(n, 10); }); } throw new Error('it did not happen'); };
const message = (more = {}) => ({
  type: 'message', id: '1767200000000', timestamp: '2026-12-31T12:00:00.000Z', text: 'hello', serviceUrl: 'https://smba.trafficmanager.net/amer/',
  from: { id: '29:made-up', name: 'Ana', aadObjectId: OWNER }, conversation: { id: 'a:made-up', conversationType: 'personal', tenantId: LOGIN.tenant_id }, channelData: { tenant: { id: LOGIN.tenant_id } }, ...more,
});

async function build({ login = LOGIN, receive = () => true, prepare = () => {}, ...times } = {}) {
  const teams = await new FakeTeams().listen();
  prepare(teams);
  const logs = [];
  const bot = new TeamsBot(login, { login: teams.base, service: /^http:\/\/127\.0\.0\.1/ });
  const ear = new TeamsListener({ bot, receive, log: (e, f) => logs.push(`${e} ${JSON.stringify(f)}`), connect: (r) => `${teams.base}/connect/${r}`, times: { retry: 20, overlap: 20, ...times } });
  open.push(async () => { await ear.stop(); teams.close(); });
  ear.start();
  return { teams, bot, ear, logs };
}

test('listens in every region, and answers each message only after keeping it', async () => {
  const got = [];
  const { teams, ear } = await build({ receive: (a) => { got.push(a.text); if (a.text === 'broken') throw new Error('disk'); return a.text !== 'full'; } });
  await until(() => ear.status === 'connected');
  assert.deepEqual(teams.sockets.map((s) => s.region).sort(), ['amer', 'apac', 'emea']);
  assert.ok(teams.sockets.every((s) => s.auth.startsWith('Bearer once-')) && new Set(teams.sockets.map((s) => s.auth)).size === 3);
  assert.equal(teams.tokens <= 3, true);
  const kept = await teams.deliver('emea', message());
  assert.deepEqual([kept.status, kept.protocolVersion, /^e-/.test(kept.envelopeId)], [200, 1, true]);
  assert.equal((await teams.deliver('amer', message({ text: 'full' }))).status, 500);
  assert.equal((await teams.deliver('amer', message({ text: 'broken' }))).status, 500);
  assert.deepEqual(got, ['hello', 'full', 'broken']);
});

test('a connection that falls comes back by itself', async () => {
  const { teams, ear } = await build();
  await until(() => ear.status === 'connected');
  const before = teams.sockets.find((s) => s.region === 'apac');
  before.ws.terminate();
  await until(() => teams.sockets.some((s) => s.region === 'apac' && s !== before) && ear.status === 'connected');
  assert.equal((await teams.deliver('apac', message())).status, 200);
});

test('a connection is replaced before it expires, with no moment without one', async () => {
  const { teams, ear } = await build({ prepare: (t) => { t.expiresIn = 1; }, renew: 700 });
  await until(() => ear.status === 'connected');
  const states = [];
  ear.changed = (s) => states.push(s);
  await until(() => teams.replaced.length >= 3);
  assert.ok(teams.replaced.every((id) => /^c-\d+$/.test(id)));
  assert.deepEqual(states, []);
});

test('one that is silent, or never gets ready, is not taken as connected', async () => {
  const quiet = await build({ silence: 60 });
  await until(() => quiet.teams.count > 12); // opens again and again
  const never = await build({ prepare: (t) => { t.silent = true; }, ready: 40 });
  await until(() => never.logs.length === 3);
  assert.equal(never.ear.status, 'no_network');
});

test('with a wrong login, or socket mode off, it stops and says which, without the secret', async () => {
  const wrong = await build({ login: { ...LOGIN, secret: 'another-secret' } });
  await until(() => wrong.ear.status === 'login_refused');
  const off = await build({ prepare: (t) => { t.refuse = { amer: 403, emea: 403, apac: 403 }; } });
  await until(() => off.ear.status === 'socket_mode_off');
  const told = await build();
  await until(() => told.ear.status === 'connected');
  for (const s of told.teams.sockets) { s.say({ type: 1, target: 'SocketClosing', arguments: [{ code: 'SocketModeDisabled', reconnect: false }] }); s.say({ type: 7 }); }
  await until(() => told.ear.status === 'socket_mode_off' && !told.teams.sockets.length);
  assert.doesNotMatch([...wrong.logs, ...off.logs].join(), /secret|http|token/);
});

test('sends plain text, and an error is only a code', async () => {
  const { teams, bot } = await build();
  const to = { id: '19:made-up@thread.v2', serviceUrl: `${teams.base}/amer/`.replace('/amer/', '/') };
  assert.equal(await bot.sendText(to, '*not bold* <b>'), 'm-1');
  assert.deepEqual(teams.sent, [{ to: to.id, type: 'message', textFormat: 'plain', text: '*not bold* <b>' }]);
  for (const [status, code, left] of [[403, 'bot_blocked', false], [404, 'group_no_access', false], [429, 'rate_limited', false], [502, 'send_502', true]]) {
    teams.refuse.send = status;
    await assert.rejects(bot.sendText(to, 'x'), (e) => e.message === code && e.left === left && e.retryAfter === 7);
  }
});

test('the token of the bot never goes to an address that is not of Microsoft', async () => {
  const bot = new TeamsBot(LOGIN, { login: 'http://127.0.0.1:9' });
  for (const serviceUrl of ['https://example.com/', 'https://other.trafficmanager.net/', 'https://smba.trafficmanager.net.example.com/', 'http://smba.trafficmanager.net/', 'https://example.com/#.trafficmanager.net', 'https://a@example.com/.trafficmanager.net/', undefined]) {
    await assert.rejects(bot.sendText({ id: 'a', serviceUrl }, 'x'), /^EngineError: strange_address$|strange_address/);
  }
});

test('who wrote is the id of Entra, in this organization, and nothing else', () => {
  const who = (more) => authorOf(message(more), LOGIN.tenant_id);
  assert.equal(who(), OWNER);
  assert.equal(who({ from: { id: '29:x', aadObjectId: OWNER.toUpperCase() } }), OWNER);
  assert.equal(who({ channelData: { tenant: { id: ELSEWHERE } } }), null);
  assert.equal(who({ conversation: { id: 'a', tenantId: ELSEWHERE } }), null);
  assert.equal(who({ from: { aadObjectId: OWNER, tenantId: ELSEWHERE } }), null);
  assert.equal(who({ channelData: {}, conversation: { id: 'a' } }), null);
  assert.equal(who({ from: { id: '29:x', name: OWNER } }), null);
  assert.equal(who({ from: { aadObjectId: OWNER, role: 'bot' } }), null);
  assert.equal(conversationOf({ conversation: { id: '19:x@thread.tacv2;messageid=1' } }), '19:x@thread.tacv2');
});

test('translates mentions, quotes, edits, files and what was forwarded', () => {
  const app = LOGIN.app_id;
  const t = (more) => translate(message(more), app);
  assert.deepEqual([t().text, t().forwarded, t().mentionsMe, t().writtenAt], ['hello', false, false, Date.parse('2026-12-31T12:00:00.000Z')]);
  const m = t({ text: '<at>Courier</at> go', entities: [{ type: 'mention', text: '<at>Courier</at>', mentioned: { id: `28:${app}` } }] });
  assert.deepEqual([m.text, m.mentionsMe], [`@${app} go`, true]);
  const q = t({ text: '<quoted messageId="9"/> yes', entities: [{ type: 'quotedReply', quotedReply: { messageId: '9', senderId: `28:${app}`, preview: 'Publish?' } }] });
  assert.deepEqual([q.text, q.quoted.id, q.quoted.mine, q.quoted.text], ['yes', '9', true, 'Publish?']);
  const html = (type) => [{ contentType: 'text/html', content: `<blockquote itemscope itemtype="http://schema.skype.com/${type}">x</blockquote>` }];
  assert.equal(t({ attachments: html('Reply') }).forwarded, false);
  assert.equal(t({ attachments: html('Forward') }).forwarded, true);
  const e = t({ type: 'messageUpdate', channelData: { eventType: 'editMessage', tenant: { id: LOGIN.tenant_id } } });
  assert.deepEqual([e.type, e.target, e.replaced], ['edit', '1767200000000', true]);
  const f = t({ attachments: [{ contentType: 'application/vnd.microsoft.teams.file.download.info', name: 'plan.pdf', content: { downloadUrl: 'https://example.com/x' } }] });
  assert.equal(f.media.name, 'plan.pdf');
  assert.equal(t({ type: 'conversationUpdate' }), null);
  assert.equal(isLogin(LOGIN) && !isLogin({ ...LOGIN, tenant_id: 'common' }), true);
});
