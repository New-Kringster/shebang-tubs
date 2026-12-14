// A disk per tub against real Docker and this host: a sparse ext4 file on
// the host's own filesystem (mounted by a systemd unit, tubd sees it, the tub
// writes to it, its maximum grows while it runs, snapshots, restores and
// exports work through the mount point, it moves to a plain folder and back,
// and deleting the tub removes the unit and the file), then a btrfs subvolume
// on a throwaway btrfs disk file (instant snapshots, restore, download).
// Run: node test/disk-docker.ts (needs Docker, the host's systemd, mkfs.ext4,
// chattr, the btrfs kernel module, alpine:3 and nginx:1.27-alpine; about two minutes).
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BTRFS_HELPER, DiskControl, mountedHere } from '../src/disks.ts';
import { setProjectPrefix } from '../src/override.ts';
import { run } from '../src/run.ts';
import { TubStore } from '../src/store.ts';

setProjectPrefix('tubdtest-');
const step = (s: string) => console.log(`- ${s}`);
const base = path.join(process.env.HOME ?? '/tmp', '.cache');
await mkdir(base, { recursive: true });
const hostTool = new DiskControl({ stateDir: base, tubsDir: base });
const asRoot = (args: string[]) => hostTool.host(args);
const COMPOSE = 'services:\n  app:\n    image: nginx:1.27-alpine\n    ports: ["80"]\n    volumes: ["./data/site:/usr/share/nginx/html"]\n';

async function store(root: string) {
  const s = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [21860, 21899], disks: new DiskControl({ stateDir: path.join(root, '.tubd'), tubsDir: path.join(root, 'tubs') }) });
  await s.init();
  return s;
}
async function deploy(s: TubStore, root: string, name: string, page: string) {
  const src = path.join(root, `src-${name}`);
  await mkdir(path.join(src, 'data', 'site'), { recursive: true });
  await writeFile(path.join(src, 'compose.yaml'), COMPOSE);
  await writeFile(path.join(src, 'tub.yaml'), `name: ${name}\npublic: { service: app, port: 80 }\n`);
  await writeFile(path.join(src, 'data', 'site', 'index.html'), page);
  const zip = path.join(root, `${name}.zip`);
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', zip, '.'], { cwd: src });
  return s.deploy(name, zip);
}
const page = async (port: number) => {
  for (let i = 0; i < 50; i++) {
    const t = await fetch(`http://localhost:${port}/`).then((r) => r.text(), () => '');
    if (t) return t.trim();
    await new Promise((r) => setTimeout(r, 200));
  }
  return 'unreachable';
};

// ---- sparse ----------------------------------------------------------------------
{
  const root = await mkdtemp(path.join(base, 'tubd-disk-docker-'));
  const s = await store(root);
  const data = path.join(root, 'tubs', 'sparse1', 'data');
  try {
    step('a new tub gets a sparse disk of its own, with what it arrived with on it');
    assert.equal((await s.machineDisks()).kind, 'sparse');
    const r = await deploy(s, root, 'sparse1', 'from the zip');
    assert.equal((await s.get('sparse1')).disk, 'sparse');
    assert.ok(await mountedHere(data));
    assert.equal(await page(r.port!), 'from the zip');
    let info = await s.diskInfo('sparse1');
    assert.ok(info.mounted && (info.allocatedBytes ?? 0) < 200 * 1024 ** 2 && (info.maxBytes ?? 0) >= 1024 ** 3, JSON.stringify(info));

    step('the tub writes to it; the maximum goes up while it runs');
    await run('docker', ['compose', '-p', 'tubdtest-sparse1', 'exec', '-T', 'app', 'sh', '-c', 'echo written by the tub > /usr/share/nginx/html/index.html'], { cwd: path.dirname(data) }).catch(async () => {
      const id = (await run('docker', ['ps', '-q', '--filter', 'label=com.docker.compose.project=tubdtest-sparse1'])).trim();
      await run('docker', ['exec', id, 'sh', '-c', 'echo written by the tub > /usr/share/nginx/html/index.html']);
    });
    assert.equal((await readFile(path.join(data, 'site', 'index.html'), 'utf8')).trim(), 'written by the tub');
    const bigger = (info.maxBytes ?? 0) + 4 * 1024 ** 3;
    const before = info.sizeBytes ?? 0;
    info = await s.setDisk('sparse1', { maxBytes: bigger });
    assert.equal(info.maxBytes, bigger);
    assert.ok((info.sizeBytes ?? 0) > before + 3 * 1024 ** 3, `the filesystem grew: ${before} -> ${info.sizeBytes}`);
    assert.equal(await page(r.port!), 'written by the tub', 'it kept running');

    step('snapshots and restores work through the mount point; exports carry data/ but not lost+found');
    const snap = await s.snapshot('sparse1', { note: 'before' });
    await writeFile(path.join(root, 'x'), '');
    await asRoot(['sh', '-c', 'echo changed > "$1"/site/index.html', 'sh', data]);
    await s.restoreSnapshot('sparse1', snap.id);
    assert.ok(await mountedHere(data), 'still the disk');
    assert.equal(await page(r.port!), 'written by the tub');
    const zip = await s.export('sparse1', {});
    const listing = await run('7z', ['l', zip]);
    assert.match(listing, /data[/\\]site[/\\]index\.html/);
    assert.doesNotMatch(listing, /lost\+found/);

    step('to a plain folder and back, the data along each time');
    info = await s.setDisk('sparse1', { disk: false });
    assert.equal(info.kind, 'folder');
    assert.ok(!(await mountedHere(data)));
    assert.equal(await page(r.port!), 'written by the tub');
    info = await s.setDisk('sparse1', { disk: true });
    assert.equal(info.kind, 'sparse');
    assert.equal(await page(r.port!), 'written by the tub');

    step('deleting the tub removes its unit and its file');
    const unit = (await asRoot(['systemd-escape', '--path', '--suffix=mount', data])).trim();
    await s.remove('sparse1');
    assert.match(await asRoot(['sh', '-c', 'systemctl is-enabled "$1" 2>&1 || true', 'sh', unit]), /not-found|disabled|No such file/);
    assert.ok(!existsSync(path.join(root, '.tubd', 'disks', 'sparse1.ext4')));
  } finally {
    await s.remove('sparse1').catch(() => undefined);
    await asRoot(['rm', '-rf', root]).catch(() => undefined);
  }
}

// ---- btrfs -------------------------------------------------------------------------
{
  const img = path.join(base, `tubd-disk-docker-btrfs-${Date.now()}.img`);
  const mnt = `${img.replace(/\.img$/, '')}`;
  await run('docker', ['build', '-q', '-t', BTRFS_HELPER, '-'], { input: 'FROM alpine:3\nRUN apk add --no-cache btrfs-progs coreutils\n' });
  await run('truncate', ['-s', '1G', img]);
  await run('docker', ['run', '--rm', '-v', `${img}:${img}`, BTRFS_HELPER, 'mkfs.btrfs', '-q', '-f', img]);
  await mkdir(mnt, { recursive: true });
  await asRoot(['mount', '-o', 'loop', img, mnt]);
  await asRoot(['chown', `${process.getuid!()}:${process.getgid!()}`, mnt]);
  try {
    const s = await store(mnt);
    const data = path.join(mnt, 'tubs', 'btrfs1', 'data');
    step('on btrfs: data/ is a subvolume');
    assert.equal((await s.machineDisks()).kind, 'btrfs');
    const r = await deploy(s, mnt, 'btrfs1', 'version 1');
    assert.equal((await s.get('btrfs1')).disk, 'btrfs');
    assert.match(await run('docker', ['run', '--rm', '--privileged', '-v', `${mnt}:${mnt}`, BTRFS_HELPER, 'btrfs', 'subvolume', 'show', data]), /Name:\s+data/);
    assert.equal(await page(r.port!), 'version 1');

    step('a snapshot is instant (a read-only subvolume, nothing copied); restore swaps it back in');
    assert.equal((await s.setDisk('btrfs1', { maxBytes: '64M' })).maxBytes, 64 * 1024 ** 2);
    const snap = await s.snapshot('btrfs1', {});
    const meta = (await s.snapshotList('btrfs1')).snapshots.find((x) => x.id === snap.id)!;
    assert.equal(meta.instant, true);
    await asRoot(['sh', '-c', 'echo version 2 > "$1"/site/index.html', 'sh', data]);
    assert.equal(await page(r.port!), 'version 2');
    await s.restoreSnapshot('btrfs1', snap.id);
    assert.equal(await page(r.port!), 'version 1');
    step('the restored btrfs disk still refuses writes over its cap');
    await assert.rejects(asRoot(['dd', 'if=/dev/zero', 'of=' + path.join(data, 'overflow'), 'bs=1M', 'count=72', 'conv=fsync']), /quota exceeded/i);
    await asRoot(['unlink', path.join(data, 'overflow')]);
    const dl = await s.snapshotFile('btrfs1', snap.id);
    assert.match(await run('7z', ['l', dl.file]), /data[/\\]site[/\\]index\.html/);
    await s.remove('btrfs1');
    assert.ok(!existsSync(data));
  } finally {
    await asRoot(['umount', mnt]).catch(() => undefined);
    await asRoot(['rm', '-rf', mnt, img]).catch(() => undefined);
  }
}
console.log('PASS');
