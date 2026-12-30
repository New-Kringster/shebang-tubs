// A deploy that comes up and then fails goes back on its own when asked to
// (onFailure revert), and only then: the same deploy with keep stays put.
// Run: node test/revert-docker.ts (needs Docker, 7z and busybox:1.36; about a
// minute).
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Alerts } from '../src/modules/alerts/alerts.ts';
import { setProjectPrefix } from '../src/override.ts';
import { run } from '../src/run.ts';
import { TubStore } from '../src/store.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-revert-docker-'));
setProjectPrefix('tubdtest-');
await mkdir(path.join(root, '.tubd'), { recursive: true });
const alerts = new Alerts(path.join(root, '.tubd'));
const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [21830, 21839], alerts });
const step = (s: string) => console.log(`- ${s}`);
const src = path.join(root, 'src');
const zipOf = async () => {
  const zip = path.join(root, `upload-${Date.now()}.zip`);
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', zip, '.'], { cwd: src });
  return zip;
};
const compose = (cmd: string) =>
  ['services:', '  web:', '    image: busybox:1.36', `    command: ["sh", "-c", "${cmd}"]`, '    restart: unless-stopped', ''].join('\n');
const good = compose('echo v1 > /tmp/index.html; httpd -f -p 80 -h /tmp');
const bad = compose('sleep 2; exit 4');

try {
  await store.init();
  await mkdir(src, { recursive: true });
  await writeFile(path.join(src, 'tub.yaml'), 'name: backy\npublic: { service: web, port: 80 }\n');

  step('a first version that works');
  await writeFile(path.join(src, 'compose.yaml'), good);
  const first = await store.settle('backy', await store.deploy('backy', await zipOf(), undefined, 'agent'), { wait: true, timeoutMs: 60_000 });
  assert.equal(first.health?.state, 'healthy', JSON.stringify(first.health));

  step('a version that crashes, kept: it stays and says why');
  await writeFile(path.join(src, 'compose.yaml'), bad);
  const kept = await store.settle('backy', await store.deploy('backy', await zipOf(), undefined, 'agent'), { wait: true, timeoutMs: 60_000 });
  assert.equal(kept.health?.state, 'failed');
  assert.equal(kept.reverted, undefined);
  assert.match(await readFile(path.join(root, 'tubs', 'backy', 'compose.yaml'), 'utf8'), /exit 4/);

  step('the same with revert goes back to the version before it');
  await writeFile(path.join(src, 'compose.yaml'), good.replace('v1', 'v2'));
  const v2 = await store.settle('backy', await store.deploy('backy', await zipOf(), undefined, 'agent'), { wait: true, timeoutMs: 60_000 });
  assert.equal(v2.health?.state, 'healthy');
  await writeFile(path.join(src, 'compose.yaml'), bad.replace('exit 4', 'exit 5'));
  const r = await store.settle('backy', await store.deploy('backy', await zipOf(), undefined, 'agent'), { onFailure: 'revert', timeoutMs: 60_000, by: 'agent' });
  assert.equal(r.health?.state, 'failed', JSON.stringify(r.health));
  assert.ok(r.reverted, 'it went back');
  assert.equal(r.reverted.from, r.version);
  assert.match(await readFile(path.join(root, 'tubs', 'backy', 'compose.yaml'), 'utf8'), /v2/);
  const after = await store.waitHealthy('backy', { timeoutMs: 60_000 });
  assert.equal(after.state, 'healthy');
  const hist = (await store.versions('backy', 3)).versions;
  assert.match(hist[0]!.message, /Revert/i, JSON.stringify(hist[0]));
  await new Promise((res) => setTimeout(res, 200));
  const feed = await alerts.get();
  assert.match(feed.recent[0]!.title, /backy failed after its deploy, so it went back to/);

  step('and says so when that version cannot start any more');
  await writeFile(path.join(src, 'compose.yaml'), good.replace('v1', 'v3').replace('["sh", "-c"', '["${SHELL_NAME}", "-c"'));
  await writeFile(path.join(src, '.env'), 'SHELL_NAME=sh\n');
  const v3 = await store.settle('backy', await store.deploy('backy', await zipOf(), undefined, 'agent'), { wait: true, timeoutMs: 60_000 });
  assert.equal(v3.health?.state, 'healthy', JSON.stringify(v3.health));
  await writeFile(path.join(src, 'compose.yaml'), bad.replace('exit 4', 'exit 6'));
  const worse = await store.deploy('backy', await zipOf(), undefined, 'agent');
  await writeFile(path.join(root, 'tubs', 'backy', '.env'), 'SHELL_NAME=gone\n');
  const short = v3.version!.slice(0, 7);
  await assert.rejects(store.settle('backy', worse, { onFailure: 'revert', timeoutMs: 60_000, by: 'agent' }), new RegExp(`^Error: backy failed after its deploy and could not go back to ${short}: [^]*\\. ${short} is in place now, but its deploy failed$`));
  await new Promise((res) => setTimeout(res, 200));
  const open = (await alerts.get()).recent[0]!;
  assert.equal(open.title, `backy failed after its deploy and could not go back to ${short}`);
  console.log('ok');
} finally {
  await store.remove('backy').catch(() => undefined);
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
}
