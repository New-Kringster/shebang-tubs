// Instance names: what is typed becomes a DNS label, and an unnamed instance gets <adjective>-tubs.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { InstanceSettings } from '../src/instance.ts';
import { LABEL_RE, normalName, suggestName } from '../src/names.ts';

describe('instance names', () => {
  it('turns what is typed into a label: spaces become dashes', () => {
    assert.equal(normalName('  My Home Lab '), 'my-home-lab');
    assert.equal(normalName('Sunny_Tubs!!'), 'sunny-tubs');
    assert.equal(normalName('a  --  b'), 'a-b');
    assert.equal(normalName('-edge-'), 'edge');
  });
  it('suggests <adjective>-tubs, always a valid label', () => {
    for (let i = 0; i < 200; i++) assert.match(suggestName(), /^[a-z]+-tubs$/);
    assert.ok(LABEL_RE.test(suggestName()));
    assert.equal(suggestName(() => 0), 'amber-tubs');
  });
  it('keeps one suggestion until the owner names it; a fixed default wins', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-names-'));
    try {
      const a = new InstanceSettings(dir);
      await a.init();
      assert.match(a.name, /^[a-z]+-tubs$/);
      assert.equal(a.named, false);
      const b = new InstanceSettings(dir);
      await b.init();
      assert.equal(b.name, a.name, 'the same suggestion after a restart');
      await b.set({ name: 'home' });
      assert.equal(JSON.parse(await readFile(path.join(dir, 'instance.json'), 'utf8')).name, 'home');
      // A design system saved before it was removed does no harm.
      await writeFile(path.join(dir, 'instance.json'), JSON.stringify({ name: 'home', design: { mode: 'light', radius: 8 } }));
      const older = new InstanceSettings(dir);
      await older.init();
      assert.equal(older.name, 'home');
      const fixed = new InstanceSettings(await mkdtemp(path.join(dir, 'f-')), 'lab');
      await fixed.init();
      assert.equal(fixed.name, 'lab');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
