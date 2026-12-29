import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sha, signed } from '../tubd/test/parts-kit.ts';
import { buildUpdate } from './build-update.mjs';
import { joinUpdate } from './join-update.mjs';
import { PARTS, partHash } from './parts.mjs';
import { KEYS, SECRETS, listen, machine, quiet, repository, scratch } from './update-kit.mjs';
import { placeOf, sh, stampOf } from './updates.mjs';

const NOW = Date.now(), DAY = 86_400_000;

/** A repository with a published update of every part, and a way to build the next. */
async function published(t, channel = 'stable') {
  const repo = await repository(t), tmp = await scratch(t);
  let n = 0;
  const build = async (options = {}, on = machine()) => {
    const out = path.join(tmp, 'out' + ++n);
    const list = await buildUpdate({ channel, base: '0.71.0', out, previous: path.join(tmp, 'previous'), ...options }, { repo: repo.dir, keys: KEYS, sh: on.sh, now: NOW, say: quiet, ...options.deps });
    return { list, out, ...on };
  };
  const publish = async (list) => { await writeFile(path.join(tmp, 'previous'), signed(list, SECRETS[channel])); return list; };
  const then = { base: '0.70.0', previous: undefined, ...(channel === 'nightly' ? { stamp: stampOf(NOW - DAY) } : {}) };
  const runs = [await build(then), await build(then, machine({ arch: 'arm64' }))];
  const first = await publish(await joinUpdate(path.join(tmp, 'first'), runs.map((r) => r.out), { say: quiet }));
  return { repo, tmp, build, publish, first };
}
const rejects = async (work, message, out) => {
  await assert.rejects(work, message);
  if (out) assert.deepEqual(await readdir(out).catch(() => []), []);
};

test('the first update has every part, each as an instance takes it', async (t) => {
  const repo = await repository(t), out = path.join(await scratch(t), 'out'), docker = machine();
  const list = await buildUpdate({ channel: 'stable', base: '0.70.0', out }, { repo: repo.dir, keys: KEYS, sh: docker.sh, now: NOW, say: quiet });
  assert.deepEqual(JSON.parse(await readFile(path.join(out, 'tubs.json'), 'utf8')), list);
  assert.deepEqual((await readdir(out)).sort(), ['core-amd64.tar.gz', 'dashboard.tar.gz', 'gateway-amd64.tar.gz', 'gateway-clients.tar.gz', 'head-amd64.tar.gz', 'sites-amd64.tar.gz', 'tubs.json']);
  assert.equal(list.expires, new Date(NOW + 90 * DAY).toISOString());
  for (const part of PARTS) {
    const { version, revision, hash } = list.parts[part];
    assert.deepEqual([version, revision, hash], ['0.70.0', repo.first, await partHash(repo.dir, part)], part);
  }
  const tags = Object.fromEntries(PARTS.map((part) => [part, list.parts[part].artifacts.find((a) => a.kind === 'image')?.tag]));
  assert.deepEqual(tags, { dashboard: undefined, core: 'shebang-tubs/tubd:0.70.0', addresses: undefined, sites: 'shebang-tubs/sites:0.70.0',
    gateway: 'shebang-tubs/gateway:0.70.0', head: 'shebang-tubs/mesh-hub:0.70.0', relay: 'shebang-tubs/tubd:0.70.0' });
  assert.deepEqual(list.parts.relay.artifacts, list.parts.core.artifacts);
  assert.deepEqual([Object.keys(list.parts.addresses.images), Object.keys(list.parts.relay.images).sort()], [['caddy', 'cloudflared', 'frpc'], ['coturn', 'frpc', 'frps']]);
  assert.deepEqual(list.parts.dashboard.needs, { core: '0.70.0' });
  // Base images as they are now, and nothing left in Docker.
  assert.deepEqual(docker.built.map((b) => b.name).sort(), ['core', 'gateway', 'head', 'meshclient', 'sites', 'sitesbin']);
  for (const { args, name } of docker.built) {
    assert.ok(args.includes('--pull'), name);
    // Compose labels what it builds as its own, and containers get the labels of their image.
    assert.equal(args[0], ['core', 'meshclient', 'sitesbin'].includes(name) ? 'compose' : 'build', name);
  }
  assert.equal(docker.built.find((b) => b.name === 'core').build.target, 'slim');
  assert.deepEqual([docker.images.size, docker.containers.size], [0, 0]);
  // The archives hold the dashboard's files, and the clients at the top.
  const names = async (file) => (await sh('tar', ['-tzf', path.join(out, file)])).trim().split('\n');
  const web = await names('dashboard.tar.gz');
  assert.ok(web.includes('index.html') && web.includes('brands/shebang.svg') && !web.includes('brands/README.md'));
  assert.ok((await names('gateway-clients.tar.gz')).includes('./shebang-mesh-linux-arm64'));
});

test('a nightly has the time in its version and lasts 14 days', async (t) => {
  const repo = await repository(t), tmp = await scratch(t);
  const build = (stamp, n) => buildUpdate({ channel: 'nightly', base: '0.70.0', out: path.join(tmp, n), stamp }, { repo: repo.dir, keys: KEYS, sh: machine().sh, now: NOW, say: quiet });
  const list = await build(undefined, 'a');
  assert.equal(list.version, '0.70.0-nightly.' + stampOf(NOW));
  assert.equal(list.expires, new Date(NOW + 14 * DAY).toISOString());
  // Two machines have to agree on it.
  assert.equal((await build('20261201180000', 'b')).version, '0.70.0-nightly.20261201180000');
  for (const stamp of ['20991228180000', '20261328180000', '2026122818', 'x']) await rejects(build(stamp, 'c'), /--stamp/, path.join(tmp, 'c'));
});

test('a part that did not change keeps its whole entry, and only the others are built', async (t) => {
  const { repo, build, publish, first } = await published(t);
  await repo.add('tubd/web/app.js');
  const revision = await repo.commit();
  const { list, out, built } = await build();
  for (const part of PARTS) if (part !== 'dashboard') assert.deepEqual(list.parts[part], first.parts[part], part);
  assert.deepEqual([list.parts.dashboard.version, list.parts.dashboard.revision, list.parts.dashboard.needs], ['0.71.0', revision, { core: '0.70.0' }]);
  assert.deepEqual(built, []);
  assert.deepEqual((await readdir(out)).sort(), ['dashboard.tar.gz', 'previous.signed.json', 'tubs.json']);
  // A list that expired still says what is published.
  await publish({ ...first, expires: '2020-01-01T00:00:00.000Z' });
  assert.deepEqual((await build()).list.parts.core, first.parts.core);
});

test('nothing changed: a list with a later expiry, and nothing is built or checked', async (t) => {
  const { build, first } = await published(t);
  const { list, out, calls } = await build();
  assert.deepEqual(list.parts, first.parts);
  assert.equal(list.version, '0.71.0');
  assert.deepEqual((await readdir(out)).sort(), ['previous.signed.json', 'tubs.json']);
  assert.deepEqual(calls.map((c) => c[1]), ['version']);
});

test('a changed part that is left out stays as published, and the checks run on what people will have', async (t) => {
  const { repo, build, first } = await published(t);
  await repo.add('tubd/web/app.js');
  await repo.add('tubd/src/main.ts');
  await repo.write('tubd/src/new.ts', 'export {};\n');
  await repo.write('tubd/test/core.test.ts', "import '../src/new.ts';\n");
  await repo.add('tubd/test/look.test.ts', '// new\n');
  await repo.commit();
  const checks = [];
  const read = (file) => readFile(file, 'utf8').catch(() => undefined);
  const on = async (cmd, args, options) => {
    if (cmd !== 'npm') return;
    const at = (file) => read(path.join(options.cwd, file));
    checks.push([args.join(' '), await at('web/app.js'), await at('src/main.ts'), await at('src/new.ts'), await at('test/core.test.ts'), await at('test/look.test.ts')]);
  };
  const { list } = await build({ parts: ['dashboard'] }, machine({ on }));
  assert.deepEqual(list.parts.core, first.parts.core);
  assert.equal(list.parts.dashboard.version, '0.71.0');
  const now = (file) => readFile(path.join(repo.dir, file), 'utf8'), then = async (file) => (await repo.git('show', `${repo.first}:${file}`));
  assert.deepEqual(checks.map((c) => c[0]), ['ci', 'test', 'run typecheck'], 'the mesh is no part of it');
  for (const [, app, main, added, coreTest, webTest] of checks) {
    assert.equal(app, await now('tubd/web/app.js'));
    assert.equal(main.trim(), await then('tubd/src/main.ts'));
    assert.equal(added, undefined);
    assert.equal(coreTest, '// the first\n');
    assert.match(webTest, /new/);
  }
});

test('the core is built with the dashboard it is published with', async (t) => {
  const { repo, build, first } = await published(t);
  await repo.add('tubd/web/app.js');
  await repo.add('tubd/src/main.ts');
  await repo.add('mesh/client/main.go');
  await repo.commit();
  let app, main;
  const { list, built } = await build({ parts: ['core'] }, machine({ on: async (cmd, args) => {
    if (args[0] !== 'compose') return;
    const { core } = JSON.parse(await readFile(args[args.indexOf('-f') + 1], 'utf8')).services;
    [app, main] = await Promise.all(['web/app.js', 'src/main.ts'].map((f) => readFile(path.join(path.dirname(core.extends.file), 'tubd', f), 'utf8')));
  } }));
  assert.deepEqual(built.map((b) => b.name), ['core']);
  assert.ok(!app.includes('// changed') && main.includes('// changed'));
  assert.deepEqual([list.parts.dashboard, list.parts.gateway], [first.parts.dashboard, first.parts.gateway]);
});

test('parts that only work together are not published apart', async (t) => {
  const { repo, build, tmp } = await published(t);
  await repo.add('tubd/web/style.css', '\n.x{}\n');
  await repo.commit();
  await rejects(build({ parts: ['dashboard'] }), /dashboard needs core.*style\.css/, path.join(tmp, 'out3'));
  await rejects(build({ parts: ['core'] }), /core needs dashboard.*style\.css/);
  await repo.add('tubd/src/relay/server.ts');
  await repo.commit();
  await rejects(build({ parts: ['relay', 'dashboard'] }), /relay needs core/);
  assert.equal((await build({ parts: ['relay', 'core', 'dashboard'] })).list.parts.relay.version, '0.71.0');
});

test('a need that is not met stops the build and names both parts', async (t) => {
  const { repo, build, first } = await published(t);
  await repo.add('tubd/src/main.ts');
  await repo.add('mesh/client/main.go');
  await repo.write('ops/needs.json', '{"gateway":{"core":"0.71.0"}}');
  await repo.commit();
  const docker = machine();
  await rejects(build({ parts: ['gateway'] }, docker), /gateway needs core 0\.71\.0, and this update has core 0\.70\.0/);
  assert.deepEqual(docker.built, []);
  assert.deepEqual((await build()).list.parts.gateway.needs, { core: '0.71.0' });
  assert.deepEqual(first.parts.gateway.needs, {});
  for (const [needs, message] of [['{"gate":{}}', /gate/], ['{"gateway":{"cores":"0.70.0"}}', /cores/], ['{"gateway":{"core":"0.71.0-nightly.1"}}', /gateway/]]) {
    await repo.write('ops/needs.json', needs);
    await repo.commit();
    await rejects(build(), message);
  }
});

test('in a nightly, a need of the version it leads to is met by that nightly', async (t) => {
  const { repo, build, first } = await published(t, 'nightly');
  await repo.add('mesh/client/main.go');
  await repo.write('ops/needs.json', '{"gateway":{"core":"0.70.0","head":"0.69.0"}}');
  await repo.commit();
  const { list } = await build({ base: '0.70.0' });
  assert.notEqual(list.version, first.version);
  assert.deepEqual(list.parts.gateway.needs, { core: first.version, head: '0.69.0' });
  await repo.write('ops/needs.json', '{"gateway":{"core":"0.71.0"}}');
  await repo.commit();
  await rejects(build({ base: '0.71.0' }), /gateway needs core 0\.71\.0, and this update has core 0\.70\.0-nightly/);
});

test('what can\'t be a good update is refused, and leaves nothing', async (t) => {
  const { repo, tmp, build, publish, first } = await published(t);
  await repo.add('tubd/web/app.js');
  await rejects(build(), /not committed/);
  await repo.commit();
  await repo.write('new.txt', 'x');
  await rejects(build(), /not committed/);
  await repo.commit();
  await rejects(build({ parts: ['dash'] }), /no part named dash/);
  await rejects(build({ parts: ['sites'] }), /nothing changed in sites/);
  await rejects(build({ parts: ['dashboard'], previous: undefined }), /every part/);
  await publish({ ...first, parts: { ...first.parts, head: { ...first.parts.head, artifacts: first.parts.head.artifacts.slice(0, 1) } } });
  await rejects(build(), /head 0\.70\.0 lacks head-arm64/);
  await publish(first);
  for (const base of ['0.70.0', '0.69.9']) await rejects(build({ base }), /not newer than 0\.70\.0/);
  for (const base of ['0.71', 'v0.71.0', '0.71.0-nightly.1']) await rejects(build({ base }), /expected a version/);
  await rejects(build({ channel: 'beta' }), /expected stable or nightly/);
  await rejects(build({ stamp: '20261201180000' }), /only a nightly/);
  await rejects(build({}, machine({ arch: 'riscv64' })), /this machine is riscv64/);

  // What is kept comes from the previous list, so that must be one that was published.
  await rejects(build({ deps: { keys: { ...KEYS, stable: KEYS.nightly } } }), /signature/);
  await rejects(build({ deps: { keys: { stable: '', nightly: '' } } }), /no stable key/);
  await rejects(build({ channel: 'nightly' }), /signature/);

  const full = path.join(tmp, 'full');
  await mkdir(full);
  await writeFile(path.join(full, 'mine'), 'x');
  await assert.rejects(build({ out: full }), /not empty/);
  assert.deepEqual(await readdir(full), ['mine']);

  await repo.add('mesh/src/hub-agent.ts');
  await repo.commit();
  const out = path.join(tmp, 'failed');
  await rejects(build({ out }, machine({ on: (cmd, args) => { if (cmd === 'npm' && args[0] === 'test') throw Error('npm test failed'); } })), /npm test failed/, out);
  const late = machine({ on: (cmd, args) => { if (args[1] === 'save' && args.at(-1).includes('mesh-hub')) throw Error('no space left'); } });
  await rejects(build({ out }, late), /no space left/, out);
  assert.deepEqual([late.images.size, late.containers.size], [0, 0]);
  // Somebody's image under that name is neither replaced nor removed.
  const taken = machine();
  taken.images.set('shebang-tubs/mesh-hub:0.71.0', {});
  await rejects(build({ out }, taken), /shebang-tubs\/mesh-hub:0\.71\.0 is on this machine already/, out);
  assert.deepEqual([...taken.images.keys()], ['shebang-tubs/mesh-hub:0.71.0']);
  // An older version of the list is no way around the check of what is newer.
  await publish({ ...first, version: '0.99.0' });
  await rejects(build(), /not newer/);
});

/** What `files` held in each folder npm's tests ran in, by the folder's name: tubd or mesh. */
function testedWith(files) {
  const seen = {};
  const on = async (cmd, args, { cwd } = {}) => {
    if (cmd !== 'npm' || args[0] !== 'test') return;
    seen[path.basename(cwd)] = await Promise.all(files.map((f) => readFile(path.join(cwd, '..', f), 'utf8').then((text) => (text.includes('// newer') ? 'newer' : text.includes('// changed') ? 'new' : 'old'), () => 'none')));
  };
  return { seen, on };
}
const MESH = ['mesh/src/hub.ts', 'mesh/src/hub-render.ts', 'mesh/client/main.go', 'mesh/src/gateway-more.ts', 'mesh/test/hub.test.ts'];

test('a kept core is tested whole, and a new gateway or head with the mesh\'s own tests', async (t) => {
  const { repo, build, first } = await published(t);
  for (const file of MESH) await repo.add(file);
  await repo.commit();
  const { seen, on } = testedWith(MESH);
  const { list } = await build({ parts: ['gateway', 'head'] }, machine({ on }));
  assert.deepEqual([list.parts.core, list.parts.gateway.version, list.parts.head.version], [first.parts.core, '0.71.0', '0.71.0']);
  assert.deepEqual(seen.tubd.slice(0, 2), ['old', 'old']);
  assert.equal(seen.tubd[3], 'none');
  assert.deepEqual(seen.mesh, MESH.map(() => 'new'));
});

test('with the dashboard kept as well, its tests are those that ran on the two as published', async (t) => {
  const { repo, build, publish } = await published(t), files = ['tubd/src/main.ts', 'tubd/test/core.test.ts', 'tubd/test/look.test.ts', 'mesh/client/main.go'];
  // A new dashboard goes out beside the first core, though the core has changed.
  for (const file of ['tubd/web/app.js', ...files.slice(0, 3)]) await repo.add(file);
  await repo.commit();
  await publish((await build({ parts: ['dashboard'] })).list);
  await repo.add('tubd/test/look.test.ts', '// newer\n');
  await repo.add(files[3]);
  await repo.commit();
  const { seen, on } = testedWith(files);
  await build({ base: '0.72.0', parts: ['gateway'] }, machine({ on }));
  assert.deepEqual(seen.tubd, ['old', 'old', 'new', 'new']);
});

test('a kept core is whole beside a gateway that was published after it', async (t) => {
  const { repo, tmp, build, publish } = await published(t), file = 'mesh/src/gateway-linux.ts';
  await repo.add(file);
  await repo.commit();
  const runs = [await build({ parts: ['gateway'] }), await build({ parts: ['gateway'] }, machine({ arch: 'arm64' }))];
  await publish(await joinUpdate(path.join(tmp, 'second'), runs.map((r) => r.out), { say: quiet }));
  await repo.git('rm', '-q', file);
  await repo.add('mesh/src/hub-agent.ts');
  await repo.commit();
  const { seen, on } = testedWith([file]);
  await build({ base: '0.72.0', parts: ['head'] }, machine({ on }));
  assert.deepEqual([seen.tubd, seen.mesh], [['old'], ['none']]);
});

test('a new core beside an older gateway says what they no longer share', async (t) => {
  const { repo, build, first } = await published(t), heard = listen();
  for (const file of MESH) await repo.add(file);
  await repo.commit();
  const { seen, on } = testedWith(MESH);
  const { list } = await build({ parts: ['core', 'head'], deps: { say: heard.say } }, machine({ on }));
  assert.deepEqual(list.parts.gateway, first.parts.gateway);
  assert.match(heard.text(), /core .*gateway 0\.70\.0.*mesh\/src\/hub-render\.ts/);
  assert.doesNotMatch(heard.text(), /hub\.ts|head 0\.70\.0/);
  assert.deepEqual(seen.tubd.slice(0, 4), ['new', 'new', 'old', 'new']);
  assert.deepEqual(seen.mesh, MESH.map(() => 'new'));
});

test('the archives are the same whatever the umask', async (t) => {
  const repo = await repository(t), tmp = await scratch(t), umask = process.umask();
  t.after(() => process.umask(umask));
  const hashes = [];
  for (const mask of [0o002, 0o022, 0o077]) {
    process.umask(mask);
    const out = path.join(tmp, String(mask)), modes = [];
    const on = async (cmd, args) => { if (args[0] === 'build') modes.push(((await stat(path.join(args.at(-1), 'package.json')).catch(() => ({}))).mode ?? 0) & 0o777); };
    const { parts } = await buildUpdate({ channel: 'stable', base: '0.70.0', out }, { repo: repo.dir, keys: KEYS, sh: machine({ on }).sh, now: NOW, say: quiet });
    hashes.push([parts.dashboard.artifacts[0].sha256, parts.gateway.artifacts.find((a) => a.kind === 'files').sha256, ...modes]);
  }
  assert.deepEqual([hashes[1], hashes[2]], [hashes[0], hashes[0]]);
  assert.ok(hashes[0].includes(0o644));
});

test('a line for the relay alone in ops/rebuild.json says that the core needs one', async (t) => {
  const { repo, build } = await published(t);
  await repo.write('ops/rebuild.json', '{"relay":"2027-01-04 node:22-alpine"}');
  await repo.commit();
  await rejects(build(), /relay needs core.*core needs a line in ops\/rebuild\.json too/);
  await repo.write('ops/rebuild.json', '{"relay":"2027-01-04 node:22-alpine","core":"2027-01-04 node:22-alpine"}');
  await repo.commit();
  const { list } = await build();
  assert.deepEqual(PARTS.filter((part) => list.parts[part].version === '0.71.0'), ['core', 'relay']);
});

test('both machines can make the clients with one Go image, which their Dockerfile only names by a tag', async (t) => {
  const repo = await repository(t), tmp = await scratch(t), digest = '@sha256:' + sha('go');
  const [, image] = /^FROM (\S+) AS meshclient$/m.exec(await readFile(path.join(repo.dir, 'tubd/Dockerfile'), 'utf8'));
  const build = async (go) => {
    const docker = machine(), out = path.join(tmp, String(go).replaceAll('/', '_'));
    await buildUpdate({ channel: 'stable', base: '0.70.0', out, go }, { repo: repo.dir, keys: KEYS, sh: docker.sh, now: NOW, say: quiet });
    return Object.fromEntries(docker.built.map((b) => [b.name, b.build?.additional_contexts]));
  };
  const none = { core: undefined, gateway: undefined, head: undefined, sites: undefined, sitesbin: undefined };
  assert.deepEqual(await build(image + digest), { ...none, meshclient: { [image]: `docker-image://${image}${digest}` } });
  assert.deepEqual(await build(), { ...none, meshclient: undefined });
  for (const go of [image, 'golang:1.0-alpine' + digest, image + digest + 'x', image + '@sha256:x', digest]) await assert.rejects(build(go), /--go takes golang:/, go);
});

test('a core that says it is another version is not shipped', async (t) => {
  const repo = await repository(t), out = path.join(await scratch(t), 'out'), docker = machine();
  for (const says of [{ version: '0.69.0', channel: 'stable' }, { version: '0.70.0', channel: 'nightly' }]) {
    const run = async (cmd, args, options) => (cmd === 'docker' && args[0] === 'run' ? JSON.stringify(says) : docker.sh(cmd, args, options));
    await rejects(buildUpdate({ channel: 'stable', base: '0.70.0', out }, { repo: repo.dir, keys: KEYS, sh: run, now: NOW, say: quiet }), /the core says it is/, out);
  }
});

test('the previous list can be the one named of a replaced key', async (t) => {
  const { build, tmp, first } = await published(t), text = await readFile(path.join(tmp, 'previous'), 'utf8');
  const keys = { ...KEYS, stable: KEYS.nightly }, old = { stable: { key: KEYS.stable.split('\n')[1], sha256: sha(text), leaked: false } };
  await rejects(build({ deps: { keys } }), /signature/);
  assert.deepEqual((await build({ deps: { keys, old } })).list.parts, first.parts);
});
