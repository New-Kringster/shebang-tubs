import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { localImports } from './imports.mjs';
import { CORE_WEB, PARTS, changedParts, partFiles, partHash, partImages } from './parts.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
// Only what a part is made of, and no .git.
const COPIED = ['tubd/.dockerignore', 'tubd/web', 'tubd/src', 'tubd/templates', 'tubd/Dockerfile', 'tubd/package.json', 'tubd/package-lock.json',
  'guide', 'starters', 'cli/src', 'cli/package.json', 'cli/README.md', 'cli/LICENSE',
  'mesh/src', 'mesh/client', 'mesh/agent.Dockerfile', 'mesh/gateway.Dockerfile', 'mesh/package.json', 'ops/rebuild.json'];

async function scratch(t) {
  const dir = await mkdtemp(tmpdir() + '/parts-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const p of COPIED) await cp(path.join(repo, p), path.join(dir, p), { recursive: true });
  return dir;
}
async function listOf(root) {
  const parts = {};
  for (const name of PARTS) parts[name] = { hash: await partHash(root, name) };
  return { parts };
}
async function write(root, file, text) {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), text);
}
/** The parts that change when `file` is edited, or made. The file is put back. */
async function edited(root, list, file, change = (text) => text + '\n// changed\n') {
  const at = path.join(root, file);
  const before = await readFile(at).catch(() => undefined);
  const after = change(before?.toString() ?? '');
  assert.notEqual(after, before?.toString(), 'the edit of ' + file + ' changes nothing');
  await write(root, file, after);
  try { return await changedParts(root, list); }
  finally { if (before === undefined) await rm(at); else await writeFile(at, before); }
}
const swap = (from, to) => (text) => text.replace(from, to);

test('seven parts, each a hash that a bare copy of the tree shares', async (t) => {
  assert.deepEqual(PARTS, ['dashboard', 'core', 'addresses', 'sites', 'gateway', 'head', 'relay']);
  const root = await scratch(t);
  const list = await listOf(root);
  for (const name of PARTS) assert.match(list.parts[name].hash, /^[0-9a-f]{64}$/);
  assert.equal(new Set(PARTS.map((n) => list.parts[n].hash)).size, 7);
  assert.deepEqual(await listOf(repo), list);
  assert.deepEqual(await changedParts(root, list), []);
  assert.deepEqual(await changedParts(root), PARTS);
  assert.deepEqual(await changedParts(root, { parts: { ...list.parts, head: undefined } }), ['head']);
  await assert.rejects(partHash(root, 'nope'), /nope/);
});

test('an edit changes the parts made from that file, and no other', async (t) => {
  const root = await scratch(t);
  const list = await listOf(root);
  const cases = [
    ['tubd/web/app.js', ['dashboard']],
    ['tubd/web/land.js', ['dashboard']],
    ['tubd/web/services-terms.js', ['dashboard', 'core']],
    ['tubd/web/style.css', ['dashboard', 'core']],
    ['mesh/client/main.go', ['gateway']],
    ['mesh/client/go.sum', ['gateway']],
    ['mesh/src/hub-render.ts', ['core', 'gateway', 'head']],
    ['mesh/src/hub-agent.ts', ['core', 'head']],
    ['mesh/src/gateway-agent.ts', ['core', 'gateway']],
    ['mesh/src/hub.ts', ['core']],
    ['mesh/gateway.Dockerfile', ['core', 'gateway']],
    ['mesh/agent.Dockerfile', ['core', 'head']],
    ['tubd/Dockerfile', ['core']],
    ['tubd/.dockerignore', ['core']],
    ['tubd/templates/coolify.json', ['core']],
    ['cli/README.md', ['core']],
    ['guide/sites.md', ['core']],
    ['starters/page/README.md', ['core']],
    ['tubd/src/main.ts', ['core']],
    ['tubd/src/relay/setup.ts', ['core']],
    ['tubd/src/relay/server.ts', ['core', 'relay']],
    ['tubd/src/relay/share-policy.ts', ['core', 'relay']],
    ['tubd/src/tub-name.ts', ['core', 'relay']],
    ['tubd/src/meta.ts', ['core']],
    ['tubd/src/shebang-services.ts', ['core']],
  ];
  for (const [file, parts] of cases) assert.deepEqual(await edited(root, list, file), parts, file);
  const values = [
    ['tubd/src/proxies.ts', "'caddy:2.10-alpine'", "'caddy:2.11-alpine'", ['core', 'addresses']],
    ['tubd/src/edge.ts', 'cloudflared:2026.11.0', 'cloudflared:2026.12.0', ['core', 'addresses']],
    ['tubd/src/edge.ts', "'fatedier/frpc:v0.72.0'", "'fatedier/frpc:v0.73.0'", ['core', 'addresses']],
    ['tubd/src/sites.ts', "WORKERD_VERSION = '1.", "WORKERD_VERSION = '2.", ['core', 'sites']],
    ['tubd/src/sites.ts', "ESBUILD_VERSION = '0.", "ESBUILD_VERSION = '1.", ['core', 'sites']],
    ['tubd/src/sites.ts', 'cc-debian12@sha256:', 'cc-debian13@sha256:', ['core', 'sites']],
    ['tubd/src/sites.ts', 'ENTRYPOINT [', 'USER 1000\nENTRYPOINT [', ['core', 'sites']],
    // The stage that builds the mesh client, which the gateway carries; its neighbours' lines are the core's own.
    ['tubd/Dockerfile', 'golang:1.27-alpine', 'golang:1.28-alpine', ['core', 'gateway']],
    ['tubd/Dockerfile', '-ldflags "-s -w"', '-ldflags "-s"', ['core', 'gateway']],
    ['tubd/Dockerfile', 'FROM node:22-alpine AS clipack', 'FROM node:24-alpine AS clipack', ['core']],
    ['tubd/Dockerfile', '# /cli/<version>.tgz', '# at /cli/<version>.tgz', ['core']],
    // The stage that picks the site runtime's binaries and writes their licences.
    ['tubd/Dockerfile', 'LICENSE-esbuild; \\', 'LICENSES-esbuild; \\', ['core', 'sites']],
    ['tubd/Dockerfile', 'FROM node:22-alpine AS sitesbin', 'FROM node:24-alpine AS sitesbin', ['core', 'sites']],
    ['tubd/Dockerfile', 'workerd@1.', 'workerd@2.', ['core', 'sites']],
    ['tubd/src/relay/setup.ts', 'coturn/coturn:4.7', 'coturn/coturn:4.8', ['core', 'relay']],
    ['tubd/src/relay/setup.ts', 'fatedier/frps:v0.72.0', 'fatedier/frps:v0.73.0', ['core', 'relay']],
    ['tubd/src/relay/setup.ts', 'fatedier/frpc:v0.72.0', 'fatedier/frpc:v0.73.0', ['core', 'relay']],
  ];
  for (const [file, from, to, parts] of values) assert.deepEqual(await edited(root, list, file, swap(from, to)), parts, to);
  // A new file, and a renamed one.
  assert.deepEqual(await edited(root, list, 'tubd/web/new.js'), ['dashboard']);
  assert.deepEqual(await edited(root, list, 'mesh/client/new.go'), ['gateway']);
  const [from, to] = ['tubd/web/app.js', 'tubd/web/app2.js'].map((f) => path.join(root, f));
  await cp(from, to);
  await rm(from);
  assert.deepEqual(await changedParts(root, list), ['dashboard']);
});

test('package files count without their own version', async (t) => {
  const root = await scratch(t);
  const list = await listOf(root);
  const bump = (text) => {
    const json = JSON.parse(text);
    json.version = '9.9.9';
    if (json.packages) json.packages[''].version = '9.9.9';
    return JSON.stringify(json, null, 2) + '\n';
  };
  for (const file of ['tubd/package.json', 'tubd/package-lock.json', 'mesh/package.json', 'cli/package.json']) {
    await write(root, file, bump(await readFile(path.join(root, file), 'utf8')));
  }
  assert.deepEqual(await changedParts(root, list), []);
  const json = (change) => (text) => { const j = JSON.parse(text); change(j); return JSON.stringify(j); };
  assert.deepEqual(await edited(root, list, 'tubd/package.json', json((j) => { j.dependencies.yaml = '^3'; })), ['core']);
  assert.deepEqual(await edited(root, list, 'tubd/package-lock.json', json((j) => { j.packages['node_modules/yaml'].version = '3.0.0'; })), ['core', 'relay']);
  assert.deepEqual(await edited(root, list, 'mesh/package.json', json((j) => { j.type = 'commonjs'; })), ['core', 'gateway', 'head']);
  assert.deepEqual(await edited(root, list, 'cli/package.json', json((j) => { j.engines.node = '>=22'; })), ['core']);
  // A starter's version is its own file's content, shipped as written.
  assert.deepEqual(await edited(root, list, 'starters/app/services/app/package.json', json((j) => { j.version = '9.9.9'; })), ['core']);
});

test('tests, notes, ignored files and file times change nothing', async (t) => {
  const root = await scratch(t);
  const list = await listOf(root);
  const none = [
    'tubd/test/x.test.ts', 'tubd/src/x.test.ts', 'tubd/web/x.test.js', 'tubd/src/test/helper.ts', 'cli/test/x.js', 'cli/src/x.test.js',
    'tubd/scripts/land.ts', // It draws web/land.js, and only that ships.
    'mesh/test/x.ts', 'mesh/client/x_test.go', 'starters/app/test/x.js',
    'tubd/src/NOTES.md', 'tubd/web/brands/README.md', 'mesh/src/NOTES.md', 'mesh/client/README.md', 'mesh/README.md', 'README.md',
    'mesh/client/node_modules/x/index.js', 'tubd/web/node_modules/x/index.js', 'starters/app/services/app/node_modules/x.js',
    'mesh/dist/shebang-mesh-linux-amd64', 'mesh/client/mesh', 'mesh/client/shebang-mesh.exe', 'cli/guide/x.md',
    'tubd/web/.DS_Store', 'tubd/src/.main.ts.swp', 'tubd/src/logs/a.log', 'guide/audit.log', 'starters/app/.env',
  ];
  for (const file of none) assert.deepEqual(await edited(root, list, file), [], file);
  for (const name of PARTS) for (const file of await partFiles(root, name)) await utimes(path.join(root, file), new Date(0), new Date(0));
  assert.deepEqual(await changedParts(root, list), []);
});

test('the relay is its imports, followed as Node follows them', async (t) => {
  const root = await scratch(t);
  await write(root, 'tubd/src/relay/again.ts', "export * from '../more.ts';\n");
  await write(root, 'tubd/src/more.ts', "export const later = () => import('./relay/later.ts');\n");
  await write(root, 'tubd/src/relay/later.ts', "import './side.ts';\n");
  await write(root, 'tubd/src/relay/side.ts', "export {};\n");
  await write(root, 'tubd/src/relay/types.ts', 'export type A = string;\n');
  const server = 'tubd/src/relay/server.ts';
  await write(root, server, "export {\n  x, // the (old) one's name\n} from './again.ts';\nimport type { A } from './types.ts';\n" +
    "let a: import('./types.ts').A;\n" + await readFile(path.join(root, server), 'utf8'));
  const files = await partFiles(root, 'relay');
  for (const f of ['relay/again.ts', 'more.ts', 'relay/later.ts', 'relay/side.ts']) assert.ok(files.includes('tubd/src/' + f), f);
  assert.ok(!files.includes('tubd/src/relay/types.ts'), 'a type is gone before Node runs it');
  assert.ok(!files.includes('tubd/src/relay/setup.ts'));
  await rm(path.join(root, 'tubd/src/relay/side.ts'));
  await assert.rejects(partHash(root, 'relay'), /tubd\/src\/relay\/side\.ts is missing/);
});

test('what the table names must be there', async (t) => {
  const root = await scratch(t);
  const without = async (part, file, change, message) => {
    const before = await readFile(path.join(root, file), 'utf8');
    if (change) await write(root, file, change(before)); else await rm(path.join(root, file));
    await assert.rejects(partHash(root, part), message);
    await write(root, file, before);
  };
  await without('addresses', 'tubd/src/proxies.ts', swap('const CADDY_IMAGE', 'const OLD_IMAGE'), /CADDY_IMAGE.*tubd\/src\/proxies\.ts/);
  await without('sites', 'tubd/src/sites.ts', swap('const SITES_RECIPE', 'const OLD_RECIPE'), /SITES_RECIPE/);
  // A placeholder would be hashed as its name, not its value.
  await without('sites', 'tubd/src/sites.ts', swap('ENTRYPOINT [', '${MORE}\nENTRYPOINT ['), /SITES_RECIPE/);
  await without('relay', 'tubd/src/relay/setup.ts', swap('coturn/coturn:4.7', 'other/turn:1'), /coturn\/coturn.*setup\.ts/);
  await without('gateway', 'tubd/Dockerfile', swap('AS meshclient', 'AS client'), /meshclient.*tubd\/Dockerfile/);
  await without('sites', 'tubd/Dockerfile', swap('AS sitesbin', 'AS binaries'), /sitesbin.*tubd\/Dockerfile/);
  await without('head', 'mesh/agent.Dockerfile', undefined, /mesh\/agent\.Dockerfile is missing/);
  await without('core', 'cli/LICENSE', undefined, /cli\/LICENSE is missing/);
  await without('core', 'tubd/web/brands/shebang.svg', undefined, /tubd\/web\/brands\/shebang\.svg is missing/);
  await rm(path.join(root, 'mesh/client'), { recursive: true });
  await assert.rejects(partHash(root, 'gateway'), /mesh\/client\/ is missing/);
});

test('no way of writing a relay import goes unfollowed', async (t) => {
  const root = await scratch(t);
  const server = 'tubd/src/relay/server.ts';
  const source = await readFile(path.join(root, server), 'utf8');
  await write(root, 'tubd/src/relay/zz.ts', 'export const z = 1;\n');
  const followed = async (line) => {
    await write(root, server, source + line + '\n');
    return (await partFiles(root, 'relay')).includes('tubd/src/relay/zz.ts');
  };
  const missed = [];
  for (const line of [
    "const a = 1; import './zz.ts';",
    "import 'node:fs'; import { z } from './zz.ts';",
    "export const a = 1; export * from './zz.ts';",
    "const a = 1;export { z } from './zz.ts';",
    "/* why */ import './zz.ts';",
    "/* why */ export * from './zz.ts';",
    "await import('./zz.ts', {});",
    "await import('./zz.ts',);",
    "await import(/* note */ './zz.ts');",
    "await import(`./zz.ts`);",
    "import {\n  z, // } and a lone ' here\n} from './zz.ts';",
    "const u = 'https://example.com'; import './zz.ts';",
    "const t = `a ${await import('./zz.ts')} b ${1}`;",
    "const r = /['\"`]\\/*/; import './zz.ts';",
    "if (a) /'/.test(a); import './zz.ts';",
    "const d = a / 2; import './zz.ts'; // a / b",
    "import /*\n why */ './zz.ts';",
    "export * from /*\n why */ './zz.ts';",
  ]) if (!await followed(line)) missed.push(line);
  assert.deepEqual(missed, []);

  // What is only written about, or quoted, is not imported.
  for (const line of ["// import './gone.ts';", "/*\nimport './gone.ts';\nexport * from './gone.ts'\n*/", `const s = "import('./gone.ts') from './gone.ts'";`,
    "const s = `\nimport './gone.ts';\n`;", "const o = { from: './gone.ts', import: './gone.ts' };"]) {
    assert.equal(await followed(line), false, line);
  }

  // Nobody can tell what these load.
  for (const line of ['await import(name);', 'await import(`./${name}.ts`);', "await import('./' + name);"]) {
    await write(root, server, source + line + '\n');
    await assert.rejects(partHash(root, 'relay'), /server\.ts.*literal/, line);
  }
  await write(root, server, source + "import '/opt/zz.ts';\n");
  await assert.rejects(partHash(root, 'relay'), /\/opt\/zz\.ts/);
});

test('a counted stage holds all it is built from', async (t) => {
  const root = await scratch(t);
  const file = 'tubd/Dockerfile';
  const dockerfile = await readFile(path.join(root, file), 'utf8');
  const stage = 'FROM golang:1.27-alpine AS meshclient\n';
  for (const [name, text, message] of [
    ['an argument above the first FROM', 'ARG GO=1.27\n' + dockerfile.replace(stage, 'FROM golang:${GO}-alpine AS meshclient\n'), /meshclient.*\$/],
    ['another stage as its base', 'FROM golang:1.27-alpine AS go\n' + dockerfile.replace(stage, 'FROM go AS meshclient\n'), /meshclient.*another stage/],
    ['a copy from another stage', 'FROM alpine AS tools\n' + dockerfile.replace(stage, stage + 'COPY --from=tools /a /a\n'), /meshclient.*another stage/],
    ['a copy from a stage by number', dockerfile.replace(stage, stage + 'COPY --from=0 /a /a\n'), /meshclient.*another stage/],
    ['a mount of another stage', 'FROM alpine AS tools\n' + dockerfile.replace(stage, stage + 'RUN --mount=type=bind,from=tools,target=/t true\n'), /meshclient.*another stage/],
    ['another stage in another case', 'FROM alpine AS Tools\n' + dockerfile.replace(stage, stage + 'COPY --from=tools /a /a\n'), /meshclient.*another stage/],
    ['two arguments on a line', 'ARG GO=1 FLAGS=-a\n' + dockerfile, /ARG GO=1 FLAGS=-a/],
    ['an argument on the next line', 'ARG \\\n  FLAGS=-a\n' + dockerfile, /ARG \\/],
    ['an argument made of another', 'ARG GO=1\nARG FLAGS=$GO\n' + dockerfile, /ARG FLAGS=\$GO/],
  ]) {
    await write(root, file, text);
    await assert.rejects(partHash(root, 'gateway'), message, name);
  }
  // Docker takes a stage by its name in any case.
  await write(root, file, dockerfile.replace('AS meshclient', 'AS MeshClient'));
  assert.match(await partHash(root, 'gateway'), /^[0-9a-f]{64}$/);
  // An argument from above the first FROM, which the stage takes up by name.
  await write(root, file, 'ARG GOFLAGS=-a\n' + dockerfile.replace(stage, stage + 'ARG GOFLAGS\n'));
  const list = await listOf(root);
  assert.deepEqual(await edited(root, list, file, swap('GOFLAGS=-a', 'GOFLAGS=-n')), ['core', 'gateway']);
});

test('a line in ops/rebuild.json changes its part and no other', async (t) => {
  assert.deepEqual(JSON.parse(await readFile(path.join(repo, 'ops/rebuild.json'), 'utf8')), {});
  const root = await scratch(t);
  const list = await listOf(root);
  const file = 'ops/rebuild.json';
  for (const name of PARTS) assert.deepEqual(await edited(root, list, file, () => JSON.stringify({ [name]: '2027-01-04 node:22-alpine' })), [name]);
  await write(root, file, '{"head":"one"}');
  const one = await listOf(root);
  assert.deepEqual(await edited(root, one, file, () => '{"head":"two"}'), ['head']);
  for (const [text, message] of [['{"heads":"x"}', /heads/], ['{"head":""}', /head/], ['{"head":"a\\nb"}', /head/], ['{"head":1}', /head/], ['[]', /rebuild/]]) {
    await write(root, file, text);
    // Whatever part is asked for: a line that counts for nothing would be a fix that never ships.
    await assert.rejects(partHash(root, 'core'), message, text);
  }
});

test('the images a part runs are read from the source', async (t) => {
  const root = await scratch(t);
  const at = (file, name) => readFile(path.join(repo, file), 'utf8').then((s) => new RegExp(name).exec(s)[1]);
  assert.deepEqual(partImages(root, 'addresses'), {
    caddy: await at('tubd/src/proxies.ts', "CADDY_IMAGE = '([^']+)'"), cloudflared: await at('tubd/src/edge.ts', "CLOUDFLARED_IMAGE = '([^']+)'"),
    frpc: await at('tubd/src/edge.ts', "FRPC_IMAGE = '([^']+)'"),
  });
  const setup = 'tubd/src/relay/setup.ts';
  assert.deepEqual(partImages(root, 'relay'), { coturn: await at(setup, "'(coturn/coturn:[^']+)'"), frpc: await at(setup, "'(fatedier/frpc:[^']+)'"),
    frps: await at(setup, "'(fatedier/frps:[^']+)'") });
  assert.equal(partImages(root, 'core'), undefined);
  // The list names one of each.
  await write(root, setup, await readFile(path.join(root, setup), 'utf8') + "\nconst old = 'coturn/coturn:4.6';\n");
  assert.throws(() => partImages(root, 'relay'), /coturn/);
});

test('every source there is can be read for its imports', async () => {
  let read = 0;
  for (const folder of ['tubd/src', 'mesh/src']) {
    for (const file of await readdir(path.join(repo, folder), { recursive: true })) {
      if (!file.endsWith('.ts')) continue;
      const code = stripTypeScriptTypes(await readFile(path.join(repo, folder, file), 'utf8'));
      const found = localImports(code, file);
      // At least every import written the usual way, so that nothing earlier in the file swallowed it.
      for (const [, to] of code.matchAll(/^import [^'"\n]*from '(\.[^']+)';/gm)) assert.ok(found.includes(to), file + ' ' + to);
      read++;
    }
  }
  assert.ok(read > 100);
});

test('the relay hashes these files and no more', async () => {
  // A new import that widens the relay restarts it on owners' machines, so it is added here on purpose.
  assert.deepEqual(await partFiles(repo, 'relay'), ['tubd/package-lock.json', 'tubd/src/errors.ts',
    'tubd/src/relay/client.ts', 'tubd/src/relay/forward.ts', 'tubd/src/relay/server.ts', 'tubd/src/relay/share-policy.ts',
    'tubd/src/tub-name.ts']);
});

/** The versions tubd/Dockerfile installs that aren't the ones tubd/src names. */
async function unpinned(root) {
  const text = (file) => readFile(path.join(root, file), 'utf8');
  const stages = (await text('tubd/Dockerfile')).split(/^(?=FROM )/m);
  const sitesbin = stages.find((s) => /^FROM .* AS sitesbin$/m.test(s)) ?? '';
  const wrong = [];
  for (const [file, name, stage, installed] of [
    ['tubd/src/sites.ts', 'WORKERD_VERSION', sitesbin, / workerd@([\w.-]+)/],
    ['tubd/src/sites.ts', 'ESBUILD_VERSION', sitesbin, / esbuild@([\w.-]+)/],
    ['tubd/src/buildpacks.ts', 'RAILPACK_VERSION', stages.find((s) => s.includes('railpack.tgz')) ?? '', /\bv=([\w.-]+);/],
  ]) {
    const named = new RegExp(`^export const ${name} = '([^']+)';`, 'm').exec(await text(file))?.[1];
    const got = installed.exec(stage)?.[1]?.replace(/;$/, '');
    if (!named || got !== named) wrong.push(`${name}: ${named} in ${file}, ${got} in tubd/Dockerfile`);
  }
  return wrong;
}

test('the Dockerfile installs the versions tubd names', async (t) => {
  assert.deepEqual(await unpinned(repo), []);
  const root = await scratch(t);
  const dockerfile = await readFile(path.join(root, 'tubd/Dockerfile'), 'utf8');
  for (const [from, to, name] of [['workerd@1.', 'workerd@2.', 'WORKERD_VERSION'], ['esbuild@0.', 'esbuild@1.', 'ESBUILD_VERSION'],
    ['v=0.', 'v=1.', 'RAILPACK_VERSION']]) {
    await write(root, 'tubd/Dockerfile', swap(from, to)(dockerfile));
    const wrong = await unpinned(root);
    assert.equal(wrong.length, 1, name);
    assert.ok(wrong[0].startsWith(name + ':'), wrong[0]);
  }
});

/** The files of tubd/web that tubd/src names, and what it names in a way this can't read. */
async function webNamed(root) {
  const named = new Set(), unread = [];
  const src = path.join(root, 'tubd/src');
  for (const file of await readdir(src, { recursive: true })) {
    if (!/\.(ts|mjs|mts)$/.test(file)) continue;
    const text = await readFile(path.join(src, file), 'utf8');
    const ui = file === 'remote-ui.ts';
    for (const [, slash, name = ''] of text.matchAll(/['"`](?:\.\.\/)+web(\/([^'"`]*))?['"`]/g)) {
      // remote-ui.ts's `file` helper; its calls are read below.
      if (slash === '/' && ui) continue;
      if (!name || name.includes('${')) unread.push(file + ': ../web/' + name); else named.add(name);
    }
    // The folder tubd serves is the dashboard; any other use of it could read a file from it.
    for (const [, rest] of text.replace("WebAssets.load(path.join(root, 'web')", '').matchAll(/\b(?:join|resolve)\([^()]*?['"]web(?=['"/])([^()]*)\)/g)) {
      const names = [...rest.matchAll(/['"\/]([^'",\/\s][^'",]*)['"]/g)].map((m) => m[1]);
      if (names.length) named.add(names.join('/')); else unread.push(file + ": 'web'" + rest);
    }
    if (!ui) continue;
    for (const [call, helper, arg] of text.matchAll(/\b(file|image)\(([^()]*)\)/g)) {
      const literal = /^'([^'$]+)'$/.exec(arg)?.[1];
      if (literal) named.add(helper === 'file' ? literal : 'brands/' + literal + '.svg');
      else if (arg !== "'brands/' + name + '.svg'") unread.push(file + ': ' + call);
    }
  }
  for (const file of CORE_WEB.filter((f) => f.endsWith('.js'))) {
    const code = await readFile(path.join(root, 'tubd/web', file), 'utf8');
    for (const to of localImports(code, file)) named.add(path.posix.join(path.posix.dirname(file), to));
  }
  return { named: [...named].sort(), unread };
}

test('every web file the core reads is in CORE_WEB', async (t) => {
  assert.deepEqual(await webNamed(repo), { named: [...CORE_WEB].sort(), unread: [] });
  const root = await scratch(t);
  const added = async (file, line) => {
    const before = await readFile(path.join(root, file), 'utf8');
    await write(root, file, before + line + '\n');
    const found = await webNamed(root);
    await write(root, file, before);
    return [...found.named.filter((n) => !CORE_WEB.includes(n)), ...found.unread];
  };
  // What a file the core reads imports, the core reads too.
  assert.deepEqual(await added('tubd/web/services-terms.js', "import './night.js';"), ['night.js']);
  assert.deepEqual(await added('tubd/web/services-terms.js', "export * from './week.js';"), ['week.js']);
  assert.deepEqual(await added('tubd/src/consent.ts', "import { x } from '../web/night.js';"), ['night.js']);
  assert.deepEqual(await added('tubd/src/actions/catalog/instance.ts', "import '../../../web/week.js';"), ['week.js']);
  assert.deepEqual(await added('tubd/src/main.ts', "readFile(path.join(root, 'web', 'brands', 'apple.svg'));"), ['brands/apple.svg']);
  assert.deepEqual(await added('tubd/src/main.ts', "readFile(path.join(root, 'web/app.js'));"), ['app.js']);
  assert.deepEqual(await added('tubd/src/remote-ui.ts', "file('dial.js');"), ['dial.js']);
  assert.deepEqual(await added('tubd/src/remote-ui.ts', "image('github');"), ['brands/github.svg']);
  for (const [file, line] of [['main.ts', "path.join(root, 'web', name);"], ['main.ts', "new URL('../web/' + name, import.meta.url);"],
    ['remote-ui.ts', 'file(name);'], ['main.ts', "const dir = path.join(root, 'web');"], ['main.ts', "new URL('../web', import.meta.url);"]]) assert.equal((await added('tubd/src/' + file, line)).length, 1, line);
});

/** Which folder each build context of tubd/Dockerfile is; stages hand on what was copied into them. */
const CONTEXTS = { '': 'tubd', cli: 'cli', guide: 'guide', starters: 'starters', mesh: 'mesh' };
// Each Dockerfile, the parts that must hold what it copies, and what it copies that is built rather than kept.
const DOCKERFILES = [
  { file: 'tubd/Dockerfile', contexts: CONTEXTS, parts: PARTS },
  // dist/ is the client, made from mesh/client by the meshclient stage: the gateway hashes both.
  { file: 'mesh/gateway.Dockerfile', contexts: { '': 'mesh' }, parts: ['gateway'], built: 'dist/' },
  { file: 'mesh/agent.Dockerfile', contexts: { '': 'mesh' }, parts: ['head'] },
];
/** The files and lines of the Dockerfiles' copies that the part using them isn't made from. */
async function uncopied(root) {
  const missing = [];
  for (const { file: dockerfile, contexts, parts, built } of DOCKERFILES) {
    const inParts = new Set();
    for (const name of parts) for (const file of await partFiles(root, name)) inParts.add(file);
    const text = (await readFile(path.join(root, dockerfile), 'utf8')).replace(/\\\n/g, ' ');
    const stages = [...text.matchAll(/^FROM \S+ AS (\S+)/gim)].map((m) => m[1]);
    for (const [line, args] of text.matchAll(/^\s*(?:COPY|ADD)\s+(.*)$/gim)) {
      const words = args.trim().split(/\s+/);
      const from = words.find((w) => w.startsWith('--from='))?.slice(7) ?? '';
      if (stages.includes(from)) continue;
      const sources = words.filter((w) => !w.startsWith('--')).slice(0, -1);
      if (!(from in contexts) || !sources.length || /[[?$<]/.test(sources.join(''))) { missing.push(line.trim()); continue; }
      for (const source of sources) {
        if (built && source.startsWith(built)) continue;
        const at = path.posix.join(contexts[from], source).replace(/\/$/, '');
        let matches = [at];
        if (at.includes('*')) {
          const name = new RegExp('^' + path.posix.basename(at).replaceAll('.', '\\.').replaceAll('*', '.*') + '$');
          matches = (await readdir(path.join(root, path.posix.dirname(at))).catch(() => []))
            .filter((f) => name.test(f)).map((f) => path.posix.join(path.posix.dirname(at), f));
          if (!matches.length) missing.push(at);
        }
        for (const match of matches) {
          const found = await stat(path.join(root, match)).catch(() => undefined);
          if (!found) { missing.push(match); continue; }
          const files = found.isFile() ? [match] : (await readdir(path.join(root, match), { recursive: true, withFileTypes: true }))
            .filter((e) => e.isFile()).map((e) => path.relative(root, path.join(e.parentPath, e.name)));
          // What no part counts anywhere: tests and notes.
          missing.push(...files.filter((f) => !inParts.has(f) && !/(^|\/)(test|node_modules)\/|\.test\.|_test\.go$|^(tubd|mesh)\/.*\.md$/.test(f)));
        }
      }
    }
  }
  return missing;
}

test('every path the Dockerfile copies belongs to a part', async (t) => {
  assert.deepEqual(await uncopied(repo), []);
  const root = await scratch(t);
  await write(root, 'tubd/scripts/new.ts', 'export {};\n');
  await write(root, 'mesh/extra/new.ts', 'export {};\n');
  const dockerfile = await readFile(path.join(root, 'tubd/Dockerfile'), 'utf8');
  for (const [file, line, missing] of [
    ['mesh/gateway.Dockerfile', 'COPY src/host.ts ./src/', ['mesh/src/host.ts']],
    ['mesh/gateway.Dockerfile', 'COPY src/hub-agent.ts src/gateway.ts ./src/', ['mesh/src/hub-agent.ts']],
    ['mesh/agent.Dockerfile', 'COPY src/gateway.ts ./src/', ['mesh/src/gateway.ts']],
    ['mesh/agent.Dockerfile', 'COPY dist/shebang-mesh-linux-* /opt/client/', ['mesh/dist/shebang-mesh-linux-*']],
    ['mesh/agent.Dockerfile', 'COPY --from=alpine /a /a', ['COPY --from=alpine /a /a']],
  ]) {
    const before = await readFile(path.join(root, file), 'utf8');
    await write(root, file, before + line + '\n');
    assert.deepEqual(await uncopied(root), missing, file + ': ' + line);
    await write(root, file, before);
  }
  // Every context that has a .dockerignore: it decides what the image gets.
  const core = await partFiles(repo, 'core');
  for (const context of Object.values(CONTEXTS)) {
    const file = context + '/.dockerignore';
    if (await stat(path.join(repo, file)).catch(() => undefined)) assert.ok(core.includes(file), file);
  }
  for (const [line, missing] of [
    ['COPY scripts ./scripts', ['tubd/scripts/new.ts']],
    ['COPY --chown=node --from=mesh extra \\\n  /opt/mesh/extra', ['mesh/extra/new.ts']],
    ['ADD gone.txt ./', ['tubd/gone.txt']],
    ['COPY --from=docs . ./docs', ['COPY --from=docs . ./docs']],
  ]) {
    await write(root, 'tubd/Dockerfile', dockerfile + line + '\n');
    assert.deepEqual(await uncopied(root), missing, line);
  }
});
