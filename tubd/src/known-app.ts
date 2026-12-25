// Which known app a tub runs, so the dashboard can show that app's own logo.
// An app is a template's slug; its logo is web/template-icons/<slug>.png.
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'yaml';
import type { TubMeta } from './meta.ts';

/** Images any app may be built on: running one says nothing about the app. */
const GENERIC = new Set(['nginx', 'caddy', 'couchdb', 'coollabsio/minio', 'litespeedtech/openlitespeed']);
/** Publishers that package other people's apps under the app's name. */
const PACKAGERS = new Set(['linuxserver', 'bitnami', 'hotio']);
/** Written at the top of tub.yaml by the template import. */
const FROM = /^# From Coolify's ([a-z0-9][a-z0-9-]*) template\b/m;

/** An image's repository without registry, tag and digest: lscr.io/linuxserver/plex:1.2 is linuxserver/plex. */
export function repoOf(image: string): string {
  const parts = image.trim().toLowerCase().replace(/@.*$/, '').split('/');
  // Only a first part with a dot, a port or localhost is a registry.
  if (parts.length > 1 && /[.:]|^localhost$/.test(parts[0]!)) parts.shift();
  if (parts.length > 1 && parts[0] === 'library') parts.shift();
  parts.push(parts.pop()!.replace(/:.*$/, ''));
  return parts.join('/');
}

/** The image of the service people open: the public one, else the only one. */
export function mainImage(compose: string, service?: string): string | undefined {
  const doc = parse(compose, { merge: true, maxAliasCount: 10_000 }) as { services?: Record<string, { image?: unknown; build?: unknown } | null> } | null;
  const all = doc?.services ?? {};
  const names = Object.keys(all);
  const main = all[service ?? (names.length === 1 ? names[0]! : '')];
  return main && !main.build && typeof main.image === 'string' ? main.image : undefined;
}

/** Template slugs by the image they run. Templates sharing an image are variants of one app: the shortest name is the app's. */
export function appsByRepo(templates: Iterable<{ slug: string; publics: { service: string }[]; files: Record<string, string> }>): Map<string, string> {
  const by = new Map<string, string>();
  for (const t of templates) {
    const image = mainImage(t.files['compose.yaml'] ?? '', t.publics[0]?.service);
    if (!image) continue;
    const repo = repoOf(image);
    const had = by.get(repo);
    if (!GENERIC.has(repo) && (!had || t.slug.length < had.length)) by.set(repo, t.slug);
  }
  return by;
}

export class KnownApps {
  private readonly slugs: Set<string>;
  private readonly byRepo: Map<string, string>;
  /** A tub's answer, kept until one of its two files changes. */
  private readonly seen = new Map<string, { key: string; app?: string }>();

  constructor(templates: Iterable<{ slug: string; publics: { service: string }[]; files: Record<string, string> }>) {
    const all = [...templates];
    this.slugs = new Set(all.map((t) => t.slug));
    this.byRepo = appsByRepo(all);
  }

  ofImage(image: string): string | undefined {
    const repo = repoOf(image);
    const known = this.byRepo.get(repo);
    if (known) return known;
    // The app's own image by its own name: jellyfin/jellyfin, grafana/grafana-oss, linuxserver/plex.
    const [org, base] = repo.split('/').slice(-2) as [string, string?];
    if (GENERIC.has(repo) || !base) return undefined; // a bare name may be an image built here
    if (this.slugs.has(base) && (org === base || PACKAGERS.has(org))) return base;
    return this.slugs.has(org) && base.startsWith(`${org}-`) ? org : undefined;
  }

  /** The app a tub runs: the template it says it came from, else its main image. */
  async of(dir: string, meta: Pick<TubMeta, 'public'> | undefined): Promise<string | undefined> {
    const files = [path.join(dir, 'tub.yaml'), path.join(dir, 'compose.yaml')];
    const key = (await Promise.all(files.map((f) => stat(f).then((s) => `${s.mtimeMs}/${s.size}`, () => '')))).join(' ');
    const had = this.seen.get(dir);
    if (had?.key === key) return had.app;
    const [tub, compose] = await Promise.all(files.map((f) => readFile(f, 'utf8').catch(() => '')));
    const from = FROM.exec(tub!)?.[1];
    let app = from && this.slugs.has(from) ? from : undefined;
    if (!app) {
      try {
        const image = mainImage(compose!, meta?.public?.service);
        app = image ? this.ofImage(image) : undefined;
      } catch {
        /* a compose file that does not parse shows elsewhere */
      }
    }
    this.seen.set(dir, { key, app });
    return app;
  }
}
