// deployment.yaml: what it says, how it notices a move, and how the override
// mounts it.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { parse } from 'yaml';
import { deploymentEnv, nextDeployment, placeHash, readDeployment, renderDeployment, writeDeployment, type Deployment } from '../src/deployment.ts';
import { buildOverride } from '../src/override.ts';

const here = (url: string): Omit<Deployment, 'changed_at' | 'previous'> => ({
  tub: 'notes',
  instance: { name: 'home' },
  public_url: url,
  lan_url: 'http://box:20001',
  public_urls: url.startsWith('https') ? [url] : [],
  services: { app: { port: 3000, host_port: 20001, lan_url: 'http://box:20001', url, public_urls: [] } },
  timezone: 'UTC',
});

describe('deployment.yaml', () => {
  it('keeps changed_at while the tub stays put, and records where it was when it moves', () => {
    const t0 = new Date('2026-11-25T00:00:00Z');
    const first = nextDeployment(here('http://box:20001'), undefined, t0);
    assert.equal(first.changed_at, t0.toISOString());
    assert.equal(first.previous, undefined);
    const same = nextDeployment({ ...here('http://box:20001'), instance: { name: 'renamed' } }, first, new Date('2026-11-26T00:00:00Z'));
    assert.equal(same.changed_at, t0.toISOString(), 'the instance name is not where the tub is');
    const t2 = new Date('2026-11-27T00:00:00Z');
    const moved = nextDeployment(here('https://notes.example.com'), same, t2);
    assert.equal(moved.changed_at, t2.toISOString());
    assert.equal(moved.previous?.public_url, 'http://box:20001');
    assert.equal(moved.previous?.until, t2.toISOString());
    assert.equal(deploymentEnv(moved).TUB_PREVIOUS_PUBLIC_URL, 'http://box:20001');
    assert.notEqual(placeHash(first), placeHash(moved));
    // Staying put after the move keeps the record of it.
    assert.equal(nextDeployment(here('https://notes.example.com'), moved).previous?.public_url, 'http://box:20001');
  });

  it('is written in place as commented YAML, and read back', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-dep-'));
    try {
      const d = nextDeployment(here('https://notes.example.com'), undefined);
      assert.equal(await writeDeployment(dir, renderDeployment(d)), true);
      const ino = (await stat(path.join(dir, 'deployment.yaml'))).ino;
      assert.equal(await writeDeployment(dir, renderDeployment(d)), false, 'unchanged: not rewritten');
      const moved = nextDeployment(here('https://notes.other.org'), d);
      await writeDeployment(dir, renderDeployment(moved));
      assert.equal((await stat(path.join(dir, 'deployment.yaml'))).ino, ino, 'same file, so a mounted container sees it');
      const text = await readFile(path.join(dir, 'deployment.yaml'), 'utf8');
      assert.match(text, /^# Where this copy of the tub runs/);
      assert.equal((parse(text) as Deployment).public_url, 'https://notes.other.org');
      assert.equal((await readDeployment(dir))?.previous?.public_url, 'https://notes.example.com');
      await writeFile(path.join(dir, 'deployment.yaml'), ': not yaml : [');
      assert.equal(await readDeployment(dir), undefined);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('the override mounts it read-only, labelled with where the tub is', () => {
    const y = parse(buildOverride('notes', new Map([['app', { hostPort: 20001, port: 3000 }]]), ['app'], undefined, { services: ['app'], mount: '/run/tub/deployment.yaml', hash: 'abc123' })) as {
      services: Record<string, { volumes: { type: string; source: string; target: string; read_only: boolean }[]; labels: Record<string, string> }>;
    };
    assert.deepEqual(y.services.app!.volumes, [{ type: 'bind', source: './deployment.yaml', target: '/run/tub/deployment.yaml', read_only: true }]);
    assert.equal(y.services.app!.labels['tub.deployment'], 'abc123');
  });
});
