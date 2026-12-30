// Build packs: what tubd writes into a folder that has no compose file.
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { parse } from 'yaml';
import { applyPack, detectPack, exposedPort, keepOutOfImage, needsPack, RAILPACK_FRONTEND, usesFrontend } from '../src/buildpacks.ts';
import { Builders } from '../src/builder.ts';
import { TubError } from '../src/errors.ts';
import { NEVER_SERVED, parseJsonc, protectSiteFiles, readSite, repairSiteCompose, SITES_IMAGE, siteImagesIn } from '../src/sites.ts';

const dirs: string[] = [];
async function folder(files: Record<string, string>): Promise<string> {
  const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-pack-'));
  dirs.push(d);
  for (const [f, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(d, f)), { recursive: true });
    await writeFile(path.join(d, f), text);
  }
  return d;
}
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));
const yaml = async (d: string, f: string) => parse(await readFile(path.join(d, f), 'utf8')) as Record<string, any>;

describe('build packs', () => {
  it('leave a folder with its own compose file or tub.yaml alone', async () => {
    assert.equal(needsPack(await folder({ 'docker-compose.yml': 'services: {}\n', Dockerfile: 'FROM x\n' })), false);
    assert.equal(needsPack(await folder({ 'tub.yaml': 'name: x\n' })), false);
    const d = await folder({ Dockerfile: 'FROM x\n', 'compose.yaml': 'services: {}\n' });
    assert.equal(await applyPack(d, 'x', { pack: 'static' }), undefined, 'a choice never overrides the folder\'s own compose file');
  });

  it('pick a Dockerfile first, plain files next, then Railpack', async () => {
    assert.equal(detectPack(await folder({ Dockerfile: 'FROM x\n', 'package.json': '{}' }))?.pack, 'dockerfile');
    assert.equal(detectPack(await folder({ 'index.html': '<p>hi' }))?.pack, 'static');
    assert.equal(detectPack(await folder({ 'public/index.html': '<p>hi' }))?.pack, 'static');
    assert.equal(detectPack(await folder({ 'index.html': '<p>hi', 'package.json': '{}' }))?.pack, 'railpack', 'a site with a build step is Railpack\'s');
    assert.equal(detectPack(await folder({ 'requirements.txt': 'flask\n' }))?.pack, 'railpack');
    assert.equal(detectPack(await folder({ 'README.md': 'hi' })), undefined);
  });

  it('take a Workers project (wrangler.json) as a site, before Railpack, and keep its own tub.yaml', async () => {
    assert.equal(detectPack(await folder({ 'wrangler.json': '{}', 'package.json': '{}' }))?.pack, 'site');
    assert.equal(detectPack(await folder({ 'wrangler.jsonc': '{}', 'index.html': '<p>hi' }))?.pack, 'site');
    assert.equal(needsPack(await folder({ 'tub.yaml': 'name: x\nicon: rocket\n', 'wrangler.json': '{}' })), true, 'a site with its own tub.yaml still gets its compose file');
    assert.equal(needsPack(await folder({ 'compose.yaml': 'services: {}\n', 'wrangler.json': '{}' })), false);
  });

  it('leave .env to a site\'s own init, and write an empty one when it has none', async () => {
    const files = { 'wrangler.json': '{"main":"w.js","compatibility_date":"2026-11-01"}', 'w.js': 'export default {}\n' };
    const withInit = await folder({ ...files, 'tub.yaml': 'name: x\ninit: [node, init.mjs]\n' });
    await applyPack(withInit, 'x');
    assert.equal(existsSync(path.join(withInit, '.env')), false, 'tubd runs init only when .env is missing');
    assert.deepEqual((await yaml(withInit, 'tub.yaml')).init, ['node', 'init.mjs']);
    const without = await folder(files);
    await applyPack(without, 'y');
    assert.equal(await readFile(path.join(without, '.env'), 'utf8'), '', 'workerd reads .env, so it must exist');
  });

  it('run a site on workerd with no build, hardened, with KV in data/ and its own tub.yaml kept', async () => {
    const d = await folder({
      'wrangler.jsonc': '{\n  // counter\n  "main": "worker.js", "compatibility_date": "2026-11-01", "assets": { "directory": "public" },\n  "kv_namespaces": [{ "binding": "KV", "id": "x" }],\n}\n',
      'worker.js': 'export default { fetch() { return new Response("hi") } }\n',
      'public/index.html': '<p>hi',
      'tub.yaml': 'name: other\nicon: rocket\n',
    });
    const r = await applyPack(d, 'demo');
    assert.equal(r?.pack, 'site');
    assert.equal(r?.port, 8080);
    assert.ok(r?.notes.some((n) => /functions/.test(n)) && r.notes.some((n) => /data\/workerd/.test(n)), r?.notes.join('; '));
    const app = (await yaml(d, 'compose.yaml')).services.app;
    assert.equal(app.image, SITES_IMAGE);
    assert.equal(app.build, undefined, 'nothing to build');
    assert.deepEqual(app.volumes, ['./:/site']);
    assert.equal(app.read_only, true);
    assert.deepEqual(app.cap_drop, ['ALL']);
    assert.ok(app.command.includes('/site/data/workerd'));
    assert.deepEqual(app.command.slice(-2), ['--env-file', '/site/.env']);
    const meta = await yaml(d, 'tub.yaml');
    assert.equal(meta.icon, 'rocket', 'its own tub.yaml is kept');
    assert.deepEqual(meta.public, { service: 'app', port: 8080 });
    assert.deepEqual(meta.export, { quiesce: ['app'] }, 'KV is stopped for a snapshot');
    assert.deepEqual(siteImagesIn(await readFile(path.join(d, 'compose.yaml'), 'utf8')), [SITES_IMAGE]);
    assert.deepEqual(siteImagesIn('services: {a: {image: postgres:17}}\n'), []);
  });

  it('repairs the old generated workerd command once and preserves custom compose files', async () => {
    const dir = await folder({ 'wrangler.jsonc': '{"main":"worker.js","compatibility_date":"2026-11-01"}', 'worker.js': 'export default {}' });
    await applyPack(dir, 'demo');
    const file = path.join(dir, 'compose.yaml');
    const current = await readFile(file, 'utf8');
    const old = current.replace(/^    user: .*\n/m, '').replace('--env-file', '--add-env');
    await writeFile(file, old);
    assert.equal(await repairSiteCompose(dir), true);
    assert.equal(await readFile(file, 'utf8'), current);
    assert.equal(await repairSiteCompose(dir), false);
    const edited = old.replace('unless-stopped', 'on-failure');
    await writeFile(file, edited);
    assert.equal(await repairSiteCompose(dir), false);
    assert.equal(await readFile(file, 'utf8'), edited);
  });

  it('never serve .env, data or tubd\'s files from a site whose files are the whole folder', async () => {
    const d = await folder({ 'wrangler.json': '{"assets": {"directory": "."}}', 'index.html': '<p>hi', '.assetsignore': 'drafts/' });
    const r = await applyPack(d, 'demo');
    assert.ok(r?.wrote.includes('.assetsignore'));
    const lines = (await readFile(path.join(d, '.assetsignore'), 'utf8')).split('\n');
    for (const l of ['.env', 'data/', 'compose.yaml', 'tub.yaml', 'wrangler.json', 'deployment.yaml']) assert.ok(lines.includes(l), l);
    assert.ok(lines.includes('drafts/'), 'the site\'s own lines are kept');
    assert.equal(await protectSiteFiles(d), false, 'nothing more to add the second time');
    const sub = await folder({ 'wrangler.json': '{"assets": {"directory": "public"}}', 'public/index.html': '<p>hi' });
    assert.equal(await protectSiteFiles(sub), false, 'a subfolder holds none of them');
    assert.ok(NEVER_SERVED.includes('.env.*'));
    await assert.rejects(readSite(await folder({ 'wrangler.json': '{"assets": {"directory": "data"}}', 'data/x': '' })), /never served/);
  });

  it('say what is wrong with a site before anything runs', async () => {
    const refused = async (files: Record<string, string>, match: RegExp) =>
      assert.rejects(readSite(await folder(files)), (e: unknown) => e instanceof TubError && e.status === 422 && match.test(e.message));
    await refused({ 'wrangler.json': '{ nope' }, /not valid JSON/);
    await refused({ 'wrangler.json': '{"main": "missing.js"}' }, /main missing\.js is not in the folder/);
    await refused({ 'wrangler.json': '{"assets": {"directory": "../etc"}}' }, /outside the folder/);
    await refused({ 'wrangler.json': '{"name": "x"}' }, /needs main.*assets\.directory/);
    await refused({ 'wrangler.json': '{"main": "w.js"}', 'w.js': '' }, /functions need "compatibility_date"/);
    await refused({ 'wrangler.json': '{"assets": {"directory": ".", "not_found_handling": "nope"}}' }, /not_found_handling must be one of/);
    assert.deepEqual(parseJsonc('{"a": "// not a comment", /* c */ "b": [1,],}'), { a: '// not a comment', b: [1] });
  });

  it('build and serve only what is in the folder, whatever else has a link in it', async () => {
    const elsewhere = await folder({ 'package.json': '{}', Dockerfile: 'FROM y\n', 'wrangler.json': '{"assets":{"directory":"."}}', 'public/index.html': 'x' });
    const linked = async (files: Record<string, string>, ...links: string[]) => {
      const d = await folder(files);
      for (const name of links) await symlink(path.join(elsewhere, name), path.join(d, name));
      return d;
    };
    const refused = async (work: Promise<unknown>, ...names: string[]) => {
      const err = await work.then(() => assert.fail('it went ahead'), (e: unknown) => e as TubError);
      assert.deepEqual(err.issues?.map((i) => i.message) ?? err.message, names.map((n) => `${n} is a link out of the tub folder, so it would not travel with the tub. Replace the link with the file itself`));
    };
    const railpack = path.join(elsewhere, 'railpack');
    await writeFile(railpack, '#!/bin/sh\necho \'{}\' > railpack-plan.json\necho \'{}\' > railpack-info.json\n');
    await chmod(railpack, 0o755);
    const html = { 'index.html': 'x' };
    const go = { 'go.mod': 'module x\n' };
    const site = { 'wrangler.json': '{"assets":{"directory":"."}}', ...html };

    // Used: refused, and nothing is written where the link leads.
    await refused(applyPack(await linked({}, 'Dockerfile'), 'x'), 'Dockerfile');
    await refused(applyPack(await linked({ Dockerfile: 'FROM x\n' }, '.dockerignore'), 'x'), '.dockerignore');
    await refused(applyPack(await linked(html, '.dockerignore'), 'x'), '.dockerignore');
    await refused(applyPack(await linked(html, 'gone').then((d) => symlink(path.join(elsewhere, 'gone'), path.join(d, 'Dockerfile')).then(() => d)), 'x'), 'Dockerfile');
    await refused(applyPack(await linked(go, 'railpack-plan.json', 'railpack-info.json'), 'x', {}, { railpack }), 'railpack-plan.json', 'railpack-info.json');
    await refused(applyPack(await linked({}, 'package.json'), 'x', {}, { railpack }), 'package.json');
    await refused(applyPack(await linked({}, 'wrangler.json'), 'x', { pack: 'site' }), 'wrangler.json');
    await refused(protectSiteFiles(await linked({}, 'wrangler.json')), 'wrangler.json');
    await refused(applyPack(await linked(site, '.assetsignore'), 'x'), '.assetsignore');
    for (const name of ['gone', '.dockerignore', 'railpack-plan.json', '.assetsignore']) await assert.rejects(stat(path.join(elsewhere, name)), name);
    await assert.rejects(readSite(await linked({ 'wrangler.json': '{"assets":{"directory":"public"}}' }, 'public')), /assets\.directory public is a link out of the tub folder/);

    // Not used: no matter.
    assert.equal((await applyPack(await linked({ Dockerfile: 'FROM x\n' }, 'wrangler.json', 'package.json', 'railpack-plan.json', '.assetsignore'), 'x'))?.pack, 'dockerfile');
    assert.equal((await applyPack(await linked(html, 'wrangler.json', '.assetsignore'), 'x'))?.pack, 'static');
    assert.equal((await applyPack(await linked(site, '.dockerignore', 'package.json'), 'x'))?.pack, 'site');
  });

  it('read the port from EXPOSE', () => {
    assert.equal(exposedPort('FROM node\nEXPOSE 3000/tcp\nEXPOSE 9229\n'), 3000);
    assert.equal(exposedPort('FROM node\n'), undefined);
  });

  it('build a Dockerfile, on its EXPOSEd port', async () => {
    const d = await folder({ Dockerfile: 'FROM nginx\nEXPOSE 8081\n' });
    const r = await applyPack(d, 'web', {});
    assert.equal(r?.pack, 'dockerfile');
    assert.equal(r?.port, 8081);
    const c = await yaml(d, 'compose.yaml');
    assert.deepEqual(c.services.app.build, { context: '.' });
    assert.equal(c.services.app.environment, undefined, 'no PORT when the Dockerfile says where it listens');
    assert.deepEqual(await yaml(d, 'tub.yaml'), { name: 'web', public: { service: 'app', port: 8081 } });
    assert.match(await readFile(path.join(d, '.dockerignore'), 'utf8'), /^\.env$/m, '.env stays out of the image');
  });

  it('give a Dockerfile without EXPOSE a PORT, or the port asked for', async () => {
    const d = await folder({ 'docker/app.Dockerfile': 'FROM node\n' });
    const r = await applyPack(d, 'web', { pack: 'dockerfile', dockerfile: 'docker/app.Dockerfile', port: 5000 });
    assert.equal(r?.port, 5000);
    const c = await yaml(d, 'compose.yaml');
    assert.deepEqual(c.services.app.build, { context: '.', dockerfile: 'docker/app.Dockerfile' });
    assert.deepEqual(c.services.app.environment, { PORT: '5000' });
    await assert.rejects(applyPack(await folder({ x: '' }), 'web', { pack: 'dockerfile', dockerfile: '../../etc/passwd' }), (e: unknown) => e instanceof TubError && e.status === 400);
  });

  it('serve plain files with Caddy, without the tub\'s own files', async () => {
    const d = await folder({ 'dist/index.html': '<p>hi', 'notes.md': 'x' });
    const r = await applyPack(d, 'site', {});
    assert.equal(r?.pack, 'static');
    assert.equal(r?.port, 80);
    const df = await readFile(path.join(d, 'Dockerfile'), 'utf8');
    assert.match(df, /^FROM caddy:/m);
    assert.match(df, /^COPY dist\/ \/srv$/m);
    const ignore = await readFile(path.join(d, '.dockerignore'), 'utf8');
    for (const f of ['.env', 'compose.yaml', 'tub.yaml', 'data/']) assert.match(ignore, new RegExp(`^${f.replace('.', '\\.')}$`, 'm'));
  });

  it('make a Railpack plan, and build it through the frontend', async () => {
    const d = await folder({ 'package.json': '{"scripts":{"start":"node s.js"}}' });
    // A stand-in railpack: records its arguments and writes a plan and info.
    const bin = path.join(d, '..', `fake-railpack-${path.basename(d)}`);
    dirs.push(bin);
    await writeFile(bin, '#!/bin/sh\necho "$@" > args.txt\necho \'{"steps":[]}\' > railpack-plan.json\necho \'{"detectedProviders":["node"],"resolvedPackages":{"node":{"resolvedVersion":"22.1.0"}},"plan":{"deploy":{"startCommand":"npm run start"}}}\' > railpack-info.json\n');
    await chmod(bin, 0o755);
    const r = await applyPack(d, 'api', { startCmd: 'node s.js', port: 3000 }, { railpack: bin });
    assert.equal(r?.pack, 'railpack');
    assert.match(await readFile(path.join(d, 'args.txt'), 'utf8'), /prepare \. --plan-out railpack-plan\.json .*--start-cmd node s\.js/);
    const c = await yaml(d, 'compose.yaml');
    assert.deepEqual(c.services.app.build, { context: '.', dockerfile: 'railpack-plan.json', args: { BUILDKIT_SYNTAX: RAILPACK_FRONTEND } });
    assert.deepEqual(c.services.app.environment, { PORT: '3000' });
    assert.ok(usesFrontend(c.services.app));
    assert.ok(r!.notes.some((n) => /node 22\.1\.0/.test(n)), r!.notes.join('; '));
    assert.ok(r!.notes.some((n) => /npm run start/.test(n)));
  });

  it('say what to do when nothing is recognised, or railpack is missing', async () => {
    await assert.rejects(applyPack(await folder({ 'README.md': 'hi' }), 'x'), (e: unknown) => e instanceof TubError && e.status === 422 && /choose a build pack/.test(e.message));
    await assert.rejects(applyPack(await folder({ 'go.mod': 'module x\n' }), 'x', {}, { railpack: '/nonexistent/railpack' }), (e: unknown) => e instanceof TubError && /railpack command is not installed/.test(e.message));
  });

  it('add to a .dockerignore only what it lacks', async () => {
    const d = await folder({ '.dockerignore': 'node_modules\n.env\n' });
    await keepOutOfImage(d, ['.env', 'data/']);
    const text = await readFile(path.join(d, '.dockerignore'), 'utf8');
    assert.equal(text.match(/^\.env$/gm)?.length, 1);
    assert.match(text, /^data\/$/m);
    assert.match(text, /^node_modules$/m);
  });
});

describe('the BuildKit builder', () => {
  it('is not needed with the containerd image store', async () => {
    const calls: string[] = [];
    const b = new Builders('t-builder', async (_c, a) => {
      calls.push(a.join(' '));
      return '[["driver-type","io.containerd.snapshotter.v1"]]';
    });
    assert.equal(await b.forFrontends(), undefined);
    assert.equal(calls.length, 1);
  });

  it('is made once, and reused', async () => {
    const calls: string[] = [];
    let made = false;
    const b = new Builders('t-builder', async (_c, a) => {
      calls.push(a.join(' '));
      if (a[0] === 'info') return '[["Backing Filesystem","extfs"]]';
      if (a[1] === 'inspect' && !made) throw new Error('no builder');
      if (a[1] === 'create') made = true;
      return '';
    });
    assert.equal(await b.forFrontends(), 't-builder');
    assert.equal(await b.forFrontends(), 't-builder');
    assert.equal(calls.filter((c) => c.startsWith('buildx create')).length, 1);
    assert.ok(calls.includes('rm -f buildx_buildkit_t-builder0'), 'a stale BuildKit container goes first');
  });

  it('says why when buildx is missing, and tries again next time', async () => {
    let n = 0;
    const b = new Builders('t-builder', async (_c, a) => {
      if (a[0] === 'info') return '[]';
      if (a[0] === 'buildx' && a[1] === 'version' && n++ === 0) throw new Error('unknown command');
      return '';
    });
    await assert.rejects(b.forFrontends(), /containerd image store, or the buildx plugin/);
    assert.equal(await b.forFrontends(), 't-builder');
  });
});
