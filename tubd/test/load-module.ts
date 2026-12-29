// Loads a copy of a module from a folder outside the program, as an update of one would be. Nothing in Tubs does this yet:
// where such a copy is kept and signed is for the updates design to say. The copy needs a folder of its own, because Node never reads
// the same file twice, and a link to this Tubs beside it, so both share the core's errors and types instead of a second copy.
import { mkdir, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TubError } from '../src/errors.ts';
import type { AnyModule } from '../src/modules/host.ts';

const TUBD = path.resolve(import.meta.dirname, '..');

export async function loadModule(folder: string): Promise<AnyModule> {
  const link = path.join(folder, 'node_modules', 'tubd');
  await mkdir(path.dirname(link), { recursive: true });
  await rm(link, { force: true });
  await symlink(TUBD, link, 'junction');
  const { default: found } = (await import(pathToFileURL(path.join(folder, 'module.ts')).href)) as { default?: Partial<AnyModule> };
  if (!found || typeof found.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(found.id) || typeof found.title !== 'string' ||
      typeof found.start !== 'function' || !Array.isArray(found.actions)) throw new TubError(400, `${folder} is not a module`);
  return found as AnyModule;
}
