// Scheduled tasks against real Docker: a task due runs in its service and its
// output is kept, a failing one alerts and its next good run resolves it, one
// switched off waits, and running by hand works either way. Run: node
// test/tasks-docker.ts (needs Docker, 7z and busybox:1.36).
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Alerts } from '../src/modules/alerts/alerts.ts';
import { setProjectPrefix } from '../src/override.ts';
import { run } from '../src/run.ts';
import { TubStore } from '../src/store.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-tasks-docker-'));
setProjectPrefix('tubdtest-');
await mkdir(path.join(root, '.tubd'), { recursive: true });
const alerts = new Alerts(path.join(root, '.tubd'));
const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [21860, 21869], alerts });
const step = (s: string) => console.log(`- ${s}`);
const src = path.join(root, 'src');
const settle = async (tub: string, task: string) => {
  for (let i = 0; i < 50 && (await store.tasks(tub)).tasks.find((t) => t.name === task)?.running; i++) await new Promise((r) => setTimeout(r, 200));
};

try {
  await store.init();
  await mkdir(src, { recursive: true });
  await writeFile(path.join(src, 'tub.yaml'), [
    'name: tasky',
    'tasks:',
    '  - { name: hello, service: app, command: "echo hello from $(hostname) >> /data/log; cat /data/log", schedule: "*/5 * * * *" }',
    '  - { name: flaky, service: app, command: "test -f /data/ok || { echo not yet >&2; exit 3; }", schedule: "@hourly" }',
    '  - { name: slow, service: app, command: [sleep, "30"], schedule: "@daily", timeout: 1 }',
    '',
  ].join('\n'));
  await writeFile(path.join(src, 'compose.yaml'), 'services:\n  app:\n    image: busybox:1.36\n    command: ["sh", "-c", "mkdir -p /data; sleep 3600"]\n');
  const zip = path.join(root, 'up.zip');
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', zip, '.'], { cwd: src });
  await store.deploy('tasky', zip, undefined, 'agent');

  step('due tasks run on their schedule, once a minute at most');
  const tenOClock = new Date('2026-12-07T10:00:00').getTime();
  await store.scheduledTasks(tenOClock - 60_000); // the first tick only sets where it starts
  const started = await store.scheduledTasks(tenOClock);
  assert.deepEqual(started.sort(), ['tasky/flaky', 'tasky/hello']);
  assert.deepEqual(await store.scheduledTasks(tenOClock + 10_000), [], 'not twice in a minute');
  await settle('tasky', 'hello');
  await settle('tasky', 'flaky');
  const view = await store.tasks('tasky');
  const hello = view.tasks.find((t) => t.name === 'hello')!;
  assert.equal(hello.last?.ok, true);
  assert.match(hello.last!.output, /hello from/);
  assert.ok(hello.next, 'it says when it runs next');

  step('a failing task alerts, and its next good run says it is back');
  const flaky = view.tasks.find((t) => t.name === 'flaky')!;
  assert.equal(flaky.last?.ok, false);
  assert.equal(flaky.last?.exitCode, 3);
  assert.match(flaky.last!.output, /not yet/);
  await new Promise((r) => setTimeout(r, 200));
  assert.match((await alerts.get()).recent[0]!.title, /tasky's task flaky failed/);
  await store.exec('tasky', 'app', 'touch /data/ok');
  await store.scheduledTasks(tenOClock + 3600_000);
  await settle('tasky', 'flaky');
  await new Promise((r) => setTimeout(r, 200));
  assert.match((await alerts.get()).recent[0]!.title, /flaky ran again/);

  step('switched off, it waits; by hand it still runs, and a timeout is a failure');
  await store.setTask('tasky', 'hello', false);
  assert.deepEqual(await store.scheduledTasks(tenOClock + 2 * 3600_000), ['tasky/flaky']);
  await settle('tasky', 'flaky');
  assert.equal((await store.runTask('tasky', 'hello', 'agent')).ok, true);
  const slow = await store.runTask('tasky', 'slow', 'agent');
  assert.equal(slow.ok, false);
  assert.equal(slow.timedOut, true);
  await assert.rejects(store.runTask('tasky', 'nope'), /no task named nope/);

  step('the switch outlasts a deploy');
  await store.deploy('tasky', zip, undefined, 'agent');
  assert.equal((await store.tasks('tasky')).tasks.find((t) => t.name === 'hello')!.on, false);
  console.log('ok');
} finally {
  await store.remove('tasky').catch(() => undefined);
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
}
