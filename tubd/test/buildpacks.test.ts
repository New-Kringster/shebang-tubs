// Build packs: what tubd writes into a folder that has no compose file.
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { parse } from 'yaml';
import { applyPack, detectPack, exposedPort, keepOutOfImage, needsPack, RAILPACK_FRONTEND, usesFrontend } from '../src/buildpacks.ts';
import { Builders } from '../src/builder.ts';
import { TubError } from '../src/errors.ts';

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
