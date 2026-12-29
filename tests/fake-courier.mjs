/**
 * The real courier, in its own process, connected to a fake WhatsApp. Never uses the network.
 * Usage: node tests/fake-courier.mjs --dir <test folder> [--auto] [--install] [--pair] [--reply]
 * With FAKE_LOGIN_EXPIRED in the environment, the server refuses the saved login, as when a person disconnects the device.
 */
import { start } from '../src/courier.mjs';
import { OWNER, refuseRealDir } from './helpers.mjs';
import { FakeWhatsapp } from './fake-whatsapp.mjs';

const args = process.argv.slice(2);
const dir = refuseRealDir(args[args.indexOf('--dir') + 1]);
const zap = new FakeWhatsapp();
const install = args.includes('--install');
zap.refusesLogin = !!process.env.FAKE_LOGIN_EXPIRED;
// Fake owner: answers "yes" to every question.
if (args.includes('--reply')) {
  zap.onSend = (m) => { if (m.text?.includes('Reply here')) setTimeout(() => zap.receive(OWNER, 'yes, option B'), 1000); };
}
process.exitCode = await start({
  dir, step: 300, auto: args.includes('--auto'), package: zap.package, notify: async () => true, pair: args.includes('--pair'),
  saveTarget: install, codeInFile: install,
  // Simulates the person typing the code on the phone.
  say: (t) => { if (t.startsWith('Code')) setTimeout(() => zap.pair(), install ? 2500 : 1000); },
});
