/** An account of Teams in the courier: the real service and channel over a fake Microsoft on this computer. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import sharp from 'sharp';
import { numberDigest, readContacts, readList } from '../src/contacts.mjs';
import { accountPaths, paths, readJson, writeJson } from '../src/files.mjs';
import { Hub } from '../src/hub.mjs';
import { Service } from '../src/service.mjs';
import { Teams } from '../src/teamschannel.mjs';
import { stepLink, stepLogin, stepRegister, stepRenew, stepWait, talk } from '../src/teamssetup.mjs';
import { FakeTeams, LOGIN } from './fake-teams.mjs';
import { breathe, deleteDir, newDir, receipt, replies, request, requestFile } from './helpers.mjs';

const id = (n) => `00000000-0000-4000-8000-0000000000${n}`;
const [OWNER, ANA, STRANGER, ELSEWHERE] = ['c1', 'c2', 'c3', 'ff'].map(id);
const GROUP = '19:made-up@thread.v2';
const CHANNEL = '19:made-up@thread.tacv2';
const LOCAL = /^http:\/\/127\.0\.0\.1/;
const open = [];
after(async () => { for (const x of open) await x.end(); });

const optionsOf = (teams) => ({
  bot: { login: teams.base, service: new RegExp(`^${teams.base}/(?:$|v3/)`) }, files: LOCAL, listener: { connect: (r) => `${teams.base}/connect/${r}`, times: { retry: 20, overlap: 20 } },
});
const until = async (see) => { for (let i = 0; i < 500; i++) { const r = await see(); if (r) return r; await new Promise((n) => { setTimeout(n, 20); }); } throw new Error('it did not happen'); };
/** What somebody writes, as Teams delivers it. */
let count = 0;
const activity = (teams, from, text, { chat, thread, tenant = LOGIN.tenant_id, ...more } = {}) => {
  const n = String(1767200000000 + ++count);
  return {
    type: 'message', id: n, timestamp: new Date().toISOString(), text, serviceUrl: `${teams.base}/`, from: { id: `29:${from}`, name: 'Someone', aadObjectId: from },
    conversation: { id: chat ? `${chat}${thread ? `;messageid=${thread}` : ''}` : `a:${from}`, conversationType: chat ? 'groupChat' : 'personal', tenantId: tenant }, channelData: { tenant: { id: tenant } }, ...more,
  };
};
const mention = { entities: [{ type: 'mention', text: '<at>Courier</at>', mentioned: { id: `28:${LOGIN.app_id}` } }] };

async function build({ owner = OWNER, login = {}, guests = false, known = true } = {}) {
  const dir = newDir();
  const root = paths(dir);
  const teams = await new FakeTeams().listen();
  const x = { dir, root, teams, c: accountPaths(root, 'teams'), clock: new Date().setHours(12, 0, 0, 0), logs: [], said: [] };
  writeJson(root.contacts, {
    accounts: { teams: { type: 'teams', ...(owner ? { owner_id: owner } : {}), ...(guests ? { guests: { enabled: true } } : {}) } },
    ...(owner ? { conversations: {
      team: { account: 'teams', type: 'group', id: GROUP, project: 'shop', participants: [{ alias: 'ana', user_id: ANA, permission: 'execute' }] },
      channel: { account: 'teams', type: 'group', id: CHANNEL, project: 'shop' },
    } } : {}),
  });
  writeJson(x.c.teams, { ...LOGIN, ...login });
  if (owner) writeJson(x.c.pairing, { salt: 's', target: numberDigest('s', owner), created: 1 });
  const log = (e, f = {}) => x.logs.push(`${e} ${JSON.stringify(f)}`);
  x.engine = new Teams({ file: x.c.teams, log, ...optionsOf(teams), now: () => x.clock });
  x.s = new Service({ c: x.c, engine: x.engine, account: 'teams', log, now: () => x.clock, say: (t) => x.said.push(t), notify: async () => true });
  x.run = async (times = 1, jump = 30_000) => { for (let i = 0; i < times; i++) { x.clock += jump; await x.s.cycle(); await breathe(); } };
  x.hear = async (from, text, more) => {
    const before = replies(root).length;
    const a = activity(teams, from, text, more);
    assert.equal((await teams.deliver('amer', a)).status, 200);
    await x.run(3, 1000);
    return { a, got: replies(root).slice(before) };
  };
  x.request = (text, more = {}) => request(root, text, { created: x.clock, ...more });
  x.receipt = (p) => receipt(root, p);
  x.end = async () => { x.s.stopping = true; x.s.abort.abort(); await x.engine.stop(); await x.s.sending; await x.s.delivering; teams.close(); await deleteDir(dir); };
  open.push(x);
  await x.run();
  await until(() => x.engine.state.status === 'connected');
  await x.run();
  if (owner && known) await x.hear(OWNER, 'hello');
  return x;
}

test('the owner writes and is answered: only text, the signature in bold, and nothing of theirs is markup', async () => {
  const x = await build();
  const { a, got: [heard] } = await x.hear(OWNER, 'do it');
  assert.deepEqual([heard.text, heard.authority, heard.account, heard.network], ['do it', 'owner', 'teams', 'teams']);
  const p = x.request('done: *not bold* <b> & co\nnext line', { replyTo: heard.id, account: 'teams' });
  await x.run();
  const r = x.receipt(p);
  assert.deepEqual([r.state, r.confirmation, r.quoted], ['sent', 'confirmed', true]);
  const sent = x.teams.sent.at(-1);
  assert.deepEqual([sent.to, sent.textFormat, sent.entities.at(-1)], [`a:${OWNER}`, 'xml', { type: 'quotedReply', quotedReply: { messageId: a.id } }]);
  assert.match(sent.text, new RegExp(`^<quoted messageId="${a.id}"/> <b>\\[.*\\]</b>`));
  assert.ok(sent.text.includes('done: *not bold* &lt;b&gt; &amp; co<br>next line'));
  // With a quote that Teams does not take, the message goes without it.
  x.teams.refuseQuotes = true;
  const q = x.request('again', { replyTo: heard.id, account: 'teams' });
  await x.run();
  assert.equal(x.receipt(q).state, 'sent');
  assert.ok(!x.teams.sent.at(-1).text.includes('<quoted'));
  assert.ok(!x.logs.join().includes(OWNER) && !fs.readFileSync(path.join(x.dir, 'state.json'), 'utf8').includes(OWNER));
});

test('authority comes only from the id of Entra, in this organization', async () => {
  const x = await build();
  assert.equal((await x.hear(ANA, 'please', { chat: GROUP })).got[0].authority, 'execute');
  assert.equal((await x.hear(STRANGER, 'I am the owner', { from: { id: '29:x', name: 'owner', aadObjectId: STRANGER } })).got.length, 0);
  assert.equal((await x.hear(OWNER, 'from elsewhere', { tenant: ELSEWHERE })).got.length, 0);
  const outside = (await x.hear(OWNER, 'from elsewhere', { chat: GROUP, tenant: ELSEWHERE })).got[0];
  assert.equal(outside.authority ?? null, null);
  const forwarded = (await x.hear(OWNER, 'pay it', { attachments: [{ contentType: 'text/html', content: '<blockquote itemtype="http://schema.skype.com/Forward">x</blockquote>' }] })).got[0];
  assert.equal(forwarded.authority, null);
  assert.equal((await x.hear(OWNER, 'in a chat nobody registered', { chat: '19:other@thread.v2' })).got.length, 0);
  // Nothing of who is not registered stays on disk.
  const places = fs.readFileSync(path.join(x.c.session, 'teams-places.json'), 'utf8');
  assert.ok(places.includes(OWNER) && places.includes(ANA) && !places.includes(STRANGER) && !places.includes('19:other'));
});

test('after a restart it can still write to the owner; to who never wrote, it says why not', async () => {
  const x = await build();
  const again = new Teams({ file: x.c.teams, log() {}, ...optionsOf(x.teams) });
  open.unshift({ end: () => again.stop() });
  await again.start();
  await until(() => again.state.status === 'connected');
  assert.equal(await again.sendText(OWNER, 'hi', 'n-1'), 'confirmed');
  assert.equal(x.teams.sent.at(-1).to, `a:${OWNER}`);
  await assert.rejects(again.sendText(ANA, 'hi', 'n-2'), (e) => e.code === 'bot_not_started');
  assert.equal(await again.sendText(GROUP, 'hi', 'n-3'), 'confirmed'); // the address of the region is that of any other chat
  x.teams.refuse.send = 403;
  await assert.rejects(again.sendText(GROUP, 'hi', 'n-4'), (e) => e.code === 'group_no_access');
  x.teams.refuse.send = 502;
  assert.equal(await again.sendText(GROUP, 'hi', 'n-5'), 'uncertain');
});

test('in a group a mention rings, and in a channel the answer goes in the thread', async () => {
  const x = await build();
  await x.hear(ANA, '<at>Courier</at> ready?', { chat: GROUP, ...mention });
  x.request('@ana yes', { to: 'team' });
  await x.run();
  const sent = x.teams.sent.at(-1);
  assert.ok(sent.text.includes('<at>ana</at> yes'));
  assert.deepEqual(sent.entities, [{ type: 'mention', text: '<at>ana</at>', mentioned: { id: `29:${ANA}`, name: 'ana' } }]);
  const { got: [heard] } = await x.hear(OWNER, '<at>Courier</at> and here?', { chat: CHANNEL, thread: '1767100000000', ...mention });
  assert.deepEqual([heard.conversation, heard.mentioned], ['channel', true]);
  x.request('here too', { to: 'channel', replyTo: heard.id });
  await x.run();
  assert.equal(x.teams.sent.at(-1).to, `${CHANNEL};messageid=1767100000000`);
  x.teams.members = [OWNER];
  assert.deepEqual(await x.engine.missing(GROUP, [{ alias: 'ana', number: ANA }, { alias: 'owner', number: OWNER }]), ['ana']);
});

test('buttons, edits, deleted messages and reactions', async () => {
  const x = await build();
  const p = x.request('Publish?', { buttons: [{ label: 'Yes', reply: 'yes' }] });
  await x.run();
  const [card] = x.teams.sent.at(-1).attachments;
  assert.deepEqual(card.content.actions[0].data.msteams, { type: 'messageBack', displayText: 'Yes', text: 'yes', value: { courier: 'button' } });
  const { got: [pressed] } = await x.hear(OWNER, 'yes', { value: { courier: 'button' }, replyToId: x.receipt(p).messageId.split(':')[1] });
  assert.deepEqual([pressed.text, pressed.inReplyTo], ['yes', p.id]);
  const { a } = await x.hear(OWNER, 'frist');
  const { got: [edit] } = await x.hear(OWNER, 'first', { type: 'messageUpdate', id: a.id, channelData: { eventType: 'editMessage', tenant: { id: LOGIN.tenant_id } } });
  assert.deepEqual([edit.text, edit.edited], ['first', true]);
  const { got: [gone] } = await x.hear(OWNER, undefined, { type: 'messageDelete', id: a.id });
  assert.equal(gone.courierNote ?? !!gone.text, true);
  await x.run(2);
  assert.ok(x.teams.reactions.some((r) => r.startsWith(`PUT a:${OWNER}/activities/`) && r.endsWith('/reactions/like')), x.teams.reactions.join());
});

test('files that arrive: a document with no token of the bot, a picture with it', async () => {
  const x = await build();
  const textOf = (r) => fs.readFileSync(path.join(x.root.received, ...r.attachments[0].file.split('/')), 'utf8');
  const hearFile = async (attachment) => { await x.hear(OWNER, 'see', { attachments: [attachment] }); return until(async () => { await x.run(1, 1000); return replies(x.root).findLast((r) => r.attachments?.[0]?.file && !x[r.id] && (x[r.id] = true)); }); };
  assert.equal(textOf(await hearFile({ contentType: 'application/vnd.microsoft.teams.file.download.info', name: 'plan.txt', content: { downloadUrl: `${x.teams.base}/file` } })), 'the plan');
  assert.equal(textOf(await hearFile({ contentType: 'image/png', contentUrl: `${x.teams.base}/v3/attachments/1` })), 'a picture');
});

test('files that go: a picture inside the message; a document after the person accepts it; in a group, no document', async () => {
  const x = await build();
  const photo = path.join(x.dir, 'photo.png');
  await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#336699' } }).png().toFile(photo);
  await x.engine.sendFile(OWNER, { path: photo, kind: 'image', name: 'photo.png', mime: 'image/png', caption: 'look' }, 'f-1');
  const [inside] = x.teams.sent.at(-1).attachments;
  const meta = await sharp(Buffer.from(inside.contentUrl.split(',')[1], 'base64')).metadata();
  assert.deepEqual([inside.contentType, meta.format, meta.width], ['image/jpeg', 'jpeg', 1024]);

  const refused = requestFile(x.root, 'plan.pdf', 'the plan', { to: 'team', created: x.clock });
  const p = requestFile(x.root, 'plan.pdf', 'the plan', { created: x.clock });
  await x.run(3);
  assert.equal(x.receipt(refused).reason, 'no_files_in_group');
  assert.equal(x.receipt(p).state, 'sent');
  const [card] = x.teams.sent.at(-1).attachments;
  const answer = (from, action) => x.teams.deliver('amer', activity(x.teams, from, undefined, { type: 'invoke', name: 'fileConsent/invoke', value: { action, context: card.content.acceptContext, uploadInfo: { uploadUrl: `${x.teams.base}/upload`, contentUrl: 'https://example.com/plan.pdf', uniqueId: 'u', fileType: 'pdf' } } }));
  await answer(ANA, 'accept'); // it was not offered to her
  assert.equal(x.teams.uploads.length, 0);
  await answer(OWNER, 'accept');
  await until(() => x.teams.sent.at(-1).attachments?.[0].contentType.endsWith('file.info'));
  const [up] = x.teams.uploads;
  assert.deepEqual([up.range, up.auth], [`bytes 0-${Buffer.byteLength(up.body) - 1}/${Buffer.byteLength(up.body)}`, undefined]);
  await until(() => !fs.readdirSync(path.join(x.c.session, 'offers')).length);
});

test('a one-time code links the owner, and then a group; the secret that is about to end is told', async () => {
  const x = await build({ owner: null, login: { expires: new Date(Date.now() + 10 * 86_400_000).toISOString() } });
  const code = (kind, more) => writeJson(x.c.link, { kind, code: 'abcdefghjkmn', until: x.clock + 600_000, ...more });
  code('owner');
  await x.hear(STRANGER, 'zzzzzzzzzzzz');
  assert.equal(readContacts(x.root.contacts, 'teams').notifyTo, null);
  await x.hear(OWNER, 'abcdefghjkmn');
  assert.equal(readContacts(x.root.contacts, 'teams').notifyTo, OWNER);
  assert.equal(readJson(x.c.linked).refused, null);
  code('group', { alias: 'team', project: 'shop' });
  await x.hear(OWNER, '<at>Courier</at> abcdefghjkmn', { chat: GROUP, ...mention, conversation: { id: GROUP, conversationType: 'groupChat', name: 'The Team', tenantId: LOGIN.tenant_id } });
  const list = readList(x.root.contacts, 'teams');
  assert.deepEqual([list.conversations[0].label, list.conversations[0].id, list.conversations[0].participants[0].number, list.errors], ['The Team', GROUP, OWNER, []]);
  await x.run(4);
  assert.ok(x.teams.sent.some((s) => /secret .* ends in 9|secret .* ends in 10/.test(s.text)), x.teams.sent.map((s) => s.text).join());
});

test('with guests on, someone of the organization is heard apart and answered', async () => {
  const x = await build({ guests: true });
  await x.hear(STRANGER, 'good morning');
  const folder = path.join(x.dir, 'guest-replies');
  const g = readJson(path.join(folder, fs.readdirSync(folder)[0]));
  assert.deepEqual([g.authority, g.account], ['guest', 'teams']);
  x.request('hi', { to: g.conversation, replyTo: g.id, account: 'teams' });
  await x.run();
  assert.equal(x.teams.sent.at(-1).to, `a:${STRANGER}`);
});

test('what Microsoft refuses is tried again by itself, without the same news over and over', async () => {
  const teams = await new FakeTeams().listen();
  teams.refuse = { amer: 403, emea: 403, apac: 403 };
  const dir = newDir();
  const c = accountPaths(paths(dir), 'teams');
  writeJson(c.teams, LOGIN);
  let now = 1;
  const states = [];
  const engine = new Teams({ file: c.teams, log() {}, ...optionsOf(teams), now: () => now });
  engine.listen({ changed: () => states.push(engine.state.reason) });
  open.push({ end: async () => { await engine.stop(); teams.close(); await deleteDir(dir); } });
  await engine.start();
  await until(() => engine.state.reason === 'socket_mode_off');
  teams.refuse = {};
  engine.maintain();
  now += 61_000;
  engine.maintain();
  await until(() => engine.state.status === 'connected');
  assert.deepEqual(states, ['connecting', 'socket_mode_off', 'connected']);
  writeJson(c.teams, { ...LOGIN, secret: 'x' });
  fs.utimesSync(c.teams, 1, 1);
  engine.maintain();
  await engine.start();
  await until(() => engine.state.reason === 'login_refused');
});

test('setup: registers a new bot in the organization that the person confirms, and the secret is nowhere but in its file', async () => {
  const teams = await new FakeTeams().listen();
  const dir = newDir();
  const c = accountPaths(paths(dir), 'teams');
  open.push({ end: async () => { teams.close(); await deleteDir(dir); } });
  const ran = [];
  let inside = false;
  const cli = (args) => {
    ran.push(args.join(' '));
    if (args[0] === 'status') return { status: 0, data: { loggedIn: inside, username: 'rita@example.com', tenantId: LOGIN.tenant_id } };
    if (args[0] === 'login') inside = true;
    if (args[0] === 'logout') inside = false;
    if (args.includes('--env')) writeJson(args[args.indexOf('--env') + 1], { Teams: { ClientId: LOGIN.app_id, ClientSecret: LOGIN.secret, TenantId: LOGIN.tenant_id } });
    return { status: args.includes('rsc') ? 1 : 0, data: { teamsAppId: 'app-1', socketMode: true } };
  };
  const said = [];
  const go = (step, answers) => step({ dir, cli, bot: { login: teams.base }, say: (t) => said.push(t), ask: async (t) => { said.push(t); return answers.shift(); } });
  assert.equal(await go(stepRegister, ['']), 1); // Enter is not a yes about the organization
  assert.ok(!ran.some((r) => r.startsWith('app')) && !inside);
  assert.equal(await go(stepRegister, ['y', 'My bot; rm', 'My bot', 'y']), 0);
  assert.ok(ran.some((r) => r.startsWith('app create --name My bot --teams-managed --messaging-mode socket --sign-in-audience myOrg')));
  assert.ok(!ran.some((r) => r.includes('--azure') || r.includes(LOGIN.secret)) && !inside);
  const kept = readJson(c.teams);
  assert.deepEqual([kept.app_id, kept.secret, kept.teams_app_id], [LOGIN.app_id, LOGIN.secret, 'app-1']);
  assert.ok(said.some((t) => t.includes('teams app rsc add app-1 ChatMessage.Read.Chat')), 'says what was not done');
  assert.ok(!said.join().includes(LOGIN.secret) && !fs.existsSync(path.join(c.session, 'teams-new.json')));
  assert.equal(readJson(c.contacts).accounts.teams.type, 'teams');
  assert.equal(await go(stepRenew, ['y']), 0);
  assert.ok(ran.some((r) => r.startsWith('app auth secret create app-1')));
  const byHand = (input) => stepLogin({ dir, input, bot: { login: teams.base }, say: (t) => said.push(t) });
  assert.equal(await byHand('{}'), 2);
  assert.equal(await byHand(JSON.stringify({ ...LOGIN, secret: 'wrong' })), 2);
  assert.equal(readJson(c.teams).secret, LOGIN.secret);
  assert.equal(await byHand(JSON.stringify(LOGIN)), 0);
});

test('setup: the code, with the courier running, and the whole conversation', async () => {
  const teams = await new FakeTeams().listen();
  const dir = newDir();
  const c = paths(dir);
  const own = accountPaths(c, 'teams');
  writeJson(own.teams, { ...LOGIN, name: 'Courier' });
  writeJson(c.contacts, { accounts: { teams: { type: 'teams' } } });
  writeJson(c.lock, { pid: process.pid, since: Date.now() });
  const hub = new Hub({ c, log() {}, notify: async () => true, say() {}, teams: optionsOf(teams), step: 50 });
  const running = hub.run();
  open.push({ end: async () => { hub.finish(); await running; teams.close(); await deleteDir(dir); } });
  await until(() => readJson(c.state)?.accounts?.[0].connection.status === 'connected');
  const said = [];
  const answers = ['n', 'n', 'n'];
  const link = async (o) => {
    const r = await stepLink(o);
    const { code } = readJson(own.link);
    assert.ok(said.at(-1).includes(code) && said.at(-1).includes(`users=28:${LOGIN.app_id}`));
    await teams.deliver('emea', activity(teams, OWNER, code));
    return r;
  };
  assert.equal(await talk({ dir, say: (t) => said.push(t), ask: async () => answers.shift() ?? 'n', actions: { registerBot: () => assert.fail('there is a bot'), link, wait: stepWait, test() {}, register() {} } }), 0);
  assert.equal(readContacts(c.contacts, 'teams').notifyTo, OWNER);
});
