// Sites: the simplest tubs. A site is a Workers project (Cloudflare's format,
// which agents know): files such as index.html, images and pages for iframes,
// and, if it needs any, functions in `main` with a small KV store, all in a
// wrangler.json. tubd runs it with workerd, Cloudflare Workers' open-source
// runtime (Apache-2.0), which serves the files with their types, ETags and
// cache headers, keeps KV on disk, reads secrets from .env and refuses
// connections to private networks.
//
// A site with functions runs in a small workerd of its own (12-14 MiB): in a
// shared process one stuck function would freeze every other site, as
// open-source workerd has no CPU limits. Files-only sites share one workerd
// (src/shared-sites.ts). It needs no build: the image is
// workerd on a small Debian, built here once per workerd version from the
// binaries in tubd's own image (/opt/sites, see the Dockerfile). A tubd without
// them takes the image of the installed part (src/parts/slim.ts).
import { existsSync } from 'node:fs';
import { lstat, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { TubError } from './errors.ts';
import { checkOwn, leavesTub } from './lint.ts';
import type { Wanted } from './parts/wanted.ts';
import { run } from './run.ts';

/** workerd's npm version in tubd's image; keep it in step with the Dockerfile's sitesbin stage. */
export const WORKERD_VERSION = '1.20261209.1';
export const ESBUILD_VERSION = '0.28.2';
/** The image every site runs on when it is made from tubd's own copy of workerd. */
export const SITES_IMAGE = `shebang-tubs/sites:${WORKERD_VERSION}`;
/** The port workerd listens on inside the site's container. */
export const SITE_PORT = 8080;
/** Where workerd keeps KV and its cache: in the tub's data/, so snapshots and export carry it and history doesn't. */
export const SITE_STATE = 'data/workerd';
export const WRANGLER_NAMES = ['wrangler.json', 'wrangler.jsonc'];
/**
 * What a site never serves when its files are the whole folder: tubd's own
 * files, its secrets and its data (Cloudflare's .assetsignore, which workerd
 * honours). Without it, "directory": "." would serve .env and the KV database.
 */
export const NEVER_SERVED = ['.env', '.env.*', 'compose.yaml', 'compose.override.yaml', 'tub.yaml', 'deployment.yaml', 'wrangler.json', 'wrangler.jsonc', '.assetsignore', '.dockerignore', '.git', 'data/', 'restore/', 'images/', 'node_modules/'];
/** Folders whose files are never a site's assets. */
const PRIVATE_DIRS = ['data', 'restore', 'images', '.git'];

/** The site image's recipe. workerd needs glibc, so not tubd's Alpine: distroless's C runtime, pinned. */
export const SITES_RECIPE = `FROM gcr.io/distroless/cc-debian12@sha256:e5d81ddde149641e2a9ba55be4545bc125c67de07508b03ba4c22e6eb0ded5aa
COPY workerd esbuild /opt/sites/
COPY LICENSE-workerd LICENSE-esbuild /opt/sites/
ENV WORKERD_ESBUILD=/opt/sites/esbuild
ENTRYPOINT ["/opt/sites/workerd"]
`;

/** The folder's wrangler.json or wrangler.jsonc, if it has one of its own. */
export function wranglerFile(dir: string): string | undefined {
  return WRANGLER_NAMES.find((n) => existsSync(path.join(dir, n)) && !leavesTub(dir, path.join(dir, n)));
}

/** wrangler.json(c) as JSON: comments and trailing commas removed, strings kept. */
export function parseJsonc(text: string): unknown {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      const start = i;
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++;
      out += text.slice(start, i + 1);
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i < 0) break;
      i++;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/** What a site answers for a path it has no file for (Cloudflare's assets.not_found_handling). */
export const NOT_FOUND = ['none', '404-page', 'single-page-application'] as const;
export type NotFound = (typeof NOT_FOUND)[number];

interface Wrangler {
  main?: string;
  compatibility_date?: unknown;
  assets?: { directory?: string; not_found_handling?: string };
  kv_namespaces?: unknown[];
}

/** Only report resources from generated deployment files. A custom Compose app may have an unrelated Wrangler config. */
export async function siteResources(dir: string): Promise<{ assets?: string; entry?: string; kv?: boolean } | undefined> {
  const compose = await readFile(path.join(dir, 'compose.yaml'), 'utf8');
  const header = compose.split('\n', 1)[0];
  if (!header.startsWith('# Written by shebang tubs from ')) return;
  if (header.includes('(build pack: static)') && !leavesTub(dir, path.join(dir, 'Dockerfile'))) {
    const dockerfile = await readFile(path.join(dir, 'Dockerfile'), 'utf8');
    const assets = /^COPY (.+) \/srv$/m.exec(dockerfile)?.[1];
    if (assets) return { assets };
  }
  if (!header.includes('(build pack: site)')) return;
  const { assets, entry, kv } = await readSite(dir);
  return { assets, entry, kv };
}

export async function readSite(dir: string): Promise<{ file: string; functions: boolean; entry?: string; kv: boolean; assets?: string; notFound: NotFound }> {
  const file = wranglerFile(dir);
  checkOwn(dir, file ? ['.assetsignore'] : WRANGLER_NAMES);
  if (!file) throw new TubError(422, 'a site needs a wrangler.json');
  let w: Wrangler;
  try {
    w = parseJsonc(await readFile(path.join(dir, file), 'utf8')) as Wrangler;
  } catch (err) {
    throw new TubError(422, `${file} is not valid JSON: ${(err as Error).message}`);
  }
  if (!w || typeof w !== 'object') throw new TubError(422, `${file} must be an object`);
  const inside = (p: string, what: string) => {
    const n = path.posix.normalize(p.replace(/\\/g, '/'));
    if (n.startsWith('..') || path.posix.isAbsolute(n)) throw new TubError(422, `${file}: ${what} ${p} is outside the folder`);
    const why = leavesTub(dir, path.join(dir, n));
    if (why) throw new TubError(422, `${file}: ${what} ${p} ${why}`);
    if (!existsSync(path.join(dir, n))) throw new TubError(422, `${file}: ${what} ${p} is not in the folder`);
    return n;
  };
  if (w.main !== undefined) {
    if (typeof w.main !== 'string') throw new TubError(422, `${file}: main must be the path of the functions' entry file`);
    inside(w.main, 'main');
    // workerd won't start functions without one (it would restart over and over).
    if (typeof w.compatibility_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(w.compatibility_date)) {
      throw new TubError(422, `${file}: functions need "compatibility_date": "YYYY-MM-DD" (today's date is fine), the Workers API version they are written for`);
    }
  }
  const assets = w.assets?.directory !== undefined ? inside(String(w.assets.directory), 'assets.directory') : undefined;
  if (assets && PRIVATE_DIRS.some((d) => assets === d || assets.startsWith(`${d}/`))) {
    throw new TubError(422, `${file}: assets.directory ${assets} holds the tub's data, which is never served: put the files in public/`);
  }
  if (w.main === undefined && assets === undefined) throw new TubError(422, `${file} needs main (functions), assets.directory (files), or both`);
  const nf = w.assets?.not_found_handling ?? 'none';
  if (!(NOT_FOUND as readonly string[]).includes(nf)) throw new TubError(422, `${file}: assets.not_found_handling must be one of ${NOT_FOUND.join(', ')}`);
  return { file, ...(typeof w.main === 'string' ? { entry: w.main } : {}), functions: w.main !== undefined, kv: Array.isArray(w.kv_namespaces) && w.kv_namespaces.length > 0, ...(assets ? { assets } : {}), notFound: nf as NotFound };
}

/**
 * Keeps tubd's files, secrets and data from being served when a site's
 * assets are the whole folder: adds what .assetsignore lacks. Returns
 * whether it wrote. Run on every deploy of a site, its own compose file or not.
 */
export async function protectSiteFiles(dir: string): Promise<boolean> {
  if (!wranglerFile(dir)) {
    checkOwn(dir, WRANGLER_NAMES);
    return false;
  }
  const site = await readSite(dir);
  if (site.assets !== '.') return false;
  const file = path.join(dir, '.assetsignore');
  const was = existsSync(file) ? await readFile(file, 'utf8') : '';
  const have = new Set(was.split('\n').map((l) => l.trim()));
  const add = NEVER_SERVED.filter((l) => !have.has(l));
  if (!add.length) return false;
  const sep = was && !was.endsWith('\n') ? '\n' : '';
  await writeFile(file, `${was}${sep}${was ? '\n' : ''}# Added by shebang tubs: the tub's own files, secrets and data are never served.\n${add.join('\n')}\n`);
  return true;
}

/**
 * The compose service that runs a site: workerd on the whole folder, as
 * little allowed as it needs. The folder is mounted, not copied: a new
 * version is a new folder, and the container is recreated with it.
 */
export function siteService(image = SITES_IMAGE): Record<string, unknown> {
  return {
    image,
    // workerd bundles in .wrangler/ and writes KV as the owner of the folder.
    // Resolve on this host so a move doesn't carry the previous owner's uid.
    user: '${TUBD_SITE_USER:-0:0}',
    command: ['serve', '/site', '--experimental', '-s', `http=*:${SITE_PORT}`, '--data-dir', `/site/${SITE_STATE}`, '--env-file', '/site/.env'],
    working_dir: '/site',
    volumes: ['./:/site'],
    read_only: true,
    tmpfs: ['/tmp'],
    cap_drop: ['ALL'],
    security_opt: ['no-new-privileges:true'],
    restart: 'unless-stopped',
  };
}

/** What sites run on: the folder with tubd's own binaries, or the installed parts of a tubd without any. */
export type SitesFrom = string | Pick<Wanted, 'image'> | undefined;

/** The image a new or replaced site runs on. Throws while an installed part is still on its way. */
export async function sitesImage(from: SitesFrom): Promise<string> {
  return typeof from === 'object' ? from.image('sites') : SITES_IMAGE;
}

/** tubd builds these images from its own binaries, or downloads them, and keeps old versions locally. */
export function isSiteImage(image: string): boolean {
  return image.startsWith('shebang-tubs/sites:');
}

/** Whether a compose file runs a site (its services use the sites image), and which versions. */
export function siteImagesIn(composeText: string): string[] {
  let doc: unknown;
  try {
    doc = parse(composeText);
  } catch {
    return [];
  }
  const services = (doc as { services?: Record<string, { image?: unknown }> } | null)?.services ?? {};
  return [...new Set(Object.values(services).flatMap((s) => (typeof s?.image === 'string' && isSiteImage(s.image) ? [s.image] : [])))];
}

/**
 * Makes sure the images a tub's compose file names from shebang-tubs/sites
 * exist, making this tubd's version the first time. An older
 * version that is gone can't be made again: the site is deployed anew.
 */
export async function ensureSiteImages(composeFile: string, from: SitesFrom, tub: string): Promise<void> {
  for (const image of siteImagesIn(await readFile(composeFile, 'utf8').catch(() => ''))) {
    if (await hasImage(image)) continue;
    const ours = await sitesImage(from);
    if (image !== ours) throw new TubError(409, `${tub} runs on ${image}, which this tubd no longer has: deploy it again to move it to ${ours}`);
    await ensureSitesImage(from);
  }
}

// Image lookup and build must use the same Docker client as the site
// containers. workerd logs go to stderr, including its startup messages.
export const siteDocker = (args: string[], input?: string) => run('docker', args, { input, mergeStderr: args[0] === 'logs' });
const hasImage = (image: string, docker = siteDocker) => docker(['image', 'inspect', '--format', '{{.Id}}', image]).then(() => true, () => false);

/** This tubd's sites image, built from the folder in `from` if Docker doesn't have it yet. */
export async function ensureSitesImage(from: SitesFrom, docker = siteDocker): Promise<string> {
  if (typeof from === 'object') return sitesImage(from);
  if (await hasImage(SITES_IMAGE, docker)) return SITES_IMAGE;
  const binDir = from;
  if (!binDir || !existsSync(path.join(binDir, 'workerd'))) throw new TubError(501, 'this tubd has no site runtime (workerd): it runs in tubd\'s Docker image');
  await docker(['build', '-q', '-t', SITES_IMAGE, '-f', '-', binDir], SITES_RECIPE);
  return SITES_IMAGE;
}

/** tub.yaml for a site: the folder's own, if any, with the public service set to workerd. */
export async function siteMeta(dir: string, name: string, kv: boolean): Promise<string> {
  const file = path.join(dir, 'tub.yaml');
  const own = existsSync(file) ? (parse(await readFile(file, 'utf8')) as Record<string, unknown> | null) ?? {} : {};
  const meta: Record<string, unknown> = { name, ...own, public: { service: 'app', port: SITE_PORT } };
  // KV lives in SQLite: a snapshot taken while workerd writes could catch it half-written.
  if (kv && !(meta.export && typeof meta.export === 'object' && 'quiesce' in meta.export)) {
    meta.export = { ...(meta.export && typeof meta.export === 'object' ? meta.export : {}), quiesce: ['app'] };
  }
  return stringify(meta);
}

function siteCompose(file: string, service: Record<string, unknown>): string {
  const head = [
    `# Written by shebang tubs from ${file} (build pack: site): workerd, Cloudflare Workers'`,
    '# open-source runtime, serves this folder. It needs no build. Elsewhere, run the folder',
    `# with \`npx workerd@${WORKERD_VERSION} serve . --experimental\` or \`npx wrangler dev\`.`,
    '',
  ].join('\n');
  return head + stringify({ services: { app: { ...service, expose: [String(SITE_PORT)] } } });
}

/** An export or saved version can carry the old, invalid workerd command.
 * Only replace a byte-for-byte match for the generator, never a user's edits. */
export async function repairSiteCompose(dir: string, from?: SitesFrom): Promise<boolean> {
  const file = wranglerFile(dir);
  if (!file) return false;
  const compose = path.join(dir, 'compose.yaml');
  if (!(await lstat(compose).catch(() => undefined))?.isFile()) return false;
  const text = await readFile(compose, 'utf8');
  if (!text.includes('--add-env')) return false;
  const old = siteService();
  delete old.user;
  old.command = (old.command as string[]).map((arg) => arg === '--env-file' ? '--add-env' : arg);
  if (text !== siteCompose(file, old)) return false;
  await writeFile(compose, siteCompose(file, siteService(await sitesImage(from))));
  return true;
}

export async function writeSiteFiles(dir: string, name: string, from?: SitesFrom): Promise<{ wrote: string[]; notes: string[] }> {
  const site = await readSite(dir);
  const service = siteService(await sitesImage(from));
  const notes = [
    site.functions ? `It has functions (main in ${site.file}): workerd of its own, no build` : `Files only (no main in ${site.file}): served by the shared sites process, no build`,
    ...(site.kv ? [`KV is kept in ${SITE_STATE}/`] : []),
  ];
  await writeFile(path.join(dir, 'compose.yaml'), siteCompose(site.file, service));
  await writeFile(path.join(dir, 'tub.yaml'), '# Written by shebang tubs: the site\'s public service (workerd) and its port.\n' + (await siteMeta(dir, name, site.kv)));
  // workerd reads .env, so it must exist; a tub.yaml with init writes it itself (tubd runs init when .env is missing).
  const own = existsSync(path.join(dir, 'tub.yaml')) ? ((parse(await readFile(path.join(dir, 'tub.yaml'), 'utf8')) as { init?: unknown } | null) ?? {}) : {};
  if (!existsSync(path.join(dir, '.env')) && !own.init) await writeFile(path.join(dir, '.env'), '', { mode: 0o600 });
  const ignored = await protectSiteFiles(dir);
  if (ignored) notes.push('Its files are the whole folder: .assetsignore keeps .env, data/ and tubd\'s files from being served');
  return { wrote: ['compose.yaml', 'tub.yaml', ...(ignored ? ['.assetsignore'] : [])], notes };
}
