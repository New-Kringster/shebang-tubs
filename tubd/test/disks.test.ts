// A tub's own disk, without one: snapshots that keep data/ apart (as an
// instant btrfs snapshot does), downloads that put it back in the zip, and
// restores that replace what a mount point holds without removing it. The
// btrfs and sparse disks themselves are covered by test/disk-docker.ts.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { run } from '../src/run.ts';
import { replaceContents, Snapshots, type SnapshotDisk } from '../src/snapshots.ts';

describe('snapshots on a tub\'s own disk', () => {
  let root: string;
  let tub: string;
  let snaps: Snapshots;
  const removed: string[] = [];
  // A stand-in for btrfs: a copy instead of a subvolume snapshot.
  const disk: SnapshotDisk = {
    snapshot: async (d, dest) => void (await run('cp', ['-a', d, dest])),
    restore: async (src, d) => {
      const copy = path.join(root, 'copy');
      await run('cp', ['-a', src, copy]);
      await replaceContents(d, copy);
      await rm(copy, { recursive: true });
    },
  };

  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'tubd-disks-'));
    tub = path.join(root, 'tubs', 'notes');
    await mkdir(path.join(tub, 'data', 'db'), { recursive: true });
    await mkdir(path.join(tub, 'data', 'lost+found'), { recursive: true });
    await writeFile(path.join(tub, 'data', 'db', 'rows'), 'v1\n');
    await writeFile(path.join(tub, '.env'), 'A=1\n');
    snaps = new Snapshots(path.join(root, '.tubd'));
    snaps.removeSubvolume = async (d) => (removed.push(path.basename(d)), rm(d, { recursive: true, force: true }));
    await snaps.init();
  });
  after(() => rm(root, { recursive: true, force: true }));

  it('keeps data/ apart from the zip, and the download has it back, without lost+found', async () => {
    const { snapshot } = await snaps.take('notes', tub, { reason: 'manual', disk });
    assert.equal(snapshot.instant, true);
    const dir = path.join(root, '.tubd', 'snapshots', 'notes');
    assert.ok(existsSync(path.join(dir, `${snapshot.id}.data`, 'db', 'rows')));
    const listing = await run('7z', ['l', '-slt', snaps.zipOf('notes', snapshot.id)]);
    assert.doesNotMatch(listing, /Path = data/);
    const dl = await snaps.downloadOf('notes', snapshot.id);
    const all = await run('7z', ['l', '-slt', dl]);
    assert.match(all, /Path = data[/\\]db[/\\]rows/);
    assert.match(all, /Path = \.env/);
    assert.doesNotMatch(all, /lost\+found/);
  });

  it('restores into data/ as it is (a mount point stays), from the kept copy', async () => {
    const [s] = await snaps.list('notes');
    await writeFile(path.join(tub, 'data', 'db', 'rows'), 'v2\n');
    await writeFile(path.join(tub, 'data', 'new-file'), 'x');
    await snaps.restore('notes', s!.id, tub, { disk });
    assert.equal(await readFile(path.join(tub, 'data', 'db', 'rows'), 'utf8'), 'v1\n');
    assert.ok(!existsSync(path.join(tub, 'data', 'new-file')));
    assert.ok(existsSync(path.join(tub, 'data', 'lost+found')), 'the disk\'s own folder stays');
  });

  it('a plain snapshot restores into a data/ that can\'t be removed, and deleting an instant one deletes its subvolume', async () => {
    const plain = (await snaps.take('notes', tub, { reason: 'manual' })).snapshot;
    assert.equal(plain.instant, undefined);
    await writeFile(path.join(tub, 'data', 'db', 'rows'), 'v3\n');
    await snaps.restore('notes', plain.id, tub);
    assert.equal(await readFile(path.join(tub, 'data', 'db', 'rows'), 'utf8'), 'v1\n');
    const instant = (await snaps.list('notes')).find((x) => x.instant)!;
    await snaps.delete('notes', instant.id);
    assert.deepEqual(removed, [`${instant.id}.data`]);
    assert.ok(!(await readdir(path.join(root, '.tubd', 'snapshots', 'notes'))).some((f) => f.startsWith(instant.id)));
  });
});
