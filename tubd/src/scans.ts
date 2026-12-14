import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from './errors.ts';
import { run } from './run.ts';

// Trivy 0.77.0. Only the saved image is mounted. No Docker socket or tub volumes.
const scanner = 'aquasec/trivy@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36';
interface Finding {
  VulnerabilityID: string;
  PkgName: string;
  InstalledVersion: string;
  FixedVersion?: string;
  Severity: string;
}
export function summarize(report: { SchemaVersion: number; Results?: { Vulnerabilities?: Finding[] }[] }) {
  if (report.SchemaVersion !== 2) throw new Error('Unexpected Trivy report');
  const findings = (report.Results ?? []).flatMap(r => r.Vulnerabilities ?? []);
  const counts: Record<string, number> = {};
  for (const v of findings) counts[v.Severity] = (counts[v.Severity] ?? 0) + 1;
  const order = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];
  findings.sort((a, b) => order.indexOf(a.Severity) - order.indexOf(b.Severity));
  return {
    counts, total: findings.length,
    findings: findings.slice(0, 500).map(v => ({
      id: v.VulnerabilityID, package: v.PkgName, version: v.InstalledVersion,
      fixed: v.FixedVersion, severity: v.Severity,
    })),
  };
}

interface Report {
  at: string;
  images: (ReturnType<typeof summarize> & { image: string; services: string[] })[];
}

export class ImageScans {
  private active?: string;
  private readonly dir: string;
  constructor(stateDir: string) {
    this.dir = path.join(stateDir, 'scans');
  }

  async get(name: string) {
    const file = path.join(this.dir, name + '.json');
    const data = await readFile(file, 'utf8').catch(e => {
      if (e.code !== 'ENOENT') throw e;
      return '{}';
    });
    return { ...JSON.parse(data) as { report?: Report; error?: string; attempted?: string }, running: this.active === name };
  }

  async forget(name: string) {
    if (this.active === name) throw new TubError(409, 'wait for the image scan to finish');
    await rm(path.join(this.dir, name + '.json'), { force: true });
  }

  async scan(name: string, project: string) {
    if (this.active) throw new TubError(409, 'another image scan is running');
    this.active = name;
    const file = path.join(this.dir, name + '.json');
    const attempted = new Date().toISOString();
    const save = async (value: object) => {
      await writeFile(file + '.tmp', JSON.stringify({ attempted, ...value }), { mode: 0o600 });
      await rename(file + '.tmp', file);
    };
    try {
      await mkdir(this.dir, { recursive: true });
      const ids = (await run('docker', ['ps', '-aq', '--filter', 'label=com.docker.compose.project=' + project])).trim();
      if (!ids) throw new TubError(409, 'no containers to scan');
      const rows = await run('docker', ['inspect', '-f', '{{.Image}} {{index .Config.Labels "com.docker.compose.service"}}', ...ids.split(/\s+/)]);
      const images = new Map<string, Set<string>>();
      for (const line of rows.trim().split('\n')) {
        const [image, service] = line.split(' ');
        if (!image || !service) throw new Error('invalid container metadata');
        if (!images.has(image)) images.set(image, new Set());
        images.get(image)!.add(service);
      }
      const report: Report = { at: attempted, images: [] };
      for (const [image, services] of images) {
        const scratch = await mkdtemp(path.join(this.dir, 'image-'));
        try {
          await run('docker', ['image', 'save', '-o', path.join(scratch, 'input.tar'), image]);
          await mkdir(path.join(this.dir, 'cache'), { recursive: true });
          const output = await run('docker', ['run', '--rm', '--user', String(process.getuid!()), '--cap-drop=ALL', '--security-opt=no-new-privileges',
            '-v', scratch + ':/scan:ro', '-v', path.join(this.dir, 'cache') + ':/cache', scanner,
            'image', '--cache-dir', '/cache', '--skip-version-check', '--no-progress', '--timeout', '10m',
            '--scanners', 'vuln', '--format', 'json', '--input', '/scan/input.tar']);
          report.images.push({ image, services: [...services], ...summarize(JSON.parse(output)) });
        } finally {
          await rm(scratch, { recursive: true, force: true });
        }
      }
      await save({ report });
      return report;
    } catch (e) {
      const error = e instanceof TubError ? e.message : 'image scan failed, check Docker, free space and Trivy database connectivity';
      await save({ report: (await this.get(name)).report, error });
      throw new TubError(e instanceof TubError ? e.status : 502, error);
    } finally {
      this.active = undefined;
    }
  }
}
