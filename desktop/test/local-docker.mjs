// Optional integration test. Creates and removes an isolated Desktop profile,
// its Docker resources, a Compose workload and on Docker Desktop two sites.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { zipSync } from 'fflate';
import { LocalNode } from '../src/local-node.mjs';
import { disposableEngine } from './engine-fixture.mjs';
import { createSite, inspect } from '../src/project.mjs';

const profile = await mkdtemp(join(tmpdir(), 'tubs-desktop-live-'));
const context = resolve(process.argv[2] ?? '.runtime/server');
const config = { profile, context, progress: title => console.log(title) };
const managed = process.argv.includes('--managed') && disposableEngine(profile);
let node = new LocalNode(config);
let token;
async function call(path, method = 'GET', body) {
  const response = await fetch(node.origin + '/v1/' + path, {
    method, body, redirect: 'error', signal: AbortSignal.timeout(90000),
    headers: { cookie: 'tubd_session=' + token, 'x-tubd-csrf': '1', 'content-type': 'application/zip' },
  });
  if (!response.ok) throw Error(method + ' ' + path + ' failed (' + response.status + ') ' + (await response.text()).slice(0, 400));
  return response.json();
}
// A running container in Docker Desktop's VM doesn't guarantee a working
// link on the computer. Compare the actual page with the reviewed preview.
async function desktopSites() {
  const names = ['desktop-blog', 'desktop-docs'];
  const pages = new Map();
  async function checkPage(name) {
    const { url, html } = pages.get(name);
    for (let i = 0; i < 30; i++) {
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(1200) }).catch(() => undefined);
      if (response?.ok && await response.text() === html) return;
      await delay(250);
    }
    assert.fail(name + ' did not match its preview at ' + url);
  }
  try {
    for (const name of names) {
      const project = await inspect(await createSite(profile, name));
      const html = await project.respond('https://preview.invalid/').text();
      assert(html.includes('<h1>' + name + '</h1>'));
      await call('tubs/' + name, 'PUT', project.archive());
      const site = (await call('tubs')).find(t => t.name === name);
      assert(site.port >= 22000 && site.port <= 22999);
      assert.equal(site.url, 'http://localhost:' + site.port);
      pages.set(name, { url: site.url, html });
      await checkPage(name);
    }
    await checkPage(names[0]);
    await call('tubs/' + names[1] + '/stop', 'POST');
    await checkPage(names[0]);
    await call('tubs/' + names[1] + '/start', 'POST');
    for (const name of names) await checkPage(name);
    console.log('Both Develop sites matched their previews at their desktop URLs across a stop and restart');
  } finally {
    for (const name of names) {
      await call('tubs/' + name + '?confirm=' + name, 'DELETE').catch(e => {
        if (!e.message.includes('(404)')) throw e;
      });
    }
  }
}
try {
  if (managed) await node.setupEngine({ signal: new AbortController().signal, report: config.progress });
  const { origin, desktop } = await node.provision('sunny-tubs');
  assert(desktop);
  assert(!origin.endsWith(':7070'));
  assert.equal((await fetch(origin + '/v1/instance')).status, 401);
  ({ token } = await node.login());
  const info = await call('instance');
  assert.equal(info.name, 'sunny-tubs');
  assert.equal(info.onboarded, false);
  const renewal = await call('session/renew', 'POST');
  assert(renewal.seconds > 29 * 86400 && renewal.seconds <= 30 * 86400);
  await call('onboarding', 'POST');
  assert.equal((await call('instance')).onboarded, true);
  assert.equal(info.services.agreed, false);
  assert.equal(info.directoryId, undefined);
  assert.equal(info.connectAvailable, true);
  const wrong = new LocalNode(config);
  await wrong.connect();
  wrong.record.proof = 'x'.repeat(43);
  await assert.rejects(wrong.login());
  assert.equal((await call('tubs')).length, 0);
  console.log('Profile-bound owner and local-only dashboard verified');
  const compose = 'services:\n  notes:\n    image: alpine:3\n    command: ["sh", "-c", "touch /state/ready && sleep 600"]\n    volumes: [state:/state]\nvolumes:\n  state:\n';
  await call('tubs/notes', 'PUT', zipSync({ 'compose.yaml': Buffer.from(compose) }));
  for (let n = 0; n < 45; n++) {
    const [tub] = await call('tubs');
    if (tub?.services?.some(s => s.state === 'running')) break;
    await delay(500);
  }
  const [tub] = await call('tubs');
  assert(tub.services.some(s => s.state === 'running'));
  const project = 'desk-' + node.record.key.slice(0, 12) + '-notes';
  const app = await node.run(['ps', '-q', '--filter', 'label=com.docker.compose.project=' + project]);
  assert.match(app, /^[a-f0-9]{12}$/);
  await node.run(['exec', app, 'test', '-f', '/state/ready']);
  console.log('Deployed a real Compose tub with a working persistent mount');
  const container = node.record.container;
  await node.stop();
  node = new LocalNode(config);
  assert((await node.check()).stopped);
  await node.start();
  assert.equal(node.record.container, container);
  assert.equal(node.origin, origin);
  assert.equal((await call('tubs'))[0].name, 'notes');
  assert.equal((await call('instance')).services.agreed, false);
  await node.run(['exec', app, 'test', '-f', '/state/ready']);
  console.log('Reopened the same server, owner, data and live tub');
  const build = node.build;
  const original = node.record.image;
  // Docker Desktop's BuildKit treats FROM sha256:<id> as a registry
  // reference. Give the real controller build a distinct local label.
  const next = await node.run(['build', '--quiet', '--label', 'tubs.test=updated', '.'], { cwd: context, timeout: 90000 });
  assert.notEqual(next, original);
  node.build = async () => next;
  node.record.version = '0'.repeat(64);
  node.save();
  const start = node.start;
  node.start = async () => { throw Error('Simulated startup failure'); };
  await assert.rejects(node.update(), /previous dashboard/);
  assert.equal(node.record.container, container);
  assert.equal(node.record.pending, undefined);
  node.start = start;
  await node.start();
  assert.equal((await call('instance')).name, 'sunny-tubs');
  assert.equal(node.updateAvailable, true);
  await node.update();
  assert.equal(node.updateAvailable, false);
  assert.notEqual(node.record.container, container);
  assert.equal(node.record.image, next);
  assert.equal(node.origin, origin);
  assert.equal((await call('tubs'))[0].name, 'notes');
  await node.run(['exec', app, 'test', '-f', '/state/ready']);
  console.log('Failed update rolled back. Successful update retained the owner, address, data and live tub');
  node.build = build;
  await node.stop();
  await node.run(['rm', node.record.container]);
  const missing = new LocalNode(config);
  assert.equal((await missing.check()).repair, true);
  await missing.provision('sunny-tubs');
  node = missing;
  assert.equal(node.origin, origin);
  assert.equal((await call('instance')).name, 'sunny-tubs');
  assert.equal((await call('tubs'))[0].name, 'notes');
  await node.run(['exec', app, 'test', '-f', '/state/ready']);
  console.log('Restored a deleted dashboard over the original private volume');
  await call('tubs/notes?confirm=notes', 'DELETE');
  if (node.virtualized) await desktopSites();
} finally {
  const r = node.record;
  if (r && node.run && !managed) {
    const project = 'desk-' + r.key.slice(0, 12) + '-notes';
    // A failure before the API delete can leave a stopped service and its
    // named volume. Scope cleanup to this temporary profile's Compose label.
    for (const [kind, args] of [['container', ['rm', '-f']], ['network', ['network', 'rm']], ['volume', ['volume', 'rm']]]) {
      const ids = await node.run([kind, 'ls', kind === 'container' ? '-aq' : '-q', '--filter', 'label=com.docker.compose.project=' + project]);
      if (ids) await node.run([...args, ...ids.split('\n')]).catch(() => {});
    }
    const ids = await node.run(['ps', '-aq', '--filter', 'label=pro.shebang.tubs.desktop=' + r.key]);
    for (const id of ids.split('\n').filter(Boolean)) {
      const controller = await node.inspect('container', id);
      if (controller?.Config.Labels?.['pro.shebang.tubs.desktop'] === r.key)
        await node.run(['rm', '-f', controller.Id]);
    }
    const volume = await node.inspect('volume', node.resource);
    if (volume?.Labels?.['pro.shebang.tubs.desktop'] === r.key)
      await node.run(['volume', 'rm', node.resource]);
  }
  if (managed) await managed.remove();
  await rm(profile, { recursive: true, force: true });
}
