// The shebang-tubs command line tool (../cli) against tubd's real HTTP layer:
// an agent signs in, the owner approves it in the dashboard's API, and the
// tool then works with its own key until it signs out. The store is a
// stand-in; the routes, agent keys and owner session are real.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { AgentKeys } from '../src/agents.ts';
import { createHandler, type Store } from '../src/api.ts';
import { Auth } from '../src/auth.ts';
import { Downloads } from '../src/downloads.ts';
import { InstanceSettings } from '../src/instance.ts';
import { WebAssets } from '../src/web.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, '..', '..', 'cli', 'src', 'cli.js');
const exec = promisify(execFile);

describe('the shebang-tubs tool against tubd', () => {
  let dir: string;
  let base: string;
  let server: http.Server;
  let cookie = '';
  const calls: string[] = [];
  const store = {
    list: async () => [{ name: 'notes', createdAt: '', services: [] }],
    export: async (name: string, o: { template?: boolean } = {}) => {
      calls.push(`export ${name} ${o.template ? 'template' : 'full'}`);
      const f = path.join(dir, `${name}-${Date.now()}.zip`);
      await writeFile(f, 'PK zip');
      return f;
    },
    dashboardAddress: () => ({ name: 'home', public: true, state: 'waiting' as const }),
    servicesConsent: () => ({}),
  } as unknown as Store;

  const cli = async (...args: string[]) => {
    try {
      const r = await exec(process.execPath, [CLI, ...args], { cwd: dir, env: { ...process.env, XDG_CONFIG_HOME: path.join(dir, 'config'), SHEBANG_TUBS_URL: '', SHEBANG_TUBS_KEY: '' } });
      return { code: 0, out: r.stdout, err: r.stderr };
    } catch (e) {
      const x = e as { code: number; stdout: string; stderr: string };
      return { code: x.code, out: x.stdout, err: x.stderr };
    }
  };
  const owner = (p: string, body?: unknown, method = 'POST') =>
    fetch(base + p, { method, headers: { cookie, 'x-tubd-csrf': '1', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-cli-'));
    const auth = new Auth(dir);
    await auth.init();
    const agents = new AgentKeys(dir);
    await agents.init();
    const settings = new InstanceSettings(dir, 'home');
    await settings.init();
    server = http.createServer(
      createHandler({
        store,
        auth,
        agents,
        settings,
        web: await WebAssets.load(path.join(here, '..', 'web')),
        downloads: new Downloads(),
        instance: { version: 'test', hostAddress: 'localhost', portRange: [20000, 20999] },
        onboarding: { done: true, finish: async () => undefined },
      }),
    );
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    cookie = (await auth.setup('owner', 'owner password 1')).replace(/^/, 'tubd_session=');
  });
  after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('signs in with the owner\'s approval, works with its own key, and signs out', async () => {
    const asked = await cli('login', base, '--no-wait', '--name', 'claude@test');
    assert.equal(asked.code, 0, asked.err);
    const code = /\/#\/approve\/([A-Z2-9]{4}-[A-Z2-9]{4})/.exec(asked.out)?.[1];
    assert.ok(code, asked.out);
    const pending = (await (await owner('/v1/agent-login/pending', undefined, 'GET')).json()) as { userCode: string; name: string }[];
    assert.deepEqual(pending.map((p) => [p.userCode, p.name]), [[code, 'claude@test']]);
    assert.equal((await owner('/v1/agent-login/approve', { code })).status, 200);

    const done = await cli('login', base);
    assert.equal(done.code, 0, done.err);
    assert.match(done.out, /Logged in to home/);
    const saved = JSON.parse(await readFile(path.join(dir, 'config', 'shebang-tubs', 'credentials.json'), 'utf8')) as { instances: Record<string, { key: string }> };
    const key = saved.instances[base]!.key;
    assert.match(key, /^tubs_/);
    assert.ok(!done.out.includes(key) && !asked.out.includes(key), 'the key is never printed');
    assert.equal((await stat(path.join(dir, 'config', 'shebang-tubs', 'credentials.json'))).mode & 0o777, 0o600);

    const st = await cli('status');
    assert.equal(st.code, 0, st.err);
    assert.match(st.out, /claude@test/);
    assert.match((await cli('guide')).out, /deployment\.yaml/);
    assert.equal((JSON.parse((await cli('list')).out) as { name: string }[])[0]!.name, 'notes');
    const ex = await cli('export', 'notes', '--template');
    assert.equal(ex.code, 0, ex.err);
    assert.deepEqual(calls.splice(0), ['export notes template']);
    assert.equal(await readFile(path.join(dir, 'notes-template.tub.zip'), 'utf8'), 'PK zip');

    const agentsNow = (await (await owner('/v1/agents', undefined, 'GET')).json()) as { name: string }[];
    assert.deepEqual(agentsNow.map((a) => a.name), ['claude@test']);
    assert.equal((await cli('logout')).code, 0);
    assert.deepEqual(await (await owner('/v1/agents', undefined, 'GET')).json(), [], 'signing out revokes the key');
    assert.equal((await fetch(`${base}/v1/tubs`, { headers: { authorization: `Bearer ${key}` } })).status, 401);
  });
});
