import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, openSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { check, Notice } from './common.mjs';
import { linuxGuest } from './linux-virtualization.mjs';

// Commands, arguments, download URLs and digests all originate in the main
// process. No shell, admin password, or installer output crosses IPC.
export function execute(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { windowsHide: true, timeout: 120000,
      maxBuffer: 1024 * 1024, ...options }, (error, out) => error ? reject(error) : resolve(out));
    child.stdin.on('error', () => {});
    child.stdin.end();
  });
}

// Long-lived Lima and QEMU descendants must not keep the parent Electron
// pipes open after Desktop quits. Node's default stdio only replaces 0–2.
// Explicitly replace Chromium's inherited pipes on 3 and 4 as well.
export function startGuest(command, args, options) {
  return new Promise((resolve, reject) => {
    const discard = openSync('/dev/null', 'r+');
    try {
      const [file, params] = process.platform === 'linux' ? linuxGuest(command, args) : [command, args];
      const child = spawn(file, params, { ...options, stdio: Array(5).fill(discard) });
      child.once('error', reject);
      child.once('exit', code => code === 0 ? resolve() : reject(new Error('Guest startup failed')));
    } finally {
      closeSync(discard);
    }
  });
}

export async function verifyFile(file, target, signal) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file, { signal })) digest.update(chunk);
  check(digest.digest('hex') === target.sha256,
    'The download didn’t match the verified release. Tubs stopped before installing it. Try again.');
}

export async function download(file, target, { signal, env, progress, curl = '/usr/bin/curl' }) {
  let active = true;
  const timer = progress && setInterval(async () => {
    const bytes = (await stat(file).catch(() => null))?.size;
    if (active && bytes && bytes <= target.size && !signal.aborted) progress(bytes);
  }, 400);
  try {
    await execute(curl, ['--disable', '--proto', '=https', '--proto-redir', '=https', '--fail',
      '--location', '--silent', '--retry', '2', '--connect-timeout', '20', '--max-time', '900',
      '--max-filesize', String(target.size), '--output', file, target.url],
    { env, signal, timeout: 16 * 60000 });
  } catch {
    signal.throwIfAborted();
    throw new Notice('Docker couldn’t finish downloading. Check your connection and free space, then try again.');
  } finally {
    active = false;
    clearInterval(timer);
  }
  await verifyFile(file, target, signal);
}
