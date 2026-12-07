// Alerts against real Docker, delivered to a webhook receiver on this machine
// that checks each signature: a deploy whose build fails, a service that
// keeps restarting while the rest of its tub runs, and its recovery after a
// fixed deploy. Run: node test/alerts-docker.ts (needs Docker, 7z and
// busybox:1.36; about a minute).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Alerts, verifySignature } from '../src/alerts.ts';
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
  console.log('ok');
} finally {
  await store.remove('alerty').catch(() => undefined);
  server.close();
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
}
