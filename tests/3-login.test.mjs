/** Login on disk, code pairing, drops and target. Fake WhatsApp, no network; the login SQLite is the real one. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import sharp from 'sharp';
import { paths, writeJson, readJson } from '../src/files.mjs';
import { doctor, stop, target, groups, createGroup, addMembers, makeAdmin, setPicture, inviteLink, readDiagnosis, start, pair } from '../src/courier.mjs';
import { cleanNumber } from '../src/contacts.mjs';
import { openSession, setAsideOldSession } from '../src/session.mjs';
import { deleteDir, ACCOUNT, OWNER, writeContacts, writePairing, buildCourier, newDir } from './helpers.mjs';
import { FakeWhatsapp } from './fake-whatsapp.mjs';

let x;
afterEach(async () => { await x?.end(); x = null; });
const allFiles = (p) => fs.readdirSync(p, { recursive: true }).map((n) => path.join(p, n)).filter((n) => fs.statSync(n).isFile());

test('no login: does not connect, says what to run, warns once and keeps the queue', async () => {
  x = await buildCourier({ connected: false });
  const p = x.request('keep');
  await x.run(3);
  assert.deepEqual([x.zap.connections, x.notices.length, x.receipt(p).reason], [0, 1, 'no_login']);
  assert.match(x.said.join(), /npm run pair/);
});

test('pairing: the code only goes to the terminal, the connection restarts by itself and the login stays', async () => {
  x = await buildCourier({ connected: false });
  x.fresh({ pair: true });
  await x.run();
  assert.equal(x.zap.pairing, ACCOUNT);
  assert.match(x.said.join(), /Code: ABCD-1234/);
  assert.equal(x.engine.paired, false, 'asking for the code is not yet being connected');
  x.zap.pair();
  await x.run();
  assert.deepEqual([x.engine.state.status, x.engine.paired, x.engine.account], ['connected', true, ACCOUNT]);
  assert.ok(fs.existsSync(path.join(x.c.session, 'login.copy.db')));
  await x.restart();
  assert.equal(x.engine.state.status, 'connected');
  for (const file of [x.c.log, x.c.state].filter((a) => fs.existsSync(a))) assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /ABCD/);
  assert.doesNotMatch(x.logs.join(), /ABCD|55119/);
});

test('expired or refused code: stops with an error, without asking for another on its own', async () => {
  for (const [prepare, phrase] of [[(z) => { z.refusesCode = true; }, /did not give the code/], [() => {}, /expired/]]) {
    x = await buildCourier({ connected: false });
    prepare(x.zap);
    x.fresh({ pair: true });
    await x.run();
    if (!x.zap.refusesCode) x.zap.drop(408);
    await x.run();
    assert.deepEqual([x.s.stopping, x.s.exitCode, x.zap.connections], [true, 1, 1]);
    assert.match(x.said.join(), phrase);
    if (!x.zap.refusesCode) assert.equal(x.zap.delay, false);
    await x.end();
    x = null;
  }
});

test('pairing again sets the old login aside, without deleting it', async () => {
  x = await buildCourier();
  await x.stop();
  x.fresh({ pair: true });
  await x.run();
  assert.equal(x.engine.paired, false);
  assert.equal(fs.readdirSync(x.c.session).filter((n) => /^old-\d+-login(\.copy)?\.db$/.test(n)).length, 2);
});

test('damaged or missing login: uses the copy and keeps the damaged one; without a copy, stops and deletes nothing', async () => {
  x = await buildCourier();
  const db = path.join(x.c.session, 'login.db');
  for (const breakIt of [() => fs.writeFileSync(db, 'this is not a database '.repeat(500)), () => fs.rmSync(db), () => fs.truncateSync(db, 5000)]) {
    await x.stop();
    for (const f of ['-wal', '-shm']) fs.rmSync(db + f, { force: true });
    breakIt();
    x.fresh();
    await x.run(2);
    assert.equal(x.engine.state.status, 'connected');
    assert.match(x.logs.join(), /login_restored_from_copy/);
    x.logs.length = 0;
  }
  assert.ok(fs.readdirSync(x.c.session).some((n) => n.startsWith('damaged-')));
  await x.stop();
  fs.writeFileSync(db, 'garbage '.repeat(2000));
  fs.writeFileSync(path.join(x.c.session, 'login.copy.db'), 'garbage '.repeat(2000));
  x.fresh();
  await x.run(2);
  assert.equal(x.engine.state.reason, 'no_login');
  assert.ok(fs.readFileSync(path.join(x.c.session, 'login.copy.db'), 'utf8').startsWith('garbage'));
});

test('session: what was saved comes back whole without closing properly, and the copy opens by itself', async () => {
  const dir = newDir();
  const s = await openSession(dir);
  s.state.creds.account = { details: Buffer.from('account') };
  await s.saveCreds();
  await s.state.keys.set({ session: { a: Buffer.from([1, 2, 3]) } });
  s.copy();
  // As in a crash: reads the files as they are now, without anyone having closed the database.
  const other = newDir();
  for (const n of fs.readdirSync(dir).filter((f) => !f.endsWith('-shm'))) fs.copyFileSync(path.join(dir, n), path.join(other, n));
  const r = await openSession(other);
  assert.deepEqual([r.paired(), r.restored], [true, false]);
  assert.deepEqual([...(await r.state.keys.get('session', ['a'])).a], [1, 2, 3]);
  r.close();
  s.close();
  await s.saveCreds(); // after closing, does nothing and does not break
  setAsideOldSession(dir);
  assert.ok(!fs.existsSync(path.join(dir, 'login.db')));
  deleteDir(dir);
  deleteDir(other);
});

test('busy database on open is not treated as damaged: tries again and the login continues', async (t) => {
  x = await buildCourier();
  await x.stop();
  x.fresh();
  const realStart = x.engine.start.bind(x.engine);
  let times = 0;
  x.engine.start = async (o) => { if (times++ < 2) throw Object.assign(new Error('busy'), { errcode: 5 }); return realStart(o); };
  await x.run(4);
  assert.equal(x.engine.state.status, 'connected');
  assert.ok(!fs.readdirSync(x.c.session).some((n) => /damaged|old/.test(n)));
  t.diagnostic(`${times} attempts`);
});

test('drops: comes back with growing waits up to 5 minutes; final ones stop, warn and never delete the login', async () => {
  x = await buildCourier();
  const delays = [];
  for (let i = 0; i < 12; i++) { x.zap.drop(428); delays.push(x.zap.delay); }
  assert.ok(delays[0] >= 1600 && delays[0] <= 2400, String(delays[0]));
  assert.ok(delays[4] > delays[0] * 4 && delays.at(-1) <= 360_000 && delays.at(-1) >= 240_000);
  await x.run();
  assert.equal(x.notices.length, 0, 'a short drop does not bother');
  await x.run(25);
  assert.equal(x.notices.length, 1, 'more than 10 minutes, warns once');
  x.zap.comeBack();
  await x.run();
  assert.equal(x.engine.state.status, 'connected');
  for (const [code, reason] of [[401, 'session_ended'], [403, 'account_blocked'], [440, 'replaced']]) {
    const before = x.notices.length;
    x.zap.drop(code);
    await x.run(3);
    assert.deepEqual([x.zap.delay, readJson(x.c.state).connection.reason, x.notices.length - before], [false, reason, 1]);
    assert.ok(x.engine.paired && fs.existsSync(path.join(x.c.session, 'login.db')));
    await x.restart();
  }
  x.zap.drop(405);
  assert.equal(x.zap.delay, 300_000);
});

test('discreet presence, history off and outsiders are not even decrypted', async () => {
  x = await buildCourier();
  const { config } = x.zap.s;
  assert.deepEqual([config.markOnlineOnConnect, config.syncFullHistory, config.shouldSyncHistoryMessage(), config.autoConnect], [false, false, false, false]);
  const ignored = ['status@broadcast', '1@newsletter', '1@broadcast', '12345-1@g.us', `${OWNER}@s.whatsapp.net`, '900000000000@lid'].map((j) => config.shouldIgnoreJid(j));
  assert.deepEqual(ignored, [true, true, true, true, false, false]);
});

test('--target: checks on the server, saves the digest without the number and sends nothing', async () => {
  x = await buildCourier();
  fs.rmSync(x.c.pairing);
  await x.restart();
  const p = x.request('waits for the target');
  await x.run();
  assert.equal(x.receipt(p).reason, 'no_target');
  fs.rmSync(path.join(x.c.outbox, `${p.id}.json`));
  x.zap.notOnWhatsapp.add(OWNER);
  x.clock += 25 * 3_600_000;
  await x.restart({ saveTarget: true });
  await x.run();
  assert.ok(!fs.existsSync(x.c.pairing));
  assert.match(x.said.at(-1), /is not on WhatsApp/);
  x.zap.notOnWhatsapp.clear();
  x.clock += 25 * 3_600_000;
  await x.restart({ saveTarget: true });
  await x.run();
  assert.ok(fs.existsSync(x.c.pairing));
  assert.ok(!fs.readFileSync(x.c.pairing, 'utf8').includes(OWNER));
  assert.equal(x.zap.sent.length, 0);
});

test('number: only with + and the country code; commands without the number change nothing', async () => {
  assert.deepEqual(['+55 (11) 90000-0000', '11900000000', OWNER, '(200) 000-0000', 'abc', '123'].map(cleanNumber), [OWNER, null, null, null, null, null]);
  const dir = newDir();
  const c = paths(dir);
  writePairing(c);
  writeJson(c.contacts, {});
  assert.deepEqual([await target({ dir }), await target({ dir, typed: 'xx' }), await target({ dir, typed: '(200) 000-0000' }), await pair({ dir })], [2, 2, 2, 2]);
  assert.ok(fs.existsSync(c.pairing) && !fs.existsSync(c.session));
  assert.deepEqual([await doctor({ dir }), await groups({ dir })], [2, 2], 'when off, there is nobody to ask');
  deleteDir(dir);
});

test('create group: only with the owner, goes into contacts.json and a bad request creates nothing', async () => {
  const dir = newDir();
  const c = paths(dir);
  writeContacts(c, { owner_alias: 'rita', conversations: { team: { type: 'group', id: '12345-1@g.us', project: 'demo', participants: [] } } });
  writePairing(c);
  const zap = new FakeWhatsapp();
  const running = pair({ dir, package: zap.package, notify: async () => true, say: (t) => { if (t.startsWith('Code')) setTimeout(() => zap.pair(), 20); }, step: 20 });
  while (readJson(c.state)?.connection?.status !== 'connected') await new Promise((r) => setTimeout(r, 20));
  const said = [];
  const ask = (alias, project = 'demo', name = 'Cargo') => createGroup({ dir, alias, project, name, say: (t) => said.push(t) });
  assert.deepEqual([await ask('team'), await ask('rita'), await ask('owner'), await ask('X y'), await ask('new', ''), await ask('new', 'demo', ' ')], [1, 1, 1, 1, 1, 1]);
  assert.equal(zap.groups.size, 0, 'a bad request creates no group');
  assert.ok(said.every((t) => t.startsWith('Nothing was created: ')), said.join('\n'));
  assert.equal(await ask('cargo'), 0);
  const { notify_to: owner, conversations } = readJson(c.contacts);
  assert.deepEqual(Object.keys(conversations), ['team', 'cargo'], 'the rest of the file stays');
  assert.deepEqual(conversations.cargo, { type: 'group', name: 'Cargo', id: [...zap.groups.keys()][0], project: 'demo', participants: [{ alias: 'rita', number: owner, role: 'owner' }] });
  assert.ok(!fs.existsSync(c.groupCreated) && !fs.existsSync(path.join(c.commands, 'create-group')));
  assert.equal([...zap.groups.values()][0].participants[0].admin, 'admin', 'the owner can add people from the phone');
  zap.failPromote = true;
  assert.equal(await ask('plain'), 0, 'the group stays, even when the owner could not become an admin');
  assert.match(said.at(-1), /npm run make-admin -- plain/);
  zap.inviteOnly = true;
  assert.equal(await ask('other'), 1, 'created, but the owner stayed out');
  assert.match(said.at(-1), /require an invite/);
  zap.failCreate = true;
  assert.equal(await ask('third'), 1);
  assert.match(said.at(-1), /not confirmed/);
  assert.ok(!('third' in readJson(c.contacts).conversations));
  assert.equal(zap.groups.size, 3, 'one request, one group');
  assert.equal(await stop({ dir, say: () => {} }), 0);
  assert.equal(await running, 0);
  assert.equal(zap.sent.length, 0);
  deleteDir(dir);
});

test('add members: only who is in contacts.json and still outside, without numbers in the answer', async () => {
  const dir = newDir();
  const c = paths(dir);
  const id = '12345-1@g.us';
  const people = [{ alias: 'ana', number: '+5511944444444' }, { alias: 'beto', number: '+5511933333333' }];
  writeContacts(c, { conversations: { team: { type: 'group', id, project: 'demo', participants: people } } });
  writePairing(c);
  const zap = new FakeWhatsapp();
  zap.groups.set(id, { id, subject: 'Test Team', participants: [{ id: '5511944444444@s.whatsapp.net', phoneNumber: '5511944444444@s.whatsapp.net' }] });
  const running = pair({ dir, package: zap.package, notify: async () => true, say: (t) => { if (t.startsWith('Code')) setTimeout(() => zap.pair(), 20); }, step: 20 });
  while (readJson(c.state)?.connection?.status !== 'connected') await new Promise((r) => setTimeout(r, 20));
  const said = [];
  const ask = (alias) => addMembers({ dir, alias, say: (t) => said.push(t) });
  assert.equal(await ask('nobody'), 1);
  assert.match(said.pop(), /no group/);
  zap.inviteOnly = true;
  assert.equal(await ask('team'), 1);
  assert.deepEqual(said.splice(0).map((t) => t.slice(0, 20)), ['ana: already in the g', 'beto: their privacy s'].map((t) => t.slice(0, 20)));
  zap.inviteOnly = false;
  zap.failAdd = true;
  assert.equal(await ask('team'), 1);
  assert.match(said.splice(0).at(-1), /Not everyone was confirmed/);
  zap.failAdd = false;
  assert.equal(await ask('team'), 0);
  assert.equal(said.at(-1), 'beto: added to the group');
  assert.equal(zap.groups.get(id).participants.length, 2, 'who was inside is not added again');
  assert.equal(await ask('team'), 0);
  assert.ok(said.every((t) => !/\d{6}/.test(t)));
  assert.ok(!fs.existsSync(c.membersAdded));
  const admin = (alias, person) => makeAdmin({ dir, alias, person, say: (t) => said.push(t) });
  assert.equal(await admin('nobody'), 1);
  assert.equal(await admin('team', 'carla'), 1, 'only who is in contacts.json');
  assert.equal(await admin('team', 'beto'), 0);
  assert.equal(zap.groups.get(id).participants[1].admin, 'admin');
  assert.equal(zap.groups.get(id).participants[0].admin, undefined);
  // The photo: cut to a square JPEG here, before anything is asked of WhatsApp.
  const file = path.join(dir, 'wide photo.png');
  await sharp({ create: { width: 900, height: 300, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } } }).png().toFile(file);
  const photo = (alias, image = file) => setPicture({ dir, alias, file: image, say: (t) => said.push(t) });
  assert.equal(await photo('team', c.contacts), 2, 'not an image');
  assert.equal(zap.groups.get(id).picture, undefined);
  assert.equal(await photo('nobody'), 1);
  assert.match(said.at(-1), /no group/);
  assert.equal(await photo('team'), 0);
  const { format, width, height } = await sharp(zap.groups.get(id).picture).metadata();
  assert.deepEqual([format, width, height], ['jpeg', 640, 640]);
  // The invite link is shown, and is nowhere else.
  const invite = (alias) => inviteLink({ dir, alias, say: (t) => said.push(t) });
  assert.equal(await invite('nobody'), 1);
  said.length = 0;
  assert.equal(await invite('team'), 0);
  assert.equal(said[0], 'https://chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv');
  assert.ok(allFiles(dir).every((f) => !fs.readFileSync(f).includes('AbCdEfGh')));
  assert.equal(zap.sent.length, 0);
  zap.inviteCode = '../elsewhere';
  assert.equal(await invite('team'), 1);
  zap.notAdmin = true;
  for (const run of [photo, invite]) { assert.equal(await run('team'), 1); assert.match(said.at(-1), /refused/); }
  assert.equal(await stop({ dir, say: () => {} }), 0);
  assert.equal(await running, 0);
  deleteDir(dir);
});

test('whole process: pair, check, list groups, only one at a time and shut down cleanly', async () => {
  const dir = newDir();
  const c = paths(dir);
  writeContacts(c, { conversations: { team: { type: 'group', id: '12345-1@g.us', project: 'demo', participants: [{ alias: 'ana', number: '+5511944444444' }] } } });
  writePairing(c);
  const zap = new FakeWhatsapp();
  zap.groups.set('12345-1@g.us', { id: '12345-1@g.us', subject: 'Test Team', participants: [] });
  const said = [];
  const running = pair({ dir, package: zap.package, notify: async () => true, say: (t) => { said.push(t); if (t.startsWith('Code')) setTimeout(() => zap.pair(), 20); }, step: 20 });
  while (readJson(c.state)?.connection?.status !== 'connected') await new Promise((r) => setTimeout(r, 20));
  assert.equal(await start({ dir, package: zap.package }), 0, 'the second gives up');
  assert.equal(zap.connections, 1);
  assert.equal(await doctor({ dir }), 0);
  assert.deepEqual(readDiagnosis(readJson(c.diagnosis)).missing, []);
  assert.doesNotMatch(fs.readFileSync(c.diagnosis, 'utf8'), /55119|Test Team/);
  const lines = [];
  assert.equal(await groups({ dir, say: (t) => lines.push(t) }), 0);
  assert.deepEqual(lines, ['12345-1@g.us  Test Team  (already "team" in contacts.json)']);
  assert.ok(!fs.existsSync(c.groups), 'the list is not kept on disk');
  assert.equal(await stop({ dir, say: () => {} }), 0);
  assert.equal(await running, 0);
  assert.match(fs.readFileSync(c.log, 'utf8'), /stopped clean=true/);
  for (const file of allFiles(dir).filter((a) => !a.startsWith(c.session) && a !== c.contacts)) assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /55119\d{8}|ABCD|Test Team/, file);
  assert.equal(zap.sent.length, 0);
  deleteDir(dir);
});
