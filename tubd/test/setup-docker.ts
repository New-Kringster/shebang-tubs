// An app's first launch against real Docker: held until it is set up, through
// whatever else would start it, and an update that asks for more. Run:
// node test/setup-docker.ts (needs Docker, 7z and busybox:1.36).
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setProjectPrefix } from '../src/override.ts';
import { run } from '../src/run.ts';
import { TubStore } from '../src/store.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-setup-docker-'));
setProjectPrefix('tubdsetup-');
const make = () => new TubStore({ dir: root, hostAddress: 'localhost', portRange: [21860, 21869] });
let store = make();
const step = (s: string) => console.log(`- ${s}`);
const get = async (port: number, want: string) => {
  let t: string | undefined;
  for (let i = 0; i < 40; i++) {
    t = await fetch(`http://localhost:${port}/`).then((r) => r.text(), () => undefined);
    if (t?.trim() === want) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.equal(t?.trim(), want);
};
const containers = async (tub: string) => (await run('docker', ['ps', '-aq', '--filter', `label=com.docker.compose.project=tubdsetup-${tub}`])).trim();
const zipOf = async (name: string, meta: string) => {
  const src = path.join(root, `src-${name}-${Math.random().toString(36).slice(2)}`);
  await mkdir(src, { recursive: true });
  await writeFile(path.join(src, 'tub.yaml'), `name: ${name}\npublic: { service: web, port: 80 }\n${meta}`);
  await writeFile(path.join(src, 'compose.yaml'), ['services:', '  web:', '    image: busybox:1.36', '    environment:', '      PLAN: ${PLAN:-none}', '      NAME: ${NAME:-none}', '    command: ["sh", "-c", "mkdir -p /w; echo \\"$$PLAN $$NAME\\" > /w/index.html; httpd -f -p 80 -h /w"]', '    stop_grace_period: 0s', ''].join('\n'));
  const zip = `${src}.zip`;
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', zip, '.'], { cwd: src });
  return zip;
};
const PLAN = '{ type: choice, key: PLAN, title: How should people pay?, options: [once, monthly], required: true }';
const NAME = '{ type: text, key: NAME, title: What is it called? }';

try {
  await store.init();
  const zip = await zipOf('shop', `setup: [${PLAN}, ${NAME}]\n`);

  step('a new app that needs an answer is deployed, not started');
  const d = await store.deploy('shop', zip, undefined, 'agent');
  assert.equal(d.setup?.hold, true);
  assert.deepEqual(d.setup?.steps.map((s) => s.keys), [['PLAN'], ['NAME']]);
  assert.equal(await containers('shop'), '');
  assert.equal((await store.waitHealthy('shop', { timeoutMs: 5000 })).state, 'setup');
  await assert.rejects(store.start('shop'), /can't start before it is set up/);

  step('nor by a restart of tubd, a redeploy, a value or a limit');
  store = make();
  await store.init();
  assert.equal((await store.redeploy('shop', { by: 'agent' })).setup?.hold, true);
  await store.setEnvKeys('shop', { OTHER: 'x' }, { apply: true, by: 'agent' });
  await store.setLimits('shop', { mode: 'container', memory: 64 * 1024 ** 2 } as never).catch(() => undefined);
  assert.equal(await containers('shop'), '');

  step('the last answer starts it, with the answers');
  assert.deepEqual(await store.answerSetup('shop', { step: 'PLAN', state: 'done', answer: 'monthly' }), { state: 'open' });
  assert.equal(await containers('shop'), '');
  assert.equal((await store.answerSetup('shop', { step: 'NAME', state: 'done', answer: 'Flash deck' })).starts, true);
  await get(d.port!, 'monthly Flash deck');
  assert.equal((await store.get('shop')).setup, undefined);

  step('an update that needs a new value is refused, the old one runs, and the owner is asked');
  await assert.rejects(store.deploy('shop', await zipOf('shop', `setup: [${PLAN}]\nneeds: [{ key: API_KEY, required: true }]\n`), undefined, 'agent'), /has no value for API_KEY/);
  await get(d.port!, 'monthly Flash deck');
  assert.deepEqual((await store.setups()).map((s) => [s.tub, s.update, s.steps.map((x) => x.id)]), [['shop', true, ['values']]]);
  assert.equal((await store.answerSetup('shop', { step: 'values', state: 'done', answer: { API_KEY: 'k' } })).state, 'done');
  assert.equal((await store.deploy('shop', await zipOf('shop', `setup: [${PLAN}]\nneeds: [{ key: API_KEY, required: true }]\n`), undefined, 'agent')).setup, undefined);

  step('optional questions don\'t hold it, and their answers reach it running');
  const e = await store.deploy('easy', await zipOf('easy', `setup: [${NAME}]\n`), undefined, 'agent');
  assert.equal(e.setup?.hold, false);
  await get(e.port!, 'none none');
  await store.answerSetup('easy', { step: 'NAME', state: 'done', answer: 'Bath' });
  await get(e.port!, 'none Bath');

  step('an agent that knows the values starts it without the owner');
  const f = await store.deploy('known', await zipOf('known', `setup: [${PLAN}, ${NAME}]\n`), undefined, 'agent');
  assert.equal((await store.setEnvKeys('known', { PLAN: 'once' }, { apply: true, by: 'agent' })).applied, true);
  await get(f.port!, 'once none');
  assert.deepEqual((await store.setups()).find((s) => s.tub === 'known')?.steps.map((x) => x.id), ['NAME'], 'the optional one is still asked');
  console.log('ok');
} finally {
  for (const t of ['shop', 'easy', 'known']) await store.remove(t).catch(() => undefined);
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
}
