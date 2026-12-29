// What each part of an update is made of, as a hash of its source: a part is built and published only when its hash
// changes. A file missed here is a change that never ships, and a file too many restarts people's tubs for nothing.
// Everything is read from the checkout at `root`, by name rather than from git, so a bare copy of the tree hashes alike.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { localImports } from './imports.mjs';

export const PARTS = ['dashboard', 'core', 'addresses', 'sites', 'gateway', 'head', 'relay'];

/** The files of tubd/web the core reads: the terms the owner agrees to, and what remote-ui.ts copies. */
export const CORE_WEB = ['services-terms.js', 'style.css', 'tide.css', 'brands/sailor-hat.svg', 'brands/instance-hat.svg',
  'brands/shebang.svg', 'brands/sailor.png', 'fonts/Archivo-latin.woff2'];

// A path ending in / is a folder with all it holds; a * stands for part of one file name.
const FILES = {
  dashboard: ['tubd/web/'],
  core: ['tubd/src/', 'tubd/templates/', 'tubd/Dockerfile', 'tubd/.dockerignore', 'tubd/package.json', 'tubd/package-lock.json', 'guide/',
    'cli/src/', 'cli/package.json', 'cli/README.md', 'cli/LICENSE', 'starters/', 'mesh/src/', 'mesh/*.Dockerfile',
    'mesh/package.json', ...CORE_WEB.map((f) => 'tubd/web/' + f)],
  gateway: ['mesh/gateway.Dockerfile', 'mesh/package.json', 'mesh/src/gateway*.ts', 'mesh/src/hub-render.ts', 'mesh/client/'],
  head: ['mesh/agent.Dockerfile', 'mesh/package.json', 'mesh/src/hub-agent.ts', 'mesh/src/hub-render.ts'],
  relay: ['tubd/package-lock.json'],
};
const CONSTANTS = {
  addresses: [['tubd/src/proxies.ts', 'CADDY_IMAGE'], ['tubd/src/edge.ts', 'CLOUDFLARED_IMAGE'], ['tubd/src/edge.ts', 'FRPC_IMAGE']],
  sites: [['tubd/src/sites.ts', 'SITES_RECIPE'], ['tubd/src/sites.ts', 'WORKERD_VERSION'], ['tubd/src/sites.ts', 'ESBUILD_VERSION']],
};
// Stages of tubd/Dockerfile that make what a part carries: the mesh client's Go version and flags are the gateway's as
// much as its source is, and the site runtime's binaries and licences are picked in another.
const STAGES = { gateway: ['meshclient'], sites: ['sitesbin'] };
const DOCKERFILE = 'tubd/Dockerfile';
const RELAY_ENTRY = 'tubd/src/relay/server.ts';
const RELAY_SETUP = 'tubd/src/relay/setup.ts';
const RELAY_IMAGES = ['coturn/coturn', 'fatedier/frpc', 'fatedier/frps'];
// A line of text for a part that has to be built again though no source of it changed, such as for a fixed base image.
const REBUILD = 'ops/rebuild.json';

/** Never part of anything: tests, what git ignores, what an editor or a `go build` leaves, and notes that don't ship. */
function skipped(file) {
  const names = file.split('/'), name = names.pop();
  return names.some((n) => n === 'node_modules' || n === 'test' || n === 'logs') ||
    /\.test\.|_test\.go$|\.sw[op]$|~$/.test(name) || ['.DS_Store', '.env', 'audit.log'].includes(name) ||
    (file.startsWith('mesh/client/') && /^(mesh$|shebang-mesh)|\.exe$/.test(name)) ||
    (/\.md$/i.test(name) && !/^(guide|cli|starters)\//.test(file));
}

// Synchronous: a few hundred small files read one by one take far longer through the thread pool.
function read(root, file) {
  try { return readFileSync(path.join(root, file)); }
  catch (e) { if (e.code === 'ENOENT') throw Error(file + ' is missing from the checkout'); throw e; }
}

async function expand(root, spec) {
  const folder = spec.endsWith('/'), glob = spec.includes('*');
  if (!folder && !glob) return [spec];
  const dir = folder ? spec.slice(0, -1) : path.posix.dirname(spec);
  const match = glob && new RegExp('^' + path.posix.basename(spec).replaceAll('.', '\\.').replaceAll('*', '.*') + '$');
  const found = await readdir(path.join(root, dir), { recursive: folder, withFileTypes: true }).catch((e) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  const files = found.filter((e) => !e.isDirectory() && (!match || match.test(e.name)))
    .map((e) => path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .filter((f) => !skipped(f));
  if (!files.length) throw Error(spec + ' is missing from the checkout');
  return files;
}

// The file and each local file it imports, as Node would load them: with the types gone first.
async function imports(root, entry) {
  const found = new Set(), queue = [entry];
  for (const file of queue) {
    if (found.has(file)) continue;
    found.add(file);
    let code = read(root, file).toString();
    if (!/\.[mc]?[jt]s$/.test(file)) continue;
    if (file.endsWith('ts')) code = stripTypeScriptTypes(code);
    for (const to of localImports(code, file)) queue.push(path.posix.join(path.posix.dirname(file), to));
  }
  return [...found];
}

/** The files a part is made from, relative to the checkout, in the order they are hashed. */
export async function partFiles(root, part) {
  if (!PARTS.includes(part)) throw Error('no part named ' + part);
  const files = new Set(part === 'relay' ? await imports(root, RELAY_ENTRY) : []);
  for (const spec of FILES[part] ?? []) for (const file of await expand(root, spec)) files.add(file);
  return [...files].sort();
}

/** What a file adds to a part's hash. A project's own version moves with every release, whether or not anything else did. */
export function content(root, file) {
  const bytes = read(root, file);
  if (!/(^|\/)package(-lock)?\.json$/.test(file) || file.startsWith('starters/')) return bytes;
  const json = JSON.parse(bytes);
  delete json.version;
  delete json.packages?.['']?.version;
  return Buffer.from(JSON.stringify(json));
}

// A string constant as written in the source. Running the file would need its dependencies.
function constant(root, file, name) {
  const source = read(root, file).toString();
  const value = new RegExp(`^(?:export )?const ${name} = (?:'([^'\\n]*)'|\`((?:\\\\.|[^\`\\\\])*)\`);`, 'm').exec(source);
  const text = value?.[1] ?? value?.[2];
  if (!text || text.includes('${')) throw Error(`${name} is not a plain string in ${file}`);
  return text;
}

function relayImages(root) {
  const source = read(root, RELAY_SETUP).toString();
  return RELAY_IMAGES.map((image) => {
    const tags = [...new Set([...source.matchAll(new RegExp(`'(${image}:[^'$]+)'`, 'g'))].map((m) => m[1]))].sort();
    if (!tags.length) throw Error(`no ${image} image in ${RELAY_SETUP}`);
    return [image, tags];
  });
}

/** The images of others a part runs, by what they are, or undefined for a part that runs none. */
export function partImages(root, part) {
  const images = part === 'addresses' ? CONSTANTS.addresses.map(([file, name]) => constant(root, file, name))
    : part === 'relay' ? relayImages(root).map(([image, tags]) => {
      if (tags.length > 1) throw Error(`more than one ${image} image in ${RELAY_SETUP}`);
      return tags[0];
    }) : undefined;
  return images && Object.fromEntries(images.map((image) => [path.posix.basename(image).split(':')[0], image]));
}

/** The Dockerfile of the sites image, as sites.ts has it. */
export function sitesRecipe(root) {
  const text = constant(root, 'tubd/src/sites.ts', 'SITES_RECIPE');
  if (text.includes('\\')) throw Error('SITES_RECIPE has an escape, which would be built as it is written');
  return text;
}

function rebuildLine(root, part) {
  const lines = JSON.parse(read(root, REBUILD));
  if (typeof lines !== 'object' || lines === null || Array.isArray(lines)) throw Error(REBUILD + ' is no list of parts');
  for (const [name, line] of Object.entries(lines)) {
    if (!PARTS.includes(name)) throw Error(`no part named ${name}, in ${REBUILD}`);
    if (typeof line !== 'string' || !/^\S.{0,199}$/.test(line)) throw Error(`${name} needs one short line of text in ${REBUILD}`);
  }
  return Object.hasOwn(lines, part) ? lines[part] : undefined;
}

// A stage's own lines; the notes above the next stage are that stage's. What it takes from elsewhere in the file would
// not be in them, so only an argument it names is followed, and anything else is refused.
function stage(root, name) {
  const [preamble, ...stages] = ('\n' + read(root, DOCKERFILE)).split(/^(?=[ \t]*FROM\s)/im);
  const other = preamble.split('\n').find((line) => /^[ \t]*ARG\b/i.test(line) && !/^[ \t]*ARG[ \t]+\w+(=[^\s\\$]*)?[ \t]*$/i.test(line));
  if (other) throw Error(`can't tell what this argument in ${DOCKERFILE} sets: ${other.trim()}`);
  // Docker takes a stage's name in any case.
  const named = stages.map((s) => /^.*\sAS\s+(\S+)[ \t]*$/i.exec(s.split('\n', 1)[0])?.[1].toLowerCase());
  const found = stages[named.indexOf(name)];
  if (!found) throw Error(`no ${name} stage in ${DOCKERFILE}`);
  const text = found.replace(/(\n[ \t]*(#.*)?)*$/, ''), from = text.split('\n', 1)[0];
  if (from.includes('$')) throw Error(`the ${name} stage's FROM has a $ in ${DOCKERFILE}, whose value would not be hashed`);
  const base = from.trim().split(/\s+/).slice(1).find((w) => !w.startsWith('--'));
  const others = [base, ...[...text.matchAll(/(?:--from=|[=,]from=)([^\s,]+)/g)].map((m) => m[1])];
  if (others.some((o) => named.includes(o?.toLowerCase()) || /^\d+$|\$/.test(o))) throw Error(`the ${name} stage builds on another stage of ${DOCKERFILE}`);
  const args = [...preamble.matchAll(/^[ \t]*ARG\s+(\w+).*$/gim)]
    .filter((m) => new RegExp(`^[ \\t]*ARG\\s+${m[1]}\\b`, 'im').test(text)).map((m) => m[0]);
  return [...args, text].join('\n');
}

/** The image the mesh's clients are built in, by the name it has in the Dockerfile. */
export function goImage(root) {
  const from = /^FROM (golang:[\w.-]+) AS meshclient$/m.exec(read(root, DOCKERFILE));
  if (!from) throw Error(`the meshclient stage of ${DOCKERFILE} is not from a golang image`);
  return from[1];
}

export async function partHash(root, part) {
  const entries = [];
  for (const file of await partFiles(root, part)) entries.push([file, content(root, file)]);
  for (const [file, name] of CONSTANTS[part] ?? []) entries.push([name, constant(root, file, name)]);
  for (const name of STAGES[part] ?? []) entries.push([name, stage(root, name)]);
  if (part === 'relay') entries.push(...relayImages(root).map(([image, tags]) => [image, tags.join(' ')]));
  const line = rebuildLine(root, part);
  if (line) entries.push([REBUILD, line]);
  const hash = createHash('sha256');
  // Lengths, so that no two different sets of names and contents run together into the same bytes.
  for (const pair of entries) for (const value of pair) hash.update(Buffer.byteLength(value) + ':').update(value);
  return hash.digest('hex');
}

/** The parts whose source differs from what `list` published; all of them without a list. */
export async function changedParts(root, list) {
  const changed = [];
  for (const part of PARTS) if (list?.parts?.[part]?.hash !== await partHash(root, part)) changed.push(part);
  return changed;
}
