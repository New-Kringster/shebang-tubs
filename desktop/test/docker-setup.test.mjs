import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { dockerHelp, dockerOffer, helpWithDocker } from '../src/docker-setup.mjs';
import { LocalNode } from '../src/local-node.mjs';
import { verifyFile } from '../src/engine-tools.mjs';
import { linuxGuest, virtualization } from '../src/linux-virtualization.mjs';
import { wslEngine } from '../src/wsl-engine.mjs';
import { vmEngine } from '../src/vm-engine.mjs';
import releases from '../src/vm-releases.json' with { type: 'json' };

async function profile(t) {
  const dir = await mkdtemp(join(tmpdir(), 'engine-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  await writeFile(join(dir, 'version'), 'a'.repeat(64));
  return dir;
}
const signal = new AbortController().signal;
const report = () => {};
const space = async () => ({ bavail: 8 * 1024 ** 2, bsize: 1024 });

test('Mac and Linux releases pin all inputs and use only the local per-profile engine', async t => {
  const home = await profile(t);
  assert.equal(vmEngine(home, { os: 'darwin', arch: 'armv7' }), undefined);
  for (const os of ['darwin', 'linux']) for (const arch of ['arm64', 'x64']) {
    const runtime = vmEngine(home, { os, arch, home });
    assert(runtime.virtualized);
    const targets = { ...releases[os][arch], disk: releases.disk[arch] };
    assert.deepEqual(Object.keys(targets), ['colima', 'lima', 'docker', 'buildx', 'disk']);
    for (const { url, size, sha256 } of Object.values(targets)) {
      assert.match(url, /^https:\/\/(?:github\.com\/(?:abiosoft\/(?:colima|colima-core)|lima-vm\/lima|docker\/buildx)\/releases\/download\/v[0-9.]+\/|download\.docker\.com\/(mac|linux)\/static\/stable\/)/);
      assert.match(sha256, /^[a-f0-9]{64}$/);
      assert(Number.isSafeInteger(size) && size > 0);
    }
    assert.notEqual(runtime.endpoint, vmEngine(join(home, 'other'), { os, arch, home }).endpoint);
    assert.match(runtime.endpoint, /^unix:.*\/default\/docker\.sock$/);
    assert.deepEqual(Object.keys(runtime.client.env).sort(), ['COLIMA_HOME', 'DOCKER_CONFIG', 'HOME', 'LANG', 'PATH']);
    assert(runtime.client.command.startsWith(home));
    assert(!runtime.installed());
  }
  if (process.platform !== 'win32') {
    const alias = join(home, 'alias');
    await symlink(home, alias, 'dir');
    assert.equal(vmEngine(home).endpoint, vmEngine(alias).endpoint);
  }
});

test('a tampered archive and a cancellation both stop before extraction or VM start', async t => {
  const home = await profile(t);
  const sample = join(home, 'test');
  await writeFile(sample, 'ok');
  const target = { sha256: createHash('sha256').update('ok').digest('hex') };
  await verifyFile(sample, target, signal);
  await writeFile(sample, 'different');
  await assert.rejects(verifyFile(sample, target, signal), /verified release/);
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    let downloads = 0;
    const runtime = vmEngine(home, { os: 'darwin', arch: 'arm64', home, space,
      run: () => assert.fail('must not execute any command'),
      async fetchFile(path, asset, { signal }) {
        downloads++;
        await writeFile(path, 'broken');
        if (cancel) controller.abort();
        else await verifyFile(path, asset, signal);
      },
    });
    await assert.rejects(runtime.install({ signal: controller.signal, report }), cancel ? /abort/i : /verified/);
    assert.equal(downloads, 1);
    assert.equal(runtime.installed(), false);
    assert.deepEqual((await readdir(dirname(runtime.client.env.HOME))).sort(), ['home', 'vm']);
  }
});

test('a Linux VM cannot inherit a Chromium socket or profile lock, even at a high fd', { skip: process.platform !== 'linux' }, () => {
  const stdio = Array(116).fill('ignore');
  stdio[1] = 'pipe';
  for (const n of [3, 4, 77, 115]) stdio[n] = 1;
  const probe = 'for n in 3 4 77 115; do if test -e /proc/self/fd/$n; then echo "inherited $n"; fi; done; printf "%s" "$1"';
  const value = 'A path with spaces and $(echo literal) "quotes"';
  const [file, args] = linuxGuest('/bin/bash', ['-c', probe, 'probe', value]);
  assert.equal(execFileSync(file, args, { stdio, encoding: 'utf8' }), value);
});

test('the private VM uses no host mounts, Docker context, shell profile or SSH configuration', async t => {
  const home = await profile(t);
  const calls = [];
  const engine = vmEngine(home, { os: 'darwin', arch: 'arm64', home, space,
    async fetchFile(file) { await writeFile(file, 'test'); },
    async launch(command, args, options) { calls.push({ command, args, options }); },
    async run(command, args, options) {
      calls.push({ command, args, options });
      if (command === '/usr/bin/tar') {
        const destination = args[args.indexOf('-C') + 1];
        if (args.includes('./bin/lima')) await writeFile(join(destination, 'bin/lima'), 'test');
        else await writeFile(join(destination, 'docker'), 'test');
      }
    },
  });
  await engine.install({ signal, report });
  assert(engine.installed());
  await engine.install({ signal, report });
  assert.equal(calls.length, 2);
  await assert.rejects(engine.start({ signal, report, existing: true }), /disk is missing/);
  assert.equal(calls.length, 2);
  await engine.start({ signal, report });
  const { command, args, options } = calls.at(-1);
  assert.equal(command, join(dirname(engine.client.command), 'colima'));
  assert.deepEqual(args.slice(0, 7), ['start', '--runtime', 'docker', '--mount', 'none', '--activate=false', '--ssh-config=false']);
  assert(args.includes('--template=false'));
  assert(args.includes('vz'));
  assert(!args.includes('--force-disk-image'));
  assert.equal(options.env, engine.client.env);
  assert.equal(options.env.SSH_AUTH_SOCK, undefined);
  assert.notEqual(options.env.HOME, home);
});

test('only explicit setup binds a new controller and relaunch verifies the exact engine', async t => {
  const dir = await profile(t);
  const endpoint = 'unix:///private/docker.sock';
  const env = { DOCKER_HOST: 'ssh://remote', DOCKER_CONTEXT: 'foreign' };
  let daemon = 'original', running = false, installs = 0, starts = 0;
  const engine = {
    id: 'colima', endpoint, virtualized: true, client: { command: '/private/docker', env: {} },
    installed: () => installs > 0, async install() { installs++; },
    async start() { running = true; starts++; },
  };
  const cli = async (args, options) => {
    assert.deepEqual(args.slice(0, 2), ['--host', endpoint]);
    assert.deepEqual(options, engine.client);
    if (args[2] === 'ps') return '';
    assert.equal(args[2], 'info');
    if (!running) throw Error('offline');
    return 'linux ' + daemon + ' false';
  };
  const create = () => new LocalNode({ profile: dir, context: dir, engine, env, cli });
  const node = create();
  assert(!node.managed);
  assert(dockerOffer(node, 'missing'));
  assert(dockerOffer(node, 'desktop').existing);
  assert.equal(starts, 0);
  await node.setupEngine({ signal, report });
  assert.equal(installs, 1);
  assert.equal(starts, 1);
  assert(node.virtualized);
  assert(!node.dockerDesktop);
  assert.equal(node.record, undefined);
  const saved = JSON.parse(await readFile(join(dir, 'docker-engine.json')));
  assert.deepEqual(saved, { engine: daemon, endpoint, runtime: engine.id });
  running = false;
  const next = create();
  await next.check();
  assert.equal(starts, 2);
  assert.equal(installs, 1);
  daemon = 'swapped';
  await assert.rejects(next.check(), /no longer matches/);
  assert.equal(starts, 2);
  await writeFile(join(dir, 'this-computer.json'), JSON.stringify({
    engine: 'old-engine', endpoint: 'unix:///old/docker.sock', key: '1'.repeat(20), proof: 'x'.repeat(43), port: 45678,
  }));
  const old = create();
  assert(!old.managed);
  assert.equal(dockerOffer(old, 'missing'), undefined);
  await assert.rejects(old.setupEngine({ signal, report }), /no longer matches/);
  assert.equal(installs, 1);
});

test('missing tools never authorize a renderer-supplied command or download link', async () => {
  const opened = [];
  const open = url => opened.push(url);
  const help = dockerHelp({}, 'wrong-engine');
  for (const action of ['download', 'start', 'https://fake.test', 'install'])
    await assert.rejects(helpWithDocker(action, help, open, open));
  await helpWithDocker('guide', help, open, open);
  assert.deepEqual(opened, ['https://docs.docker.com/engine/install/']);
  await assert.rejects(helpWithDocker('guide', dockerHelp({ managed: true }, 'missing'), open));
});

test('Linux asks the native package manager only for missing virtualization tools', async () => {
  const calls = [];
  let complete = false;
  const exists = file => file.endsWith('pkexec') || file.endsWith('apt-get') || complete;
  const packages = virtualization('x64', exists, () => true);
  assert.equal(packages.needsApproval, true);
  const run = async (...args) => { calls.push(args); complete = true; };
  await packages.prepare({ signal, report }, run);
  await packages.prepare({ signal, report }, run);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/usr/bin/pkexec');
  assert.deepEqual(calls[0][1].slice(0, 6), ['--disable-internal-agent', '/usr/bin/apt-get', '--yes', '--no-remove', '--no-upgrade', 'install']);
  assert(calls[0][1].includes('qemu-system-x86'));
  assert(!calls[0][1].some(arg => /usermod|sudo|sh$|docker-desktop/.test(arg)));
  assert.deepEqual(calls[0][2].env, { PATH: '/usr/bin:/bin', LANG: 'C' });
  await assert.rejects(virtualization('arm64', () => true, () => false).prepare({ signal, report }, run), /KVM/);
  assert.equal(calls.length, 1);
});

test('Windows keeps Docker in one dedicated WSL 2 distro and retries a package failure without importing twice', async t => {
  const home = await profile(t);
  const actions = [];
  let tried = false;
  const runtime = wslEngine(home, {
    arch: 'x64', system: home, home,
    async fetchFile(path, release) {
      assert.match(release.url, /^https:\/\/dl-cdn\.alpinelinux\.org\//);
      assert.match(release.sha256, /^[a-f0-9]{64}$/);
      await writeFile(path, gzipSync('fixture'));
    },
    async run(cmd, args) {
      actions.push(args);
      if (args[0] === '-rf') {
        assert(cmd.endsWith('tar.exe'));
        const config = await readFile(join(args[3], 'etc/wsl.conf'), 'utf8');
        assert.match(config, /\[automount\]\nenabled=false/);
        assert.match(config, /\[interop\]\nenabled=false/);
      } else {
        assert(cmd.endsWith('wsl.exe'));
        if (args.includes('/sbin/apk') && !tried) { tried = true; throw Error('simulated network outage'); }
      }
    },
    launch() { assert.fail('Never spawn a second running daemon'); },
  });
  await assert.rejects(runtime.install({ signal, report }), /installing/);
  assert(!runtime.installed());
  await runtime.install({ signal, report });
  await runtime.start({ signal, report });
  assert(runtime.installed());
  const [first] = actions.filter(args => args[0] === '--import');
  assert.match(first[1], /^Tubs-[a-f0-9]{12}$/);
  assert.deepEqual(first.slice(-2), ['--version', '2']);
  assert.equal(actions.filter(args => args[0] === '--import').length, 1);
  const commands = actions.filter(args => args.includes('--exec'));
  assert.equal(commands.length, 3);
  for (const command of commands) assert.deepEqual(command.slice(0, 2), ['--distribution', first[1]]);
  assert.deepEqual(runtime.client.prefix, ['--distribution', first[1], '--user', 'root', '--cd', '/', '--exec', '/usr/bin/docker']);
  assert.deepEqual(commands.at(-1).slice(-5), ['--host', runtime.endpoint, 'info', '--format', '{{.ID}}']);
  assert(!actions.flat().includes('--unregister'));
});

test('WSL feature approval is isolated from the distribution install', async t => {
  const home = await profile(t);
  const actions = [];
  const engine = wslEngine(home, {
    arch: 'arm64', system: home, home,
    async run(cmd, args) { actions.push({ cmd, args }); if (args[0] === '--version') throw Error('missing'); },
    async fetchFile() { assert.fail(); },
  });
  await assert.rejects(engine.install({ signal, report }), /Restart Windows/);
  assert.equal(actions.length, 2);
  assert(actions[1].cmd.endsWith('powershell.exe'));
  assert.match(actions[1].args.at(-1), /--install","--no-distribution/);
  assert(!actions[1].args.at(-1).includes(home));
  assert(!engine.installed());
});

test('cancelling a fresh boot releases the guest and never changes a saved controller', async t => {
  const dir = await profile(t);
  const options = { profile: dir, context: dir, cli: () => assert.fail('cancelled before connecting') };
  let stops = 0;
  for (const existing of [false, true]) {
    const controller = new AbortController();
    const engine = {
      id: 'colima', endpoint: 'unix:///test/docker.sock', installed: () => true,
      async install() {}, async start() { controller.abort(); }, async stop() { stops++; },
    };
    const node = new LocalNode({ ...options, engine });
    if (existing) node.managed = node.record = { endpoint: engine.endpoint, engine: 'local', runtime: 'colima' };
    await assert.rejects(node.setupEngine({ signal: controller.signal, report }), { name: 'AbortError' });
    assert.equal(stops, 1);
    await assert.rejects(readFile(node.selectionFile), { code: 'ENOENT' });
  }
});

test('an unavailable selected toolset never falls back to the default daemon', async t => {
  const dir = await profile(t);
  const engine = { endpoint: 'unix:///private/docker.sock', id: 'colima', installed: () => false };
  await writeFile(join(dir, 'docker-engine.json'), JSON.stringify({ endpoint: engine.endpoint, runtime: 'colima', engine: 'original' }));
  const node = new LocalNode({ profile: dir, context: dir, engine, cli: () => assert.fail('no fallback to system Docker') });
  await assert.rejects(node.check(), { docker: 'missing' });
  assert(!dockerOffer(node, 'missing').installed);
});

test('space checks fail before a download or extraction', async t => {
  const home = await profile(t);
  const engine = vmEngine(home, { os: 'darwin', arch: 'x64', home,
    space: async () => ({ bavail: 1, bsize: 1024 }),
    fetchFile: () => assert.fail('no downloads'), run: () => assert.fail('no commands') });
  await assert.rejects(engine.install({ signal, report }), /6 GB/);
});
