import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { leaderDefaults } from '../src/leader-defaults.mjs';
import { deviceProfile, readDevice } from '../src/desktop-mode.mjs';
import { Fleet } from '../src/fleet.mjs';

test('the device picker saves only a normalized name and a local glyph and swatch', () => {
  const input = { name: ' My Desk  5 ', icon: 'house', color: '#ff4d3d', password: 'unrelated' };
  assert.deepEqual(deviceProfile(input), { name: 'my-desk-5', icon: 'house', color: '#ff4d3d' });
  for (const patch of [{ name: '-bad' }, { icon: 'constructor' }, { color: 'url(...)' }, { color: 'toString' }]) {
    assert.throws(() => deviceProfile({ ...input, ...patch }));
    assert.equal(readDevice({ ...input, ...patch }, 'backup').name, 'backup');
  }
});

function setup() {
  const target = { id: 'desk', group: randomUUID() };
  const state = { local: { version: 1 }, remote: { group: target.group, revision: 2, preferences: { version: 1, view: 'table' } },
    group: target.group, current: true, writes: [] };
  const client = {
    row(id) {
      assert.equal(id, target.id);
      return { direct: true, origin: 'https://desk.test', leader: { group: state.group } };
    },
    async direct(machine, path, opts) {
      assert.equal(path, 'leader/defaults');
      if (opts) {
        const { group, defaults } = JSON.parse(opts.body);
        assert.equal(group, target.group);
        assert.equal(opts.headers?.authorization, undefined);
        if (state.remote.revision !== defaults.revision || state.reject) return { status: 'conflict' };
        state.writes.push(defaults);
        state.remote = { group, revision: defaults.revision + 1, preferences: defaults.preferences };
      }
      return state.remote;
    },
  };
  const session = leaderDefaults(client, target, {
    current: () => state.current, read: () => state.local,
    apply: value => { state.local = value; }, checkpoint: value => { state.saved = value; },
  });
  return { session, state };
}

test('direct defaults use authenticated dashboard requests with revision checks and no cloud token', async () => {
  const { session, state } = setup();
  await session.update();
  assert.equal(session.phase, 'synced');
  assert.equal(state.local.view, 'table');
  assert.deepEqual(state.saved.base, state.local);
  state.local.advanced = true;
  await session.update();
  assert.equal(state.remote.revision, 3);
  assert.equal(state.remote.preferences.advanced, true);
  state.local.view = 'cards';
  state.remote = { ...state.remote, revision: 4, preferences: { version: 1, overview: 'advanced' } };
  await session.update();
  assert.equal(session.phase, 'conflict');
  assert.equal(state.writes.length, 1);
  await session.update('pull', 4);
  assert.equal(state.local.overview, 'advanced');
  await session.update('delete', 4);
  assert.equal(state.remote.preferences, null);
  assert.equal(session.phase, 'removed');
});

test('a different fleet, a late sign-out or an unknown preference cannot replace local choices', async () => {
  for (const change of [s => s.group = randomUUID(), s => s.remote.group = randomUUID(),
    s => s.remote.preferences.token = 'unrelated', s => s.current = false]) {
    const { session, state } = setup();
    change(state);
    await session.update();
    assert.deepEqual(state.local, { version: 1 });
    assert.equal(state.writes.length, 0);
    assert.notEqual(session.phase, 'synced');
  }
});

test('direct rosters expose labels and validated profiles, never keys or control addresses', async () => {
  const fleet = new Fleet([], () => {}, () => {});
  const id = fleet.attach('https://desk.test', undefined, true);
  const peer = { id: randomUUID(), name: 'studio', role: 'node', key: 'hidden',
    address: 'https://unsolicited.test', profile: { icon: 'house', color: '#ff4d3d' } };
  let role = 'leader';
  fleet.direct = async () => ({ role, source: 'local', direct: { group: randomUUID(), members: [peer] } });
  const leader = await fleet.leadership(fleet.row(id));
  assert.deepEqual(leader.members, [{ name: peer.name, role: peer.role, profile: peer.profile }]);
  role = 'node';
  assert.equal(await fleet.leadership(fleet.row(id)), undefined);
  assert.equal(fleet.view().length, 1);
});
