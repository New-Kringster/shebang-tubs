// Plain Docker Compose projects as tubs. A folder (or one compose file) that
// was never made for shebang tubs still deploys: tubd renames its compose file
// to compose.yaml, works out which service is the web app from its `ports:`,
// and writes a tub.yaml saying so. Named volumes are kept inside the tub
// folder by tubd's override (see `namedVolumes`), so data still travels.
import { existsSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import type { PublicService } from './meta.ts';

/** The names Docker Compose looks for, in its own order of preference. */
export const COMPOSE_NAMES = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'] as const;

/**
 * Container ports that are not web apps: databases, brokers, mail, DNS, TURN.
 * A service that only listens on these stays on its own fixed port rather than
 * becoming the tub's public service.
 */
const NOT_WEB = new Set([21, 22, 23, 25, 53, 110, 143, 389, 443, 465, 587, 636, 993, 995, 1433, 1521, 1883, 2181, 3306, 3478, 4222, 5349, 5432, 5672, 6379, 6380, 8883, 9042, 9092, 9200, 9300, 11211, 25565, 26257, 27017, 28015]);

export interface Adopted {
  /** The compose file it arrived with, when that was not compose.yaml. */
  renamed?: string;
  /** Whether tubd wrote tub.yaml (the folder had none). */
  wroteMeta: boolean;
  /** The public services it chose, main first. */
  publics: PublicService[];
}

/**
 * Makes a plain compose project in `dir` a tub named `name`: compose.yaml
 * under that name, and a tub.yaml when there is none. A folder with neither
 * a compose file nor tub.yaml is left for readMeta to refuse.
 */
export async function adoptCompose(dir: string, name: string): Promise<Adopted> {
  const out: Adopted = { wroteMeta: false, publics: [] };
  if (!existsSync(path.join(dir, 'compose.yaml'))) {
    const found = COMPOSE_NAMES.find((n) => existsSync(path.join(dir, n)));
    if (!found) return out;
    await rename(path.join(dir, found), path.join(dir, 'compose.yaml'));
    out.renamed = found;
  }
  // A tub of its own makes its .env with its init command; leave that to it.
  if (existsSync(path.join(dir, 'tub.yaml'))) return out;
  // A plain project with `env_file: .env` fails without one; an empty one is harmless.
  if (!existsSync(path.join(dir, '.env'))) await writeFile(path.join(dir, '.env'), '', { mode: 0o600 });
  const compose = parse(await readFile(path.join(dir, 'compose.yaml'), 'utf8')) as unknown;
  out.publics = guessPublics(compose);
  await writeFile(path.join(dir, 'tub.yaml'), plainMeta(name, out.publics));
  out.wroteMeta = true;
  return out;
}

/** tub.yaml for a plain compose project, with a word on what each line does. */
export function plainMeta(name: string, publics: PublicService[]): string {
  const head = [
    '# Written by shebang tubs: this tub arrived as a plain Docker Compose project.',
    '# compose.yaml still runs on its own with `docker compose up`; this file holds',
    '# only what shebang tubs reads. Change it in your copy and update the tub.',
    '#',
    publics.length
      ? '# public: the service shebang tubs gives a port on your network, and a web address when you ask for one.'
      : '# No service looked like a web app, so the tub is private. Add one with',
    publics.length ? '' : '# public: { service: <name>, port: <container port> }',
  ].filter(Boolean);
  const body: Record<string, unknown> = { name };
  if (publics.length === 1) body.public = publics[0];
  else if (publics.length) body.public = publics;
  return `${head.join('\n')}\n${stringify(body)}`;
}

/**
 * The services that look like web apps, in compose.yaml's order: each one
 * that publishes a TCP port which is not a database, broker or the like.
 * The container port is what tubd routes to.
 */
export function guessPublics(compose: unknown): PublicService[] {
  const services = isRecord(compose) && isRecord(compose.services) ? compose.services : {};
  const out: PublicService[] = [];
  for (const [service, svc] of Object.entries(services)) {
    if (!isRecord(svc) || !Array.isArray(svc.ports)) continue;
    const port = svc.ports.map(containerPort).find((p): p is number => p !== undefined && !NOT_WEB.has(p));
    if (port !== undefined) out.push({ service, port });
  }
  return out;
}

/** The container port of one `ports:` entry ("8080:80", "127.0.0.1:8080:80/tcp", 3000, {target: 80}), when it is TCP. */
export function containerPort(entry: unknown): number | undefined {
  if (typeof entry === 'number') return valid(entry);
  if (isRecord(entry)) {
    if (entry.protocol !== undefined && entry.protocol !== 'tcp') return undefined;
    return valid(Number(entry.target));
  }
  if (typeof entry !== 'string') return undefined;
  const [spec, proto = 'tcp'] = entry.split('/');
  if (proto !== 'tcp') return undefined;
  const target = spec!.split(':').pop() ?? '';
  // A range (8000-8010) or a variable: not something to route to.
  return /^\d+$/.test(target) ? valid(Number(target)) : undefined;
}

/**
 * The named volumes compose.yaml declares that tubd keeps in the tub folder,
 * at data/volumes/<name>. Volumes with a driver, driver options or `external`
 * are left alone (and the lint refuses them, since their data can't travel).
 */
export function namedVolumes(compose: unknown): string[] {
  const vols = isRecord(compose) && isRecord(compose.volumes) ? compose.volumes : {};
  return Object.entries(vols)
    .filter(([, v]) => v === null || v === undefined || (isRecord(v) && !v.external && !v.driver_opts && (v.driver === undefined || v.driver === 'local')))
    .map(([k]) => k);
}

/** Services with a fixed container_name: two copies of the tub on one host would collide. */
export function fixedContainerNames(compose: unknown): { service: string; name: string }[] {
  const services = isRecord(compose) && isRecord(compose.services) ? compose.services : {};
  return Object.entries(services).flatMap(([service, svc]) => (isRecord(svc) && typeof svc.container_name === 'string' ? [{ service, name: svc.container_name }] : []));
}

function valid(n: number): number | undefined {
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : undefined;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
