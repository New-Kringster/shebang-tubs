import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Organizer } from '../src/organize.ts';

describe('folders on the tubs page', () => {
  let dir: string;
  let org: Organizer;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-folders-'));
    org = new Organizer(dir);
    await org.init();
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));
  const main = (): string[] | undefined => org.page().order.main;

  it('makes a folder where the first tub was, and numbers a name in use', async () => {
    await org.setOrder('main', ['a', 'b', 'c', 'd']);
    assert.deepEqual(await org.makeGroup(['b', 'd'], undefined), { name: 'New folder', tubs: ['b', 'd'] });
    assert.deepEqual(main(), ['a', 'folder:New folder', 'c']);
    assert.equal((await org.makeGroup(['a'], undefined)).name, 'New folder 2');
    assert.equal((await org.makeGroup(['c'], 'New folder')).name, 'New folder 3');
    await assert.rejects(org.makeGroup(['c'], 'tubs core'), /tag the tub core/);
  });

  it('puts a tub taken out beside its folder, and forgets an empty folder', async () => {
    await org.setOrder('main', ['a', 'b', 'c']);
    await org.makeGroup(['a', 'b'], 'Media');
    await org.setOrder('folder:Media', ['b', 'a']);
    await org.keepOpen('Media', true);
    await org.set('a', { group: null });
    assert.deepEqual(main(), ['folder:Media', 'a', 'c']);
    assert.deepEqual(org.page().order['folder:Media'], ['b']);
    await org.set('b', { group: null });
    assert.deepEqual(org.page(), { order: { main: ['b', 'a', 'c'] }, open: [] });
  });

  it('keeps place, order and open through a rename, and gives them up to a merge', async () => {
    await org.setOrder('main', ['x', 'a', 'b', 'c']);
    await org.makeGroup(['a', 'b'], 'Media');
    await org.setOrder('folder:Media', ['b', 'a']);
    await org.keepOpen('Media', true);
    await org.renameGroup('Media', 'Watch');
    assert.deepEqual(org.page(), { order: { main: ['x', 'folder:Watch', 'c'], 'folder:Watch': ['b', 'a'] }, open: ['Watch'] });
    await org.makeGroup(['x'], 'Notes');
    await org.renameGroup('Watch', 'Notes');
    assert.deepEqual(main(), ['folder:Notes', 'c']);
    assert.deepEqual(org.page().open, []);
    assert.deepEqual(org.groups(['x', 'a', 'b', 'c']), [{ name: 'Notes', tubs: ['x', 'a', 'b'] }]);
  });

  it('paints a folder, and keeps its color through a rename but not a merge', async () => {
    await org.makeGroup(['a', 'b'], 'Media');
    await org.makeGroup(['x'], 'Notes');
    assert.deepEqual(await org.paint('Media', '#4D9DE0'), { name: 'Media', color: '#4d9de0' });
    await org.renameGroup('Media', 'Watch');
    assert.deepEqual(org.page().colors, { Watch: '#4d9de0' });
    assert.deepEqual(org.groups(['a', 'b'])[0], { name: 'Watch', tubs: ['a', 'b'], color: '#4d9de0' });
    const again = new Organizer(dir);
    await again.init();
    assert.deepEqual(again.page().colors, { Watch: '#4d9de0' });
    await org.renameGroup('Watch', 'Notes');
    assert.equal(org.page().colors, undefined, 'a merged folder keeps the look of the one it joined');
    await org.paint('Notes', '#ff4d3d');
    assert.deepEqual(await org.paint('Notes'), { name: 'Notes', color: null });
    assert.equal(org.page().colors, undefined);
    await org.paint('Notes', '#ff4d3d');
    await org.ungroup('Notes');
    await org.makeGroup(['a'], 'Notes');
    assert.equal(org.page().colors, undefined, 'a new folder starts yellow');
    await assert.rejects(org.paint('None', '#ff4d3d'), /no folder named None/);
    await assert.rejects(org.paint('Notes', 'red'), /six hex digits/);
  });

  it('leaves the tubs in the folder\'s place when it is removed', async () => {
    await org.setOrder('main', ['x', 'a', 'b', 'c']);
    await org.makeGroup(['a', 'b'], 'Media');
    await org.setOrder('folder:Media', ['b', 'a']);
    await org.ungroup('Media');
    assert.deepEqual(main(), ['x', 'b', 'a', 'c']);
  });

  it('refuses an order for no folder or one that is not a list, and drops deleted tubs', async () => {
    await assert.rejects(org.setOrder('folder:None', []), /no folder named None/);
    await assert.rejects(org.setOrder('main', 'a'), /order is a list/);
    await assert.rejects(org.keepOpen('None', true), /no folder named None/);
    await org.setOrder('main', ['a', 'b', 'a']);
    assert.deepEqual(main(), ['a', 'b']);
    await org.makeGroup(['x'], 'X');
    await org.makeGroup(['y'], 'Y');
    await org.keepOpen('X', true);
    await org.keepOpen('Y', true);
    assert.deepEqual((await org.setOrder('open', ['Y', 'Z'])).open, ['Y', 'X'], 'orders the open folders, and opens none');
    await org.forget('a');
    assert.deepEqual(main(), ['b']);
  });

  it('reads a file from before folders had an order, and survives a restart', async () => {
    await writeFile(path.join(dir, 'organize.json'), JSON.stringify({ tubs: { a: { group: 'Media' } } }));
    org = new Organizer(dir);
    await org.init();
    assert.deepEqual(org.page(), { order: {}, open: [] });
    await org.keepOpen('Media', true);
    const again = new Organizer(dir);
    await again.init();
    assert.deepEqual(again.groups(['a']), [{ name: 'Media', tubs: ['a'], open: true }]);
    assert.match(await readFile(path.join(dir, 'organize.json'), 'utf8'), /"open"/);
  });
});
