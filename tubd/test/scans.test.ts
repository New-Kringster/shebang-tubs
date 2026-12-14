import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { TubStore } from '../src/store.ts';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { summarize } from '../src/scans.ts';

it('preserves complete totals but bounds the report with urgent fixes first', () => {
  const low = { VulnerabilityID: 'low', PkgName: 'pkg', InstalledVersion: '1', Severity: 'LOW' };
  const result = summarize({ SchemaVersion: 2, Results: [{ Vulnerabilities: [
    ...Array(501).fill(low), { ...low, Severity: 'CRITICAL', FixedVersion: '2' },
  ] }] });
  assert.deepEqual(result.counts, { LOW: 501, CRITICAL: 1 });
  assert.equal(result.findings.length, 500);
  assert.equal(result.findings[0]?.fixed, '2');
  assert.throws(() => summarize({ SchemaVersion: 1 }));
});

it('runs opted-in scans after 02:00 UTC once per day, even if the last attempt failed', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scan-clock-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new TubStore({ dir, hostAddress: 'localhost', portRange: [22000, 22010] });
  await mkdir(store.stateDir);
  const record = { createdAt: new Date().toISOString(), fixedPorts: [] };
  await writeFile(path.join(store.stateDir, 'state.json'), JSON.stringify({ tubs: { notes: record, other: record } }));
  await store.setScan('notes', true);
  const scan = t.mock.method(store, 'scanImages', async () => ({ at: '', images: [] }));
  await store.scheduledScans(new Date('2026-10-01T01:59:00Z'));
  assert.equal(scan.mock.callCount(), 0);
  await store.scheduledScans(new Date('2026-10-01T02:00:00Z'));
  assert.equal(scan.mock.callCount(), 1);
  assert.deepEqual(scan.mock.calls[0]!.arguments, ['notes']);
  const scans = path.join(store.stateDir, 'scans');
  await mkdir(scans);
  await writeFile(path.join(scans, 'notes.json'), JSON.stringify({ attempted: '2026-10-01T02:00:00Z', error: 'offline' }));
  await store.scheduledScans(new Date('2026-10-01T23:59:00Z'));
  assert.equal(scan.mock.callCount(), 1);
  await store.scheduledScans(new Date('2026-10-02T03:00:00Z'));
  assert.equal(scan.mock.callCount(), 2);
  await store.setScan('notes', false);
  await store.scheduledScans(new Date('2026-10-03T03:00:00Z'));
  assert.equal(scan.mock.callCount(), 2);
});
