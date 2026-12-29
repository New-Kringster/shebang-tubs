// Off-site copies against real Docker and a real S3 server (SeaweedFS, which
// checks signatures): settings tested, each snapshot copied and encrypted,
// pulled back and restored, the oldest let go past keep, and a wrong
// passphrase refused. Run: node test/offsite-docker.ts with an S3 server at
// OFFSITE_ENDPOINT (default http://127.0.0.1:21899) whose key is
// tubstestkey / tubstestsecret123; needs Docker, 7z and busybox:1.36.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AlertDesk } from '../src/alert-desk.ts';
import { Copies } from '../src/modules/offsite/copies.ts';
import { Offsite } from '../src/modules/offsite/offsite.ts';
import { setProjectPrefix } from '../src/override.ts';
import { run } from '../src/run.ts';
import { TubStore } from '../src/store.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-offsite-docker-'));
setProjectPrefix('tubdtest-');
await mkdir(path.join(root, '.tubd'), { recursive: true });
const offsite = new Offsite(path.join(root, '.tubd'));
const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [21870, 21879] });
const copies = new Copies({ storage: offsite, shelf: store.shelf, alerts: new AlertDesk(), waiting: path.join(root, 'waiting.json'), log: console.error });
store.shelf.onTaken((tub, id) => copies.take(tub, id));
const step = (s: string) => console.log(`- ${s}`);
const endpoint = process.env.OFFSITE_ENDPOINT ?? 'http://127.0.0.1:21899';
const bucket = `tubs-test-${Date.now()}`;
const src = path.join(root, 'src');
const dataFile = path.join(root, 'tubs', 'offy', 'data', 'notes.txt');

try {
  await store.init();
  step('the settings are tested, and a wrong key fails');
  await offsite.set({ endpoint, region: 'us-east-1', bucket, accessKeyId: 'tubstestkey', secretAccessKey: 'wrong-secret' });
  await (offsite as unknown as { s3: (m: string, k: string) => Promise<Buffer> }).s3('PUT', '').catch(() => undefined);
  await assert.rejects(offsite.test(), /answered 403/);
  await offsite.set({ secretAccessKey: 'tubstestsecret123', passphrase: 'a long passphrase', keep: 2, on: true });
  await (offsite as unknown as { s3: (m: string, k: string) => Promise<Buffer> }).s3('PUT', '');
  assert.equal((await offsite.test()).ok, true);

  step('a snapshot is copied, encrypted');
  await mkdir(path.join(src, 'data'), { recursive: true });
  await writeFile(path.join(src, 'tub.yaml'), 'name: offy\n');
  await writeFile(path.join(src, 'compose.yaml'), 'services:\n  app:\n    image: busybox:1.36\n    command: ["sleep", "3600"]\n    volumes: ["./data:/data"]\n');
  await writeFile(path.join(src, 'data', 'notes.txt'), 'first\n');
  const zip = path.join(root, 'up.zip');
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', zip, '.'], { cwd: src });
  await store.deploy('offy', zip, undefined, 'agent');
  const first = await store.snapshot('offy', { by: 'agent' });
  await copies.idle();
  const there = await copies.list('offy');
  assert.deepEqual(there.map((c) => c.id), [first.id]);
  assert.ok((await store.snapshotList('offy')).snapshots[0]!.offsite, 'the snapshot says it is off-site');
  const raw = path.join(root, 'raw.bin');
  await (offsite as unknown as { s3: (m: string, k: string, o: object) => Promise<Buffer> }).s3('GET', there[0]!.key, { toFile: raw });
  assert.equal((await readFile(raw)).subarray(0, 8).toString(), 'TUBSENC1', 'what left is encrypted');

  step('pulled back after the local one is gone, it restores');
  await writeFile(dataFile, 'changed\n');
  await store.deleteSnapshot('offy', first.id);
  const pulled = await copies.pull('offy', first.id, 'agent');
  assert.equal(pulled.id, first.id);
  assert.equal(pulled.at, first.at);
  await store.restoreSnapshot('offy', first.id, { by: 'agent' });
  assert.equal(await readFile(dataFile, 'utf8'), 'first\n');

  step('only the newest copies stay');
  await store.snapshot('offy');
  await store.snapshot('offy');
  await copies.idle();
  const left = await copies.list('offy');
  assert.equal(left.length, 2, left.map((c) => c.id).join(' '));
  assert.ok(!left.some((c) => c.id === first.id));

  step('sync copies what is missing; a wrong passphrase cannot read a copy');
  await offsite.set({ on: false });
  const older = await store.snapshot('offy');
  const middle = await store.snapshot('offy');
  const quiet = await store.snapshot('offy');
  await copies.idle();
  assert.ok(!(await copies.list('offy')).some((c) => [older.id, middle.id, quiet.id].includes(c.id)), 'off: not copied');
  await offsite.set({ on: true });
  const synced = await copies.sync();
  assert.deepEqual(synced.copied, [`offy/${quiet.id}`, `offy/${middle.id}`], 'only the newest keep (2): an older one would be let go as soon as it arrived');
  await offsite.set({ passphrase: 'not it' });
  const id = quiet.id;
  await store.deleteSnapshot('offy', id);
  await assert.rejects(copies.pull('offy', id), /passphrase is wrong/);
  console.log('ok');
} finally {
  await store.remove('offy').catch(() => undefined);
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
}
