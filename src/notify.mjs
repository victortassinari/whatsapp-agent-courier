/** Desktop notice through what the system already has: PowerShell on Windows, osascript on macOS, notify-send on Linux when present. */
import { execFile } from 'node:child_process';
import { POWERSHELL } from './lock.mjs';
import { findProgram } from './programs.mjs';

// Identifier of Windows PowerShell itself: no shortcut to install or new app to register.
const APP = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe';
const xml = (s) => s.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** Program and arguments outside Windows. The texts go as arguments, never inside the script. */
export const notifyCommand = (system, title, text) => (system === 'darwin'
  ? ['/usr/bin/osascript', ['-e', 'on run a', '-e', 'display notification (item 2 of a) with title (item 1 of a)', '-e', 'end run', title, text]]
  : ['notify-send', ['--app-name=WhatsApp Agent Courier', '--', title, text]]);

/** Shows the notice. Resolves `true` if the system accepted it; never throws. Only takes fixed texts from the courier. */
export function notify(title, text) {
  if (process.platform !== 'win32') {
    const [name, args] = notifyCommand(process.platform, title, text);
    const program = name.startsWith('/') ? name : findProgram(name);
    if (!program) return Promise.resolve(false);
    return new Promise((ok) => { execFile(program, args, { timeout: 20_000 }, (error) => ok(!error)); });
  }
  const body = `<toast><visual><binding template="ToastGeneric"><text>${xml(title)}</text><text>${xml(text)}</text></binding></visual></toast>`;
  const script = `
$ErrorActionPreference='Stop'
[void][Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom.XmlDocument,ContentType=WindowsRuntime]
$x=New-Object Windows.Data.Xml.Dom.XmlDocument
$x.LoadXml('${body}')
$n=[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${APP}')
$n.Show([Windows.UI.Notifications.ToastNotification]::new($x))
if ($n.Setting -ne 'Enabled') { exit 3 }`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((ok) => {
    execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 20_000 }, (error) => ok(!error));
  });
}
