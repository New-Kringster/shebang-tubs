import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { HostTerminal, sshArgs, sshTarget, runningServices } from '../src/terminal.mjs';
import { Fleet } from '../src/fleet.mjs';

const destination = { host: 'studio.invalid', user: 'owner', port: '2222' };

test('SSH accepts a literal destination only and enforces a host key and batch login', () => {
  for (const host of [
    '-oProxyCommand=foo',
    'localhost -v',
    'ssh://box',
    'user@host',
    '',
    'box\n',
    'a;echo',
    '/tmp/socket',
  ]) {
    assert.throws(() => sshTarget({ ...destination, host }));
  }
  for (const user of ['invalid user', 'root@host', '-p', '']) assert.throws(() => sshTarget({ ...destination, user }));
  for (const port of ['65536', '0', '-1', '22 -v', '2e1']) assert.throws(() => sshTarget({ ...destination, port }));
  assert.equal(sshTarget({ ...destination, host: '::1' }).host, '::1');
  const args = sshArgs(sshTarget(destination));
  assert.deepEqual(args.slice(-6), ['-p', '2222', '-l', 'owner', '--', 'studio.invalid']);
  for (const flag of ['StrictHostKeyChecking=yes', 'BatchMode=yes', 'ClearAllForwardings=yes', '-tt', '-a', '-x'])
    assert(args.includes(flag));
  if (process.platform === 'linux') {
    // -G only expands the client configuration. Never open a connection.
    const result = spawnSync('/usr/bin/ssh', ['-G', ...args], { encoding: 'utf8' });
    if (result.error?.code === 'ENOENT') return;
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^requesttty force$/m);
    assert.match(result.stdout, /^stricthostkeychecking (true|yes)$/m);
  }
});

test('host sessions bound queued output, isolate late events and close the child on disconnect', () => {
  const events = [],
    children = [];
  const terminal = new HostTerminal(
    (e) => events.push(e),
    () => {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill() {
          this.killed = true;
        },
      });
      children.push(child);
      return child;
    },
  );
  const key = terminal.open(destination);
  assert.throws(() => terminal.open(destination));
  children[0].stdout.write(Buffer.alloc(300000));
  assert(children[0].stdout.isPaused());
  terminal.receive({ key, consumed: 300000 });
  assert(!children[0].stdout.isPaused());
  terminal.receive({ key, input: 'abc' });
  assert.equal(children[0].stdin.read().toString(), 'abc');
  terminal.close();
  assert(children[0].killed);
  const next = terminal.open(destination);
  terminal.receive({ key, input: 'late' });
  assert.equal(children[1].stdin.read(), null);
  children[0].emit('close', 1);
  children[0].stderr.write('stale');
  assert.equal(events.length, 2);
  children[1].emit('error', new Error('private data'));
  assert.equal(events[2].key, next);
  assert(!events[2].message.includes('private data'));
  assert(!terminal.session);
});

test('only authenticated direct instances expose running services, including non-default services', async () => {
  const rows = [
    { id: 'a', name: 'studio', origin: 'https://studio.invalid' },
    { id: 'b', name: 'remote' },
  ];
  const fleet = new Fleet(
    rows,
    () => {},
    async () => null,
  );
  await assert.rejects(runningServices(fleet, 'a'), /sign in/);
  await assert.rejects(runningServices(fleet, 'b'), /direct/);
  fleet.direct = async (_, path) =>
    path === 'instance'
      ? { name: 'studio' }
      : [
          {
            name: 'notes',
            services: [
              { state: 'running', service: 'db' },
              { state: 'stopped', service: 'web' },
            ],
          },
          { name: '../bad', services: [{ state: 'running', service: 'db' }] },
        ];
  assert.deepEqual(await runningServices(fleet, 'a'), [{ name: 'notes', service: 'db' }]);
});
