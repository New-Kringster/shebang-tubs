// A self-contained build of the canonical tubd Dockerfile. Folding the
// repository's named contexts into one also works on Docker without buildx.
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, join, resolve } from 'node:path';

export async function stageServer(dest) {
  const source = resolve(import.meta.dirname, '../..');
  await rm(dest, { recursive: true, force: true });
  await mkdir(dest, { recursive: true });
  async function copy(from, to = from) {
    await cp(join(source, from), join(dest, to), {
      recursive: true,
      filter: path => !/^(\.|node_modules$)|\.(?:key|pem|pfx|log|sqlite|bak)$/i.test(basename(path)),
    });
  }
  for (const p of ['src', 'web', 'templates', 'package.json', 'package-lock.json']) await copy('tubd/' + p, p);
  for (const p of ['guide', 'starters', 'cli/LICENSE', 'cli/README.md', 'cli/package.json', 'cli/src',
    'mesh/agent.Dockerfile', 'mesh/gateway.Dockerfile', 'mesh/package.json', 'mesh/src', 'mesh/client']) await copy(p);

  const dockerfile = (await readFile(join(source, 'tubd/Dockerfile'), 'utf8'))
    .replace(/^COPY --from=(guide|starters|cli|mesh) (.+)$/gm, (_, context, args) => {
      const words = args.trim().split(/\s+/);
      const target = words.pop();
      return 'COPY ' + words.map(p => context + '/' + p).join(' ') + ' ' + target;
    });
  await writeFile(join(dest, 'Dockerfile'), dockerfile);
  const hash = createHash('sha256');
  async function digest(folder) {
    for (const item of (await readdir(join(dest, folder), { withFileTypes: true })).sort((a,b) => a.name < b.name ? -1 : 1)) {
      const file = folder + '/' + item.name;
      if (item.isDirectory()) await digest(file);
      else {
        if (!item.isFile()) throw Error('Only regular files in the server bundle: ' + file);
        const content = await readFile(join(dest, file));
        hash.update(JSON.stringify([file, content.length])).update(content);
      }
    }
  }
  await digest('');
  await writeFile(join(dest, 'version'), hash.digest('hex'));
}
