/** Test support: a disposable folder, a courier on a fake WhatsApp and requests in the queue. Nothing uses the network. */
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_FOLDER, paths, writeJson, readJson, listJson } from '../src/files.mjs';
import { numberDigest } from '../src/contacts.mjs';
import { Engine } from '../src/engine.mjs';
import { Service } from '../src/service.mjs';
import { FakeWhatsapp } from './fake-whatsapp.mjs';

/** Fictional numbers. */
export const OWNER = '5511900000000';
export const ACCOUNT = '5511933333333';
export const writeContacts = (c, extra = {}) => writeJson(c.contacts, { notify_to: `+${OWNER}`, send_from: `+${ACCOUNT}`, ...extra });
export const writePairing = (c, number = OWNER) => writeJson(c.pairing, { salt: 'salt', target: numberDigest('salt', number), created: 1 });

/**
 * A whole courier over a fictional WhatsApp, with a fictional clock at noon. `run` advances the clock and runs cycles.
 * With `connected`, already paired and with the target saved.
 */
export async function buildCourier({ contacts = {}, connected = true, ...extra } = {}) {
  const dir = newDir();
  const x = { dir, c: paths(dir), zap: new FakeWhatsapp(), clock: new Date(2026, 5, 10, 12).getTime(), logs: [], notices: [], said: [] };
  writeContacts(x.c, contacts);
  const log = (e, fields = {}) => x.logs.push(`${e} ${JSON.stringify(fields)}`);
  /** Creates the service (again, over the same files, to simulate a restart). */
  x.fresh = ({ engine: engineOptions, ...options } = {}) => {
    x.engine = new Engine({ dir: x.c.session, log, package: x.zap.package, now: () => x.clock, serverWait: 60, ...engineOptions });
    x.s = new Service({ c: x.c, engine: x.engine, log, now: () => x.clock, say: (t) => x.said.push(t), notify: async (t, m) => { x.notices.push(m); return true; }, ...extra, ...options });
    return x.s;
  };
  x.run = async (times = 1, jump = 30_000) => {
    for (let i = 0; i < times; i++) { x.clock += jump; await x.s.cycle(); await breathe(); }
  };
  x.stop = async () => { x.s.stopping = true; x.s.abort.abort(); await x.engine.stop(); await x.s.sending; await x.s.delivering; await x.s.transcribing; };
  x.restart = async (options) => { await x.stop(); x.fresh(options); await x.run(2, 1000); };
  x.end = async () => { await x.stop(); deleteDir(dir); };
  x.request = (text, more = {}) => request(x.c, text, { created: x.clock, ...more });
  x.receipt = (p) => receipt(x.c, p);
  x.replies = () => replies(x.c);
  if (!connected) x.fresh();
  else {
    writePairing(x.c);
    x.fresh({ pair: true });
    await x.run();
    x.zap.pair();
    await x.run(2);
  }
  return x;
}

/** Lets run what was already ready (the fake server coming back, the reaction that does not hold the cycle). */
export const breathe = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

/** Safety lock: no test touches the real folder, where the login lives. */
export function refuseRealDir(dir) {
  if (!dir) throw new Error('test without its own folder');
  const p = path.resolve(dir).toLowerCase();
  for (const name of [DATA_FOLDER, '.carteiro-whatsapp', '.aviso-whatsapp']) {
    const real = path.join(os.homedir(), name).toLowerCase();
    if (p === real || p.startsWith(real + path.sep) || real.startsWith(p + path.sep)) throw new Error('test pointing at the real folder');
  }
  return dir;
}

export function newDir() {
  return refuseRealDir(fs.mkdtempSync(path.join(os.tmpdir(), 'courier-test-')));
}

/** Deletes only what `newDir` created. */
export function deleteDir(dir) {
  if (!path.basename(refuseRealDir(dir)).startsWith('courier-test-')) throw new Error('unexpected folder');
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

let n = 0;
/** Puts a request in the queue as the client does. */
export function request(c, text, extra = {}) {
  const id = `${extra.created ?? Date.now()}-${(n++).toString(16).padStart(2, '0')}${randomBytes(3).toString('hex')}`;
  const tag = `#${[...randomBytes(4)].map((b) => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('')}`;
  const { created, ...rest } = extra;
  writeJson(path.join(c.outbox, `${id}.json`), { id, tag, type: 'notice', text, urgent: false, agent: 'Claude Code', project: 'demo', ...rest });
  return { id, tag };
}

/** Puts a file in the queue as the client does: the copy first, the request after. */
export function requestFile(c, name, content, extra = {}) {
  const id = `${extra.created ?? Date.now()}-${(n++).toString(16).padStart(2, '0')}${randomBytes(3).toString('hex')}`;
  const tag = `#${[...randomBytes(4)].map((b) => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('')}`;
  const { created, asDocument = false, ...rest } = extra;
  fs.mkdirSync(path.join(c.attachments, id), { recursive: true });
  fs.writeFileSync(path.join(c.attachments, id, path.basename(name)), content);
  writeJson(path.join(c.outbox, `${id}.json`), {
    id, tag, type: 'file', text: '', urgent: false, agent: 'Claude Code', project: 'demo',
    file: { name, size: Buffer.byteLength(content), sha256: createHash('sha256').update(content).digest('hex'), asDocument }, ...rest,
  });
  return { id, tag };
}

export const receipt = (c, p) => readJson(path.join(c.receipts, `${p.id}.json`));
export const replies = (c) => listJson(c.replies).map((x) => readJson(path.join(c.replies, x)));
