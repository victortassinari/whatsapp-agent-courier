/** Audio transcription through a command on the computer itself, chosen in config.json. Nothing goes out to the internet from here. */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { ROOT } from './python.mjs';

/** Text longer than this is cut: the message goes whole into an agent's context. */
const MAX_LENGTH = 20_000;

/** Past the deadline and killed: how long a program has to really end, before it is left behind. */
const LAST_WAIT = 3000;

const whole = (value, max) => (Number.isInteger(value) ? Math.min(max, Math.max(1, value)) : 1);

/**
 * Reads `transcription` from config.json: `{ "command": ["C:/.../python.exe", "C:/.../transcribe.py"], "timeoutSeconds": 180, "batch": 1, "parallel": 1 }`.
 * The program needs a full path, so it is never one with the same name in the current folder. Outside the format, returns null.
 * `batch` is how many audios one call may receive, and `parallel` how many calls run at once. Both start at 1: a program that
 * takes a single audio keeps working, and two copies of a model may not fit in the graphics card.
 */
export function readTranscription(b) {
  const command = b?.command;
  if (!Array.isArray(command) || !command.length || !command.every((x) => typeof x === 'string' && x.trim()) || !path.isAbsolute(command[0])) return null;
  const seconds = b.timeoutSeconds;
  return { command, timeoutSeconds: Number.isFinite(seconds) ? Math.min(600, Math.max(5, seconds)) : 180, batch: whole(b.batch, 16), parallel: whole(b.parallel, 4) };
}

/** Without control characters, trimmed and cut. */
function result(output) {
  const text = output.replace(/[^\P{Cc}\n\t]/gu, '').trim();
  return text ? { text: text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)} [cut]` : text } : { error: 'the transcription found no speech in the audio' };
}

/**
 * Runs the command with the audio paths at the end and returns `{ output }` or `{ error }`. Standard error is
 * discarded, because it may carry the file name. No shell: the audio name is never interpreted as a command. It runs in the courier
 * folder: transcribers often call other programs (ffmpeg) by name, and Windows looks for them first in the folder they run in.
 * The deadline counts for the output too: a program that opened another one and ended leaves the output open for as long as that one lives.
 */
function execute({ command, timeoutSeconds }, audios, signal) {
  return new Promise((ready) => {
    let output = '';
    let exit = null; // code it ended with, while the output is still open
    let child;
    try {
      child = spawn(command[0], [...command.slice(1), ...audios], {
        cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, signal, env: { ...process.env, PYTHONUTF8: '1' },
      });
    } catch { ready({ error: 'the transcription command did not open' }); return; }
    let timer;
    const finish = (r) => { clearTimeout(timer); child.stdout?.destroy(); ready(r); }; // only the first answer counts
    const ended = (code) => finish(code === 0 ? { output } : { error: 'the transcription failed' });
    const late = () => finish({ error: 'the transcription timed out' });
    timer = setTimeout(() => {
      // It ended well and said something: what holds the output open is another program, and the text is already here.
      if (exit === 0 && output.trim()) { ended(0); return; }
      if (exit !== null) { late(); return; }
      child.removeAllListeners('close').once('exit', late);
      child.kill();
      timer = setTimeout(() => { child.kill('SIGKILL'); late(); }, LAST_WAIT);
    }, timeoutSeconds * 1000);
    child.stdout.setEncoding('utf8').on('data', (x) => { if (output.length <= MAX_LENGTH * audios.length) output += x; });
    child.on('error', () => finish({ error: 'the transcription command did not open' }));
    child.on('exit', (code) => { exit = code ?? 1; });
    child.on('close', ended);
  });
}

/** Transcribes one audio and returns `{ text }` or `{ error }`. The text is the whole standard output. */
export async function transcribe(settings, audio, signal) {
  const r = await execute(settings, [audio], signal);
  return r.error ? r : result(r.output);
}

/**
 * Transcribes several audios in one call, so the model loads once, and returns one result per audio, in order. The program writes one line per
 * audio, blank when there is no speech. If the call fails or the lines do not match the audios, each one goes alone:
 * one bad audio does not take the others with it, and a text never lands on the wrong message.
 */
export async function transcribeAll(settings, audios, signal) {
  if (audios.length > 1) {
    const { output } = await execute(settings, audios, signal);
    const lines = output?.replace(/\r?\n$/, '').split(/\r?\n/);
    if (lines?.length === audios.length) return lines.map(result);
  }
  const results = [];
  for (const audio of audios) {
    if (signal?.aborted) break;
    results.push(await transcribe(settings, audio, signal));
  }
  return results;
}
