import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { check } from './common.mjs';

// A dashboard address can be a tunnel or a public proxy. Never turn one
// (or a name supplied by a server) into an SSH destination automatically.
export function sshTarget({ host, user, port }) {
  check(
    typeof host === 'string' &&
      (isIP(host) ||
        (host.length <= 253 && host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)))),
    'Enter a hostname or IP address without a scheme or port.',
  );
  check(typeof user === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/.test(user), 'Enter an SSH username.');
  check(typeof port === 'string' && /^[1-9]\d{0,4}$/.test(port) && +port <= 65535, 'Choose a port from 1 to 65535.');
  return { host, user, port };
}

export function sshArgs({ host, user, port }) {
  return [
    '-F',
    'none',
    '-tt',
    '-e',
    'none',
    '-a',
    '-x',
    '-o',
    'BatchMode=yes',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'ClearAllForwardings=yes',
    '-o',
    'ConnectTimeout=12',
    '-o',
    'ServerAliveInterval=30',
    '-o',
    'ServerAliveCountMax=2',
    '-p',
    port,
    '-l',
    user,
    '--',
    host,
  ];
}

function launch(args) {
  const executable =
    process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'OpenSSH', 'ssh.exe') : '/usr/bin/ssh';
  const env = { TERM: 'xterm-256color', SSH_ASKPASS_REQUIRE: 'never' };
  for (const key of ['HOME', 'USERPROFILE', 'SystemRoot', 'SSH_AUTH_SOCK', 'LANG', 'TEMP', 'TMP']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return spawn(executable, args, { env, windowsHide: true, shell: false, stdio: 'pipe' });
}

export class HostTerminal {
  constructor(send, start = launch) {
    this.send = send;
    this.start = start;
  }
  open(target) {
    check(!this.session, 'Disconnect the current SSH session first.');
    const child = this.start(sshArgs(sshTarget(target)));
    const session = (this.session = { child, key: randomUUID(), pending: 0 });
    const end = (message) => {
      if (this.session !== session) return;
      this.session = undefined;
      this.send({ key: session.key, message });
    };
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (bytes) => {
        if (this.session !== session) return;
        session.pending += bytes.length;
        if (session.pending > 256 * 1024) stream.pause();
        this.send({ key: session.key, bytes });
      });
    }
    child.once('error', () => end('Couldn’t start OpenSSH. Check the system SSH client.'));
    child.stdin.on('error', () => {
      if (this.session === session) child.kill();
    });
    child.once('close', (code) =>
      end(code === 0 ? 'SSH session closed.' : 'SSH disconnected. Check the host key, address and SSH agent.'),
    );
    return session.key;
  }
  receive({ key, input, consumed }) {
    const s = this.session;
    if (!s || s.key !== key) return;
    if (Number.isSafeInteger(consumed) && consumed > 0 && consumed <= s.pending) {
      s.pending -= consumed;
      if (s.pending < 128 * 1024) {
        s.child.stdout.resume();
        s.child.stderr.resume();
      }
    } else if (typeof input === 'string' && input.length <= 65536 && s.child.stdin.writable) {
      if (s.child.stdin.writableLength > 1024 * 1024) return this.close('Disconnected because SSH stopped accepting input.');
      s.child.stdin.write(input);
    }
  }
  close(message = 'Disconnected.') {
    const current = this.session;
    if (!current) return;
    this.session = undefined;
    current.child.stdin.end();
    current.child.kill();
    this.send({ key: current.key, message });
  }
}

export async function runningServices(fleet, id) {
  const row = fleet.row(id);
  check(row.origin, 'Tub terminals need a direct dashboard connection.');
  await fleet.probe(row);
  const tubs = await fleet.direct(row, 'tubs');
  check(Array.isArray(tubs));
  const choices = [];
  for (const tub of tubs) {
    if (typeof tub?.name !== 'string' || !/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/.test(tub.name) || !Array.isArray(tub.services))
      continue;
    for (const { service, state } of tub.services) {
      if (state === 'running' && typeof service === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(service))
        choices.push({ name: tub.name, service });
    }
  }
  return choices;
}
