// Test-only Electron entry. Never present in a package.
import { readFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { Notice } from '../src/common.mjs';
import { AccountStore } from '../src/account-store.mjs';
import { LocalNode } from '../src/local-node.mjs';
import { run } from '../src/app.mjs';
import { begin, watchNearby } from '../../setup/desktop.mjs';
import { createPreferencesClient } from '../../../shebang-services/src/tubs-preferences-client.mjs';

const origin = process.env.TEST_ORIGIN;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw Error('Loopback fixture required');
const portal = process.env.TEST_PORTAL || origin;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(portal)) throw Error('Loopback portal required');
// A test-only substitute for the Docker commands. The owner session,
// local API, approvals, broker and leader channel all remain real.
if (process.env.TEST_CONTROLLER) {
  const endpoint = process.env.TEST_CONTROLLER;
  const token = process.env.TEST_OWNER;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint) || !token) throw Error('Disposable controller required');
  Object.assign(LocalNode.prototype, {
    // TEST_PROVISIONED is the same computer on a later launch.
    async check() { return { owned: !!process.env.TEST_PROVISIONED, complete: !!process.env.TEST_PROVISIONED }; },
    async start() {
      const name = process.env.TEST_PROVISIONED;
      this.record = { name, port: Number(new URL(endpoint).port), version: this.version };
      return { name, origin: endpoint, desktop: true };
    },
    async provision(name, profile) {
      this.record = { name, port: Number(new URL(endpoint).port), version: this.version };
      this.device = { ...profile, name };
      const result = await fetch(endpoint + '/v1/leader', {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: 'tubd_session=' + token, 'x-tubd-csrf': '1' },
        body: JSON.stringify({ action: 'role', role: profile.role }), redirect: 'error',
      });
      if (!result.ok) throw Error('Could not set test role.');
      await result.body.cancel();
      return { name, origin: endpoint, desktop: true };
    },
    async login() { return { token, seconds: 3600 }; },
    async running() { return true; },
    async inspect() { return { State: { Running: true } }; },
    verify(info) { return info; },
  });
}
// Simulate one denied macOS prompt against the protected test profile.
// The next explicit attempt uses Electron's real mock Keychain.
if (process.env.TEST_KEYCHAIN === 'denied') {
  const access = AccountStore.prototype.access;
  AccountStore.prototype.access = function () {
    AccountStore.prototype.access = access;
    this.keychainPaused = true;
    throw new Notice('Keychain access is paused.');
  };
}
// A store that keeps a sign-in between launches where there is no key store.
if (process.env.TEST_KEYCHAIN === 'plain') AccountStore.prototype.available = function () {
  this.storage = { encryptString: text => Buffer.from(text), decryptString: bytes => bytes.toString() };
  return true;
};
// Exercise download, cancellation and retry without touching any real engine.
let engine;
if (process.env.TEST_ENGINE === '1') {
  let attempts = 0, ready = false;
  engine = {
    id: 'test', endpoint: 'unix:///test/docker.sock', size: 477, virtualized: true,
    description: 'Tubs will install and start Docker in the background. No Docker Desktop needed.',
    installed: () => ready,
    async install({ signal, report }) {
      ++attempts;
      report('Downloading Docker', 'Tubs will verify the download before installing it.', 42);
      await delay(2600, null, { signal });
      if (attempts === 2) throw new Notice('Check your internet connection and try again.');
    },
    async start({ signal, report }) {
      report('Starting Docker', 'The first start can take a few minutes.');
      await delay(2600, null, { signal });
      ready = true;
    },
  };
  LocalNode.prototype.connect = async function (managed = !!this.managed) {
    if (!managed || !ready) throw Object.assign(new Notice('No Docker'), { docker: 'missing' });
    this.run = async args => { if (args[0] !== 'ps') throw Error('Unexpected mutation'); return ''; };
    return { endpoint: engine.endpoint, engine: 'local', runtime: 'test' };
  };
}
// The service that holds the tunnel, and whoever answers for the password
// window, are in the test. Nothing here can touch this computer's network.
const tunnelParts = process.env.TEST_TUNNEL && {
  platform: process.env.TEST_TUNNEL_ON || 'linux', client: process.execPath, uid: 1000, patience: 200,
  socket: process.env.TEST_TUNNEL_DIR + '/control.sock', unit: process.env.TEST_TUNNEL_DIR + '/unit',
  async run(file, args) {
    const words = args.slice(args.indexOf('tubs-tunnel') + 1);
    if (words[0] === 'join') words[2] = await readFile(words[2], 'utf8');
    const { status } = await fetch(process.env.TEST_TUNNEL, { method: 'POST', body: JSON.stringify(words) });
    if (status !== 200) throw Object.assign(new Error('Refused'), { code: status === 403 ? 126 : 1 });
  },
};
void run({
  engine,
  tunnelParts,
  localServer: process.env.TEST_NODE === '1',
  sshClient: (args) => {
    if (args.at(-1) !== 'server.invalid') throw Error('Only fixture destinations');
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill() {
        this.emit('close', 0);
      },
    });
    child.stdout.write('Connected to test host\r\nowner@studio:~$ ');
    child.stdin.on('data', (chunk) => child.stdout.write(chunk));
    return child;
  },
  watchNearby: (offer) => watchNearby(offer, { adapters: () => ['127.0.0.1'] }),
  begin: (options) => begin({ ...options, lan: ['127.0.0.1'] }),
  issuer: origin,
  servicesUrl: origin,
  portalUrl: portal,
  client: createPreferencesClient,
  open: async (url) => {
    const login = new URL(url);
    if (login.origin !== origin) throw Error('Fixture origin only');
    const redirect = new URL(login.searchParams.get('redirect_uri'));
    redirect.search = new URLSearchParams({ state: login.searchParams.get('state'), code: 'test-approval' });
    await fetch(redirect);
  },
});
