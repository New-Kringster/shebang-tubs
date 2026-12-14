import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ImageScans } from '../src/scans.ts';
import { run } from '../src/run.ts';

const dir = await mkdtemp(path.join(tmpdir(), 'scan-test-'));
const scans = new ImageScans(dir);
const project = 'tub-scan-' + process.pid;
const id = (await run('docker', ['create', '--label', 'com.docker.compose.project=' + project, '--label', 'com.docker.compose.service=app', 'alpine:3'])).trim();
try {
  const report = await scans.scan('sample', project);
  assert.deepEqual(report.images[0]?.services, ['app']);
  assert.deepEqual((await scans.get('sample')).report, JSON.parse(JSON.stringify(report)));
  console.log('PASS', report.images[0]?.counts);
} finally {
  await run('docker', ['rm', id]);
  await rm(dir, { recursive: true });
}
