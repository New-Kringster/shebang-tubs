// @ts-check
// `new`: every starter is written whole with the tub's name in it, and is a
// tub tubd takes as it is.

import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { readSite } from '../src/site.js';
import { STARTERS, STARTERS_DIR, StarterError, writeStarter } from '../src/starters.js';

const root = mkdtempSync(path.join(tmpdir(), 'tubs-new-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** @param {string} dir @returns {string[]} */
const files = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name))).sort();

describe('starters', () => {
  test('the list is the folder', () => {
    assert.ok(STARTERS_DIR);
    assert.deepEqual(readdirSync(STARTERS_DIR).sort(), Object.keys(STARTERS).sort());
  });

  for (const starter of Object.keys(STARTERS)) {
    test(`${starter}: every file, the name filled in`, () => {
      const dir = path.join(root, starter);
      const written = writeStarter(starter, dir, 'my-tub');
      assert.deepEqual(written.slice().sort(), files(path.join(/** @type {string} */ (STARTERS_DIR), starter)).map((f) => f.replace(/^gitignore$/, '.gitignore')).sort());
      assert.deepEqual(files(dir), written.slice().sort());
      for (const f of written) {
        const text = readFileSync(path.join(dir, f), 'utf8');
        assert.ok(!text.includes('{{'), `${f} still has a placeholder`);
      }
      assert.match(readFileSync(path.join(dir, 'tub.yaml'), 'utf8'), /^name: my-tub$/m);
      if (starter !== 'page') assert.match(readFileSync(path.join(dir, '.gitignore'), 'utf8'), /^\.env$/m, '.env stays out of git');
    });
  }

  test('page and form are sites dev and tubd take', async () => {
    const page = await readSite(path.join(root, 'page'));
    assert.deepEqual([page.functions, page.assets, page.notFound], [false, 'public', '404-page']);
    const form = await readSite(path.join(root, 'form'));
    assert.deepEqual([form.functions, form.assets], [true, 'public']);
    assert.equal(JSON.parse(readFileSync(path.join(root, 'form', 'wrangler.json'), 'utf8')).name, 'my-tub');
  });

  test('files are readable by a container\'s own user, however the package was unpacked', () => {
    const src = mkdtempSync(path.join(tmpdir(), 'tubs-starters-'));
    try {
      cpSync(/** @type {string} */ (STARTERS_DIR), src, { recursive: true });
      for (const f of files(src)) chmodSync(path.join(src, f), f.endsWith('restore.sh') ? 0o700 : 0o600); // npm under umask 077
      const dir = path.join(root, 'tight');
      for (const f of writeStarter('app', dir, 'my-tub', src)) assert.equal(statSync(path.join(dir, f)).mode & 0o777, f.endsWith('restore.sh') ? 0o755 : 0o644, f);
    } finally {
      rmSync(src, { recursive: true, force: true });
    }
  });

  test('app parts are where compose looks', () => {
    for (const f of ['compose.yaml', 'db/schema.sql', 'db/restore.sh', 'services/app/Dockerfile', 'services/app/package-lock.json']) assert.ok(existsSync(path.join(root, 'app', f)), f);
  });

  test('refusals', () => {
    assert.throws(() => writeStarter('nope', path.join(root, 'x'), 'my-tub'), StarterError);
    assert.throws(() => writeStarter('page', path.join(root, 'y'), 'My_Tub'), /tub name/);
    mkdirSync(path.join(root, 'full'));
    writeFileSync(path.join(root, 'full', 'a'), '');
    assert.throws(() => writeStarter('page', path.join(root, 'full'), 'my-tub'), /not an empty folder/);
    mkdirSync(path.join(root, 'empty'));
    assert.ok(writeStarter('page', path.join(root, 'empty'), 'my-tub').length);
  });
});

// The repository's tubd reads them as it would on deploy.
const TUBD = new URL('../../tubd/src/', import.meta.url);
describe('as tubd reads them', { skip: !existsSync(new URL('sites.ts', TUBD)) }, () => {
  test('sites pass tubd readSite; app compose and tub.yaml parse', async () => {
    const sites = await import(new URL('sites.ts', TUBD).href);
    const page = await sites.readSite(path.join(root, 'page'));
    assert.deepEqual([page.functions, page.kv, page.notFound], [false, false, '404-page']);
    const form = await sites.readSite(path.join(root, 'form'));
    assert.deepEqual([form.functions, form.kv], [true, true]);
    const { parse } = await import(new URL('../node_modules/yaml/dist/index.js', TUBD).href);
    const compose = parse(readFileSync(path.join(root, 'app', 'compose.yaml'), 'utf8'));
    assert.deepEqual(Object.keys(compose.services).sort(), ['app', 'db', 'export', 'restore']);
    assert.deepEqual(compose.services.export.profiles, ['tub-export']);
    const tub = parse(readFileSync(path.join(root, 'app', 'tub.yaml'), 'utf8'));
    assert.deepEqual(tub.export, { quiesce: ['app'], exclude: ['data/db'] });
    assert.deepEqual(tub.public, { service: 'app', port: 3000 });
  });
});
