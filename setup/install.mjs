// Run from a trusted checkout. No provider credentials, daemon changes,
// shell profile edits, global installs or terminal wizard.
import { createHash, randomInt } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseInvitation, startMachine } from './machine.mjs';
import { hash, lifetime, secret, service } from './transport.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const existing = 'An installation or data folder already exists. Use Add existing and sign in. No data was replaced.';

async function absent(file) {
  try { await lstat(file); }
  catch (e) { if (e.code === 'ENOENT') return; throw e; }
  throw Error(existing);
}

async function freePort(port) {
  const socket = createServer();
  try {
    socket.listen(port, '127.0.0.1');
    await once(socket, 'listening');
  } catch { throw Error('Loopback port ' + port + ' is busy. Check for an existing Tubs instance or choose another TUBD_PORT.'); }
  finally { socket.close(); }
}

function preflight({ dir, port, project, invite, checkout, print }) {
  if (!/^[a-z0-9][a-z0-9_-]{0,30}$/.test(project)) throw Error('Use a short lowercase Compose project name.');
  if (process.platform !== 'linux') throw Error('Run this command on the Linux server.');
  if (!isAbsolute(dir) || resolve(dir) !== dir || /[\r\n$]/.test(dir) || !Number.isInteger(port) || port < 1024 || port > 65535)
    throw Error('Choose an absolute TUBD_DIR and a TUBD_PORT from 1024 to 65535.');
  if (invite) {
    try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); }
    catch { throw Error('Install OpenSSL for Desktop pairing, or use the generic browser installer.'); }
  }
  // Ignore inherited Compose overrides, the checkout's .env and non-local
  // Docker contexts. The bind mount and loopback port must be on this host.
  const env = { PATH: process.env.PATH, HOME: homedir(), DOCKER_HOST: 'unix:///var/run/docker.sock',
    TUBD_DIR: dir, TUBD_BIND: '127.0.0.1', TUBD_PORT: String(port), TUBD_PROJECT_PREFIX: project + '-' };
  function docker(args, options = {}) {
    return execFileSync('docker', args, { cwd: checkout, env, encoding: 'utf8', stdio: 'pipe', ...options })?.trim();
  }
  let version;
  try {
    docker(['info', '--format', '{{.ServerVersion}}']);
    version = docker(['compose', 'version', '--short']).replace(/^v/, '').split('.').map(x => parseInt(x, 10));
  } catch { throw Error('Install Docker with Compose 2.24.4+ and check access to the local Docker socket.'); }
  const [major, minor, patch] = version;
  if (!(major > 2 || major === 2 && (minor > 24 || minor === 24 && patch >= 4))) throw Error('Upgrade Docker Compose to 2.24.4 or later.');
  function unused() {
    if (docker(['ps', '-aq', '--filter', 'label=com.docker.compose.project=' + project])) throw Error(existing);
  }
  unused();
  const overlay = JSON.stringify({ services: { tubd: { image: 'shebang-tubs/setup:' + secret().slice(0, 20).toLowerCase().replace(/-/g, 'a') } } });
  function compose(...args) {
    docker(['compose', '-p', project, '--env-file', '/dev/null', '-f', 'compose.yaml', '-f', '-', ...args],
      { input: overlay, stdio: ['pipe', 'inherit', 'inherit'] });
  }
  print('Building tubd from this checkout…');
  try { compose('build', 'tubd'); }
  catch { throw Error('The tubd build failed. Check Docker Buildx, disk space and build prerequisites, then retry.'); }
  unused();
  return () => compose('up', '-d', '--no-build', '--no-recreate', '--pull', 'never', 'tubd');
}

export function localBootstrap(port, proof) {
  return async (op, fields) => {
    const r = await fetch('http://127.0.0.1:' + port + '/v1/bootstrap', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { 'x-tubd-csrf': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ ...fields, op, proof }),
    });
    if (!r.ok) return { error: r.status === 400 ? 'Check the machine name, username and password.' : 'Open the private dashboard to resume.' };
    return r.json();
  };
}

export async function install({ invite, dir = process.env.TUBD_DIR || join(homedir(), 'tubs'),
  port = Number(process.env.TUBD_PORT || 7070), project = 'tubd', checkout = root, renew = false, print = console.log, lan, servicesUrl = process.env.TUBS_SETUP_CONNECT } = {}) {
  if (!invite && servicesUrl) service(servicesUrl);
  const state = join(dir, '.tubd');
  const file = join(state, 'installer.json');
  let up;
  if (!renew) {
    await absent(dir);
    await freePort(port);
    print('Checking the local Docker installation…');
    up = preflight({ dir, port, project, invite, checkout, print });
    await freePort(port);
    if (invite && invite.until <= Date.now()) throw Error('Invitation expired during the build. Copy a fresh Desktop command.');
    await mkdir(dir, { mode: 0o700 });
    await mkdir(state, { mode: 0o700 });
  } else {
    if (!(await lstat(file)).isFile() || JSON.parse(await readFile(file, 'utf8')).port !== port)
      throw Error('Use the original TUBD_DIR and TUBD_PORT.');
    await absent(join(state, 'owner.json'));
    const previous = JSON.parse(await readFile(file, 'utf8'));
    if (Boolean(previous.link) === Boolean(invite)) throw Error('Use the original installation method. For Desktop, copy a fresh command and replace --invitation with --renew-invitation.');
    if (invite && previous.invitation === hash(invite.publicKey)) throw Error('Copy a fresh command from Desktop.');
  }
  const installer = secret();
  const until = invite?.until ?? Date.now() + lifetime;
  if (until <= Date.now()) throw Error('Invitation expired. Copy a fresh Desktop command.');
  const stateFile = { until, port, installer: hash(installer) };
  let browser;
  if (invite) stateFile.invitation = hash(invite.publicKey);
  else {
    browser = secret();
    const code = String(randomInt(100_000_000)).padStart(8, '0');
    invite = { source: 'website', until, code, origin: servicesUrl };
    stateFile.link = hash(browser);
    stateFile.browser = hash(createHash('sha256').update(browser + code).digest('base64url'));
  }
  const tmp = file + '.' + secret();
  await writeFile(tmp, JSON.stringify(stateFile),
    { mode: 0o600, flag: 'wx' });
  await rename(tmp, file);
  if (up) {
    print('Starting the private dashboard…');
    print('Tubs shares uptime and visitor totals that do not identify you. Turn this off in Settings → Shebang services, or set TUBD_TELEMETRY=off.');
    try { up(); }
    catch { throw Error('Docker could not start tubd. Check the Compose output. The new data folder was retained.'); }
  }
  const bootstrap = localBootstrap(port, installer);
  for (let attempts = 0; ; attempts++) {
    if ((await bootstrap('check').catch(() => null))?.pending) break;
    if (attempts >= 90 || Date.now() >= until) throw Error('Private setup did not start. Check the tubd logs and renew using the original setup method.');
    await delay(500);
  }
  if (browser) {
    print('Setup code ' + invite.code.slice(0, 4) + ' ' + invite.code.slice(4) + ' (valid for ten minutes).');
    print('Open Tubs Desktop nearby and choose Pair. Keep the code and private link to yourself.');
    print('Browser setup from another computer: ssh -N -L 127.0.0.1:' + port + ':127.0.0.1:' + port + ' user@server (replace user@server).');
    print('On the server itself or after forwarding, open http://127.0.0.1:' + port + '/_setup#' + browser);
    print('To replace an expired link on this server run node setup/install.mjs --renew with the same directory and port.');
    try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); }
    catch { print('OpenSSL unavailable. Use the private browser link.'); return; }
  } else {
    print('Waiting for the Desktop that issued this command…');
    print('If it expires, copy a fresh Desktop command and replace --invitation with --renew-invitation.');
  }
  return startMachine({ invite, bootstrap, print, lan });
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  try {
    const arg = process.argv[2];
    if (process.argv.length > 3 || arg && !['--invitation', '--renew', '--renew-invitation'].includes(arg)) throw Error('Run node setup/install.mjs or paste the command from Desktop.');
    let invite;
    if (arg === '--invitation' || arg === '--renew-invitation') {
      let input = '';
      for await (const chunk of process.stdin) {
        input += chunk;
        if (input.length > 4096) throw Error('Invalid Desktop invitation.');
      }
      invite = parseInvitation(input.trim());
    }
    const address = process.env.TUBS_SETUP_LAN;
    const machine = await install({ invite, renew: arg === '--renew' || arg === '--renew-invitation',
      project: process.env.TUBS_SETUP_PROJECT, lan: address === 'off' ? [] : address ? [address] : undefined });
    if (machine) {
      process.once('SIGINT', machine.close);
      process.once('SIGTERM', machine.close);
      await machine.done;
    }
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
