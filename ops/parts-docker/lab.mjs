// The checks. Runs in the container that ../parts-docker.mjs starts, whose Docker is the lab's alone.
import assert from 'node:assert/strict';
import { readdir, readFile, rm, statfs } from 'node:fs/promises';
import path from 'node:path';
import { NEEDED } from '../../tubd/src/parts/install.ts';
import { RELEASES } from '../../tubd/src/parts/keys.ts';
import { SIGNED } from '../updates.mjs';
import { Instance } from './instance.mjs';
import { docker, lines, pass, say, seconds, sh, until, wait } from './run.mjs';
import { BUILDS, FRPS, loadCore, updates } from './updates.mjs';
import { Outages } from './visitors.mjs';

/** How long finishing an update may take, until everything answers again. */
const FINISH = 120;
const PEERS = ['mesh-a to mesh-b', 'mesh-b to mesh-a'];

const imagesOf = (version) => ['sites', 'gateway', 'mesh-hub'].map((name) => `shebang-tubs/${name}:${version}`);
const hasImage = (ref) => docker('image', 'inspect', '--format', '{{.Id}}', ref).then(() => true, (err) => {
  if (!/no such image/i.test(err.message)) throw err;
  return false;
});
const imageOf = (container) => docker('inspect', '--format', '{{.Config.Image}}', container);
/** The containers that aren't the same in both, or were restarted. */
const differ = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((name) => a.get(name) !== b.get(name)).sort();
const listOf = async (version) => JSON.parse(JSON.parse(await readFile(path.join(BUILDS, version, SIGNED), 'utf8')).body);

/** What a machine of this kind takes of the parts that a slim core lacks. */
async function archivesOf(version) {
  const { parts } = await listOf(version);
  const isTaken = (part, a) => NEEDED[part].includes(a.kind) && (!a.arch || a.arch === arch);
  return Object.keys(NEEDED).flatMap((part) => parts[part].artifacts.filter((a) => isTaken(part, a)));
}

/** The first core on an empty folder brings its parts itself. */
async function install(instance, version) {
  say(`${instance.name}: starting ${version} on an empty folder`);
  await instance.up(version);
  await until('the parts are installed', 120, async () => (await instance.installed()) === version);
  const within = await docker('exec', instance.core, 'sh', '-c', 'ls -d /opt/sites /opt/mesh/dist 2>/dev/null || true');
  assert.equal(within, '', 'this core has parts inside');
  const { asked } = await instance.github();
  assert.ok(asked.includes(`${RELEASES}download/v${version}/${SIGNED}`), 'it did not ask for the list of its version');
  return asked;
}

// --- one instance through both updates, and back -------------------------------

async function connectAddresses(instance) {
  await instance.api('PUT', '/v1/services/consent', { agreed: true, terms: '2026-12-25' });
  const connect = await instance.ask('POST', '/v1/services/connect', { origin: instance.origin });
  const state = new URL((await connect.json()).url).searchParams.get('state');
  instance.cookie += '; ' + connect.headers.getSetCookie()[0].split(';')[0];
  assert.ok((await instance.ask('GET', `/v1/services/callback?code=lab&state=${state}`)).status < 400);
  await instance.api('POST', '/v1/onboarding', {});
  await docker('run', '-d', '--name', 'frps', '--network', 'host', '-v', '/lab/frps.toml:/frps.toml:ro', FRPS, '-c', '/frps.toml');
  // tubd connects tubs.dev only beside a domain that is there already.
  await instance.api('POST', '/v1/proxies', { domain: 'other-lab.test', kind: 'caddy', manual: true });
  await instance.api('PUT', '/v1/tunnel/relay', {});
  await instance.api('DELETE', '/v1/proxies/other-lab.test');
}

async function deployAll(instance) {
  const { visitors } = instance;
  visitors.step('deploying the tubs');
  await connectAddresses(instance);
  await instance.deployPeers(['mesh-a', 'mesh-b']);
  await instance.deploy('plain');
  await instance.deploy('fronted');
  await instance.deploySite('site');
  const front = [instance.helper('caddy'), instance.helper('tunnel-tubsdev')];
  for (const [tub, own] of [['fronted', [`${instance.prefix}fronted-`]], ['site', instance.siteContainers()]]) {
    await instance.api('PUT', `/v1/tubs/${tub}/domain`, {});
    const host = `${tub}-${instance.name}.parts-lab.test`;
    visitors.add(`${tub} by its address`, { port: 8080, host, body: tub, needs: [...front, ...own] });
  }
  await visitors.answer([...visitors.all.keys()], 60);
}

/** What an updater must not use, with the second update there to be fetched. */
async function refuseBadUpdates(instance, first, second, untouched) {
  const refused = async (message) => {
    const error = await instance.updater(second).then(() => assert.fail('the updater took it'), (err) => err);
    assert.match(error.message, message);
    assert.equal(await instance.installed(), first);
    for (const image of imagesOf(second)) assert.ok(!(await hasImage(image)), `${image} is here`);
    const downloads = (await readdir(`${instance.dir}/.tubd/parts`)).filter((name) => name.startsWith('tmp-'));
    assert.deepEqual(downloads, [], 'a download was left behind');
  };
  await instance.github('fault?is=signature');
  await untouched('the updater gets a list with a bad signature', () => refused(/the signature of the list of parts is wrong/));
  await instance.github('fault?is=hash');
  await untouched('the updater gets archives with a wrong hash', () => refused(/its sha256 is wrong/));

  const filler = `${instance.dir}/filler`;
  const free = () => statfs(instance.dir).then(({ bavail, bsize }) => bavail * bsize);
  /** Fills the instance's own small disk up to the last `leave` bytes. */
  const fill = async (leave) => {
    // Asked for all there is, cat stops with an error once the disk is full.
    if (leave) await sh('sh', ['-c', `head -c ${await free() - leave} /dev/zero >${filler}`]);
    else await sh('sh', ['-c', `cat /dev/zero >${filler} 2>/dev/null || true`]);
    assert.ok(await free() <= leave, 'the disk was not filled');
  };
  const { bytes } = (await archivesOf(second)).find((a) => a.url.includes('/sites-'));
  await instance.github('fault?is=');
  await untouched('the updater finds a disk without room', async () => {
    assert.ok(await free() > 2 * bytes, "the lab's disk is too small");
    await fill(Math.floor(1.5 * bytes));
    await refused(/the disk has no room for sites/);
    await rm(filler);
  });
  await instance.github('fault?is=stall');
  await untouched('the disk fills up during the download', async () => {
    const update = refused(/ENOSPC/);
    update.catch(() => {});
    await until('half the archive is here', 60, async () => (await instance.github()).stalled);
    await fill(0);
    // Whatever else tubd writes has no room either.
    await wait(15_000);
    await instance.api('GET', '/v1/tubs/plain');
    await instance.github('go-on');
    await update;
    await rm(filler);
  });
  await instance.github('fault?is=');
}

async function throughUpdates(instance, { first, second, next }, installed) {
  const { visitors } = instance;
  for (const image of imagesOf(first)) assert.ok(!(await hasImage(image)), `${image} was here before the core fetched it`);
  const asked = await install(instance, first);
  for (const { url } of await archivesOf(first)) assert.ok(asked.includes(url), `it did not download ${url}`);
  for (const image of imagesOf(first)) assert.ok(await hasImage(image), `${image} is not here`);
  installed();
  await deployAll(instance);
  visitors.forget();
  await visitors.settle();
  pass('the slim core downloaded its parts from the signed list, and all 5 tubs answer');

  const helpers = ['caddy', 'sites', 'sites-edge', 'hub'].map((name) => instance.helper(name)).concat(instance.gateway);
  let before = await instance.containers();
  for (const name of [...helpers, instance.helper('tunnel-tubsdev')]) assert.ok(before.has(name), `${name} does not run`);
  /** `act` with no container replaced or restarted, the core included, and every request answered. */
  const untouched = async (step, act) => {
    const core = await instance.startOfCore();
    await visitors.steady(step, act);
    assert.deepEqual(differ(before, await instance.containers()), [], 'these were replaced or restarted');
    assert.equal(await instance.startOfCore(), core, 'the core was restarted');
  };
  /** Exactly these helpers and these tubs were replaced since the last time. */
  const onlyReplaced = async (names, ...tubs) => {
    const now = await instance.containers();
    const isOf = (tub, name) => name.startsWith(`${instance.prefix}${tub}-`);
    const expected = [...now.keys()].filter((name) => names.includes(name) || tubs.some((tub) => isOf(tub, name)));
    assert.deepEqual(differ(before, now), expected.sort());
    before = now;
  };
  const sidecarOf = (tub) => imageOf(`${instance.prefix}${tub}-tubd-mesh-1`);
  const gateways = async () => [await imageOf(instance.gateway), await sidecarOf('mesh-a'), await sidecarOf('mesh-b')];

  await untouched('waiting for the second update', () => next);
  await loadCore(second, arch);
  await refuseBadUpdates(instance, first, second, untouched);
  pass('a bad signature, a wrong hash and a full disk left everything running');

  const all = [['addresses', 'fronted', 'site'], ['sites', 'site'], ['head', 'mesh-a', 'mesh-b'], ['gateway', 'mesh-a', 'mesh-b']];
  const waitingBut = (paused) => all.map(([part, ...tubs]) => ({ part, tubs: tubs.filter((tub) => tub !== paused) }));
  const replaceCore = async (version) => {
    await untouched(`the updater fetches ${version}`, () => instance.updater(version));
    assert.equal(await instance.installed(), version);
    await visitors.steady(`replacing the core by ${version}`, async () => {
      await instance.up(version);
      await instance.waits(waitingBut());
      await wait(15_000);
      await instance.waits(waitingBut());
    });
    assert.deepEqual(differ(before, await instance.containers()), [], 'the new core replaced or restarted these');
  };
  const [oldGateway, newGateway] = [first, second].map((version) => imagesOf(version)[1]);
  const byAddress = ['fronted by its address', 'site', 'site by its address'];

  await replaceCore(second);
  assert.equal(await imageOf(instance.gateway), oldGateway);
  pass('a core that wants other gateway, sites, head and Caddy images restarted nothing and dropped no request, and lists the right tubs');

  await untouched('finishing for one tub while more of them would restart', async () => {
    await instance.api('POST', '/v1/updates/finish', { tubs: ['mesh-a'] }, 409);
    await instance.waits(waitingBut());
  });
  pass('finishing is refused while it would restart a tub that was not named');

  visitors.step('pausing mesh-b');
  const paused = visitors.allow(['mesh-b', ...PEERS]);
  await instance.api('POST', '/v1/tubs/mesh-b/power/pause');
  await instance.waits(waitingBut('mesh-b'));
  visitors.step('finishing for all but mesh-b, and killing the core meanwhile');
  const cut = await visitors.restart(['mesh-a', 'mesh-b', ...PEERS, ...byAddress], FINISH, async () => {
    assert.deepEqual(await instance.api('POST', '/v1/updates/finish', { tubs: ['fronted', 'mesh-a', 'site'] }), { started: true });
    await until('mesh-a is being restarted', 120, async () => (await instance.api('GET', '/v1/updates')).restarts.tub === 'mesh-a', 20);
    await docker('kill', instance.core);
    const { approved } = JSON.parse(await readFile(`${instance.dir}/.tubd/holds.json`, 'utf8'));
    assert.deepEqual(approved, { gateway: ['mesh-a'] }, 'it was not killed half way');
    for (const name of before.keys()) if (name.startsWith(`${instance.prefix}mesh-b-`)) await docker('unpause', name);
    visitors.step('the core is down');
    await wait(5000);
    await docker('start', instance.core);
    await instance.isUp();
    visitors.step('the core is back, and finishes');
    await instance.waits([{ part: 'gateway', tubs: ['mesh-b'] }]);
    await instance.finished();
  });
  paused.end();
  await visitors.settle();
  await onlyReplaced(helpers, 'mesh-a');
  assert.deepEqual(await gateways(), [newGateway, newGateway, oldGateway]);
  pass(`a core killed while it finished went on when it was back, with the tubs that were approved and no other, in ${cut} s`);

  await untouched('mesh-b waits on its old sidecar behind the newer gateway', () => wait(45_000));
  pass('a tub that waits on its old sidecar keeps working behind the newer gateway and head');

  visitors.step('finishing for mesh-b');
  const one = await visitors.restart(['mesh-b', ...PEERS], FINISH, async () => {
    await instance.api('POST', '/v1/updates/finish', { tubs: ['mesh-b'] });
    await instance.finished();
    await instance.waits([]);
  });
  await visitors.settle();
  await onlyReplaced([], 'mesh-b');
  assert.equal(await sidecarOf('mesh-b'), newGateway);
  pass(`finishing for the tub that was left restarted that one alone, in ${one} s`);

  // The other way round everything differs again.
  await replaceCore(first);
  visitors.step('finishing for all of them at once');
  const whole = await visitors.restart(['mesh-a', 'mesh-b', ...PEERS, ...byAddress], FINISH, async () => {
    await instance.api('POST', '/v1/updates/finish', { tubs: ['fronted', 'mesh-a', 'mesh-b', 'site'] });
    await instance.finished();
    await instance.waits([]);
  });
  await visitors.settle();
  await onlyReplaced(helpers, 'mesh-a', 'mesh-b');
  assert.deepEqual(await gateways(), [oldGateway, oldGateway, oldGateway]);
  await visitors.finish(instance.name);
  pass(`finishing restarted the tubs it listed and no others, and all answered again after ${whole} s of at most ${FINISH}`);
}

// --- another instance, whose core starts without its parts ---------------------

async function withoutParts(instance, { first }) {
  const { visitors } = instance;
  await install(instance, first);
  await instance.deployPeers(['mesh-a', 'mesh-b']);
  await instance.deploy('plain');
  await instance.deploySite('site');
  await visitors.answer([...visitors.all.keys()], 60);
  visitors.forget();
  const before = await instance.containers();
  const waits = 'sites and the mesh wait for their parts, next attempt in five minutes: ';
  /** Starts the core again without the parts it had. */
  const startWithout = async (fault, says, ...gone) => {
    await docker('stop', instance.core);
    await rm(`${instance.dir}/.tubd/parts`, { recursive: true });
    for (const name of gone) await docker('rm', '-f', name);
    await instance.github(`fault?is=${fault}`);
    const since = new Date().toISOString();
    await docker('start', instance.core);
    await instance.isUp();
    const isSaid = (log) => log.split('\n').some((line) => line.startsWith(waits) && line.includes(says));
    await until(`the core says ${says}`, 60, async () => isSaid(await instance.logs(since)));
  };
  for (const [fault, says] of [['signature', 'the signature of the list of parts is wrong'], ['hash', 'its sha256 is wrong']]) {
    await visitors.steady(`late: the core starts, and gets a ${fault} that is wrong`, async () => {
      await startWithout(fault, says);
      await wait(5000);
    });
    assert.deepEqual(differ(before, await instance.containers()), [], 'these were replaced or restarted');
  }
  pass('a core that starts without its parts, and gets a bad signature or a wrong hash, left everything running');

  const gone = [instance.helper('sites'), instance.helper('hub'), instance.gateway];
  let core;
  visitors.step('late: the core starts without parts and what ran on them, and GitHub is down');
  // The core tries again after five minutes.
  await visitors.restart(['site', ...PEERS], 420, async () => {
    await startWithout('down', 'fetch failed', ...gone);
    core = await instance.startOfCore();
    const site = { 'wrangler.json': '{"name":"another","assets":{"directory":"./public"}}', 'public/index.html': 'another' };
    const res = await instance.ask('PUT', '/v1/tubs/another?wait=true', await instance.zip(site));
    assert.equal(res.status, 503, await res.text());
    assert.deepEqual(differ(before, await instance.containers()), [...gone].sort());
    await instance.github('fault?is=');
    visitors.step('late: GitHub is back');
    await until('the parts are installed', 330, async () => (await instance.installed()) === first);
  });
  await visitors.settle();
  assert.equal(await instance.startOfCore(), core, 'the core was restarted');
  assert.deepEqual(differ(before, await instance.containers()), [...gone].sort());
  await instance.waits([]);
  await visitors.finish(instance.name);
  pass('a core that started while GitHub was down said so, and its tubs came back with the parts, without a restart of the core');
}

// --- what Tubs leaves ----------------------------------------------------------

/** Everything in this Docker, by kind and name. */
async function everything() {
  const list = async (kind, format, ...args) => lines(await docker(...args, '--format', format)).map((name) => `${kind} ${name}`);
  return new Set((await Promise.all([
    list('container', '{{.Names}}', 'ps', '-a'), list('network', '{{.Name}}', 'network', 'ls'), list('volume', '{{.Name}}', 'volume', 'ls'),
    list('image', '{{.Repository}}:{{.Tag}} {{.ID}}', 'images'),
  ])).flat());
}

/** Deletes the tubs, disconnects what the instance connected and takes the core down, as its owner would. */
async function removeInstances(instances, empty, { second }) {
  const news = async () => [...await everything()].filter((name) => !empty.has(name)).sort();
  for (const instance of instances) {
    const tubs = [...instance.visitors.all.keys()].filter((name) => !name.includes(' '));
    for (const tub of tubs) await instance.api('DELETE', `/v1/tubs/${tub}?confirm=${tub}`);
    const left = (await news()).filter((name) => tubs.some((tub) => name.split(' ')[1].startsWith(`${instance.prefix}${tub}`)));
    assert.deepEqual(left, [], `tubd left these of the tubs it deleted from ${instance.name}`);
  }
  pass('deleting the tubs left nothing of them in Docker');
  for (const instance of instances) {
    await instance.api('PUT', '/v1/instance', { mesh: false });
    if (instance.services) await instance.api('DELETE', '/v1/tunnel');
    await docker('compose', '-p', instance.project, '-f', `/lab/${instance.name}.json`, 'down', '-v');
  }
  // What the lab gave them.
  await docker('rm', '-f', 'frps');
  if (await hasImage(`shebang-tubs/tubd:${second}`)) await docker('image', 'rm', `shebang-tubs/tubd:${second}`);
  for (const instance of instances) await docker('network', 'rm', instance.network);
  const left = await news();
  // This is about Tubs, which has no way to remove an instance: it is said, and fails nothing.
  say(`with the mesh and the addresses off and the cores down, Docker still has: ${left.map((name) => '\n  ' + name).join('') || 'nothing'}`);
}

// --- all of it -----------------------------------------------------------------

const arch = await docker('version', '--format', '{{.Server.Arch}}');
const instances = [];
try {
  await sh('sh', ['-c', `cd /lab && printf 'bindPort = 7000\\nvhostHTTPPort = 8080\\n' >frps.toml &&
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 -subj '/CN=parts lab' \
  -addext subjectAltName=DNS:github.com,DNS:release-assets.githubusercontent.com -keyout tls.key -out tls.pem`]);
  const both = await updates(process.argv[2]);
  await loadCore(both.first, arch);
  const empty = await everything();
  const outages = new Outages();
  const main = new Instance('main', 1, { outages, services: true, megabytes: 600 });
  const late = new Instance('late', 2, { outages, megabytes: 400 });
  instances.push(main, late);
  for (const instance of instances) await instance.create(both.first);
  // The images of the parts are there for both once one of them has loaded them: `main` has to be that one.
  let installed;
  const ready = new Promise((resolve) => (installed = resolve));
  await Promise.all([throughUpdates(main, both, installed), ready.then(() => withoutParts(late, both)), both.next]);
  await removeInstances(instances, empty, both);
  pass(`every check, in ${seconds()} s`);
  process.exit();
} catch (err) {
  console.error(`FAIL ${err.stack}`);
  for (const { core } of instances) {
    console.error(`\nThe last of ${core}:\n${await docker('logs', '--tail', '30', core).catch((e) => e.message)}`);
  }
  process.exit(1);
}
