// An app's first launch against real Docker: held until it is set up, through
// whatever else would start it, and an update that asks for more. Run:
// node test/setup-docker.ts (needs Docker, 7z and busybox:1.36).
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SharedKeys } from '../src/keys.ts';
import { setProjectPrefix } from '../src/override.ts';
import { run } from '../src/run.ts';
import { TubStore } from '../src/store.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-setup-docker-'));
setProjectPrefix('tubdsetup-');
const keys = new SharedKeys(path.join(root, '.tubd'));
const make = () => new TubStore({ dir: root, hostAddress: 'localhost', portRange: [21860, 21869], keys });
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
const zipOf = async (name: string, meta: string, compose?: string) => {
  const src = path.join(root, `src-${name}-${Math.random().toString(36).slice(2)}`);
  await mkdir(src, { recursive: true });
  await writeFile(path.join(src, 'tub.yaml'), `name: ${name}\npublic: { service: web, port: 80 }\n${meta}`);
  await writeFile(path.join(src, 'compose.yaml'), compose ?? ['services:', '  web:', '    image: busybox:1.36', '    environment:', '      PLAN: ${PLAN:-none}', '      NAME: ${NAME:-none}', '    command: ["sh", "-c", "mkdir -p /w; echo \\"$$PLAN $$NAME\\" > /w/index.html; httpd -f -p 80 -h /w"]', '    stop_grace_period: 0s', ''].join('\n'));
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
  await assert.rejects(store.start('shop'), /needs these before it can start/);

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
  for (let i = 0; i < 40 && !(await store.setups()).some((s) => s.tub === 'known'); i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual((await store.setups()).find((s) => s.tub === 'known')?.steps.map((x) => x.id), ['NAME'], 'the optional one is still asked');

  step('a compose file that insists on a value is read before there is one, and built again with it');
  const strict = 'services:\n  web:\n    build: { context: ., dockerfile_inline: "FROM busybox:1.36\\nARG WHO\\nRUN mkdir /w && echo $$WHO > /w/index.html\\n", args: { WHO: "${WHO:?tell us}" } }\n    command: [httpd, -f, -p, "80", -h, /w]\n    stop_grace_period: 0s\n    depends_on: [side]\n  side:\n    image: busybox:1.36\n    command: [sleep, "1000"]\n    stop_grace_period: 0s\n  export:\n    image: busybox:1.36\n    profiles: [tub-export]\n    depends_on: [side]\n    command: ["true"]\n';
  const g = await store.deploy('strict', await zipOf('strict', 'needs: [{ key: WHO, required: true }]\n', strict), undefined, 'agent');
  assert.equal(g.setup?.hold, true);
  await writeFile(path.join(root, 'tubs', 'strict', 'data.txt'), 'x');

  step('a snapshot or an export of it starts nothing');
  await store.snapshot('strict').catch((e: Error) => assert.match(e.message, /no data|nothing/i));
  await rm(await store.export('strict'), { force: true });
  assert.equal(await containers('strict'), '');
  await store.answerSetup('strict', { step: 'values', state: 'done', answer: { WHO: 'Sam' } });
  await get(g.port!, 'Sam');

  step('somebody else\'s app stays theirs through an export, and gets a shared key only from its owner');
  await keys.set('API_KEY', 'the-owners');
  const own = await store.deploy('own', await zipOf('own', 'needs: [API_KEY]\n'), undefined, 'agent');
  assert.equal(own.setup, undefined, 'the owner\'s own app gets it');
  const file = path.join(store.stateDir, 'state.json');
  const state = JSON.parse(await readFile(file, 'utf8'));
  state.tubs.easy.outside = true;
  await writeFile(file, JSON.stringify(state));
  const again = await store.export('easy', { template: true });
  const sub = await store.deploy('copy', again, undefined, 'agent');
  assert.equal(JSON.parse(await readFile(file, 'utf8')).tubs.copy.outside, true);
  assert.equal(existsSync(path.join(root, 'tubs', 'copy', '.tubd-outside')), false);
  assert.equal(sub.setup?.hold, false);

  step('what the owner uploads asks first, even for what is optional');
  assert.equal((await store.deploy('mine', await zipOf('mine', `setup: [${NAME}]\n`), undefined, 'owner')).setup?.hold, true);
  await assert.rejects(store.deploy('mine', await zipOf('mine', `setup: [${NAME}]\n`), undefined, 'controller'), /has not set it up yet/);
  assert.equal(await containers('mine'), '');
  console.log('ok');
} finally {
  for (const t of ['shop', 'easy', 'known', 'strict', 'own', 'copy', 'mine']) await store.remove(t).catch(() => undefined);
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
}
