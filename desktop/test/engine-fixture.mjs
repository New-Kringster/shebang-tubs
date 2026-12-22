// Run --managed only with a brand new disposable profile. Never stop a
// system Docker installation or delete a directory read from profile data.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { engineFor } from '../src/docker-setup.mjs';
import { execute } from '../src/engine-tools.mjs';

export function disposableEngine(profile) {
  const engine = engineFor(profile);
  assert.equal(engine?.id, 'colima');
  const { command, env } = engine.client;
  const folder = dirname(env.COLIMA_HOME);
  assert.match(basename(folder), /^[0-9a-f]{12}$/);
  assert(!existsSync(folder), 'Test requires an unused directory');
  const stop = () => execute(join(dirname(command), 'colima'), ['stop'], { cwd: folder, env });
  async function remove() {
    if (existsSync(join(env.COLIMA_HOME, '_lima/colima/disk'))) await stop();
    await rm(folder, { recursive: true, force: true });
  }
  return { engine, stop, remove };
}
