// Optional integration test. A local image supplies the heavy toolchain.
// Overlay the working sources, with no Docker socket or external network.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '../tubd/node_modules/playwright-core/index.mjs';
import { install } from './install.mjs';
import { begin } from './desktop.mjs';
import { createInterface } from 'node:readline';
import { secret } from './transport.mjs';

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const base = 'shebang-tubs/tubd:0.55.3';

for (const mode of ['browser', 'desktop-local', 'website-local', 'desktop-connect', 'website-connect']) test('disposable Compose install and ' + mode + ' setup', { timeout: 100000 }, async t => {
  docker('image', 'inspect', base, '--format', '{{.Id}}');
  const checkout = await mkdtemp(join(tmpdir(), 'tubs-bootstrap-'));
  const project = 's-' + process.pid + '-' + mode;
  const dir = join(checkout, 'state');
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  probe.close();
  const origin = 'http://127.0.0.1:' + port;
  const out = [], print = s => out.push(s);
  const config = { project, checkout, port, dir, print, lan: ['127.0.0.1'] };
  let desktop, child;
  t.after(async () => {
    if (child && child.exitCode === null && !child.signalCode) {
      try { process.kill(-child.pid, 'SIGTERM'); } catch {}
    }
    await desktop?.cancel();
    const container = docker('ps', '-aq', '--filter', 'label=com.docker.compose.project=' + project);
    if (container) {
      const image = docker('inspect', '-f', '{{.Config.Image}}', container);
      docker('rm', '-f', container);
      if (image.startsWith('shebang-tubs/setup:')) docker('image', 'rm', image);
    }
    const network = docker('network', 'ls', '-q', '--filter', 'label=com.docker.compose.project=' + project);
    if (network) docker('network', 'rm', network);
    await rm(checkout, { force: true, recursive: true });
  });
  for (const folder of ['tubd/src', 'tubd/web', 'mesh/src', 'setup']) await cp(new URL('../' + folder, import.meta.url), join(checkout, folder), { recursive: true });
  // The pinned toolchain image predates the fleet proxy. Use the same
  // installed WS package as the current controller without network access.
  await cp(new URL('../tubd/node_modules/ws/', import.meta.url), join(checkout, 'tubd/node_modules/ws'), { recursive: true });
  await writeFile(join(checkout, 'tubd/offline.mjs'), `import { Socket } from 'node:net';
Socket.prototype.connect = () => { throw Error('No outbound network in this test.'); };
`);
  await writeFile(join(checkout, 'Dockerfile'), 'FROM ' + base + '\nCOPY tubd /opt/tubd\nCOPY mesh /opt/mesh\n');
  await writeFile(join(checkout, 'compose.yaml'), `services:
  tubd:
    build: .
    user: "${process.getuid()}:${process.getgid()}"
    environment:
      TUBD_DIR: \${TUBD_DIR}
      TUBD_SERVICES_URL: "off"
      NODE_OPTIONS: "--import=/opt/tubd/offline.mjs"
      TUBD_PROJECT_PREFIX: \${TUBD_PROJECT_PREFIX}
    volumes:
      - "\${TUBD_DIR}:\${TUBD_DIR}"
    ports:
      - "\${TUBD_BIND}:\${TUBD_PORT}:7070"
`);
  const paired = Promise.withResolvers(), found = Promise.withResolvers();
  const [source, route] = mode.split('-');
  if (route === 'connect') {
    const { createPublicHandler } = await import('../../shebang-services/src/public-api.ts');
    const { listen, makeServices, FakeSherlock } = await import('../../shebang-services/test/fakes.ts');
    const f = await makeServices({ beta: false });
    const sherlock = Object.assign(new FakeSherlock(), { instanceOwner: async token => token === 'valid-user' ? 'alice' : '' });
    const pub = await listen(createPublicHandler({ services: f.services, sherlock, publicUrl: 'https://example.invalid' }));
    t.after(async () => { await pub.close(); await rm(f.dir, { recursive: true, force: true }); });
    config.servicesUrl = pub.url;
    config.lan = []; // no setup sockets, multicast or manual route
  }
  if (mode !== 'browser') {
    desktop = await begin({ source, mode: route, lan: config.lan, servicesUrl: config.servicesUrl, accessToken: 'valid-user',
      onState: e => { if (e.state === 'paired') paired.resolve(e); if (e.state === 'found') found.resolve(e); } });
    if (source === 'desktop') {
      assert.ok(desktop.command.endsWith('node setup/install.mjs --invitation'));
      await assert.rejects(desktop.enterCode('0000 0000'));
    } else assert.equal(desktop.command, undefined);
  }
  // Feed the exact command through stdin, without credentials in ps or logs.
  child = spawn('/bin/sh', ['-s'], { cwd: checkout, detached: true, env: {
    PATH: process.env.PATH, HOME: process.env.HOME, TUBD_PORT: String(port), TUBD_DIR: dir,
    TUBS_SETUP_PROJECT: project, TUBS_SETUP_LAN: config.lan[0] ?? 'off', TUBS_SETUP_CONNECT: config.servicesUrl,
  } });
  child.stderr.on('data', () => {});
  const done = once(child, 'exit');
  const lines = createInterface({ input: child.stdout });
  const ready = Promise.withResolvers();
  lines.on('line', line => {
    print(line);
    if (line.startsWith(source === 'desktop' ? 'Waiting for' : 'To replace an expired link')) ready.resolve(true);
  });
  child.stdin.end((desktop?.command ?? 'node setup/install.mjs') + '\n');
  assert.equal(await Promise.race([ready.promise, done.then(() => false)]), true, 'installer exited early');
  const addresses = () => out.filter(s => s.startsWith('Desktop manual address ')).map(s => s.split(' ').at(-1));
  const container = docker('ps', '-q', '--filter', 'label=com.docker.compose.project=' + project);
  assert.match(docker('port', container, '7070'), /^127\.0\.0\.1:/);
  async function restart() {
    docker('restart', '-t', '1', container);
    for (let i = 0; i < 40; i++) {
      if ((await fetch(origin + '/health').catch(() => null))?.ok) return;
      await delay(250);
    }
    assert.fail('tubd did not restart');
  }
  const credentials = { username: 'owner', password: secret() };
  const post = (path, data) => fetch(origin + path, { method: 'POST', headers: { 'x-tubd-csrf': '1' }, body: JSON.stringify(data) });
  const link = out.find(s => s.includes('/_setup#'))?.split(' ').at(-1);
  const proof = link?.split('#')[1] ?? secret();
  const code = out.find(s => s.startsWith('Setup code '))?.slice(11, 20);
  if (source === 'desktop') {
    assert.equal(code, undefined);
    assert.equal(link, undefined);
    await assert.rejects(install({ ...config, renew: true }), /original installation method/);
  } else {
    assert.match(code, /^\d{4} \d{4}$/);
    assert.ok(!link.includes(code.replace(' ', '')));
    assert.equal((await post('/v1/bootstrap/browser', { proof })).status, 403);
  }
  assert.equal((await post('/v1/setup', credentials)).status, 403);
  assert.equal((await post('/v1/bootstrap', { proof, op: 'check' })).status, 403);
  assert.equal((await post('/v1/bootstrap/browser', { proof: secret() })).status, 403);
  assert.ok(!docker('logs', container).includes(proof));
  if (mode === 'browser') {
    await restart();
    assert.equal((await post('/v1/setup', credentials)).status, 403);
    const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-background-networking'] });
    try {
      const page = await browser.newPage();
      const requests = [];
      page.on('request', req => requests.push(new URL(req.url()).pathname));
      await page.route('**/*', r => r.request().url().startsWith(origin + '/') ? r.continue() : r.abort());
      await page.goto(link);
      await page.locator('#code').waitFor({ timeout: 3000 });
      assert.equal(page.url(), origin + '/_setup');
      assert.equal(await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.fonts].some(font => font.family.includes('Archivo') && font.status === 'loaded') &&
          getComputedStyle(document.querySelector('.brand-s'), '::after').backgroundImage.includes('data:image/svg+xml');
      }), true);
      for (const [name, width, height] of [['desktop', 1440, 900], ['narrow', 320, 568], ['mobile', 390, 844]]) {
        await page.setViewportSize({ width, height });
        assert.ok(await page.locator('#tubbie').isVisible() && await page.locator('#cap').isVisible());
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (process.env.SETUP_SHOTS) await page.screenshot({ path: join(process.env.SETUP_SHOTS, 'setup-' + name + '.png') });
      }
      await page.locator('#code').fill('123');
      await page.getByText('Continue', { exact: true }).click();
      await page.getByText('Enter all eight digits.').waitFor({ timeout: 3000 });
      assert.deepEqual(requests, ['/_setup']);
      await page.locator('#code').fill(code === '0000 0000' ? '1111 1111' : '0000 0000');
      await page.getByText('Continue', { exact: true }).click();
      await page.getByText(/Check the code/).waitFor({ timeout: 3000 });
      assert.deepEqual(requests, ['/_setup', '/v1/bootstrap/browser']);
      assert.ok(await page.locator('#code[aria-invalid=true]:focus').isVisible());
      if (process.env.SETUP_SHOTS) await page.screenshot({ path: join(process.env.SETUP_SHOTS, 'setup-retry.png') });
      assert.equal((await post('/v1/setup', credentials)).status, 403);
      await page.locator('#code').fill(code);
      await page.getByText('Continue', { exact: true }).click();
      await page.locator('[name=username]').fill(credentials.username, { timeout: 5000 });
      assert.equal(page.url(), origin + '/');
      await page.locator('[name=password]').fill(credentials.password);
      await page.locator('[name=again]').fill(credentials.password);
      await page.getByText('Create account', { exact: true }).click();
      await page.waitForURL('**/#/welcome**', { timeout: 8000 });
    } finally { await browser.close(); }
  } else {
    if (source === 'website') {
      if (route === 'local') {
        assert.ok(await Promise.race([found.promise, delay(5000, null, { ref: false })]));
        await assert.rejects(desktop.finish(credentials));
        await desktop.connectAddress(addresses()[0]);
      }
      const wrong = code === '0000 0000' ? '1111 1111' : '0000 0000';
      await assert.rejects(desktop.enterCode(wrong));
      await assert.rejects(desktop.finish(credentials));
      await desktop.enterCode(code);
    }
    const match = await Promise.race([paired.promise, delay(9000, null, { ref: false })]);
    assert.ok(match, 'automatic verification');
    assert.equal(match.address, route === 'local' ? addresses()[0] : 'connect');
    if (route === 'connect') assert.deepEqual(addresses(), []);
    assert.deepEqual(await desktop.finish({ ...credentials, name: 'test-machine' }), { ready: true, name: 'test-machine', username: credentials.username });
  }
  assert.equal((await done)[0], 0);
  const ownerFile = join(dir, '.tubd/owner.json');
  const owner = await readFile(ownerFile, 'utf8');
  await assert.rejects(install(config), /Add existing/);
  await assert.rejects(install({ ...config, renew: true }), /Add existing/);
  assert.equal(await readFile(ownerFile, 'utf8'), owner);
  await restart();
  assert.equal((await post('/v1/session', credentials)).status, 200);
  assert.equal((await (await fetch(origin + '/v1/setup')).json()).needed, false);
  assert.ok(!(await post('/v1/bootstrap/browser', { proof })).ok);
  if (mode !== 'browser') {
    assert.equal(JSON.parse(await readFile(join(dir, '.tubd/services-consent.json'))).agreed, false);
    assert.ok(await readFile(join(dir, '.tubd/onboarded'), 'utf8'));
  }
});
