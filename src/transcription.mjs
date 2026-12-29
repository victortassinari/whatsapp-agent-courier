/** Audio transcription through a command on the computer itself, chosen in config.json. Nothing goes out to the internet from here. */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { ROOT } from './python.mjs';

/** Text longer than this is cut: the message goes whole into an agent's context. */
const MAX_LENGTH = 20_000;

/**
 * Reads `transcription` from config.json: `{ "command": ["C:/.../python.exe", "C:/.../transcribe.py"], "timeoutSeconds": 180 }`.
 * The program needs a full path, so it is never one with the same name in the current folder. Outside the format, returns null.
 */
export function readTranscription(b) {
  const command = b?.command;
  if (!Array.isArray(command) || !command.length || !command.every((x) => typeof x === 'string' && x.trim()) || !path.isAbsolute(command[0])) return null;
  const seconds = b.timeoutSeconds;
  return { command, timeoutSeconds: Number.isFinite(seconds) ? Math.min(600, Math.max(5, seconds)) : 180 };
}

/**
 * Runs the command with the audio path at the end and returns `{ text }` or `{ error }`. The text comes from standard output. Standard error is
 * discarded, because it may carry the file name. No shell: the audio name is never interpreted as a command. It runs in the courier
 * folder: transcribers often call other programs (ffmpeg) by name, and Windows looks for them first in the folder they run in.
 */
export function transcribe({ command, timeoutSeconds }, audio, signal) {
  return new Promise((ready) => {
    let output = '';
    let expired = false;
    let child;
    try {
      child = spawn(command[0], [...command.slice(1), audio], {
        cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, signal, env: { ...process.env, PYTHONUTF8: '1' },
      });
    } catch { ready({ error: 'the transcription command did not open' }); return; }
    const timer = setTimeout(() => { expired = true; child.kill(); }, timeoutSeconds * 1000);
    const finish = (r) => { clearTimeout(timer); ready(r); };
    child.stdout.setEncoding('utf8').on('data', (x) => { if (output.length <= MAX_LENGTH) output += x; });
    child.on('error', () => finish({ error: 'the transcription command did not open' }));
    child.on('close', (code) => {
      if (expired) return finish({ error: 'the transcription timed out' });
      if (code !== 0) return finish({ error: 'the transcription failed' });
      const text = output.replace(/[^\P{Cc}\n\t]/gu, '').trim();
      return finish(text ? { text: text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)} [cut]` : text } : { error: 'the transcription found no speech in the audio' });
    });
  });
}
