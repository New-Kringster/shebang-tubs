// GitHub as a module: off, nothing follows a repository and the account stays; on again, it goes on where it was.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, it } from 'node:test';
import type { CallCtx } from '../src/actions/registry.ts';
import { registry } from '../src/actions/catalog/index.ts';
import type { HandlerDeps } from '../src/api.ts';
import { CodeHost } from '../src/code-host.ts';
import type { TubError } from '../src/errors.ts';
import github from '../src/modules/github/module.ts';
import { ModuleHost } from '../src/modules/host.ts';

let root: string, made = 0;
before(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'tubd-github-module-')); });
after(() => rm(root, { recursive: true, force: true }));
const owner = { by: 'owner', caller: { kind: 'owner', session: 's' } } as unknown as CallCtx;
const SAVED = { token: 'ghp_saved0000000000000000', login: 'braven', id: 7, via: 'token', at: '2026-12-01T00:00:00.000Z', hookSecret: 's3cret' };
const status = (n: number, match?: RegExp) => (e: TubError) => e.status === n && (!match || match.test(e.message));
const until = async (ok: () => boolean | Promise<boolean>, what: string) => {
  for (let i = 0; i < 300; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 10)); }
  assert.fail(`waited in vain: ${what}`);
};

/** GitHub, as far as these tests ask it. `slow` holds its answers back. */
function web() {
  const w = { approved: false, asked: [] as string[], slow: undefined as Promise<void> | undefined };
  const fetchFn = (async (url: string) => {
    w.asked.push(url.replace(/^https:\/\/(api\.)?github\.test/, ''));
    await w.slow;
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url.endsWith('/user')) return json({ login: 'braven', id: 7 });
    if (url.endsWith('/login/device/code')) return json({ device_code: 'dev-1', user_code: 'ABCD-1234', verification_uri: 'https://github.test/login/device', expires_in: 900, interval: 1 });
    if (url.endsWith('/login/oauth/access_token')) return json(w.approved ? { access_token: 'gho_approved0000000000000' } : { error: 'authorization_pending' });
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  return { w, fetchFn };
}

async function tubs({ state = path.join(root, `s${made++}`), saved, following = 0 }: { state?: string; saved?: object | string; following?: number } = {}) {
  await mkdir(state, { recursive: true });
  if (saved) await writeFile(path.join(state, 'github.json'), typeof saved === 'string' ? saved : JSON.stringify(saved));
  const { w, fetchFn } = web();
  const code = new CodeHost({ following: async () => following });
  const modules = new ModuleHost({ stateDir: state, registry, services: { 'code-host': code, 'github-app': { clientId: 'Iv1.test', api: 'https://api.github.test', web: 'https://github.test', fetch: fetchFn } } });
  await modules.init([github]);
  const act = (id: string, input: object = {}) => registry.get(id)!.run(input as never, owner, { modules } as unknown as HandlerDeps) as Promise<any>;
  return { state, code, account: () => code.account, modules, act, w, row: () => modules.list()[0]! };
}

it('is what tubs follow repositories with while it is on, and keeps the account while it is off', async () => {
  const t = await tubs({ saved: SAVED, following: 2 });
  assert.equal(t.account()?.connected, true);
  assert.equal((await t.act('github.get')).login, 'braven');
  await until(() => t.row().losing === '2 apps', 'the count of apps that follow a repository');

  await t.modules.set('github', false);
  assert.equal(t.account(), undefined, 'nothing asks GitHub, pushes or checks a webhook');
  await assert.rejects(t.act('github.get'), status(409, /^GitHub is off\. Turn it on/));
  await assert.rejects(t.act('github.repos'), status(409));
  assert.deepEqual(JSON.parse(await readFile(path.join(t.state, 'github.json'), 'utf8')), SAVED);

  let back = 0;
  t.code.attached = () => void back++;
  await t.modules.set('github', true);
  assert.equal(back, 1, 'what was missed meanwhile is looked for at once');
  assert.equal(t.account()?.connected, true);
  assert.equal(t.account()?.login, 'braven');
});

it('an account that can’t be read stops GitHub, not Tubs, and is left as it is', async () => {
  const t = await tubs({ saved: '{"token": "ghp_' });
  assert.equal(t.row().state, 'failed');
  assert.equal(t.row().reason, 'The GitHub account can’t be read (.tubd/github.json).');
  assert.equal(t.account(), undefined);
  assert.equal(await readFile(path.join(t.state, 'github.json'), 'utf8'), '{"token": "ghp_');
  // Disconnecting starts over: the owner deletes the file, or connects again after fixing it.
  await writeFile(path.join(t.state, 'github.json'), JSON.stringify(SAVED));
  await t.modules.set('github', true);
  assert.equal(t.account()?.connected, true);
});

it('a sign-in waiting on github.com goes on after an update, and waits while it is off', async () => {
  const t = await tubs();
  assert.equal((await t.act('github.connect')).pending.userCode, 'ABCD-1234');
  await t.modules.replace('github', { ...github });
  assert.equal((await t.act('github.get')).pending.userCode, 'ABCD-1234');
  await t.modules.set('github', false);
  const asked = t.w.asked.length;
  t.w.approved = true;
  await new Promise((r) => setTimeout(r, 1300));
  assert.equal(t.w.asked.length, asked, 'off, GitHub is not asked');
  await t.modules.set('github', true);
  await until(async () => (await t.act('github.get')).connected, 'the approval');
  assert.equal(JSON.parse(await readFile(path.join(t.state, 'github.json'), 'utf8')).token, 'gho_approved0000000000000');
  await assert.rejects(stat(path.join(t.state, 'github-login.json')));
  await t.modules.close();
});

it('an account that GitHub confirms after the stop is not saved behind the next one’s back', async () => {
  const t = await tubs({ saved: SAVED });
  const account = t.account() as unknown as { useToken(token: string): Promise<unknown> };
  let answer!: () => void;
  t.w.slow = new Promise((r) => { answer = r; });
  const late = account.useToken('ghp_late000000000000000000');
  await t.modules.set('github', false);
  answer();
  await assert.rejects(late, status(409));
  assert.equal(JSON.parse(await readFile(path.join(t.state, 'github.json'), 'utf8')).token, SAVED.token);
});
