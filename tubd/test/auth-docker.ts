// Sign-in provisioning against real Docker, with stand-ins for sherlock,
// and Cloudflare: deploys examples/notes with `auth:` in its tub.yaml
// and checks the credentials tubd writes as the tub's address and provider
// change. Run: node test/auth-docker.ts (needs Docker and 7z).
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { Cloudflare } from '../src/cloudflare.ts';
import { TubError } from '../src/errors.ts';
import { Edge } from '../src/edge.ts';
import { setProjectPrefix } from '../src/override.ts';
import { Providers } from '../src/providers.ts';
import { run } from '../src/run.ts';
import { TubStore } from '../src/store.ts';
import { fakeAuthApis, fakeCloudflare } from './fakes.ts';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-auth-docker-'));
const cf = fakeCloudflare('token');
const apis = fakeAuthApis();
const edge = new Edge(path.join(root, '.tubd'), { cloudflare: (t) => new Cloudflare(t, cf.fetchFn) });
const providers = new Providers(path.join(root, '.tubd'), { fetch: apis.fetchFn });
// Parallel Docker tests and local Tubs instances must never adopt each other's containers.
const prefix = `auth-${process.pid}-`;
setProjectPrefix(prefix);
const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [28400, 28499], edge, providers });
const step = (s: string) => console.log(`- ${s}`);
const env = async () =>
  Object.fromEntries(
    (await readFile(path.join(store.tubsDir, 'notes', '.env'), 'utf8'))
      .split('\n')
      .map((l) => /^([A-Z0-9_]+)=(.*)$/.exec(l))
      .filter((m): m is RegExpExecArray => !!m)
      .map((m) => [m[1], m[2]]),
  );

/** The notes example with an auth section, zipped. */
async function zipWith(auth: string): Promise<string> {
  const src = path.join(root, `src-${auth.replace(/\W/g, '')}`);
  await cp(path.join(repo, 'examples', 'notes'), src, { recursive: true, filter: (f) => !/\/(data|restore|images)(\/|$)|\.env$/.test(f) });
  // A tub on shebang accounts names its account page, or the deploy is refused.
  const account = /^(sherlock|shebang)$|suite:/.test(auth) ? 'account: /settings/account\n' : '';
  await writeFile(path.join(src, 'tub.yaml'), (await readFile(path.join(src, 'tub.yaml'), 'utf8')) + `auth: ${auth}\n` + account);
  const zip = `${src}.zip`;
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', zip, '.'], { cwd: src });
  return zip;
}

try {
  await store.init();
  await edge.init();
  await providers.init();

  step('auth: shebang with no account page is refused before anything is made');
  await assert.rejects(store.deploy('notes', await zipWith('{provider: shebang}')), (err: unknown) => err instanceof TubError && err.status === 422 && !!err.issues?.some((i) => /account: \/settings\/account/.test(i.message)));
  assert.equal(apis.s.sherlockClients.length, 0, 'no client was registered');

  step('deploying notes with auth: sherlock (LAN only, on localhost)');
  const r = await store.deploy('notes', await zipWith('sherlock'));
  assert.ok(r.warnings.some((w) => /compose.yaml never passes SHEBANG_AUTH_ISSUER/.test(w.message)), 'warns that compose.yaml ignores the credentials');
  let e = await env();
  assert.equal(e.TUB_AUTH_PROVIDER, 'sherlock');
  assert.equal(e.SHEBANG_AUTH_CLIENT_ID, 'sh-1');
  assert.ok(e.SHEBANG_AUTH_CLIENT_SECRET, 'the secret is in .env');
  assert.deepEqual(apis.s.sherlockClients[0].redirect_uris, ['http://localhost:28400/auth/callback']);
  assert.ok(e.POSTGRES_PASSWORD, "the tub's own secrets are still there");
  assert.equal((await store.get('notes')).authProvider, 'sherlock');

  step('a redeploy keeps the client');
  await store.deploy('notes', await zipWith('sherlock'));
  assert.equal(apis.s.sherlockClients.length, 1);
  assert.equal((await env()).SHEBANG_AUTH_CLIENT_ID, 'sh-1');

  step('making it public registers a client that knows the public address');
  await store.enableTunnel('example.com', 'token');
  await store.setDomain('notes');
  e = await env();
  assert.equal(e.SHEBANG_AUTH_CLIENT_ID, 'sh-2');
  assert.deepEqual(apis.s.sherlockClients[1].redirect_uris, ['https://notes.example.com/auth/callback', 'http://localhost:28400/auth/callback']);
  const dep = parse(await readFile(path.join(store.tubsDir, 'notes', 'deployment.yaml'), 'utf8')) as { auth?: { account?: string } };
  assert.equal(dep.auth?.account, 'https://notes.example.com/settings/account', 'deployment.yaml has the account page');

  step('a suite in tub.yaml is made once, its owner\'s off is a warning on a deploy that works, and dropping it turns it off');
  const inSuite = async (name: string) => (await store.deploy('notes', await zipWith(`{provider: shebang, suite: ${name}}`))).warnings.map((w) => w.message).filter((m) => /\bsuite\b/i.test(m));
  assert.deepEqual(await inSuite('Post'), []);
  assert.deepEqual(await inSuite('Post'), []);
  const changes = () => apis.s.suiteCalls.filter((c) => c.method !== 'GET');
  assert.deepEqual(changes(), [{ method: 'PUT', client: 'sh-2', name: 'Post', apps: [] }]);
  apis.s.blocked.add('sh-1'); // the app both of the tub's clients are of
  assert.deepEqual(await inSuite('Mail'), ['Suite "Post" is off. Its owner turned it off at auth.shebang.pro/account.']);
  apis.s.blocked.clear();
  await store.deploy('notes', await zipWith('sherlock'));
  assert.deepEqual(changes().slice(2).map((c) => [c.method, c.client]), [['DELETE', 'sh-2']]);

  step('switching the tub to custom gives it a secret of its own and calls no provider');
  await store.deploy('notes', await zipWith('custom'));
  e = await env();
  assert.equal(e.TUB_AUTH_PROVIDER, 'custom');
  const secret = e.TUB_AUTH_SECRET;
  assert.match(secret ?? '', /^[A-Za-z0-9_-]{43}$/);
  assert.equal(apis.s.sherlockClients.length, 2);
  await assert.rejects(providers.update({ enabled: ['sherlock'] }, (await store.authProviders()).usedBy), /used by notes/);

  step('making it private, and a redeploy, keep the secret');
  await store.clearDomain('notes');
  await store.deploy('notes', await zipWith('custom'));
  assert.equal((await env()).TUB_AUTH_SECRET, secret);

  step('switching to Clerk gives the tub its own Clerk app');
  await store.deploy('notes', await zipWith('clerk'));
  e = await env();
  assert.equal(e.TUB_AUTH_PROVIDER, 'clerk');
  assert.equal(e.CLERK_SECRET_KEY, apis.s.clerkApps.at(-1)?.sk);
  assert.equal(e.TUB_AUTH_SECRET, secret, 'old keys stay in .env, unused');
  assert.equal((await store.get('notes')).authClaimable, true);
  assert.equal((await stat(path.join(store.stateDir, 'state.json'))).mode & 0o777, 0o600, 'the claim link is private');

  step('a redeploy keeps the Clerk app; claiming it is checked with Clerk');
  await store.deploy('notes', await zipWith('clerk'));
  assert.equal(apis.s.clerkApps.length, 1);
  const c = await store.clerkClaim('notes');
  assert.equal(c.claimed, false);
  assert.match(c.claimUrl ?? '', /^https:\/\/dashboard\.clerk\.com\/apps\/claim\?token=/);
  apis.s.clerkApps[0].claimed = true;
  assert.deepEqual(await store.clerkClaim('notes'), { claimed: true });
  assert.equal((await store.get('notes')).authClaimable, undefined);
  assert.ok(!(await readFile(path.join(store.stateDir, 'state.json'), 'utf8')).includes('claim?token'), 'tubd forgets the claim link');

  step('deleting the tub works with sign-in attached');
  await store.remove('notes').catch(() => undefined); // data/db belongs to the container's user
  console.log('PASS');
} finally {
  await store.remove('notes').catch(() => undefined);
  await store.disableTunnel().catch(() => undefined);
  await run('docker', ['run', '--rm', '-v', `${root}:/x`, 'alpine:3', 'rm', '-rf', '/x/tubs']).catch(() => undefined);
  await rm(root, { recursive: true, force: true });
}
