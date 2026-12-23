// @ts-check
// Starters: small tub folders, ready to deploy, that `new` copies into a new
// folder with the tub's name filled in. They live in starters/ at the top of
// the repository and travel in the package (prepack copies them, like the guide).

import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** The starters shipped in this package, or the repository's own while developing. */
export const STARTERS_DIR = [new URL('../starters/', import.meta.url), new URL('../../starters/', import.meta.url)].map((u) => u.pathname).find((d) => existsSync(path.join(d, 'page')));

/** What each starter is, in the order `new` lists them. */
export const STARTERS = {
  page: 'A one-page site: HTML, CSS and a 404 page, served from the shared files process (a few MB).',
  form: 'A site with a form whose entries a function saves to KV, and a token-protected list of them.',
  whiteboard: 'Shared sticky notes with a temporary agent key and live updates.',
  app: 'A web app with Postgres: secrets made on first deploy, export and restore already wired.',
};

/** tubd's rule for tub names (tubd/src/meta.ts). */
export const TUB_NAME = /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/;

/** Files whose text gets {{name}} filled in; everything else is copied as is. */
const TEXT = /\.(?:html|css|js|mjs|json|ya?ml|md|sql|sh|txt)$|(?:^|\/)(?:Dockerfile|gitignore)$/;

/** npm leaves .gitignore files out of a package, so the starters keep theirs as gitignore. */
const dest = (/** @type {string} */ rel) => rel.replace(/(^|\/)gitignore$/, '$1.gitignore');

export class StarterError extends Error {}

/**
 * Writes starter `starter` into `dir` (which must not exist, or be empty) as the tub `name`.
 * @param {string} starter @param {string} dir @param {string} name
 * @param {string | undefined} [from] where the starters are (tests)
 * @returns {string[]} the files written, relative to dir
 */
export function writeStarter(starter, dir, name, from = STARTERS_DIR) {
  if (!from) throw new StarterError('The starters are not in this copy of shebang-tubs.');
  if (!Object.hasOwn(STARTERS, starter)) throw new StarterError(`No starter ${starter}. The starters: ${Object.keys(STARTERS).join(', ')}.`);
  if (!TUB_NAME.test(name)) throw new StarterError(`${name} can't be a tub name: 3 to 32 lowercase letters, digits and dashes, starting with a letter. Pass one with --name.`);
  if (existsSync(dir) && (!statSync(dir).isDirectory() || readdirSync(dir).length)) throw new StarterError(`${dir} already exists and is not an empty folder.`);
  const base = path.join(from, starter);
  /** @type {string[]} */
  const written = [];
  /** @param {string} rel */
  const walk = (rel) => {
    mkdirSync(path.join(dir, rel), { recursive: true });
    for (const e of readdirSync(path.join(base, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) {
        const src = path.join(base, r);
        const dst = path.join(dir, dest(r));
        // Readable by everyone, whatever umask npm unpacked this package with: a container's own user
        // (USER node) reads the files Docker copies in, with the modes they have here.
        const mode = statSync(src).mode & 0o111 ? 0o755 : 0o644;
        if (TEXT.test(r)) writeFileSync(dst, readFileSync(src, 'utf8').replaceAll('{{name}}', name));
        else copyFileSync(src, dst);
        chmodSync(dst, mode);
        written.push(dest(r));
      }
    }
  };
  walk('');
  return written;
}
