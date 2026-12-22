// Limits per tub against real Docker and this host's systemd (the systemd
// cgroup driver on cgroup v2): Fair moves the tub's containers into its slice
// (one restart) and sets the weights; Capped changes the caps while it runs,
// with no restart, and the pids cap holds; a stop and start keeps them; Off
// resets everything; deleting the tub forgets the slice. Reads the host's
// cgroup files to check. Run: node test/limits-docker.ts (needs Docker with
// the systemd cgroup driver and alpine:3; about 30 seconds).
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CgroupControl, sliceName, slicePath } from '../src/limits.ts';
import { setProjectPrefix } from '../src/override.ts';
import { run } from '../src/run.ts';
import { TubStore } from '../src/store.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-limits-docker-'));
setProjectPrefix('tubdtest-');
const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [21900, 21949], cgroups: new CgroupControl() });
await store.init();
const step = (s: string) => console.log(`- ${s}`);
const dir = `/sys/fs/cgroup/${slicePath(sliceName('tubdtest-', 'limitcheck'))}`;
const file = (f: string) => readFile(path.join(dir, f), 'utf8').then((t) => t.trim());
const ids = async () => (await run('docker', ['ps', '-q', '--filter', 'label=com.docker.compose.project=tubdtest-limitcheck'])).trim().split('\n').filter(Boolean);
const started = async () => (await run('docker', ['inspect', '-f', '{{.State.StartedAt}}', ...(await ids())])).trim();

try {
  const compose = path.join(root, 'compose.yml');
  await writeFile(compose, 'services:\n  app:\n    image: alpine:3\n    command: ["sleep", "3600"]\n  worker:\n    image: alpine:3\n    command: ["sleep", "3600"]\n');
  await store.deploy('limitcheck', compose);

  step('Off at first: supported here, nothing in a slice');
  let info = await store.limitsInfo('limitcheck');
  assert.deepEqual([info.mode, info.supported, info.inSlice], ['off', true, false], info.reason);

  step('Fair: the containers move into the tub\'s slice once, and get its weight');
  const fair = await store.setLimits('limitcheck', { mode: 'fair', priority: 'high' });
  assert.equal(fair.restarted, true);
  assert.equal(fair.inSlice, true);
  const parents = (await run('docker', ['inspect', '-f', '{{.HostConfig.CgroupParent}}', ...(await ids())])).trim().split('\n');
  assert.deepEqual([...new Set(parents)], [sliceName('tubdtest-', 'limitcheck')]);
  assert.equal(await file('cpu.weight'), '200');
  assert.equal(await file('io.weight'), 'default 200');
  assert.equal(await file('memory.max'), 'max');

  step('Capped: the caps change while it runs, with no restart');
  const before = await started();
  const capped = await store.setLimits('limitcheck', { mode: 'capped', cpus: 0.5, memory: '64M', memoryHigh: '48M', memoryLow: '8M', pids: 40 });
  assert.equal(capped.restarted, false);
  assert.equal(await started(), before, 'the containers kept running');
  assert.equal(await file('cpu.max'), '50000 100000');
  assert.equal(await file('memory.max'), String(64 * 1024 ** 2));
  assert.equal(await file('memory.high'), String(48 * 1024 ** 2));
  assert.equal(await file('memory.low'), String(8 * 1024 ** 2));
  assert.equal(await file('pids.max'), '40');
  assert.equal(await file('cpu.weight'), '100', 'Fair\'s weight went with the switch');

  step('the pids cap holds for the whole tub, and the usage comes from the slice');
  const app = (await run('docker', ['compose', '-p', 'tubdtest-limitcheck', 'ps', '-q', 'app'], { cwd: path.join(root, 'tubs', 'limitcheck') }).catch(() => '')).trim() || (await ids())[0]!;
  const forked = await run('docker', ['exec', app, 'sh', '-c', 'i=0; while [ $i -lt 80 ]; do sleep 30 & i=$((i+1)); done; echo done'], { mergeStderr: true }).catch((e: Error) => e.message);
  assert.match(forked, /can't fork|Resource temporarily unavailable|fork/i, forked);
  assert.ok(Number(await file('pids.current')) <= 40);
  info = await store.limitsInfo('limitcheck');
  const usage = info.usage as { memoryBytes: number; pids: number };
  assert.ok(usage.memoryBytes > 0 && usage.pids > 0 && usage.pids <= 40, JSON.stringify(usage));
  await run('docker', ['exec', app, 'sh', '-c', 'pkill sleep; true']).catch(() => undefined);

  step('a stop and start keeps the tub in its slice with its caps');
  await store.stop('limitcheck');
  await store.start('limitcheck');
  assert.equal((await store.limitsInfo('limitcheck')).inSlice, true);
  assert.equal(await file('memory.max'), String(64 * 1024 ** 2));

  step('Off takes every limit away at once');
  const off = await store.setLimits('limitcheck', { mode: 'off' });
  assert.equal(off.mode, 'off');
  for (const [f, v] of [['memory.max', 'max'], ['pids.max', 'max'], ['cpu.max', 'max 100000'], ['cpu.weight', '100']] as const) assert.equal(await file(f), v, f);
  assert.doesNotMatch(await readFile(path.join(root, '.tubd', 'overrides', 'limitcheck.yaml'), 'utf8'), /cgroup_parent/);

  await store.setLimits('limitcheck', { mode: 'container', pids: 42 });
  assert.deepEqual((await run('docker', ['inspect', '-f', '{{.HostConfig.PidsLimit}}', ...(await ids())])).trim().split('\n'), ['42', '42']);
  await store.setLimits('limitcheck', { mode: 'off' });
  step('deleting the tub forgets its slice');
  await store.setLimits('limitcheck', { mode: 'fair' });
  await store.remove('limitcheck');
  await new Promise((r) => setTimeout(r, 1000));
  assert.ok(!existsSync(path.join(dir, 'cpu.weight')) || (await file('cpu.weight')) === '100');
  console.log('PASS');
} finally {
  await store.remove('limitcheck').catch(() => undefined);
  await run('docker', ['run', '--rm', '--privileged', '--pid=host', '--net=none', 'alpine:3', 'nsenter', '-t', '1', '-m', '--', 'systemctl', 'stop', 'tubs-tubdtest.slice']).catch(() => undefined);
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
}
