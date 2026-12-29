// Alerts against real Docker, delivered to a webhook receiver on this machine
// that checks each signature: a deploy whose build fails, a service that
// keeps restarting while the rest of its tub runs, and its recovery after a
// fixed deploy; usage recorded against a memory limit, and a container
// killed for running out of memory. Run: node test/alerts-docker.ts (needs Docker, 7z and
// busybox:1.36; about a minute).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Alerts, verifySignature } from '../src/modules/alerts/alerts.ts';
import { setProjectPrefix } from '../src/override.ts';
import { run } from '../src/run.ts';
import { TubStore } from '../src/store.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-alerts-docker-'));
setProjectPrefix('tubdtest-');
await mkdir(path.join(root, '.tubd'), { recursive: true });
const alerts = new Alerts(path.join(root, '.tubd'));
const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [21820, 21829], alerts });
const step = (s: string) => console.log(`- ${s}`);
const received: { event: string; title: string; ok: boolean }[] = [];
let secret = '';
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c: Buffer) => (body += c));
  req.on('end', () => {
    const a = JSON.parse(body) as { event: string; title: string };
    received.push({ event: a.event, title: a.title, ok: verifySignature(secret, body, String(req.headers['x-tubs-signature'])) });
    res.end();
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
const src = path.join(root, 'src');
const zipOf = async () => {
  const zip = path.join(root, `upload-${Date.now()}.zip`);
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', zip, '.'], { cwd: src });
  return zip;
};
const compose = (worker: string) =>
  ['services:', '  web:', '    image: busybox:1.36', '    command: ["httpd", "-f", "-p", "80"]', '  worker:', '    image: busybox:1.36', `    command: ["sh", "-c", "${worker}"]`, '    restart: unless-stopped', ''].join('\n');

try {
  await store.init();
  secret = (await alerts.addChannel({ url })).secret;
  await mkdir(src, { recursive: true });
  await writeFile(path.join(src, 'tub.yaml'), 'name: alerty\npublic: { service: web, port: 80 }\n');

  step('a build that fails alerts');
  await writeFile(path.join(src, 'compose.yaml'), 'services:\n  web:\n    build: .\n');
  await writeFile(path.join(src, 'Dockerfile'), 'FROM busybox:1.36\nRUN exit 3\n');
  await assert.rejects(store.deploy('alerty', await zipOf(), undefined, 'agent'));
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(received.map((r) => [r.event, r.ok]), [['deploy.failed', true]]);
  assert.match(received[0]!.title, /alerty would not deploy/);

  step('a service that keeps restarting alerts once');
  await rm(path.join(src, 'Dockerfile'));
  await writeFile(path.join(src, 'compose.yaml'), compose('sleep 1; exit 2'));
  await store.deploy('alerty', await zipOf(), undefined, 'agent');
  await new Promise((r) => setTimeout(r, 4000));
  await store.watch();
  await store.watch();
  const down = received.filter((r) => r.event === 'tub.unhealthy');
  assert.equal(down.length, 1, JSON.stringify(received));
  assert.match(down[0]!.title, /alerty: worker (keeps restarting|stopped with exit code 2)/);
  assert.ok(down[0]!.ok);

  step('fixed, it says it is back');
  await writeFile(path.join(src, 'compose.yaml'), compose('sleep 3600'));
  await store.deploy('alerty', await zipOf(), undefined, 'agent');
  await new Promise((r) => setTimeout(r, 1500));
  await store.watch();
  const back = received.filter((r) => r.event === 'tub.recovered');
  assert.equal(back.length, 1, JSON.stringify(received));
  assert.match(back[0]!.title, /worker is running again/);
  const feed = await alerts.get();
  assert.deepEqual(feed.recent.map((a) => a.event).slice(0, 3), ['tub.recovered', 'tub.unhealthy', 'deploy.failed']);

  step('usage is recorded, with memory pressure against a limit of its own');
  await writeFile(path.join(src, 'compose.yaml'), [
    'services:', '  web:', '    image: busybox:1.36', '    command: ["httpd", "-f", "-p", "80"]',
    '  worker:', '    image: busybox:1.36', '    command: ["sleep", "3600"]', '    mem_limit: 64m', '',
  ].join('\n'));
  await store.deploy('alerty', await zipOf(), undefined, 'agent');
  await store.metrics!.sample();
  await new Promise((r) => setTimeout(r, 1000));
  await store.metrics!.sample();
  const use = await store.usage('alerty', '5m');
  assert.ok(use.at.length >= 1, JSON.stringify(use));
  assert.ok(use.memoryBytes.every((b) => b > 0), JSON.stringify(use));
  assert.ok(use.memoryPercent.every((p) => p !== null && p >= 0 && p < 50), `the worker against its 64m: ${JSON.stringify(use.memoryPercent)}`);
  const machine = await store.usage(null, '5m');
  assert.ok(machine.memoryTotalBytes! > 0 && machine.cpuPercent.length >= 1);

  step('a container killed for running out of memory alerts');
  store.startEvents();
  await new Promise((r) => setTimeout(r, 1000));
  await writeFile(path.join(src, 'compose.yaml'), [
    'services:', '  web:', '    image: busybox:1.36', '    command: ["httpd", "-f", "-p", "80"]',
    '  hog:', '    image: busybox:1.36', '    command: ["sh", "-c", "sleep 2; x=$$(head -c 200m /dev/zero | tr \'\\\\0\' a); sleep 3600"]', '    mem_limit: 32m', '    memswap_limit: 32m', '',
  ].join('\n'));
  await store.deploy('alerty', await zipOf(), undefined, 'agent');
  for (let i = 0; i < 30 && !received.some((r) => r.event === 'tub.oom'); i++) await new Promise((r) => setTimeout(r, 1000));
  const oom = received.filter((r) => r.event === 'tub.oom');
  assert.equal(oom.length, 1, JSON.stringify(received));
  assert.equal(oom[0]!.title, 'alerty: hog ran out of memory and was killed');
  assert.ok(oom[0]!.ok);
  console.log('ok');
} finally {
  store.stopEvents();
  await store.remove('alerty').catch(() => undefined);
  server.close();
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
}
