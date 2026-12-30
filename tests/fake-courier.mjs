/**
 * The real courier, in its own process, connected to a fake WhatsApp. Never uses the network.
 * Usage: node tests/fake-courier.mjs --dir <test folder> [--auto] [--install] [--pair] [--reply]
 * `--account` is the one `--pair` is for. FAKE_TELEGRAM is the address of the fake Bot API.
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
const at = args.indexOf('--account');
process.exitCode = await start({
  dir, ...(at >= 0 ? { account: args[at + 1] } : {}), telegram: { base: process.env.FAKE_TELEGRAM ?? 'http://127.0.0.1:9', pollSeconds: 2, retry: 100 }, step: 300, auto: args.includes('--auto'), package: zap.package, notify: async () => true, pair: args.includes('--pair'),
  saveTarget: install, codeInFile: install,
  // Simulates the person typing the code on the phone.
  say: (t) => { if (/^(\[.*\] )?Code/.test(t)) setTimeout(() => zap.pair(), install ? 2500 : 1000); },
});
