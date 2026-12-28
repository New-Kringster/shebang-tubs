// After this machine restarts, against real Docker: an app that shares another
// container's network and was tried first stays off, with Docker's own error,
// until tubd starts it. One the owner stopped, or that doesn't ask to be
// restarted, is left alone. Run: node test/stranded-docker.ts (needs Docker,
// 7z and busybox:1.36; under a minute).
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setProjectPrefix } from '../src/override.ts';
import { run } from '../src/run.ts';
import { TubStore } from '../src/store.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-stranded-docker-'));
setProjectPrefix('tubdtest-');
const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [21830, 21839] });
const step = (s: string) => console.log(`- ${s}`);
const id = (service: string) => `tubdtest-stranded-${service}-1`;
const state = async (service: string) => (await run('docker', ['inspect', '-f', '{{.State.Status}} {{.State.Error}}', id(service)])).trim();
const service = (name: string, ...more: string[]) => [`  ${name}:`, '    image: busybox:1.36', '    init: true', '    command: ["sleep", "3600"]', ...more.map((l) => `    ${l}`)];

try {
  await store.init();
  const src = path.join(root, 'src'), zip = path.join(root, 'upload.zip');
  await mkdir(src, { recursive: true });
  await writeFile(path.join(src, 'tub.yaml'), 'name: stranded\npublic: { service: side, port: 80 }\n');
  await writeFile(path.join(src, 'compose.yaml'), [
    'services:', ...service('side', 'restart: unless-stopped'),
    ...service('app', 'restart: unless-stopped', 'network_mode: "service:side"'),
    ...service('once', 'network_mode: "service:side"'),
    ...service('stopped', 'restart: unless-stopped', 'network_mode: "service:side"'), '',
  ].join('\n'));
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', zip, '.'], { cwd: src });
  await store.deploy('stranded', zip, undefined, 'agent');

  step('tried before the container whose network they share, two stay off');
  await run('docker', ['stop', '-t', '1', id('app'), id('once'), id('stopped'), id('side')]);
  for (const s of ['app', 'once']) await assert.rejects(run('docker', ['start', id(s)]));
  assert.match(await state('app'), /^exited .*cannot join network namespace/);
  assert.deepEqual(await store.startStranded(), [], 'not while the other is off too');

  step('it comes up, and only the app that asks to be restarted follows');
  await run('docker', ['start', id('side')]);
  assert.deepEqual(await store.startStranded(), ['stranded/app']);
  assert.equal(await state('app'), 'running');
  assert.match(await state('once'), /^exited/);
  assert.equal(await state('stopped'), 'exited', 'the owner stopped it');
  assert.deepEqual(await store.startStranded(), [], 'nothing left to do');
  console.log('ok');
} finally {
  await store.remove('stranded').catch(() => undefined);
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
}
