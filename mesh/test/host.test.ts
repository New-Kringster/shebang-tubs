// The JSON-file host tubd's own head keeps its state in.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { JsonHubHost } from '../src/host.ts';

test('changes are saved before they show, a failed change leaves nothing behind, and a restart reads them back', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mesh-host-'));
  try {
    const file = path.join(dir, 'head', 'hub.json');
    const host = await new JsonHubHost(file, { uncapped: () => true, ownerName: () => 'braven' }).init();
    assert.deepEqual(host.view.hub.networks, []);
    await host.update((d) => void (d.hub.hubKey = 'k'));
    assert.equal(JSON.parse(await readFile(file, 'utf8')).hubKey, 'k');
    await assert.rejects(host.update((d) => {
      d.hub.hubKey = 'half';
      throw new Error('no');
    }), /no/);
    assert.equal(host.view.hub.hubKey, 'k', 'the failed change is gone');
    const again = await new JsonHubHost(file).init();
    assert.equal(again.view.hub.hubKey, 'k');
    assert.deepEqual(again.view.hub.nodes, {}, 'fields the file lacks start empty');
    assert.equal(host.uncapped('owner'), true);
    assert.equal(again.uncapped('owner'), false);
    assert.equal(host.ownerName('owner'), 'braven');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
