import test from 'node:test';
import assert from 'node:assert/strict';
import { dashboardBounds, workspaceNavigation } from '../src/workspace.mjs';

test('the Tubs rail uses only supported machine sections and the current activity count', () => {
  const nav = workspaceNavigation({
    keys: ['owner', 'settings', 'tubs', 'activity', 'overview', 'mesh', 'mesh', 'search'],
    current: 'mesh', unread: '99+', failed: true,
  });
  assert.deepEqual(nav, {
    keys: ['overview', 'tubs', 'mesh', 'settings', 'search', 'activity', 'owner'],
    current: 'mesh', unread: '99+', failed: true,
  });
  assert.deepEqual(workspaceNavigation({
    keys: ['tubs', 'overview', 'cdn', 'owner'], current: 'account', unread: '97', failed: true,
  }), { keys: ['overview', 'tubs', 'cdn', 'owner'], current: 'owner', unread: '', failed: false });
});

test('documents cannot contribute desktop controls, labels or links', () => {
  for (const value of [undefined, null, {}, { keys: 'overview,tubs' }, { keys: ['tubs'] }, { keys: ['overview'] }])
    assert.equal(workspaceNavigation(value), undefined);
  const nav = workspaceNavigation({
    keys: ['overview', 'tubs', 'fleet', 'sshStart', 'review', 'activity', {}, null, '__proto__'],
    current: 'terminal', unread: '<img>', failed: true, url: 'file:///tmp/other', name: 'This computer',
  });
  assert.deepEqual(nav, { keys: ['overview', 'tubs', 'activity'], current: undefined, unread: '', failed: false });
});

test('the machine view cannot overlap the trusted rail, picker or additional tools', () => {
  for (const width of [360, 390, 760, 761, 1120, 1440]) {
    for (const expanded of [true, false]) {
      const bounds = dashboardBounds(width, 550, expanded);
      assert.equal(bounds.x + bounds.width, width);
      assert.equal(bounds.y, 56);
      assert.equal(bounds.x, width <= 760 ? 0 : 90);
      assert.equal(bounds.y + bounds.height, width <= 760 ? (expanded ? 402 : 468) : 550);
    }
  }
  assert.equal(dashboardBounds(0, 0).height, 0);
});
