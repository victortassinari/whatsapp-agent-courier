/** Leaves a test folder already with the fake login and the target saved, and exits. Usage: node prepare-paired.mjs <folder> */
import { paths, writeJson } from '../src/files.mjs';
import { Engine } from '../src/engine.mjs';
import { Service } from '../src/service.mjs';
import { writeContacts, writePairing, refuseRealDir } from './helpers.mjs';
import { FakeWhatsapp } from './fake-whatsapp.mjs';

const c = paths(refuseRealDir(process.argv[2]));
writeContacts(c);
// This courier runs on the real clock: without quiet hours, the test gives the same result at any time and in any time zone.
writeJson(c.config, { quietHours: null });
writePairing(c);
const zap = new FakeWhatsapp();
const engine = new Engine({ dir: c.session, log: () => {}, package: zap.package });
const s = new Service({ c, engine, log: () => {}, notify: async () => true, say: () => {}, pair: true });
await s.cycle();
zap.pair();
await s.cycle();
const ready = engine.paired && s.connected;
await engine.stop();
// On purpose, the last heartbeat stays recent: this is the case of a courier that just died without saying goodbye.
process.exitCode = ready ? 0 : 1;
