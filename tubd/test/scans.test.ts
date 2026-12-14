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
