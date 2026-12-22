import { mkdir, readdir, readFile, lstat, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { zipSync } from 'fflate';
import { parse } from 'yaml';
import { check, NameTaken, Notice } from './common.mjs';

const validName = /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/;
// A local project handoff, with no account, target, shell command or permission.
export function agentBrief({ name, folder, kind }) {
  return [
    'Help me develop my Tubs project “' + name + '” (' + kind + ').',
    'Work in the local folder ' + JSON.stringify(folder) + '.',
    kind === 'Compose' ? 'Keep the Compose project runnable and check the changed services.' :
      'Keep the static site previewable and check the layout at different window sizes.',
    'Keep secrets and local data out of the upload. Tell me what changed and how to test it.',
    'Leave deployment to me. I’ll preview, choose the destination and review the files in Tubs Desktop.',
  ].join('\n');
}

export async function createSite(parent, name) {
  check(
    typeof name === 'string' && validName.test(name),
    'Use 3–32 lowercase letters, digits or dashes. Start with a letter and end with a letter or digit.',
  );
  const folder = join(parent, name);
  try {
    await mkdir(folder);
  } catch {
    throw new Notice('Couldn’t make this folder. Choose another name or location.');
  }
  await mkdir(join(folder, 'public'));
  await writeFile(join(folder, 'tub.yaml'), 'name: ' + name + '\nicon: file-text\n');
  await writeFile(
    join(folder, 'wrangler.json'),
    JSON.stringify(
      {
        name,
        compatibility_date: '2026-01-01',
        assets: { directory: 'public' },
      },
      null,
      2,
    ) + '\n',
  );
  await writeFile(
    join(folder, 'public', 'index.html'),
    `<!doctype html>
<meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${name}</title>
<style>body{background:#1b1c1e;color:#f6f6f2;font:18px system-ui;margin:15vw}h1{color:#a1e2cf;font-size:8vw}</style>
<h1>${name}</h1><p>Edit <code>public/index.html</code> and refresh your preview.</p>
`,
  );
  return folder;
}

const excluded = new Set(['data', 'restore', 'images', 'deployment.yaml']);
const mime = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

// Inspect once. The preview and deployment both use this immutable snapshot,
// never a second walk of the folder after the user has reviewed its contents.
export async function inspect(folder) {
  const files = new Map();
  const ignored = [];
  let bytes = 0,
    count = 0;
  const ignore = join(folder, '.tubignore');
  const info = await lstat(ignore).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (info) {
    check(info.isFile() && info.size < 65536, 'Check your .tubignore file.');
    for (const line of (await readFile(ignore, 'utf8')).split(/\r?\n/)) {
      const item = line
        .replace(/(^|\s)#.*$/, '')
        .trim()
        .replace(/^\.\//, '')
        .replace(/^\/+/, '');
      if (item && !item.startsWith('#')) ignored.push(item);
    }
  }
  async function walk(prefix) {
    const entries = await readdir(join(folder, prefix), { withFileTypes: true });
    for (const entry of entries) {
      const name = entry.name;
      const path = prefix + name;
      check(
        ++count <= 4000 && path.length <= 512,
        'Too many files or a very long path. Exclude build folders in .tubignore.',
      );
      if (
        name.startsWith('.') ||
        ['node_modules', 'coverage'].includes(name) ||
        (!prefix && excluded.has(name)) ||
        /\.(pem|key|pfx|p12|env|log)$/i.test(name) ||
        ignored.some((item) => path === item.replace(/\/+$/, '') || path.startsWith(item))
      )
        continue;
      check(
        !/[\\:\u0000-\u001f]/.test(name) && !Object.hasOwn(Object.prototype, name),
        'Unsupported file name in the project.',
      );
      if (entry.isDirectory()) await walk(path + '/');
      if (!entry.isFile()) continue;
      const file = join(folder, path);
      const stat = await lstat(file);
      check(
        stat.isFile() && (bytes += stat.size) <= 32 * 1024 * 1024,
        'Use a project under 32 MB or exclude files in .tubignore.',
      );
      const contents = await readFile(file);
      check(contents.length === stat.size, 'The project changed while reading. Reload it.');
      files.set(path, contents);
    }
  }
  check((await lstat(folder)).isDirectory(), 'Choose a project folder.');
  await walk('');
  function config(path) {
    try {
      const file = files.get(path);
      if (!file || file.length > 256 * 1024) throw new Error();
      return path.endsWith('.json') ? JSON.parse(file.toString()) : parse(file.toString(), { maxAliasCount: 0 });
    } catch {
      throw new Notice('Check ' + path + ' for syntax errors and keep it under 256 KB.');
    }
  }
  const name = files.has('tub.yaml') ? config('tub.yaml')?.name : basename(folder);
  check(
    typeof name === 'string' && validName.test(name),
    'Set a tub.yaml name or folder name of 3–32 lowercase letters, digits and dashes, starting with a letter.',
  );
  const compose = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'].find((f) => files.has(f));
  let kind = 'Static site',
    root = '';
  if (compose) {
    const services = config(compose)?.services;
    check(
      services &&
        typeof services === 'object' &&
        !Array.isArray(services) &&
        Object.keys(services).length &&
        Object.values(services).every((s) => s?.image || s?.build),
      'Each Compose service needs an image or a build.',
    );
    kind = 'Compose';
    if (files.has('public/index.html')) root = 'public/';
  } else if (files.has('wrangler.json')) {
    const directory = config('wrangler.json')?.assets?.directory;
    const dir = typeof directory === 'string' && directory.replace(/^\.\//, '').replace(/\/$/, '');
    check(
      dir && !dir.includes('..') && files.has(dir + '/index.html'),
      'Check the assets directory and index.html in your site.',
    );
    root = dir + '/';
    kind = 'Wrangler site';
  } else check(files.has('index.html'), 'Choose a folder with a Compose file, a Wrangler site or index.html.');
  const summary = { folder, name, kind, bytes, files: [...files.keys()].sort(), preview: files.has(root + 'index.html') };
  return {
    summary,
    archive: () => zipSync(Object.fromEntries(files), { level: 0 }),
    // Only used by the preview window’s in-memory session. No TCP listener.
    respond(url) {
      const u = new URL(url);
      const path = decodeURIComponent(u.pathname.slice(1)) || 'index.html';
      const type = mime[extname(path).toLowerCase()];
      const content = files.get(root + path);
      if (u.origin !== 'https://preview.invalid' || !type || !content) return new Response(null, { status: 404 });
      return new Response(content, {
        headers: {
          'Content-Type': type,
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy':
            "default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'",
        },
      });
    },
  };
}

export class Development {
  async load(folder) {
    // A folder that can't be opened leaves the project that is open alone.
    const project = await inspect(folder);
    this.review = null;
    this.project = project;
  }
  async reload() {
    check(this.project, 'Open a project folder first.');
    this.review = null;
    this.project = await inspect(this.project.summary.folder);
  }
  prepare(fleet, id) {
    this.review = null;
    const machine = fleet.row(id);
    check(this.project && machine.direct && machine.status === 'Online', 'Choose an online machine.');
    const { name, origin, gateway } = machine;
    // Only say which it is when that is certain: the machine's list is known,
    // and it refuses an upload that was reviewed as new when the name is taken.
    const listed = machine.tubs?.some(tub => tub.name === this.project.summary.name);
    const replaces = listed || (listed === false && gateway ? false : undefined);
    this.review = { id, name, origin, gateway, replaces, remoteId: machine.remoteId, nonce: randomUUID() };
  }
  async deploy(fleet, nonce) {
    const review = this.review;
    this.review = null;
    const sameTarget = () => {
      const row = fleet.row(review.id);
      return row.origin === review.origin && row.name === review.name && row.remoteId === review.remoteId && row.direct;
    };
    check(review && review.nonce === nonce && sameTarget(), 'Review the target again.');
    const project = this.project;
    const { name } = project.summary;
    try { await fleet.upload(review.id, name, project.archive(), review.replaces === false); }
    catch (error) {
      if (!(error instanceof NameTaken)) throw error;
      // What was reviewed no longer holds, and nothing was changed. Offer an
      // update only when a tub has the name. A folder without one has it too.
      const tub = await fleet.hasTub(review.id, name).catch(() => undefined);
      check(sameTarget(), 'Nothing was changed. Review the target again.');
      if (tub) {
        this.review = { ...review, replaces: true, taken: true, nonce: randomUUID() };
        return false;
      }
      throw new Notice(tub === false ? review.name + ' already has a folder named ' + name + ' that isn’t a tub. Nothing was changed. Give this project another name in tub.yaml, or rename its folder.' :
        'The name ' + name + ' is already in use on ' + review.name + '. Nothing was changed. Review the deployment again.');
    }
    return true;
  }
}
