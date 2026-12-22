import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { begin, watchNearby } from './desktop.mjs';
import { parseInvitation, startMachine } from './machine.mjs';
import { install } from './install.mjs';
import { hash, installCommand, secret, service } from './transport.mjs';

const lan = ['127.0.0.1'];
const fields = { name: 'home', username: 'owner', password: secret() };
const invitation = d => parseInvitation(d.command.match(/'([\w-]{100,})'/)[1]);

async function laptop(t, source = 'desktop') {
  const events = [];
  const d = await begin({ source, mode: 'local', onState: e => events.push(e.state), lan: [] });
  t.after(() => d.cancel());
  return { ...d, events };
}

async function host(t, invite, label) {
  const calls = [];
  const m = await startMachine({ invite, lan, print() {}, label, bootstrap: async (op, data) => {
    if (op === 'check') return { pending: true };
    if (op === 'attempt') return { allowed: true };
    if (op === 'finish') {
      calls.push(data);
      return { ready: true, name: data.name, username: data.username };
    }
    return {};
  } });
  t.after(m.close);
  return { ...m, calls, address: m.addresses[0] };
}

test('two Desktop invitations and spoofed machine proof cannot cross-pair', async t => {
  const a = await laptop(t), b = await laptop(t);
  const first = await host(t, invitation(a), 'one');
  const second = await host(t, invitation(b), 'two');
  const fake = await host(t, { ...invitation(a), machine: secret() }, 'impostor');
  await assert.rejects(a.connectAddress(second.address));
  await assert.rejects(b.connectAddress(first.address));
  await assert.rejects(a.connectAddress(fake.address));
  await assert.rejects(a.connectAddress('8.8.8.8:443'));
  assert.deepEqual(a.events, ['waiting']);
  await Promise.all([a.connectAddress(first.address), b.connectAddress(second.address)]);
  assert.deepEqual(a.events, ['waiting', 'found', 'paired']);
  await a.finish(fields);
  await assert.rejects(a.finish(fields));
  await b.cancel();
  await Promise.all([first.done, second.done]);
  assert.deepEqual(first.calls, [fields]);
  assert.deepEqual(second.calls, []);
  assert.deepEqual(fake.calls, []);
});

test('manual address is unverified, website code is bound to a single installation and connection', async t => {
  const d = await laptop(t, 'website'), other = await laptop(t, 'website');
  const a = await host(t, { source: 'website', until: Date.now() + 60000, code: '00001111' }, 'a');
  const b = await host(t, { source: 'website', until: Date.now() + 60000, code: '11110000' }, 'b');
  assert.equal(d.command, undefined);
  await d.connectAddress(a.address);
  assert.deepEqual(d.events, ['waiting', 'found']);
  await assert.rejects(d.finish(fields));
  await assert.rejects(d.enterCode('1111 0000'));
  await assert.rejects(d.finish(fields));
  await d.enterCode('0000 1111');
  await other.connectAddress(a.address);
  await assert.rejects(other.enterCode('00001111'));
  await assert.rejects(other.finish(fields));
  await d.finish(fields);
  assert.deepEqual(a.calls, [fields]);
  assert.deepEqual(b.calls, []);
});

test('expired, cancelled or altered commands cannot switch to website pairing', async t => {
  const d = await laptop(t);
  const i = invitation(d);
  for (const change of [{ machine: secret() }, { until: Date.now() - 1 }, { source: 'website' }, { origin: 'http://example.org' }]) {
    assert.throws(() => parseInvitation(Buffer.from(JSON.stringify({ ...i, ...change })).toString('base64url')));
  }
  const m = await host(t, { ...i, until: Date.now() + 75 }, 'short');
  await delay(120);
  await assert.rejects(d.connectAddress(m.address));
  await d.cancel();
  await assert.rejects(d.enterCode('12345678'));
  await assert.rejects(d.connectAddress(m.address));
  assert.deepEqual(d.events, ['waiting', 'cancelled']);
  const w = await laptop(t, 'website');
  const expired = await host(t, { source: 'website', until: Date.now() + 75, code: '12345678' }, 'expired');
  await w.connectAddress(expired.address);
  await delay(120);
  await assert.rejects(w.enterCode('12345678'));
  assert.deepEqual(expired.calls, []);
});

test('installer stops before Docker on conflicts and rejects unsafe sources', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tubs-conflict-'));
  const s = createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  t.after(async () => { s.close(); await rm(dir, { recursive: true }); });
  await assert.rejects(install({ dir }), /Add existing/);
  await assert.rejects(install({ dir: join(dir, 'unused'), port: s.address().port }), /busy/);
  assert.throws(() => service('http://example.org'));
  assert.throws(() => installCommand(undefined, 'https://a/evil;id', hash('')));
  assert.throws(() => installCommand(undefined, 'https://a/tubs.tgz', 'bad'));
  await assert.rejects(begin({ source: 'desktop', mode: 'connect', onState() {} }), /Sign in/);
});

test('pinned one-line download checks the archive before extracting or running it', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tubs-archive-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'setup'));
  await writeFile(join(dir, 'setup/install.mjs'), "console.log('running', process.argv[2] ?? 'website')");
  const bytes = execFileSync('tar', ['czf', '-', 'setup'], { cwd: dir });
  await writeFile(join(dir, 'bundle'), bytes);
  const run = command => execFileSync('/bin/sh', ['-s'], {
    input: 'curl() { cp "$TMPDIR/bundle" tubs.tgz; }\n' + command + '\n',
    stdio: 'pipe', env: { PATH: process.env.PATH, TMPDIR: dir }, encoding: 'utf8',
  });
  const url = 'https://example.invalid/tubs.tgz';
  assert.match(run(installCommand(undefined, url, hash(bytes))), /running website/);
  assert.match(run(installCommand('fixture', url, hash(bytes))), /running --invitation/);
  assert.throws(() => run(installCommand('fixture', url, hash('tampered'))));
});

test('passive discovery selects the requested website installer even with two ready on the same LAN', async t => {
  const seen = new Map();
  const stop = watchNearby(h => seen.set(h.address, h), { adapters: () => lan });
  t.after(stop);
  const site = { source: 'website', code: '87654321', until: Date.now() + 60000 };
  const first = await host(t, site, 'one');
  const second = await host(t, { ...site, code: '12345678' }, 'two');
  for (let i = 0; i < 70 && !(seen.has(first.address) && seen.has(second.address)); i++) await delay(100);
  const candidate = seen.get(second.address);
  assert(candidate && seen.has(first.address));
  assert.deepEqual(first.calls, []);
  const events = [];
  const opts = { source: 'website', mode: 'local', onState: event => events.push(event), lan };
  const stale = await begin({ ...opts, candidate: { ...candidate, expected: seen.get(first.address).expected } });
  await assert.rejects(stale.connectAddress(first.address));
  await stale.connectAddress(second.address);
  await assert.rejects(stale.enterCode('12345678'), /verify/);
  await stale.cancel();
  const client = await begin({ ...opts, candidate });
  t.after(() => client.cancel());
  assert.equal(events.at(-1).address, second.address);
  await assert.rejects(client.enterCode(site.code));
  await client.enterCode('12345678');
  assert.equal(events.at(-1).label, 'two');
  await client.finish(fields);
  assert.deepEqual(first.calls, []);
  assert.equal(second.calls.length, 1);
});

test('a website code for Connect cannot be diverted to a simultaneous LAN installer', async t => {
  const events = [];
  const remote = await begin({ source: 'website', mode: 'connect', servicesUrl: 'http://127.0.0.1:1',
    accessToken: 'test', lan, onState: event => events.push(event.state) });
  t.after(() => remote.cancel());
  let announced = false;
  const stop = watchNearby(() => { announced = true; }, { adapters: () => lan });
  t.after(stop);
  const local = await host(t, { source: 'website', until: Date.now() + 60000, code: '56120121' }, 'local');
  for (let i = 0; i < 60 && !announced; i++) await delay(100);
  assert(announced);
  assert.deepEqual(events, ['waiting']);
  await assert.rejects(remote.enterCode('56120121'));
  assert.deepEqual(events, ['waiting']);
  assert.deepEqual(local.calls, []);
});
