// Environment by key against real Docker: a deploy warns about a key tub.yaml
// needs, setting it with apply reaches the running app, tubd's own environment
// never does, a stopped tub stays stopped, and a compose file that starts a
// program or reads files outside the tub is refused. Run: node test/env-docker.ts (needs Docker, 7z and busybox:1.36).
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TubError } from '../src/errors.ts';
import { setProjectPrefix } from '../src/override.ts';
import { run } from '../src/run.ts';
import { TubStore } from '../src/store.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-env-docker-'));
setProjectPrefix('tubdtest-');
const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [21840, 21849] });
const step = (s: string) => console.log(`- ${s}`);
const src = path.join(root, 'src');
const get = async (port: number) => {
  for (let i = 0; i < 30; i++) {
    const t = await fetch(`http://localhost:${port}/`).then((r) => r.text(), () => undefined);
    if (t !== undefined) return t.trim();
    await new Promise((r) => setTimeout(r, 500));
  }
  return 'no answer';
};

try {
  // tubd's own, under the name the tub uses: the tub's comes from its .env, or from nowhere.
  process.env.GREETING = 'from tubd';
  await store.init();
  await mkdir(src, { recursive: true });
  await writeFile(path.join(src, 'tub.yaml'), 'name: envy\npublic: { service: web, port: 80 }\nneeds: [{key: GREETING, about: "what the page says"}]\n');
  await writeFile(path.join(src, 'compose.yaml'), ['services:', '  web:', '    image: busybox:1.36', '    environment:', '      GREETING: ${GREETING:-nothing}', '    command: ["sh", "-c", "mkdir -p /w; echo \\"$$GREETING\\" > /w/index.html; httpd -f -p 80 -h /w"]', ''].join('\n'));
  const zip = path.join(root, 'up.zip');
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', zip, '.'], { cwd: src });

  step('a deploy without the needed key warns');
  const d = await store.deploy('envy', zip, undefined, 'agent');
  assert.ok(d.warnings.some((w) => /GREETING/.test(w.message)), JSON.stringify(d.warnings));
  assert.deepEqual((await store.env('envy')).missing, ['GREETING']);
  assert.equal(await get(d.port!), 'nothing');

  step('set with apply reaches the running app');
  const set = await store.setEnvKeys('envy', { GREETING: "hello $there 'friend'" }, { apply: true, by: 'agent' });
  assert.equal(set.applied, true);
  assert.deepEqual(set.missing, []);
  assert.equal(await get(d.port!), "hello $there 'friend'");
  assert.equal((await store.env('envy', { reveal: true })).vars.find((v) => v.key === 'GREETING')?.value, "hello $there 'friend'");
  assert.equal((await stat(path.join(root, 'tubs', 'envy', '.env'))).mode & 0o777, 0o600);

  step('a stopped tub stays stopped and reads it when it starts');
  await store.stop('envy');
  const off = await store.setEnvKeys('envy', { GREETING: 'later' }, { apply: true });
  assert.equal(off.applied, false);
  await store.start('envy');
  assert.equal(await get(d.port!), 'later');

  step('the next deploy keeps the values');
  await store.deploy('envy', zip, undefined, 'agent');
  assert.match(await readFile(path.join(root, 'tubs', 'envy', '.env'), 'utf8'), /^GREETING=later$/m);

  // What a deploy of these files is refused for. Paths are given as variables, which only Compose fills in.
  const odd = path.join(root, 'odd');
  const refusal = async (files: Record<string, string>) => {
    await rm(odd, { recursive: true, force: true });
    for (const [name, text] of Object.entries({ 'tub.yaml': 'name: odd\n', '.env': 'WHERE=parts\nUP=..\n', ...files })) {
      await mkdir(path.dirname(path.join(odd, name)), { recursive: true });
      await writeFile(path.join(odd, name), text);
    }
    const packed = path.join(root, 'odd.zip');
    await rm(packed, { force: true });
    await run('7z', ['a', '-tzip', '-bso0', '-bsp0', packed, '.'], { cwd: odd });
    const err = await store.deploy('odd', packed, undefined, 'agent').then(() => undefined, (e: unknown) => e);
    assert.ok(err instanceof TubError && err.status === 422, String(err));
    return err.issues!.map((i) => (i.service ? `${i.service}: ${i.message}` : i.message));
  };

  step('a program instead of a container is refused');
  const parts = { 'parts/base.yaml': 'services: { base: { provider: { type: helper } } }\n' };
  const says = 'uses provider, which starts a program on this machine instead of a container';
  assert.deepEqual(await refusal({ 'compose.yaml': 'services: { helper: { provider: { type: helper } } }\n' }), [`helper: ${says}`]);
  assert.deepEqual(await refusal({ ...parts, 'compose.yaml': 'services: { web: { image: "busybox:1.36" }, helper: { profiles: [later], extends: { file: "${WHERE}/base.yaml", service: base } } }\n' }), [`helper: ${says}`]);

  step('files outside the tub are refused, and those in it are not');
  const outside = 'is outside the tub folder, so it would not travel with the tub';
  assert.deepEqual(await refusal({ 'compose.yaml': 'services: { web: { image: "busybox:1.36", env_file: "${UP}/x.env" } }\n' }), [`web: env_file ../x.env ${outside}`]);
  assert.deepEqual(await refusal({ 'compose.yaml': 'include: ["${UP}/compose.yaml"]\nservices: { web: { image: "busybox:1.36" } }\n' }), [`include ../compose.yaml ${outside}`]);
  // Refused for something else only: the service that is off doesn't count.
  const idle = 'off: { image: a, profiles: [later], env_file: ../y.env }';
  await refusal({ 'parts/more.yaml': 'services: { more: { image: "busybox:1.36", env_file: "${E:-more.env}" } }\n', 'parts/more.env': 'A=1\n', 'compose.yaml': 'include: ["${WHERE}/more.yaml"]\nservices: { web: { extends: { file: "${WHERE}/more.yaml", service: more }, env_file: [.env], volumes: ["../z:/z"] }, ' + idle + ' }\n' })
    .then((said) => assert.match(said.join(), /^web: bind mount \S+\/z is outside the tub folder, so it would not travel with the tub$/));
  // Compose can't read the tub for another reason: both are told.
  assert.deepEqual(await refusal({ 'compose.yaml': `services: { web: {}, ${idle} }\n` }), [`off: env_file ../y.env ${outside}`, 'Compose can\'t read this tub either. Correct the above to see why']);

  step('so are those of the services tubd runs for an export, and no others');
  const exporting = (more: string, rest = '') => ({ 'compose.yaml': `services: { web: { image: "busybox:1.36" }, export: { image: "busybox:1.36", profiles: [tub-export], ${more} } }\n${rest}` });
  assert.match((await refusal(exporting('volumes: ["../z:/z"], ports: ["1:1"]'))).join(), /^export: bind mount \S+\/z is outside the tub folder, so it would not travel with the tub$/);
  assert.match((await refusal(exporting('secrets: [s]', 'secrets: { s: { file: ../s } }\n'))).join(), /^secret s from \S+\/s is outside the tub folder/);
  const beside = path.join(store.stateDir, 'staging', 'x.env');
  await writeFile(beside, 'A=1\n');
  assert.deepEqual(await refusal(exporting('env_file: ../x.env')), [`export: env_file ../x.env ${outside}`]);
  await rm(beside);
  // Also when they couldn't run as they are.
  assert.match((await refusal(exporting('volumes: ["../z:/z"], depends_on: [gone]'))).join(), /^export: bind mount \S+\/z is outside the tub folder/);
  // One that is fine, beside a service of another profile, which tubd never starts.
  await writeFile(path.join(src, 'compose.yaml'), `${await readFile(path.join(src, 'compose.yaml'), 'utf8')}  export: { image: "busybox:1.36", profiles: [tub-export], volumes: ["./restore:/restore"], command: ["touch", "/restore/made"] }\n  tools: { image: "busybox:1.36", profiles: [tools], volumes: ["/srv:/srv"], env_file: ../x.env }\n`);
  await rm(zip);
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', zip, '.'], { cwd: src });
  await store.deploy('envy', zip, undefined, 'agent');
  await store.snapshot('envy', { by: 'agent' });
  await stat(path.join(root, 'tubs', 'envy', 'restore', 'made'));

  step('a mount is checked under the name Docker gives it, on the data the tub has');
  const live = path.join(root, 'tubs', 'envy');
  const compose = (await readFile(path.join(src, 'compose.yaml'), 'utf8')).replace('    environment:\n', '    volumes: ["./data/a$$$$b:/x"]\n    environment:\n      TZ: ${TZ}\n');
  await writeFile(path.join(src, 'compose.yaml'), compose);
  await rm(zip);
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', zip, '.'], { cwd: src });
  await mkdir(path.join(root, 'elsewhere'));
  await mkdir(path.join(live, 'data'), { recursive: true });
  await symlink('../../../elsewhere', path.join(live, 'data', 'a$b'));
  const files = async () => [await readFile(path.join(live, 'compose.yaml'), 'utf8'), await readFile(path.join(live, '.env'), 'utf8'), await readFile(path.join(store.stateDir, 'overrides', 'envy.yaml'), 'utf8')];
  const had = await files();
  const refused = await store.deploy('envy', zip, undefined, 'agent').then(() => undefined, (e: unknown) => e as TubError);
  assert.deepEqual(refused?.issues?.map((i) => i.message), ['bind mount data/a$b is a link out of the tub folder, so it would not travel with the tub. Replace the link with the file or folder itself, or mount the other disk at that folder']);
  assert.deepEqual(await files(), had);
  assert.equal(await get(d.port!), 'later');
  await rm(path.join(live, 'data', 'a$b'));
  await mkdir(path.join(live, 'data', 'a$b'));
  await writeFile(path.join(live, 'data', 'a$b', 'f'), 'its own');
  await store.deploy('envy', zip, undefined, 'agent');
  const inside = async (command: string) => (await store.exec('envy', 'web', command)).stdout.trim();
  assert.equal(await inside('cat /x/f'), 'its own');

  step('the time zone is tubd\'s, unless the tub has one');
  process.env.TZ = 'Asia/Tokyo';
  const env = (await readFile(path.join(live, '.env'), 'utf8')).trimEnd();
  for (const [lines, zone] of [['TZ="" # as here', 'Asia/Tokyo'], ['TZ=${NOT_SET}', 'Asia/Tokyo'], ['ZONE=Europe/Paris\nTZ="$ZONE" # home', 'Europe/Paris'], ['TZ: Europe/Oslo', 'Europe/Oslo']]) {
    await writeFile(path.join(live, '.env'), `${env}\n${lines}\n`);
    await store.start('envy');
    assert.equal(await inside('echo $TZ'), zone, lines);
  }
  console.log('ok');
} finally {
  await store.remove('envy').catch(() => undefined);
  await store.remove('odd').catch(() => undefined);
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
}
