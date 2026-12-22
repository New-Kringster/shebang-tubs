import assert from 'node:assert/strict';
import test from 'node:test';
import { initialMode, machineName, welcomePath } from '../src/desktop-mode.mjs';
import { Fleet } from '../src/fleet.mjs';

test('first run asks, upgrades retain existing machines, explicit mode always wins', () => {
  assert.equal(initialMode({ machines: [] }, false), null);
  assert.equal(initialMode({ machines: [], desktopMode: 'other' }, false), null);
  assert.equal(initialMode({ machines: [] }, true), 'full');
  assert.equal(initialMode({ machines: [{ owned: true }] }, false), 'full');
  assert.equal(initialMode({ machines: [{ here: true }] }, false), 'full');
  assert.equal(initialMode({ machines: [{ origin: 'https://machine.test' }] }, false), 'remote');
  assert.equal(initialMode({ machines: [{ owned: true }], desktopMode: 'remote' }, true), 'remote');
  assert.equal(initialMode({ machines: [], desktopMode: 'full' }, false), 'full');
});

test('typed names normalize to one DNS label and only owned dashboards resume a valid step', () => {
  assert.equal(machineName('  Studio   Desk  '), 'studio-desk');
  for (const name of ['a.b', '', '-a', 'a-', null, 'a'.repeat(64), 'desk/foo', 'desk_1']) {
    assert.throws(() => machineName(name));
  }
  for (const setupStep of ['1', 0, 8, 1.5, '#/elsewhere']) {
    assert.equal(welcomePath({ owned: true, setupStep }), undefined);
  }
  assert.equal(welcomePath({ setupStep: 4 }), undefined);
  assert.equal(welcomePath({ owned: true, setupStep: 4 }), '/#/welcome/4');
});

test('Remote control parks a private host without deleting data or sending a background request', async () => {
  const row = { id: 'profile', origin: 'http://127.0.0.1:3023', name: 'desk', owned: true, here: true, setupStep: 3 };
  const fleet = new Fleet(
    [row],
    () => assert.fail('no writes'),
    () => assert.fail('no local credentials'),
  );
  const checked = [];
  row.remoteId = 'i_' + 'b'.repeat(20);
  fleet.remote.set(row.remoteId, { id: 'portal-' + row.remoteId, remoteId: row.remoteId, remoteStatus: 'online' });
  fleet.inspect = async machine => checked.push(machine.id);
  fleet.remoteOnly = true;
  assert.deepEqual(fleet.view(), []);
  await fleet.refreshDirect(true);
  assert.deepEqual(checked, []);
  fleet.remoteOnly = false;
  await fleet.refreshDirect(true);
  assert.deepEqual(checked, [row.id]);
  assert.equal(welcomePath(fleet.row(row.id)), '/#/welcome/3');
});
