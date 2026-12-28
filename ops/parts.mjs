// What each part of an update is made of, as a hash of its source: a part is built and published only when its hash
// changes. A file missed here is a change that never ships, and a file too many restarts people's tubs for nothing.
// Everything is read from the checkout at `root`, by name rather than from git, so a bare copy of the tree hashes alike.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';

export const PARTS = ['dashboard', 'core', 'addresses', 'sites', 'gateway', 'head', 'relay'];

/** The files of tubd/web the core reads: the terms the owner agrees to, and what remote-ui.ts copies. */
export const CORE_WEB = ['services-terms.js', 'style.css', 'tide.css', 'brands/sailor-hat.svg', 'brands/instance-hat.svg',
  'brands/shebang.svg', 'brands/sailor.png', 'fonts/Archivo-latin.woff2'];

// A path ending in / is a folder with all it holds; a * stands for part of one file name.
const FILES = {
  dashboard: ['tubd/web/'],
  core: ['tubd/src/', 'tubd/templates/', 'tubd/Dockerfile', 'tubd/package.json', 'tubd/package-lock.json', 'guide/',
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
const DOCKERFILE = 'tubd/Dockerfile';
const RELAY_ENTRY = 'tubd/src/relay/server.ts';
const RELAY_SETUP = 'tubd/src/relay/setup.ts';
const RELAY_IMAGES = ['coturn/coturn', 'fatedier/frpc', 'fatedier/frps'];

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
  // `import x, { a } from`, `export * as y from`, `import './x'` and `import('./x')`, of local files only.
  const local = /^[ \t]*(?:import|export)\b\s*(?:[\w$]+\s*,?\s*)?(?:\{[^}]*\}|\*(?:\s*as\s+[\w$]+)?)?\s*\bfrom\s*['"](\.[^'"]+)['"]|^[ \t]*import\s*['"](\.[^'"]+)['"]|\bimport\(\s*['"](\.[^'"]+)['"]\s*\)/gm;
  for (const file of queue) {
    if (found.has(file)) continue;
    found.add(file);
    let code = read(root, file).toString();
    if (file.endsWith('.ts')) code = stripTypeScriptTypes(code);
    for (const m of code.matchAll(local)) queue.push(path.posix.join(path.posix.dirname(file), m[1] ?? m[2] ?? m[3]));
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

// A project's own version moves with every release, whether or not anything else in the part did.
function content(root, file) {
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
    return [image, tags.join(' ')];
  });
}

// The stage of tubd/Dockerfile that builds the mesh client: its Go version and flags are the gateway's as much as the
// client's source is. The notes above the next stage are that stage's, not this one's.
function meshClientStage(root) {
  const source = read(root, DOCKERFILE).toString();
  const stage = source.split(/^(?=FROM )/m).find((s) => /^FROM .* AS meshclient[ \t]*$/m.test(s));
  if (!stage) throw Error(`no meshclient stage in ${DOCKERFILE}`);
  return stage.replace(/(\n[ \t]*(#.*)?)*$/, '');
}

export async function partHash(root, part) {
  const entries = [];
  for (const file of await partFiles(root, part)) entries.push([file, content(root, file)]);
  for (const [file, name] of CONSTANTS[part] ?? []) entries.push([name, constant(root, file, name)]);
  if (part === 'gateway') entries.push(['meshclient', meshClientStage(root)]);
  if (part === 'relay') entries.push(...relayImages(root));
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
