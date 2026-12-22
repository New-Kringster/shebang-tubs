// The console and the host tools against real Docker: deploys a plain compose
// file (one service that prints a few lines and waits, one named volume),
// reads its boot log, opens a terminal through the Docker Engine API, runs a
// command, resizes it and exits; a service that is not running refuses one.
// Then waits for it to be healthy, follows its logs, pauses, resumes, stops it
// while paused, reads stats and the images to clean up, and waits for a tub
// that crashes. Also checks the named volume lands in the tub folder. Run:
// node test/console-docker.ts (needs Docker, alpine:3 and traefik/whoami; about a minute).
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setProjectPrefix } from '../src/override.ts';
import { TubStore } from '../src/store.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-console-docker-'));
setProjectPrefix('tubdtest-');
const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [21950, 21999] });
await store.init();
const step = (s: string) => console.log(`- ${s}`);

try {
  step('a plain compose file deploys, its named volume in the tub folder');
  const file = path.join(root, 'compose.yml');
  await writeFile(file, [
    'services:',
    '  app:',
    '    image: alpine:3',
    '    command: ["sh", "-c", "echo booting; echo ready on 8080; touch /state/here; sleep 3600"]',
    '    volumes: [state:/state]',
    '  noshell:',
    '    image: traefik/whoami',
    '  once:',
    '    image: alpine:3',
    '    command: ["sh", "-c", "echo migrated"]',
    'volumes:',
    '  state:',
    '',
  ].join('\n'));
  const r = await store.deploy('consolecheck', file);
  assert.equal(r.created, true);
  assert.match(r.warnings.map((w) => w.message).join('\n'), /no tub.yaml/);

  step('the boot log has every service since the start, in time order');
  let boot = await store.bootLog('consolecheck');
  for (let i = 0; i < 30 && !boot.lines.some((l) => l.text.includes('ready')); i++) {
    await new Promise((res) => setTimeout(res, 300));
    boot = await store.bootLog('consolecheck');
  }
  assert.ok(boot.since, 'it knows when the tub started');
  const texts = boot.lines.map((l) => `${l.service}: ${l.text}`);
  assert.ok(texts.includes('app: booting') && texts.includes('app: ready on 8080'), texts.join('\n'));
  assert.ok(texts.includes('once: migrated'), texts.join('\n'));
  assert.ok(texts.indexOf('app: booting') < texts.indexOf('app: ready on 8080'));
  assert.deepEqual(boot.lines.map((l) => l.at), [...boot.lines.map((l) => l.at)].sort());
  assert.ok(existsSync(path.join(root, 'tubs', 'consolecheck', 'data', 'volumes', 'state', 'here')), 'the named volume is in the tub folder');

  step('a terminal runs a command with a TTY, resizes and exits');
  const t = await store.openTerminal('consolecheck', 'app', { cols: 90, rows: 20 });
  let out = '';
  t.stream.on('data', (d: Buffer) => (out += d.toString()));
  const until = async (re: RegExp) => {
    for (let i = 0; i < 50 && !re.test(out); i++) await new Promise((res) => setTimeout(res, 100));
    assert.match(out, re);
  };
  t.stream.write('echo $((6*7)) && stty size\r');
  await until(/42\r?\n20 90/);
  await t.resize(120, 33);
  t.stream.write('stty size\r');
  await until(/33 120/);
  t.stream.write('exit 3\r');
  await new Promise((res) => t.stream.once('close', res));
  assert.equal(await t.exitCode(), 3);

  step('the check before a terminal: a shell is there; an image without one says so');
  assert.deepEqual(await store.terminalCheck('consolecheck', 'app'), { ok: true });
  assert.match((await store.terminalCheck('consolecheck', 'noshell')).reason ?? '', /no shell \(\/bin\/sh\)/);
  step('a service that is not running, or not there, refuses a terminal');
  assert.match((await store.terminalCheck('consolecheck', 'once')).reason ?? '', /not running/);
  await assert.rejects(store.openTerminal('consolecheck', 'once', { cols: 80, rows: 24 }), /not running/);
  await assert.rejects(store.openTerminal('consolecheck', 'nope', { cols: 80, rows: 24 }), /no service named nope/);

  step('deploy --wait: healthy once every service runs (a one-shot that finished counts) and stays so');
  const ok = await store.waitHealthy('consolecheck', { timeoutMs: 60_000, settleMs: 2000 });
  assert.equal(ok.state, 'healthy', JSON.stringify(ok));

  step('logs --follow streams new lines until stopped');
  const f = await store.followLogs('consolecheck', 'app', 5);
  let followed = '';
  f.stream.on('data', (d: Buffer) => (followed += d.toString()));
  for (let i = 0; i < 50 && !followed.includes('ready on 8080'); i++) await new Promise((res) => setTimeout(res, 100));
  assert.match(followed, /ready on 8080/);
  f.stop();

  step('pause freezes the tub, resume carries on, and a paused tub still stops');
  let info = await store.power('consolecheck', 'paused');
  assert.ok(info.services.filter((x) => x.service !== 'once').every((x) => x.state === 'paused'), JSON.stringify(info.services));
  await assert.rejects(store.power('consolecheck', 'paused'), /paused already/);
  info = await store.power('consolecheck', 'running');
  assert.ok(info.services.some((x) => x.service === 'app' && x.state === 'running'));
  await store.power('consolecheck', 'paused');
  await store.stop('consolecheck');
  assert.ok(!(await store.get('consolecheck')).services.some((x) => x.state === 'running' || x.state === 'paused'));
  await store.start('consolecheck');

  step('stats: the machine and the tub');
  const st = await store.stats('consolecheck');
  assert.ok(st.machine.cpus > 0 && (st.machine.memory?.totalBytes ?? 0) > 0 && (st.machine.disk?.totalBytes ?? 0) > 0, JSON.stringify(st.machine));
  assert.ok(st.tubs[0]!.containers >= 2 && st.tubs[0]!.memoryBytes > 0 && (st.tubs[0]!.diskBytes ?? 0) > 0, JSON.stringify(st.tubs));
  const imgs = await store.images();
  assert.ok(Array.isArray(imgs.images) && imgs.images.every((i) => /old build|no longer exists/.test(i.why)));

  step('a published service must stay running, even when a helper remains up');
  const exited = path.join(root, 'exited.yml');
  await writeFile(exited, 'services:\n  web:\n    image: alpine:3\n    ports: ["8080"]\n    command: ["true"]\n  helper:\n    image: alpine:3\n    command: ["sleep", "120"]\n');
  await store.deploy('exitcheck', exited);
  const result = await store.waitHealthy('exitcheck', { timeoutMs: 15_000, settleMs: 500 });
  assert.equal(result.state, 'failed', JSON.stringify(result));
  assert.equal(result.service, 'web');
  assert.match(result.reason ?? '', /published port/);

  step('deploy --wait on a tub that crashes: failed, with its last lines');
  const crash = path.join(root, 'crash.yml');
  await writeFile(crash, 'services:\n  app:\n    image: alpine:3\n    restart: unless-stopped\n    command: ["sh", "-c", "echo crashing now; exit 1"]\n');
  await store.deploy('crashcheck', crash);
  const bad = await store.waitHealthy('crashcheck', { timeoutMs: 60_000, settleMs: 2000 });
  assert.equal(bad.state, 'failed', JSON.stringify(bad));
  assert.match(bad.reason ?? '', /app (keeps restarting|exited with code 1)/);
  assert.match(bad.logs ?? '', /crashing now/);
  console.log('PASS');
} finally {
  await store.remove('consolecheck').catch(() => undefined);
  await store.remove('exitcheck').catch(() => undefined);
  await store.remove('crashcheck').catch(() => undefined);
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
}
