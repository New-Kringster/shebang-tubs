// Build packs: a folder with no compose file still deploys. tubd looks at what
// is there and writes the files that build and run it into the tub itself, so
// the tub stays a plain folder that `docker compose up --build` runs anywhere:
//
//   dockerfile  a Dockerfile: compose.yaml builds it
//   static      a site of plain files (index.html): a Dockerfile that serves
//               them with Caddy
//   site        a Workers project (wrangler.json): files, and functions if it
//               has any, run by workerd with no build (src/sites.ts)
//   railpack    an app Railpack recognises (Node, Python, Go, PHP, Ruby, Java,
//               Rust, Elixir, Deno, a Vite or Astro site…): railpack-plan.json,
//               which BuildKit builds through Railpack's frontend
//
// Every pack also writes tub.yaml (the public service and its port) and keeps
// .env out of the image. The pack is a default an agent can override: a fixed
// pack, a port, a start or build command, or a different static folder.
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { stringify } from 'yaml';
import { COMPOSE_NAMES } from './compose-import.ts';
import { TubError } from './errors.ts';
import { checkOwn } from './lint.ts';
import { run } from './run.ts';
import { SITE_PORT, wranglerFile, writeSiteFiles, type SitesFrom } from './sites.ts';

export const PACKS = ['dockerfile', 'site', 'static', 'railpack'] as const;
export type Pack = (typeof PACKS)[number];

/** How to build a folder that has no compose file. Everything is optional; tubd guesses the rest. */
export interface BuildChoice {
  /** default auto: a Dockerfile, then plain files with index.html, then Railpack. */
  pack?: Pack | 'auto';
  /** The port the app listens on. */
  port?: number;
  /** static: the folder to serve (default the first of ., public, dist, build, site, _site, docs holding index.html). */
  root?: string;
  /** railpack: the command that builds the app. */
  buildCmd?: string;
  /** railpack: the command that starts it. */
  startCmd?: string;
  /** dockerfile: its path in the folder (default Dockerfile). */
  dockerfile?: string;
}

export interface PackResult {
  pack: Pack;
  port: number;
  /** The files it wrote, relative to the folder. */
  wrote: string[];
  /** What it guessed, for the deploy log. */
  notes: string[];
}

/** The version of Railpack's BuildKit frontend a plan is built with; matches the railpack CLI in tubd's image. */
export const RAILPACK_VERSION = '0.45.0';
export const RAILPACK_FRONTEND = `ghcr.io/railwayapp/railpack-frontend:v${RAILPACK_VERSION}`;
export const STATIC_IMAGE = 'caddy:2.10-alpine';
/** The service every pack writes. */
export const PACK_SERVICE = 'app';
const STATIC_ROOTS = ['.', 'public', 'dist', 'build', 'site', '_site', 'docs', 'www'];
/** Files that mean a build step, which Railpack knows and plain file serving doesn't. */
const APP_FILES = ['package.json', 'requirements.txt', 'pyproject.toml', 'Pipfile', 'go.mod', 'Cargo.toml', 'Gemfile', 'composer.json', 'mix.exs', 'deno.json', 'deno.jsonc', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'main.py', 'app.py', 'Staticfile', 'railpack.json', 'Procfile'];

/** The pack to use when the folder needs one, or undefined when it has its own compose file or tub.yaml. */
export function needsPack(dir: string): boolean {
  if (COMPOSE_NAMES.some((n) => existsSync(path.join(dir, n)))) return false;
  // A site may bring its own tub.yaml (icon, init, needs): the pack keeps it.
  return !existsSync(path.join(dir, 'tub.yaml')) || wranglerFile(dir) !== undefined;
}

/** What auto picks for a folder, and why. */
export function detectPack(dir: string, choice: BuildChoice = {}): { pack: Pack; why: string } | undefined {
  const dockerfile = choice.dockerfile ?? 'Dockerfile';
  if (existsSync(path.join(dir, dockerfile))) return { pack: 'dockerfile', why: `it has a ${dockerfile}` };
  const wrangler = wranglerFile(dir);
  if (wrangler) return { pack: 'site', why: `it has a ${wrangler}` };
  const app = APP_FILES.find((f) => existsSync(path.join(dir, f)));
  if (!app) {
    const root = staticRoot(dir, choice.root);
    if (root !== undefined) return { pack: 'static', why: `it holds plain files with ${root === '.' ? '' : `${root}/`}index.html` };
  }
  if (app) return { pack: 'railpack', why: `it has ${app}` };
  return undefined;
}

function staticRoot(dir: string, want?: string): string | undefined {
  if (want !== undefined) return safeRel(want);
  return STATIC_ROOTS.find((r) => existsSync(path.join(dir, r, 'index.html')));
}

/** A path inside the folder, or a 400. */
function safeRel(p: string): string {
  const n = path.posix.normalize(p.replace(/\\/g, '/')).replace(/\/+$/, '') || '.';
  if (n.startsWith('..') || path.posix.isAbsolute(n)) throw new TubError(400, `${p} is outside the tub's folder`);
  return n;
}

/** The first port a Dockerfile EXPOSEs. */
export function exposedPort(dockerfile: string): number | undefined {
  for (const line of dockerfile.split('\n')) {
    const m = /^\s*EXPOSE\s+(\d+)/i.exec(line);
    if (m) {
      const n = Number(m[1]);
      if (n > 0 && n < 65536) return n;
    }
  }
  return undefined;
}

export interface PackTools {
  /** The railpack CLI (default `railpack` on PATH, or TUBD_RAILPACK). */
  railpack?: string;
  /** What a site runs on (default tubd's own binaries). */
  sites?: SitesFrom;
  onOutput?: (chunk: string) => void;
}

/**
 * Writes what builds and runs `dir` into it: compose.yaml, tub.yaml and the
 * pack's own files. Returns undefined when the folder brings its own compose
 * file or tub.yaml (then nothing is written, whatever `choice` says).
 */
export async function applyPack(dir: string, name: string, choice: BuildChoice = {}, tools: PackTools = {}): Promise<PackResult | undefined> {
  if (!needsPack(dir)) return undefined;
  let pack: Pack;
  const notes: string[] = [];
  if (choice.pack && choice.pack !== 'auto') {
    pack = choice.pack;
    notes.push(`${pack === 'site' ? 'Running' : 'Building'} it as ${packName(pack)}, as asked`);
  } else {
    const found = detectPack(dir, choice);
    if (!found) {
      throw new TubError(422, 'there is no compose.yaml, tub.yaml, Dockerfile, wrangler.json, index.html or app tubd recognises in it. Add a compose.yaml, or choose a build pack (dockerfile, site, static, railpack)');
    }
    pack = found.pack;
    notes.push(`${pack === 'site' ? 'Running' : 'Building'} it as ${packName(pack)}: ${found.why}`);
  }
  const port = checkPort(choice.port);
  if (pack === 'dockerfile') return { ...(await writeDockerfilePack(dir, name, choice, port, notes)), notes };
  if (pack === 'site') {
    if (choice.port !== undefined) notes.push('A site listens where workerd does: the port given is not used');
    const site = await writeSiteFiles(dir, name, tools.sites);
    notes.push(...site.notes);
    return { pack, port: SITE_PORT, wrote: site.wrote, notes };
  }
  if (pack === 'static') return { ...(await writeStaticPack(dir, name, choice, port, notes)), notes };
  return { ...(await writeRailpack(dir, name, choice, port, notes, tools)), notes };
}

export function packName(p: Pack): string {
  return p === 'dockerfile' ? 'its Dockerfile' : p === 'site' ? 'a site (workerd)' : p === 'static' ? 'a static site' : 'a Railpack app';
}

function checkPort(p: number | undefined): number | undefined {
  if (p === undefined) return undefined;
  if (!Number.isInteger(p) || p < 1 || p > 65535) throw new TubError(400, `port must be 1 to 65535, not ${p}`);
  return p;
}

async function writeDockerfilePack(dir: string, name: string, choice: BuildChoice, want: number | undefined, notes: string[]): Promise<Omit<PackResult, 'notes'>> {
  const file = safeRel(choice.dockerfile ?? 'Dockerfile');
  checkOwn(dir, [file]);
  const text = await readFile(path.join(dir, file), 'utf8').catch(() => {
    throw new TubError(422, `there is no ${file} in it`);
  });
  const exposed = exposedPort(text);
  const port = want ?? exposed ?? 8080;
  if (want === undefined) notes.push(exposed ? `It listens on ${port} (EXPOSE in ${file})` : `${file} has no EXPOSE, so tubd assumes port ${port} and sets PORT=${port}; give a port if it listens elsewhere`);
  const svc: Record<string, unknown> = { build: { context: '.', ...(file === 'Dockerfile' ? {} : { dockerfile: file }) }, restart: 'unless-stopped' };
  if (!exposed || want !== undefined) svc.environment = { PORT: String(port) };
  const wrote = await writeCommon(dir, name, 'dockerfile', svc, port);
  return { pack: 'dockerfile', port, wrote };
}

async function writeStaticPack(dir: string, name: string, choice: BuildChoice, want: number | undefined, notes: string[]): Promise<Omit<PackResult, 'notes'>> {
  const root = staticRoot(dir, choice.root);
  if (root === undefined) throw new TubError(422, 'there is no index.html in it, nor in public, dist, build, site, _site, docs or www; give the folder to serve as root');
  if (!existsSync(path.join(dir, root))) throw new TubError(422, `there is no folder ${root} in it`);
  const port = want ?? 80;
  checkOwn(dir, ['Dockerfile']);
  if (existsSync(path.join(dir, 'Dockerfile'))) throw new TubError(409, 'it already has a Dockerfile: build it with the dockerfile pack instead');
  notes.push(`Serving ${root === '.' ? 'the top folder' : `${root}/`} with Caddy on port ${port}`);
  const dockerfile = [
    '# Written by shebang tubs: serves this folder\'s files with Caddy.',
    `FROM ${STATIC_IMAGE}`,
    `COPY ${root === '.' ? '.' : `${root}/`} /srv`,
    `CMD ["caddy", "file-server", "--root", "/srv", "--listen", ":${port}"]`,
    '',
  ].join('\n');
  await writeFile(path.join(dir, 'Dockerfile'), dockerfile);
  const svc = { build: { context: '.' }, restart: 'unless-stopped' };
  const wrote = await writeCommon(dir, name, 'static', svc, port, ['compose.yaml', 'tub.yaml', 'Dockerfile', '.dockerignore']);
  return { pack: 'static', port, wrote: ['Dockerfile', ...wrote] };
}

async function writeRailpack(dir: string, name: string, choice: BuildChoice, want: number | undefined, notes: string[], tools: PackTools): Promise<Omit<PackResult, 'notes'>> {
  const bin = tools.railpack ?? process.env.TUBD_RAILPACK ?? 'railpack';
  const args = ['prepare', '.', '--plan-out', 'railpack-plan.json', '--info-out', 'railpack-info.json'];
  if (choice.buildCmd) args.push('--build-cmd', choice.buildCmd);
  if (choice.startCmd) args.push('--start-cmd', choice.startCmd);
  checkOwn(dir, ['railpack-plan.json', 'railpack-info.json', ...APP_FILES.filter((f) => existsSync(path.join(dir, f)))]);
  try {
    const out = await run(bin, args, { cwd: dir, env: { NO_COLOR: '1' } });
    tools.onOutput?.(out);
  } catch (err) {
    const msg = (err as Error & { code?: string }).code === 'ENOENT' || /ENOENT/.test((err as Error).message) ? 'the railpack command is not installed where tubd runs' : (err as Error).message.trim().split('\n').slice(-3).join(' ');
    throw new TubError(422, `Railpack could not make a plan for it: ${msg}`);
  }
  const port = want ?? 8080;
  notes.push(...(await railpackNotes(dir)));
  if (want === undefined) notes.push(`It gets PORT=${port} and should listen there; give a port if it listens elsewhere`);
  const svc = {
    build: { context: '.', dockerfile: 'railpack-plan.json', args: { BUILDKIT_SYNTAX: RAILPACK_FRONTEND } },
    environment: { PORT: String(port) },
    restart: 'unless-stopped',
  };
  const wrote = await writeCommon(dir, name, 'railpack', svc, port);
  return { pack: 'railpack', port, wrote: ['railpack-plan.json', 'railpack-info.json', ...wrote] };
}

/** Railpack's own summary of what it found: the runtime and the start command. */
async function railpackNotes(dir: string): Promise<string[]> {
  try {
    const info = JSON.parse(await readFile(path.join(dir, 'railpack-info.json'), 'utf8')) as { detectedProviders?: string[]; resolvedPackages?: Record<string, { resolvedVersion?: string }>; plan?: { deploy?: { startCommand?: string } } };
    const out: string[] = [];
    const pk = Object.entries(info.resolvedPackages ?? {}).map(([n, v]) => `${n} ${v.resolvedVersion ?? ''}`.trim());
    if (info.detectedProviders?.length || pk.length) out.push(`Railpack found ${[...(info.detectedProviders ?? []), ...pk].join(', ')}`);
    const start = info.plan?.deploy?.startCommand;
    if (start) out.push(`It starts with: ${start}`);
    return out;
  } catch {
    return [];
  }
}

/** compose.yaml, tub.yaml and .dockerignore, shared by every pack. */
async function writeCommon(dir: string, name: string, pack: Pack, service: Record<string, unknown>, port: number, ignoreExtra: string[] = []): Promise<string[]> {
  const compose = {
    services: { [PACK_SERVICE]: { ...service, expose: [String(port)] } },
  };
  const head = [
    `# Written by shebang tubs from ${packName(pack)} (build pack: ${pack}).`,
    '# It builds and runs on its own with `docker compose up --build`.',
    ...(pack === 'railpack' ? ['# railpack-plan.json is built by BuildKit through Railpack\'s frontend; Docker needs', '# the containerd image store, or a buildx builder (`docker buildx create --use`).'] : []),
    '',
  ].join('\n');
  await writeFile(path.join(dir, 'compose.yaml'), head + stringify(compose));
  const meta = [
    '# Written by shebang tubs: the public service and the port it listens on.',
    stringify({ name, public: { service: PACK_SERVICE, port } }),
  ].join('\n');
  await writeFile(path.join(dir, 'tub.yaml'), meta);
  if (!existsSync(path.join(dir, '.env'))) await writeFile(path.join(dir, '.env'), '', { mode: 0o600 });
  await keepOutOfImage(dir, ['.env', 'data/', 'restore/', ...ignoreExtra]);
  return ['compose.yaml', 'tub.yaml', '.dockerignore'];
}

/** Adds lines to .dockerignore that it lacks, so the tub's secrets and data never end up in an image. */
export async function keepOutOfImage(dir: string, lines: string[]): Promise<void> {
  checkOwn(dir, ['.dockerignore']);
  const file = path.join(dir, '.dockerignore');
  const was = existsSync(file) ? await readFile(file, 'utf8') : '';
  const have = new Set(was.split('\n').map((l) => l.trim()));
  const add = lines.filter((l) => !have.has(l) && !have.has(`/${l}`));
  if (!add.length) return;
  const sep = was && !was.endsWith('\n') ? '\n' : '';
  await writeFile(file, `${was}${sep}${was ? '\n' : ''}# Added by shebang tubs: the tub's secrets and data stay out of the image.\n${add.join('\n')}\n`);
}

/** Whether a service in a compose file is built through Railpack's frontend (or any BuildKit frontend given as BUILDKIT_SYNTAX). */
export function usesFrontend(service: unknown): boolean {
  if (!service || typeof service !== 'object') return false;
  const build = (service as { build?: unknown }).build;
  if (!build || typeof build !== 'object') return false;
  const args = (build as { args?: unknown }).args;
  if (Array.isArray(args)) return args.some((a) => typeof a === 'string' && a.startsWith('BUILDKIT_SYNTAX='));
  return !!args && typeof args === 'object' && 'BUILDKIT_SYNTAX' in args;
}
