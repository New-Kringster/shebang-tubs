import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { begin } from '../../setup/desktop.mjs';
import { startMachine, parseInvitation } from '../../setup/machine.mjs';
import { createPairing } from '../../../shebang-services/src/tubs-pairing.ts';
import { Pairing } from '../src/pairing.mjs';

async function broker(t) {
  const handle = createPairing(
    { store: { view: { accounts: {} } } },
    {
      instanceOwner: async (key) => (key === 'test-user' ? 'test-owner' : ''),
    },
    async () => 'desktop',
  );
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    try {
      const result = await handle(req.headers.authorization.slice(7), JSON.parse(body), '127.0.0.1');
      res.end(JSON.stringify(result));
    } catch (e) {
      res.writeHead(e.status || 403).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return 'http://127.0.0.1:' + server.address().port;
}

for (const source of ['desktop', 'website'])
  for (const mode of ['local', 'connect']) {
    test(source + ' / ' + mode + ' using the real setup peers and disposable bootstrap', { timeout: 20000 }, async (t) => {
      const website = source === 'website';
      const origin = mode === 'connect' ? await broker(t) : undefined;
      const lan = origin ? [] : ['127.0.0.1'];
      let password, received;
      const p = new Pairing(
        (opts) => begin({ ...opts, lan }),
        (value) => (password = value),
        () => {},
      );
      t.after(() => p.cancel());
      await p.start({ source, mode }, { version: 1 }, { accessToken: 'test-user' }, origin);
      const command = p.view().command;
      assert.equal(!!command, !website);
      const invite = website
        ? { source, code: '05893271', until: Date.now() + 30000, origin }
        : parseInvitation(command.split("'")[3]);
      assert.equal(p.view().expiresAt, website ? undefined : invite.until);
      if (!website) {
        assert.throws(() =>
          parseInvitation(Buffer.from(JSON.stringify({ ...invite, until: Date.now() - 1 })).toString('base64url')),
        );
        await assert.rejects(p.match('code', '05893271'));
      }
      const machine = await startMachine({
        invite,
        label: 'studio',
        print() {},
        lan,
        bootstrap: async (op, input) => {
          if (op === 'finish') {
            received = input;
            return { ready: true, name: 'studio' };
          }
          return { pending: true, allowed: true };
        },
      });
      t.after(() => machine.close());
      if (!origin) {
        for (let i = 0; i < 50 && p.view().state === 'waiting'; i++) await wait(60);
        assert.equal(p.view().state, website ? 'found' : 'paired');
        if (website) await p.match('address', machine.addresses[0]);
      }
      if (website) {
        assert.throws(() => p.copySecret('password'));
        await assert.rejects(p.match('code', '0000 0000'));
        assert.notEqual(p.view().state, 'paired');
        await p.match('code', '0589 3271');
      }
      for (let i = 0; i < 100 && p.view().state !== 'paired'; i++) await wait(80);
      assert.equal(p.view().state, 'paired');
      assert.equal(p.view().command, undefined);
      assert.equal(received, undefined);
      p.copySecret('password');
      assert(!JSON.stringify(p.view()).includes(password));
      assert(!JSON.stringify(p.view()).includes('test-user'));
      assert.equal((await p.finish({ username: 'owner', name: 'studio', confirmed: true })).name, 'studio');
      assert.deepEqual(received, { username: 'owner', name: 'studio', password });
      assert.equal(p.view(), null);
    });

    test(source + ' / ' + mode + ' cannot resume expired, cancelled or rejected ownership', async () => {
      let event;
      const p = new Pairing(
        async ({ onState }) => {
          event = onState;
          return {
            command: source === 'desktop' ? 'one-use' : undefined,
            enterCode() {
              event({ state: 'paired' });
            },
            finish: async () => ({ ready: false }),
            cancel() {},
          };
        },
        () => {},
        () => {},
      );
      const start = () => p.start({ source, mode }, { version: 1 }, { accessToken: 'fake' });
      await start();
      event({ state: 'found', message: 'sensitive', address: 'http://key@wrong' });
      assert(!JSON.stringify(p.view()).includes('sensitive'));
      assert.equal(p.view().address, undefined);
      event({ state: 'expired' });
      event({ state: 'paired' });
      assert.equal(p.view().state, 'expired');
      await assert.rejects(p.match('code', '12345678'));
      await p.cancel();
      const stale = event;
      await start();
      stale({ state: 'paired' });
      assert.equal(p.view().state, 'waiting');
      event({ state: 'paired' });
      if (source === 'website') {
        assert.equal(p.view().state, 'waiting');
        event({ state: 'found' });
        await p.match('code', '12345678');
      }
      p.copySecret('password');
      await assert.rejects(p.finish({ name: 'home', username: 'owner', confirmed: true }), /hasn’t confirmed/);
      assert.equal(p.view().state, 'paired');
      await p.cancel();
    });
  }

test('missing adapter and anonymous Connect fail closed', async () => {
  await assert.rejects(new Pairing().start({ mode: 'local' }), /unavailable/);
  await assert.rejects(new Pairing(begin).start({ mode: 'connect' }), /Sign in/);
});
