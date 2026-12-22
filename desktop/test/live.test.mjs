import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { Fleet } from '../src/fleet.mjs';
import { LiveViews } from '../src/live.mjs';

const remoteId = 'i_' + 'a'.repeat(20), id = 'm1';
const until = async (check, label) => {
  for (let i = 0; i < 500; i++) { if (check()) return; await delay(10); }
  assert.fail(label);
};
async function setup(t, { liveView = true, visible = () => true, status = 'online', probeEvery = 60 } = {}) {
  const seen = { direct: true, session: true, writes: [], streams: 0, lists: 0, token: [], shown: [] };
  const direct = createServer((req, res) => {
    if (!seen.direct) return req.socket.destroy();
    if (req.method === 'POST') { seen.writes.push(req.url); if (seen.fail === req.url) return res.writeHead(500).end(); return res.end('{}'); }
    const path = req.url.replace('/v1/', '');
    if (path === 'instance') return res.end(JSON.stringify({ name: 'studio', directoryId: remoteId }));
    if (path === 'tubs') return res.end(JSON.stringify([{ name: 'notes', url: 'https://notes.example.test/', services: [{ service: 'web', state: 'running' }], secret: 'never' }]));
    if (seen.locked) return res.writeHead(401).end();
    if (path === 'stats') return res.end(JSON.stringify({ machine: { cpus: 4, cpuPercent: 9 } }));
    res.writeHead(404).end();
  });
  const portal = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    if (req.url === '/v1/fleet') return res.end(JSON.stringify({ instances: [{ id: remoteId, name: 'studio', status, ...(liveView ? { view: true } : {}) }] }));
    if (req.url.endsWith('/stream')) {
      seen.streams++;
      seen.token.push(req.headers.authorization);
      if (seen.refuse) return res.writeHead(seen.refuse).end();
      const { query } = JSON.parse(body);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const value = 'data: ' + JSON.stringify({ view: 'machine', range: query.range, machine: { cpu: 21 }, apps: [{ name: 'notes', state: 'running' }], activity: [] }) + '\n\n';
      res.write(value.slice(0, 20));
      await delay(5);
      return res.write(value.slice(20) + ':\n\n');
    }
    if (req.url === '/v1/fleet/leader') { seen.leader = JSON.parse(body).id; return res.end('{}'); }
    const { op, query } = JSON.parse(body);
    if (op === 'view') {
      seen.glimpses = (seen.glimpses ?? 0) + 1;
      return res.end(JSON.stringify({ view: 'machine', range: query.range, machine: { cpu: 33 }, apps: [], activity: [] }));
    }
    if (op === 'list') seen.lists++;
    else seen.writes.push('connect ' + op);
    res.end(JSON.stringify({ tubs: [{ name: 'notes', state: 'running' }] }));
  });
  for (const s of [direct, portal]) { s.listen(0, '127.0.0.1'); await once(s, 'listening'); }
  t.after(() => { for (const s of [direct, portal]) { s.close(); s.closeAllConnections(); } });
  const url = s => 'http://127.0.0.1:' + s.address().port;
  const fleet = new Fleet([{ id, name: 'studio', origin: url(direct), remoteId }], () => {}, async () => seen.session ? 'tubd_session=ok' : undefined, url(portal));
  await fleet.discover({ accessToken: 'fixture', subject: 'one' });
  const live = new LiveViews(fleet, message => seen.shown.push(message),
    { visible, every: { machine: 15, app: 15, logs: 15, fleet: 15, remote: 15 }, probeEvery });
  t.after(() => live.close());
  return { seen, fleet, live, last: () => seen.shown.at(-1) };
}
const machine = { slot: 'main', id, query: { view: 'machine', range: '1h' } };

test('a view reads the machine directly, moves to Connect when unreachable and comes back', async t => {
  const { seen, live, last } = await setup(t);
  live.watch(machine);
  await until(() => last()?.route === 'direct', 'direct');
  assert.equal(seen.streams, 0, 'Connect is not used while the machine answers');
  assert(!JSON.stringify(last()).includes('never'));
  assert(live.allows(id, 'https://notes.example.test/'));
  assert(!live.allows(id, 'https://elsewhere.example.test/'));
  seen.direct = false;
  await until(() => last().route === 'connect', 'fallback');
  assert.equal(last().view.machine.cpu, 21);
  assert(!seen.shown.some(m => m.status === 'offline'), 'no alarm while another route works');
  seen.direct = true;
  await until(() => last().route === 'direct', 'return');
});

test('a missing dashboard session still shows the machine through Connect', async t => {
  const { seen, live, last } = await setup(t);
  seen.session = false;
  live.watch(machine);
  await until(() => last()?.route === 'connect', 'connect');
  assert.equal(last().status, 'live');
});

test('an approval from before live views shows names and states, never charts', async t => {
  const { seen, live, last } = await setup(t, { liveView: false });
  seen.direct = false;
  live.watch(machine);
  await until(() => last()?.status === 'limited', 'limited');
  assert.equal(seen.streams, 0);
  assert.deepEqual(last().view.apps, [{ name: 'notes', state: 'running' }]);
  live.watch({ slot: 'logs', id, query: { view: 'logs', name: 'notes' } });
  await until(() => last().slot === 'logs', 'logs');
  assert.equal(last().status, 'limited');
});

test('nothing is read while the window is hidden or after leaving the screen', async t => {
  let visible = false;
  const { seen, live } = await setup(t, { visible: () => visible });
  live.watch(machine);
  await delay(60);
  assert.equal(seen.shown.length, 0);
  live.watch({ slot: 'main' });
  visible = true;
  await delay(60);
  assert.equal(seen.shown.length, 0);
  assert.throws(() => live.watch({ slot: 'main', id, query: { view: 'files' } }));
  assert.throws(() => live.watch({ slot: 'logs', id, query: machine.query }));
});

test('restart is sent once, and a failed one never moves to the other route', async t => {
  const { seen, fleet } = await setup(t);
  fleet.learn(id, ['notes']);
  await fleet.action({ id, op: 'restart', name: 'notes' });
  assert.deepEqual(seen.writes, ['/v1/tubs/notes/stop', '/v1/tubs/notes/start']);
  seen.writes.length = 0;
  seen.fail = '/v1/tubs/notes/stop';
  await assert.rejects(fleet.action({ id, op: 'restart', name: 'notes' }), /restarted on studio/);
  assert.deepEqual(seen.writes, ['/v1/tubs/notes/stop']);
  seen.writes.length = 0;
  fleet.learn(id, ['notes']);
  seen.direct = false;
  await fleet.action({ id, op: 'restart', name: 'notes' });
  assert.deepEqual(seen.writes, ['connect restart']);
});

test('a machine that needs a sign-in keeps saying so, and is read right after it', async t => {
  const { seen, fleet, live, last } = await setup(t, { status: 'offline', probeEvery: 60000 });
  seen.session = false;
  live.watch(machine);
  await until(() => last()?.status === 'signin', 'sign in');
  await delay(3400);
  assert.deepEqual([...new Set(seen.shown.map(m => m.status))], ['signin'], 'never turns into a connection problem');
  seen.session = true;
  await fleet.refreshDirect();
  live.kick(id);
  await until(() => last().route === 'direct', 'signed in');
});

test('the fleet overview reads every machine on its own and follows the list', async t => {
  const { seen, fleet, live } = await setup(t);
  const gone = createServer().listen(0, '127.0.0.1');
  await once(gone, 'listening');
  fleet.rows.push({ id: 'm2', name: 'attic', origin: 'http://127.0.0.1:' + gone.address().port });
  gone.close();
  live.watchFleet('24h');
  const of = machine => seen.shown.filter(m => m.slot === 'fleet' && m.id === machine).at(-1);
  await until(() => of(id)?.route === 'direct' && of('m2')?.status === 'offline', 'both answer for themselves');
  assert.equal(of(id).query.range, '24h');
  assert(live.watching(id) && live.watching('m2'));
  // Away from it, one short read each. The few streams stay free.
  seen.direct = false;
  await until(() => of(id).route === 'connect', 'connect');
  assert.equal(of(id).view.machine.cpu, 33);
  assert.equal(seen.streams, 0);
  assert(seen.glimpses > 0);
  fleet.rows.splice(1);
  live.sync();
  assert(!live.watching('m2'), 'a removed machine is no longer read');
  live.watchFleet();
  assert(!live.watching(id));
  const count = seen.shown.length;
  await delay(60);
  assert.equal(seen.shown.length, count);
  assert.throws(() => live.watchFleet('forever'));
});

test('the leader is one of the machines in the fleet, or left to Connect', async t => {
  const { seen, fleet } = await setup(t);
  await fleet.chooseLeader(id);
  assert.equal(seen.leader, remoteId);
  await fleet.chooseLeader(null);
  assert.equal(seen.leader, null);
  fleet.rows.push({ id: 'm2', name: 'attic', origin: 'http://127.0.0.1:9' });
  await assert.rejects(fleet.chooseLeader('m2'), /Choose a machine/);
  assert.equal(seen.leader, null);
});
