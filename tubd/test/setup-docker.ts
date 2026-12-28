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
const make = () => new TubStore({ dir: root, hostAddress: 'localhost', portRange: [22160, 22179], keys });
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
const zipOf = async (name: string, meta: string, compose?: string, more: Record<string, string> = {}) => {
  const src = path.join(root, `src-${name}-${Math.random().toString(36).slice(2)}`);
  await mkdir(src, { recursive: true });
  await writeFile(path.join(src, 'tub.yaml'), `name: ${name}\npublic: { service: web, port: 80 }\n${meta}`);
  await writeFile(path.join(src, 'compose.yaml'), compose ?? ['services:', '  web:', '    image: busybox:1.36', '    environment:', '      PLAN: ${PLAN:-none}', '      NAME: ${NAME:-none}', '    command: ["sh", "-c", "mkdir -p /w; echo \\"$$PLAN $$NAME\\" > /w/index.html; httpd -f -p 80 -h /w"]', '    stop_grace_period: 0s', ''].join('\n'));
  for (const [f, text] of Object.entries(more)) await writeFile(path.join(src, f), text);
  const zip = `${src}.zip`;
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', zip, '.'], { cwd: src });
  return zip;
};
/** Its page says who it was built for; a build for "bad" fails. The argument may come from compose.override.yaml. */
const built = (args: string) => `services:\n  web:\n    build: { context: ., dockerfile_inline: "FROM busybox:1.36\\nARG WHO=nobody\\nRUN test $$WHO != bad && mkdir /w && echo $$WHO > /w/index.html\\n"${args} }\n    command: [httpd, -f, -p, "80", -h, /w]\n    stop_grace_period: 0s\n`;
const record = async (t: string) => JSON.parse(await readFile(path.join(store.stateDir, 'state.json'), 'utf8')).tubs[t];
const until = async (what: string, ok: () => Promise<boolean>) => {
  for (let i = 0; i < 240; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.fail(`never: ${what}`);
};
const stepId = async (t: string) => (await store.setups()).find((s) => s.tub === t)!.steps[0]!.id;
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

  step('an answer that breaks the build leaves it off, says why, and a better one starts it');
  const late = { 'compose.override.yaml': 'services:\n  web:\n    build: { args: { WHO: "${WHO:?tell us}" } }\n' };
  const h = await store.deploy('late', await zipOf('late', 'needs: [{ key: WHO, required: true }]\n', built(''), late), undefined, 'agent');
  assert.deepEqual(h.built, [], 'the argument is in the override: nothing is built without it');
  const early = await store.export('late');
  assert.doesNotMatch(await run('7z', ['l', '-ba', early]), /images\/web/, 'nor sent along');
  await rm(early, { force: true });
  await store.answerSetup('late', { step: 'values', state: 'done', answer: { WHO: 'bad' } });
  await until('it failed', async () => !!(await store.get('late')).setup?.failed);
  assert.equal(await containers('late'), '');
  assert.equal((await store.waitHealthy('late', { timeoutMs: 5000 })).state, 'failed');
  await assert.rejects(store.start('late'), /the build failed/);
  assert.equal((await store.setEnvKeys('late', { WHO: 'Kim' }, { apply: true, by: 'agent' })).applied, true);
  await get(h.port!, 'Kim');
  await until('it is over', async () => !(await record('late')).setup);

  step('a refused update changes nothing about what runs');
  const override = path.join(store.stateDir, 'overrides', 'late.yaml');
  const before = await readFile(override, 'utf8');
  await assert.rejects(store.deploy('late', await zipOf('late', 'needs: [{ key: MORE, required: true }]\n', built('').concat('  extra:\n    build: { context: ., dockerfile_inline: "FROM busybox:1.36" }\n')), undefined, 'agent'), /no value for MORE/);
  assert.equal(await readFile(override, 'utf8'), before);
  assert.equal(existsSync(path.join(store.stateDir, 'overrides', 'late.next.yaml')), false);

  step('an optional answer that goes into the image of a running app builds it again');
  const o = await store.deploy('opt', await zipOf('opt', 'setup: [{ type: text, key: WHO, title: Who is it for? }]\n', built(', args: { WHO: "${WHO:-nobody}" }')), undefined, 'agent');
  await get(o.port!, 'nobody');
  await store.answerSetup('opt', { step: 'WHO', state: 'done', answer: 'Alex' });
  await get(o.port!, 'Alex');
  await until('it is over', async () => !(await record('opt')).setup);

  step('but one that is stopped stays stopped, and is built again when it starts');
  const two = 'setup: [{ type: text, key: WHO, title: Who is it for? }, { type: todo, title: Tell them }]\n';
  const st = await store.deploy('still', await zipOf('still', two, built(', args: { WHO: "${WHO:-nobody}" }')), undefined, 'agent');
  await get(st.port!, 'nobody');
  await store.stop('still');
  await store.answerSetup('still', { step: 'WHO', state: 'done', answer: 'Robin' });
  await store.setupLater('still');
  const running = async (t: string) => (await run('docker', ['ps', '-q', '--filter', `label=com.docker.compose.project=tubdsetup-${t}`])).trim();
  assert.equal(await running('still'), '');
  await store.start('still');
  await get(st.port!, 'Robin');
  assert.deepEqual((await store.setups()).find((s) => s.tub === 'still')?.steps.map((x) => x.type), ['todo'], 'the rest is still asked');

  step('a rebuild that fails leaves it running, with what is still open');
  await store.setEnvKeys('still', { WHO: 'bad' }, { by: 'agent' });
  await store.setupLater('still');
  await until('the rebuild failed', async () => (await store.deploys.list('still', 1))[0]?.ok === false);
  await until('it is not busy', async () => !(await record('still')).setup?.go);
  await get(st.port!, 'Robin');
  assert.equal((await store.setups()).find((s) => s.tub === 'still')?.steps.length, 1);

  step('a rebuild that failed while nothing is left to ask is tried again by the next start');
  await store.stop('still');
  const todo = (await record('still')).setup;
  assert.equal(todo.rebuild, true);
  await store.answerSetup('still', { step: await stepId('still'), state: 'done' });
  assert.equal((await record('still')).setup.go, 'rebuild');
  await assert.rejects(store.start('still'), /the build failed/);
  assert.equal((await record('still')).setup.go, 'rebuild');
  await store.setEnvKeys('still', { WHO: 'Noor' }, { by: 'agent' });
  await store.start('still');
  await get(st.port!, 'Noor');
  assert.equal((await record('still')).setup, undefined);

  step('what an app keeps out of its history is still there after setup, and an image nobody has is said');
  const files = 'services:\n  web:\n    image: ${IMAGE:?which}\n    command: [httpd, -f, -p, "80", -h, /w]\n    volumes: ["./page.txt:/w/index.html:ro"]\n    stop_grace_period: 0s\n';
  const p = await store.deploy('page', await zipOf('page', 'needs: [{ key: IMAGE, required: true }]\n', files, { '.gitignore': 'page.txt\n', 'page.txt': 'kept' }), undefined, 'agent');
  await store.answerSetup('page', { step: 'values', state: 'done', answer: { IMAGE: 'localhost:1/none:1' } });
  await until('it failed', async () => !!(await store.get('page')).setup?.failed);
  assert.equal(await readFile(path.join(root, 'tubs', 'page', 'page.txt'), 'utf8'), 'kept');
  // As after a restart of tubd between the swap and that start.
  const mid = JSON.parse(await readFile(path.join(store.stateDir, 'state.json'), 'utf8'));
  mid.tubs.page.setup = { seen: [], at: new Date().toISOString(), go: 'start', first: true };
  await writeFile(path.join(store.stateDir, 'state.json'), JSON.stringify(mid));
  await store.settleSetups();
  await until('it failed again, and says so', async () => !!(await store.get('page')).setup?.failed);
  assert.equal((await record('page')).setup.hold, true);
  await store.setEnvKeys('page', { IMAGE: 'busybox:1.36' }, { by: 'owner' });
  await store.start('page');
  await get(p.port!, 'kept');
  assert.equal((await record('page')).setup, undefined);

  step('what a restart of tubd cut off between the swap and the start is started');
  await store.stop('opt');
  const stateFile = path.join(store.stateDir, 'state.json');
  const cut = JSON.parse(await readFile(stateFile, 'utf8'));
  cut.tubs.opt.setup = { seen: [], at: new Date().toISOString(), go: 'start' };
  await writeFile(stateFile, JSON.stringify(cut));
  store = make();
  await store.init();
  await store.settleSetups();
  await get(o.port!, 'Alex');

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

  step('somebody else\'s version of the owner\'s app does not get the shared key it had');
  // One from before tubd asked whose repository it follows, with GitHub not connected.
  const old = JSON.parse(await readFile(path.join(store.stateDir, 'state.json'), 'utf8'));
  old.tubs.own.source = { repo: 'braven/own', url: 'x', branch: 'main', dir: '' };
  await writeFile(path.join(store.stateDir, 'state.json'), JSON.stringify(old));
  assert.equal(await readFile(path.join(root, 'tubs', 'own', '.env'), 'utf8').then((t) => /the-owners/.test(t)), true);
  const taken = await store.deploy('own', await zipOf('own', 'needs: [API_KEY]\n', undefined, { '.tubd-outside': 'x', '.env': 'API_KEY=\n' }), undefined, 'agent');
  assert.match(taken.warnings.map((w) => w.message).join(), /API_KEY was withheld from this third-party version/);
  assert.doesNotMatch(await readFile(path.join(root, 'tubs', 'own', '.env'), 'utf8'), /the-owners/);
  assert.equal((await record('own')).outside, true);

  step('going back to the owner\'s version gives it the key again, and the next one of somebody else\'s still gets none');
  const theirs = (await record('own')).version;
  await store.revert('own', own.version!, 'owner');
  assert.equal((await record('own')).outside, undefined);
  assert.match(await readFile(path.join(root, 'tubs', 'own', '.env'), 'utf8'), /the-owners/);
  await store.revert('own', theirs, 'owner');
  assert.equal((await record('own')).outside, true);
  assert.doesNotMatch(await readFile(path.join(root, 'tubs', 'own', '.env'), 'utf8'), /the-owners/);

  step('nor when tubd only guessed whose the one before was');
  await store.revert('own', own.version!, 'owner');
  const unsure = JSON.parse(await readFile(path.join(store.stateDir, 'state.json'), 'utf8'));
  unsure.tubs.own.source = { repo: 'braven/own', url: 'x', branch: 'main', dir: '' };
  await writeFile(path.join(store.stateDir, 'state.json'), JSON.stringify(unsure));
  await store.clearSource('own');
  await store.saveFile('own', 'compose.yaml', `${await readFile(path.join(root, 'tubs', 'own', 'compose.yaml'), 'utf8')}# edited\n`, undefined, 'owner');
  const edited = (await record('own')).version;
  assert.match(await readFile(path.join(root, 'tubs', 'own', '.env'), 'utf8'), /the-owners/, 'it keeps what it had');
  await store.deploy('own', await zipOf('own', 'needs: [API_KEY]\n', undefined, { '.tubd-outside': 'x', '.env': 'API_KEY=\n' }), undefined, 'agent');
  assert.doesNotMatch(await readFile(path.join(root, 'tubs', 'own', '.env'), 'utf8'), /the-owners/);
  assert.deepEqual([(await record('own')).guessed, (await record('own')).granted], [undefined, undefined]);
  await store.revert('own', own.version!, 'owner');
  assert.equal((await record('own')).outside, undefined);
  await store.revert('own', edited, 'owner');
  assert.equal((await record('own')).outside, true, 'saved while nobody could tell, so not taken for the owner\'s');
  assert.doesNotMatch(await readFile(path.join(root, 'tubs', 'own', '.env'), 'utf8'), /the-owners/);

  step('what the owner uploads asks first, even for what is optional');
  assert.equal((await store.deploy('mine', await zipOf('mine', `setup: [${NAME}]\n`), undefined, 'owner')).setup?.hold, true);
  await assert.rejects(store.deploy('mine', await zipOf('mine', `setup: [${NAME}]\n`), undefined, 'controller'), /has not set it up yet/);
  assert.equal(await containers('mine'), '');
  console.log('ok');
} finally {
  for (const t of ['shop', 'easy', 'known', 'strict', 'own', 'copy', 'mine', 'late', 'opt', 'still', 'page']) await store.remove(t).catch(() => undefined);
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
}
