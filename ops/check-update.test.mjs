import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { signed } from '../tubd/test/parts-kit.ts';
import { buildUpdate } from './build-update.mjs';
import { checkUpdate } from './check-update.mjs';
import { joinUpdate } from './join-update.mjs';
import { KEYS, SECRETS, machine, quiet, repository, scratch } from './update-kit.mjs';

const NOW = Date.now(), DAY = 86_400_000;

/** A first update, a second with a new dashboard while the core changed too, and what checks one. */
async function setup(t) {
  const repo = await repository(t), tmp = await scratch(t), at = (name) => path.join(tmp, name);
  const make = async (name, base, options) => {
    for (const arch of ['amd64', 'arm64']) await buildUpdate({ channel: 'stable', base, out: at(name + arch), ...options }, { repo: repo.dir, keys: KEYS, sh: machine({ arch }).sh, now: NOW, say: quiet });
    return joinUpdate(at(name), [at(name + 'amd64'), at(name + 'arm64')], { say: quiet });
  };
  const check = (name, version, parts, deps) => checkUpdate(at(name), version, parts, { repo: repo.dir, keys: KEYS, now: NOW, say: quiet, ...deps });
  /** Changes the unsigned list of an update, for one check. */
  const changed = async (name, change) => {
    const file = path.join(at(name), 'tubs.json'), text = await readFile(file, 'utf8'), list = JSON.parse(text);
    change(list);
    await writeFile(file, JSON.stringify(list));
    return () => writeFile(file, text);
  };
  const first = await make('first', '0.70.0');
  return { repo, at, make, check, changed, first };
}

test('a list is what its commit makes, whatever the build says', async (t) => {
  const { check, changed, first } = await setup(t);
  assert.deepEqual(await check('first', '0.70.0'), first);
  await assert.rejects(check('first', '0.70.1'), /this update is 0\.70\.0\. Expected 0\.70\.1/);
  for (const [change, message] of [
    [(l) => { l.parts.head.hash = 'c'.repeat(64); }, /head differs from what this commit builds in these fields: hash/],
    [(l) => { l.parts.core.revision = 'c'.repeat(40); }, /core .*revision/],
    [(l) => { l.parts.gateway.needs = { core: '0.70.0' }; }, /gateway .*needs/],
    [(l) => { l.parts.addresses.images.caddy = 'evil/caddy:2'; }, /addresses .*images/],
    [(l) => { l.revision = 'c'.repeat(40); }, /was built from c{40}/],
    [(l) => { l.expires = new Date(NOW + 91 * DAY).toISOString(); }, /can't remain valid until/],
    [(l) => { l.expires = new Date(NOW - 1).toISOString(); }, /can't remain valid until/],
  ]) {
    const back = await changed('first', change);
    await assert.rejects(check('first', '0.70.0'), message);
    await back();
  }
});

test('the parts are those that were asked for, and the others as they were published', async (t) => {
  const { repo, at, make, check, changed, first } = await setup(t);
  await writeFile(at('previous'), signed(first, SECRETS.stable));
  for (const file of ['tubd/web/app.js', 'mesh/src/hub-agent.ts']) await repo.add(file);
  await repo.commit();
  await make('second', '0.71.0', { previous: at('previous'), parts: ['dashboard'] });
  await check('second', '0.71.0', 'dashboard');
  await assert.rejects(check('second', '0.71.0'), /includes dashboard\. Expected dashboard, core, head/);
  await assert.rejects(check('second', '0.71.0', 'head'), /includes dashboard\. Expected head/);
  const back = await changed('second', (l) => { l.parts.sites.hash = 'c'.repeat(64); });
  await assert.rejects(check('second', '0.71.0', 'dashboard'), /sites .*hash/);
  await back();
  // Without the list it was made from, or with one that nobody signed.
  const file = path.join(at('second'), 'previous.signed.json');
  await writeFile(file, signed(first, SECRETS.nightly));
  await assert.rejects(check('second', '0.71.0', 'dashboard'), /signature/);
  await rm(file);
  await assert.rejects(check('second', '0.71.0', 'dashboard'), /every part/);
});

test('it is checked against the committed source only', async (t) => {
  const { repo, check } = await setup(t);
  await repo.add('tubd/web/app.js');
  await assert.rejects(check('first', '0.70.0'), /not committed/);
  await repo.commit();
  await assert.rejects(check('first', '0.70.0'), /was built from/);
});
