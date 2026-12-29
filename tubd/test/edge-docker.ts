// Public addresses against real Docker, with a stand-in for the Cloudflare
// API: deploys examples/notes, makes it public, and checks that the edge
// network reaches it the way cloudflared would. Run: node test/edge-docker.ts
// (needs Docker, 7z and the notes example's images; takes a few minutes).
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Cloudflare } from '../src/cloudflare.ts';
import { CloudflareLogin } from '../src/cloudflare-login.ts';
import { Edge } from '../src/edge.ts';
import { Subnets } from '../src/subnets.ts';
import { run } from '../src/run.ts';
import { setProjectPrefix } from '../src/override.ts';
import { TubStore } from '../src/store.ts';
import { fakeCloudflare, fakeLoginStore, originCertPem } from './fakes.ts';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-edge-docker-'));
const cf = fakeCloudflare('token');
const loginStore = fakeLoginStore();
const subnets = new Subnets({ stateDir: path.join(root, '.tubd'), docker: args => run('docker', args) });
const edge = new Edge(path.join(root, '.tubd'), {
  subnet: () => subnets.allocate([]),
  cloudflare: (t) => new Cloudflare(t, cf.fetchFn),
  login: new CloudflareLogin({ fetch: loginStore.fetchFn as typeof fetch, storeUrl: 'https://store.example/' }),
});
// Parallel Docker tests and local Tubs instances must never adopt each other's containers.
const prefix = `edge-${process.pid}-`;
setProjectPrefix(prefix);
const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [28200, 28299], edge, subnets });
const docker = (...args: string[]) => run('docker', args);
const step = (s: string) => console.log(`- ${s}`);
const fetchOnEdge = (url: string) =>
  docker('run', '--rm', '--network', edge.network, 'curlimages/curl:8.11.1', '-s', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '5', url).catch(
    (e: Error) => `failed: ${e.message.split('\n')[0]}`,
  );
const networksOf = async (container: string) =>
  Object.keys(JSON.parse(await docker('inspect', '-f', '{{json .NetworkSettings.Networks}}', container)) as object);

try {
  await store.init();
  await edge.init();
  const zip = path.join(root, 'notes.zip');
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', zip, '.', '-x!data', '-x!restore', '-x!.env', '-x!images'], { cwd: path.join(repo, 'examples', 'notes') });
  step('deploying notes');
  await store.deploy('notes', zip);
  const app = `${prefix}notes-app-1`;

  step('a private tub is not on an edge network');
  await assert.rejects(store.setDomain('notes'), /public addresses are off/);
  assert.deepEqual(await networksOf(app), [`${prefix}notes_default`]);

  step('turning on public addresses starts cloudflared on the edge network');
  const st = await store.enableTunnel('example.com', 'token');
  assert.equal(st.enabled, true);
  const connector = (await docker('ps', '-a', '--filter', `network=${edge.network}`, '--format', '{{.Image}}')).trim();
  assert.equal(connector, 'cloudflare/cloudflared:2026.11.0');

  step('making notes public');
  const info = await store.setDomain('notes');
  assert.equal(info.publicUrl, 'https://notes.example.com');
  assert.deepEqual((await networksOf(app)).sort(), [edge.network, `${prefix}notes_default`].sort());
  assert.equal(await fetchOnEdge('http://tub-notes:3000/health'), '200', 'cloudflared can reach the tub');
  const env = await docker('inspect', '-f', '{{json .Config.Env}}', app);
  assert.ok(env.includes('TUB_PUBLIC_URL=https://notes.example.com'), 'the tub sees its public address');
  const [tunnelId] = [...cf.s.tunnels.keys()];
  assert.deepEqual(cf.s.ingress.get(tunnelId), [
    { hostname: 'notes.example.com', service: 'http://tub-notes:3000' },
    { service: 'http_status:404' },
  ]);
  assert.equal(cf.s.records.filter((r) => r.comment === 'shebang-tub:notes').length, 1);
  assert.match(await fetchOnEdge(`http://${prefix}notes-rest-1:3000/`), /^failed/, 'only the public service is on the edge network');

  step('apex and www redirects keep path and query in both directions');
  await store.addAddress('notes', '@', undefined, 'example.com');
  await assert.rejects(store.setRedirect('notes', 'example.com', 'www'), /add both/);
  await store.addAddress('notes', 'www', undefined, 'example.com');
  for (const target of ['www', 'apex'] as const) {
    const { redirect } = await store.setRedirect('notes', 'example.com', target);
    const upstream = cf.s.ingress.get(tunnelId)!.find(r => r.hostname === redirect!.from)!.service;
    const result = await docker('run', '--rm', '--network', edge.network, 'curlimages/curl:8.11.1', '--retry', '3', '--retry-connrefused', '-sS', '-o', '/dev/null', '-w', '%{http_code} %{redirect_url}', '-H', 'Host: ' + redirect!.from, upstream + '/a?b=2');
    assert.equal(result.trim(), '308 https://' + redirect!.to + '/a?b=2');
  }
  await store.setRedirect('notes', 'example.com', 'off');
  await store.removeAddress('notes', 'www.example.com');
  await store.removeAddress('notes', 'example.com');

  step('moving the address deletes the old record');
  await store.setDomain('notes', 'my-notes');
  assert.deepEqual(cf.s.records.filter((r) => r.comment === 'shebang-tub:notes').map((r) => r.name), ['my-notes.example.com']);

  step('more addresses route to the same public service, each with its own record');
  await store.addAddress('notes', 'notes-archive');
  await store.addAddress('notes', 'notes-old');
  await assert.rejects(store.addAddress('notes', 'notes-old'), /already an address of notes/);
  assert.deepEqual((await store.get('notes')).publics?.[0]?.addresses, ['my-notes.example.com', 'notes-archive.example.com', 'notes-old.example.com']);
  assert.deepEqual(cf.s.ingress.get(tunnelId), [
    { hostname: 'my-notes.example.com', service: 'http://tub-notes:3000' },
    { hostname: 'notes-archive.example.com', service: 'http://tub-notes:3000' },
    { hostname: 'notes-old.example.com', service: 'http://tub-notes:3000' },
    { service: 'http_status:404' },
  ]);
  assert.deepEqual(cf.s.records.filter((r) => r.comment === 'shebang-tub:notes').map((r) => r.name).sort(), ['my-notes.example.com', 'notes-archive.example.com', 'notes-old.example.com']);
  const env2 = await docker('inspect', '-f', '{{json .Config.Env}}', app);
  assert.ok(env2.includes('TUB_PUBLIC_URL=https://my-notes.example.com'), 'the main address stays TUB_PUBLIC_URL');

  step('a redeploy keeps every address');
  await store.deploy('notes', zip);
  assert.equal((await store.get('notes')).domain, 'my-notes.example.com');
  assert.deepEqual((await store.get('notes')).publics?.[0]?.addresses, ['my-notes.example.com', 'notes-archive.example.com', 'notes-old.example.com']);
  assert.equal(await fetchOnEdge('http://tub-notes:3000/health'), '200');

  step('a tunnel switched off has no connector, also after a deploy and a restart of tubd; on brings it back');
  const connectors = async () => (await docker('ps', '-a', '--filter', `name=${edge.network.replace('-edge', '-tunnel')}`, '--format', '{{.Names}}')).split('\n').filter(Boolean).length;
  const told = () => JSON.stringify([cf.s.records, [...cf.s.tunnels], [...cf.s.ingress]]);
  assert.equal(await connectors(), 1);
  const before = told();
  await store.pauseTunnel('example.com', true);
  assert.equal(await connectors(), 0);
  await store.deploy('notes', zip);
  await edge.init();
  assert.equal(await connectors(), 0);
  assert.equal(told(), before, 'Cloudflare still has the tunnel, its routes and its records');
  assert.equal(await fetchOnEdge('http://tub-notes:3000/health'), '200', 'the tub keeps running');
  assert.equal((await store.tunnelStatus()).tunnels?.[0]?.paused, true);
  await store.pauseTunnel('example.com', false);
  assert.equal(await connectors(), 1);

  step('removing the main address makes the next one main; removing one deletes only its record');
  await store.removeAddress('notes', 'my-notes');
  assert.equal((await store.get('notes')).domain, 'notes-archive.example.com');
  await store.removeAddress('notes', 'notes-old.example.com');
  assert.deepEqual((await store.get('notes')).publics?.[0]?.addresses, ['notes-archive.example.com']);
  assert.deepEqual(cf.s.records.filter((r) => r.comment === 'shebang-tub:notes').map((r) => r.name), ['notes-archive.example.com']);
  assert.equal(await fetchOnEdge('http://tub-notes:3000/health'), '200', 'still on the edge network');
  await store.addAddress('notes', 'notes-old');

  step('making it private takes every address down and the tub off the edge network');
  await store.clearDomain('notes');
  assert.deepEqual((await store.get('notes')).publics?.[0]?.addresses, []);
  assert.deepEqual(await networksOf(app), [`${prefix}notes_default`]);
  assert.equal(cf.s.records.filter((r) => r.comment).length, 0);
  assert.deepEqual(cf.s.ingress.get(tunnelId), [{ service: 'http_status:404' }]);

  step('a tub with two public services: each gets its own LAN port and its own address');
  const duo = path.join(root, 'duo');
  await mkdir(duo, { recursive: true });
  await writeFile(path.join(duo, 'tub.yaml'), 'name: duo\npublic:\n  - { service: web, port: 80 }\n  - { service: api, port: 80 }\n');
  await writeFile(
    path.join(duo, 'compose.yaml'),
    [
      'services:',
      '  web:',
      '    image: nginx:1.27-alpine',
      '    command: ["sh", "-c", "echo web > /usr/share/nginx/html/index.html && exec nginx -g \'daemon off;\'"]',
      '  api:',
      '    image: nginx:1.27-alpine',
      '    environment: { SELF: "${TUB_PUBLIC_URL_API:-}" }',
      '    command: ["sh", "-c", "echo api > /usr/share/nginx/html/index.html && exec nginx -g \'daemon off;\'"]',
      '',
    ].join('\n'),
  );
  const duoZip = path.join(root, 'duo.zip');
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', duoZip, '.'], { cwd: duo });
  const d0 = await store.deploy('duo', duoZip);
  const lan = (await store.get('duo')).publics!;
  assert.deepEqual(lan.map((p) => p.service), ['web', 'api']);
  assert.ok(lan[0]!.hostPort && lan[1]!.hostPort && lan[0]!.hostPort !== lan[1]!.hostPort, 'two LAN ports');
  // Docker may publish the socket before nginx accepts connections.
  let response: Response | undefined;
  for (let attempt = 0; attempt < 20 && !response; attempt++) {
    response = await fetch(lan[1]!.url!).catch(() => undefined);
    if (!response) await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(response, 'the second LAN service started');
  assert.equal((await response.text()).trim(), 'api', 'each LAN port reaches its own service');
  void d0;
  await store.addAddress('duo', 'duo-api', 'api');
  await assert.rejects(store.addAddress('duo', 'duo-x', 'nope'), /not a public service/);
  let duoInfo = await store.get('duo');
  assert.equal(duoInfo.domain, undefined, 'the main service can stay private while another is public');
  assert.deepEqual(duoInfo.publics!.map((p) => p.addresses), [[], ['duo-api.example.com']]);
  assert.equal((await fetchOnEdge('http://tub-duo-api:80/')), '200', 'the api service is on the edge as tub-duo-api');
  assert.match(await fetchOnEdge('http://tub-duo:80/'), /^failed/, 'the private main service is not');
  await store.addAddress('duo', 'duo');
  duoInfo = await store.get('duo');
  assert.equal(duoInfo.domain, 'duo.example.com');
  const tunnel2 = [...cf.s.tunnels.keys()].at(-1)!;
  const duoRoutes = (cf.s.ingress.get(tunnel2) as { hostname?: string; service: string }[]).filter((r) => r.hostname?.startsWith('duo'));
  assert.deepEqual(duoRoutes, [
    { hostname: 'duo-api.example.com', service: 'http://tub-duo-api:80' },
    { hostname: 'duo.example.com', service: 'http://tub-duo:80' },
  ]);
  const apiEnv = await docker('inspect', '-f', '{{json .Config.Env}}', `${prefix}duo-api-1`);
  assert.ok(apiEnv.includes('SELF=https://duo-api.example.com'), 'a public service sees its own address as TUB_PUBLIC_URL_<SERVICE>');
  step('a redeploy keeps both services\' ports and addresses');
  await store.deploy('duo', duoZip);
  const again = await store.get('duo');
  assert.deepEqual(again.publics!.map((p) => [p.hostPort, p.addresses]), lan.map((p, i) => [p.hostPort, i === 0 ? ['duo.example.com'] : ['duo-api.example.com']]));
  step('an address moves to another tub and back: the same record, and visitors get the other tub');
  const solo = path.join(root, 'solo');
  await mkdir(solo, { recursive: true });
  await writeFile(path.join(solo, 'tub.yaml'), 'name: solo\npublic: { service: web, port: 80 }\n');
  await writeFile(path.join(solo, 'compose.yaml'), 'services:\n  web:\n    image: nginx:1.27-alpine\n    environment: { SELF: "${TUB_PUBLIC_URL:-}" }\n');
  const soloZip = path.join(root, 'solo.zip');
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', soloZip, '.'], { cwd: solo });
  await store.deploy('solo', soloZip);
  const recordOf = (host: string) => cf.s.records.filter((r) => r.name === host).map((r) => [r.id, r.content, r.comment]);
  const routeOf = (host: string) => cf.s.ingress.get(tunnel2)!.find((r) => r.hostname === host)?.service;
  const [[recordId, target]] = recordOf('duo.example.com') as [[string, string]];
  assert.deepEqual(await networksOf(`${prefix}solo-web-1`), [`${prefix}solo_default`]);
  await store.moveAddress('duo', 'duo', 'solo');
  assert.deepEqual(recordOf('duo.example.com'), [[recordId, target, 'shebang-tub:solo']]);
  assert.equal(routeOf('duo.example.com'), 'http://tub-solo:80');
  assert.equal(await fetchOnEdge('http://tub-solo:80/'), '200');
  assert.match(await fetchOnEdge('http://tub-duo:80/'), /^failed/, 'a service without an address leaves the edge network');
  assert.equal(await fetchOnEdge('http://tub-duo-api:80/'), '200', 'the other one stays');
  assert.ok((await docker('inspect', '-f', '{{json .Config.Env}}', `${prefix}solo-web-1`)).includes('SELF=https://duo.example.com'));
  await store.moveAddress('solo', 'duo', 'duo');
  assert.deepEqual(recordOf('duo.example.com'), [[recordId, target, 'shebang-tub:duo']]);
  assert.equal(routeOf('duo.example.com'), 'http://tub-duo:80');
  assert.deepEqual(await networksOf(`${prefix}solo-web-1`), [`${prefix}solo_default`]);
  await store.remove('solo');
  step('a service left with no address leaves the edge network');
  await store.removeAddress('duo', 'duo-api');
  assert.match(await fetchOnEdge('http://tub-duo-api:80/'), /^failed/);
  assert.equal(await fetchOnEdge('http://tub-duo:80/'), '200');
  await store.addAddress('duo', 'duo-api', 'api');
  await store.remove('duo');
  assert.equal(cf.s.records.filter((r) => r.comment === 'shebang-tub:duo').length, 0, 'deleting the tub deletes every address');

  step('a second domain: an address on it, then disconnecting it takes only that address down');
  await store.setDomain('notes');
  await store.enableTunnel('example.org', 'token');
  assert.deepEqual(edge.domains, ['example.com', 'example.org']);
  const org = await store.addAddress('notes', 'notes', undefined, 'example.org');
  assert.deepEqual(org.publics?.[0]?.addresses, ['notes.example.com', 'notes.example.org']);
  const orgTunnel = [...cf.s.tunnels].find(([, t]) => !t.deleted && /-[a-f0-9]{4}$/.test(t.name))![0];
  assert.equal(cf.s.records.find((r) => r.name === 'notes.example.org')?.content, `${orgTunnel}.cfargotunnel.com`);
  assert.ok(cf.s.ingress.get(orgTunnel)?.some((r) => r.hostname === 'notes.example.org'));
  step('another domain made the main one: new addresses go there, the ones tubs have stay');
  const moved = await store.setMainDomain('example.org');
  assert.deepEqual(moved.tunnels?.map((t) => t.domain), ['example.org', 'example.com']);
  const extra = await store.addAddress('notes', 'notes-next');
  assert.deepEqual(extra.publics?.[0]?.addresses, ['notes.example.com', 'notes.example.org', 'notes-next.example.org']);
  assert.ok(cf.s.ingress.get(orgTunnel)?.some((r) => r.hostname === 'notes-next.example.org'));
  await store.removeAddress('notes', 'notes-next');
  await assert.rejects(store.setMainDomain('example.net'), /not connected/);
  await store.setMainDomain('example.com');
  assert.deepEqual(edge.domains, ['example.com', 'example.org']);
  await store.disableTunnel('example.org');
  const after = await store.get('notes');
  assert.equal(after.domain, 'notes.example.com', 'the main address stays');
  assert.deepEqual(after.publics?.[0]?.addresses, ['notes.example.com']);
  assert.ok(!cf.s.records.some((r) => r.name === 'notes.example.org'));
  assert.equal(cf.s.tunnels.get(orgTunnel)?.deleted, true);
  assert.deepEqual(edge.domains, ['example.com']);
  await store.clearDomain('notes');

  step('turning off public addresses cleans up everything, extra addresses too');
  await store.setDomain('notes');
  await store.addAddress('notes', 'notes-extra');
  await store.disableTunnel();
  assert.equal(cf.s.tunnels.get(tunnelId)?.deleted, true);
  assert.equal(cf.s.records.filter((r) => r.comment).length, 0);
  assert.deepEqual(await networksOf(app), [`${prefix}notes_default`]);
  assert.equal((await docker('network', 'ls', '-q', '--filter', `name=${edge.network}`)).trim(), '', 'the edge network is gone');
  assert.equal((await docker('ps', '-aq', '--filter', `label=tubd.instance`, '--filter', `name=${edge.network.replace('-edge', '-tunnel')}`)).trim(), '');

  step('Connect Cloudflare turns public addresses on by itself once the owner authorizes');
  const started = await store.tunnelLogin();
  assert.equal(started.login?.state, 'waiting');
  loginStore.authorize(started.login!.url!, originCertPem('token'));
  let on = await store.tunnelStatus();
  for (let i = 0; i < 60 && !on.enabled; i++) {
    await new Promise((r) => setTimeout(r, 500));
    on = await store.tunnelStatus();
  }
  assert.equal(on.enabled, true);
  assert.equal(on.via, 'login');
  assert.equal(on.domain, 'example.com');
  await store.setDomain('notes');
  assert.equal(await fetchOnEdge('http://tub-notes:3000/health'), '200');
  await store.disableTunnel();
  console.log('PASS');
} finally {
  await store.remove('notes').catch(() => undefined);
  await store.remove('duo').catch(() => undefined);
  await docker('rm', '-f', edge.network.replace('-edge', '-tunnel')).catch(() => undefined);
  await docker('network', 'rm', edge.network).catch(() => undefined);
  // Docker creates Caddy state and database files under this private fixture as other users.
  await docker('run', '--rm', '--network=none', '-v', `${root}:/fixture`, 'alpine:3', 'chown', '-Rh', String(process.getuid!()), '/fixture');
  await rm(root, { recursive: true, force: true });
}
