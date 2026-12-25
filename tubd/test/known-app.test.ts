import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { mainImage, repoOf, type KnownApps } from '../src/known-app.ts';
import { Templates } from '../src/templates.ts';

const root = path.join(import.meta.dirname, '..');

describe('known apps', () => {
  let apps: KnownApps;
  let dir: string;
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-app-'));
    apps = await new Templates(path.join(root, 'templates', 'coolify.json'), dir).apps();
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it('reads the repository of an image', () => {
    assert.equal(repoOf('lscr.io/linuxserver/plex:1.2'), 'linuxserver/plex');
    assert.equal(repoOf('docker.io/library/ghost:5-alpine@sha256:abc'), 'ghost');
    assert.equal(repoOf('localhost:5000/me/app'), 'me/app');
    assert.equal(repoOf('jellyfin/jellyfin:${TAG:-latest}'), 'jellyfin/jellyfin');
  });

  it('takes the service people open, and none that is built here', () => {
    const compose = 'services:\n  web:\n    image: ghost:5\n  db:\n    image: mysql:8\n';
    assert.equal(mainImage(compose, 'web'), 'ghost:5');
    assert.equal(mainImage(compose), undefined);
    assert.equal(mainImage('services:\n  app:\n    build: .\n    image: ghost:5\n'), undefined);
  });

  it('knows an app by its image, from any publisher that packages it', () => {
    assert.equal(apps.ofImage('ghcr.io/browserless/chromium:v2.63.1'), 'browserless');
    assert.equal(apps.ofImage('lscr.io/linuxserver/code-server:4.145.2'), 'code-server');
    assert.equal(apps.ofImage('jellyfin/jellyfin:latest'), 'jellyfin');
    assert.equal(apps.ofImage('grafana/grafana-oss'), 'grafana');
    assert.equal(apps.ofImage('louislam/uptime-kuma:1'), 'uptime-kuma', 'not one of its variants');
  });

  it('does not guess from images any app may use, or from a name alone', () => {
    for (const image of ['nginx:alpine', 'caddy:2', 'node:22', 'zero:latest', 'someone/plane:1', 'shebang-tubs/sites:1.2']) assert.equal(apps.ofImage(image), undefined, image);
  });

  it('knows a tub, and asks again when its files change', async () => {
    const meta = { public: { service: 'web', port: 80 } };
    await writeFile(path.join(dir, 'tub.yaml'), "# From Coolify's appflowy template (Apache-2.0), converted by shebang tubs.\nname: x\n");
    await writeFile(path.join(dir, 'compose.yaml'), 'services:\n  web:\n    image: nginx\n');
    assert.equal(await apps.of(dir, meta), 'appflowy');
    await writeFile(path.join(dir, 'tub.yaml'), 'name: x\n');
    assert.equal(await apps.of(dir, meta), undefined);
    await writeFile(path.join(dir, 'compose.yaml'), 'services:\n  web:\n    image: ghost:5\n');
    assert.equal(await apps.of(dir, meta), 'ghost');
    await writeFile(path.join(dir, 'compose.yaml'), 'services: [not, a, map');
    assert.equal(await apps.of(dir, meta), undefined);
  });

  it('has a logo for every app, and backs only logos that exist', async () => {
    const logos = new Set((await readdir(path.join(root, 'web', 'template-icons'))).map((f) => f.replace(/\.png$/, '')));
    for (const t of await new Templates(path.join(root, 'templates', 'coolify.json'), dir).list()) assert.ok(logos.has(t.slug), t.slug);
    const { FULL, LIGHT } = (await import('../web/logos.js')) as { FULL: Set<string>; LIGHT: Set<string> };
    for (const s of [...FULL, ...LIGHT]) assert.ok(logos.has(s), s);
    assert.ok(![...FULL].some((s) => LIGHT.has(s)));
  });
});
