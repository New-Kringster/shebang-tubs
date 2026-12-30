// The Tunnel page in the real window: this computer, two machines that each
// run a private network, a stand-in for the service that holds the tunnel and
// one for the password window. test/tunnel-docker.mjs does it for real.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron } from 'playwright-core';
import { startMock } from '../../tubd/test/ui/mock.ts';
import { runtime } from '../tools/runtime.mjs';

const root = await mkdtemp(join(tmpdir(), 'tubs-tunnel-')), out = resolve('.shots/tunnel');
await mkdir(out, { recursive: true });
const errors = [], calls = [], asked = [];
const body = async req => { let text = ''; for await (const part of req) text += part; return text && JSON.parse(text); };
const listen = async (server, at = 0) => { server.listen(at, ...at ? [] : ['127.0.0.1']); await once(server, 'listening'); return server; };
const address = server => 'http://127.0.0.1:' + server.address().port;

// Each machine's head: its networks, and the devices on them.
const heads = {
  studio: { networks: [['home', '#71bcff'], ['cameras', '#f4b65c'], ['guests', '#c49aff']], nodes: [['nas', 'home'], ['tv', 'home'], ['porch', 'cameras']] },
  workshop: { networks: [['tools', '#63d6b4'], ['lab', '#ed899b']], nodes: [['printer', 'tools']] },
};
let mesh, answer = 200, waiting = false, codes = 0, noNetworks = false;
const given = new Map();
const door = await listen(createServer(async (req, res) => { const { code } = await body(req); res.writeHead(given.has(code) ? 200 : 400).end('{}'); }));
const service = createServer(async (req, res) => {
  if (req.method === 'PUT') {
    mesh.on = (await body(req)).on;
    mesh.lastHandshake = 0;
    setTimeout(() => { if (mesh?.on) mesh.lastHandshake = Date.now() / 1000; }, 900);
  }
  res.end(JSON.stringify(mesh));
});
// What the elevated program would do.
const admin = await listen(createServer(async (req, res) => {
  const words = await body(req);
  asked.push(words);
  while (waiting) await delay(40);
  if (answer === 200 && words[0] === 'join') {
    const { head, network } = given.get(words[2]), first = !mesh;
    for (const h of Object.values(heads)) h.nodes = h.nodes.filter(n => n[0] !== mesh?.node.id);
    const id = 'laptop-' + head;
    heads[head].nodes.push([id, network]);
    mesh = { version: '0.2.0', on: true, server: words[3], lastHandshake: 0, stale: false, node: { id, name: 'laptop', network, address: '100.80.16.7' } };
    setTimeout(() => { mesh.lastHandshake = Date.now() / 1000; }, 900);
    if (first) { await listen(service, join(root, 'control.sock')); await writeFile(join(root, 'unit'), ''); }
  }
  if (answer === 200 && words[0] === 'leave') {
    service.close();
    service.closeAllConnections();
    mesh = undefined;
    await rm(join(root, 'unit'));
  }
  res.writeHead(answer).end();
}));
const machine = name => startMock(0, { async extra(req, res, url) {
  const send = data => { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data)); return true; };
  const head = heads[name], p = url.pathname;
  if (p === '/v1/instance' && !req.headers['user-agent']?.includes('Chrome/')) return send({ name });
  if (!p.startsWith('/v1/mesh/head') || req.headers['user-agent']?.includes('Chrome/')) return false;
  if (req.method !== 'GET') calls.push([name, req.method, p.slice(9)]);
  if (p === '/v1/mesh/head') return send(noNetworks ? { choice: { kind: 'shebang', via: 'tubs mesh' }, own: { on: false } } : { choice: { kind: 'own', publicUrl: 'https://' + name + '.example' }, own: { on: true, ready: true } });
  if (p === '/v1/mesh/head/hub') return send({ ready: true, block: name, networks: head.networks.map(([n, color]) => ({ name: n, color, machines: head.nodes.filter(x => x[1] === n).length })),
    nodes: head.nodes.map(([id, network]) => ({ id, network, kind: 'device' })) });
  if (p === '/v1/mesh/head/codes') {
    const code = 'K7QX-9MPA-R2T' + String.fromCharCode(65 + codes++), { network } = await body(req);
    given.set(code, { head: name, network });
    return send({ id: 'c' + codes, code, commands: { join: 'shebang-mesh join ' + code + ' --server ' + address(door) } });
  }
  if (p.startsWith('/v1/mesh/head/nodes/')) {
    mesh.node.network = head.nodes.find(n => n[0] === mesh.node.id)[1] = (await body(req)).network;
    return send({});
  }
  return send({});
} });
const machines = { studio: await machine('studio'), workshop: await machine('workshop') };
const profile = join(root, 'profile');
await mkdir(profile);
await writeFile(join(profile, 'fleet.json'), JSON.stringify({ machines: Object.entries(machines).map(([name, m]) => ({ id: name, name, origin: m.url })),
  defaults: { version: 1 }, ignoreNearby: true, desktopMode: 'remote', device: { name: 'laptop', icon: 'laptop', color: '#4d9de0' }, lastView: { id: 'fleet', page: 'overview' } }));

let app, page, win;
async function launch(more = {}) {
  await app?.close();
  const args = ['--user-data-dir=' + profile, '--disable-background-networking', '--disable-dev-shm-usage', '--disable-gpu', '--hide-scrollbars',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--ozone-platform=x11', '--password-store=basic', resolve('test/harness.mjs')];
  app = await _electron.launch({ executablePath: runtime(), chromiumSandbox: true, args, env: { ...process.env, TEST_ORIGIN: address(door), TEST_NODE: '1', TEST_TUNNEL: address(admin), TEST_TUNNEL_DIR: root,
    DOCKER_HOST: 'unix://' + join(root, 'no-engine.sock'), DOCKER_CONTEXT: '', ...more } });
  page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => errors.push(e.stack));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  win = await app.browserWindow(page);
  await app.evaluate(async ({ session }, all) => {
    for (const [id, url] of all) await session.fromPartition('persist:machine-' + id).cookies.set({ url, name: 'tubd_session', value: 'x', path: '/', httpOnly: true, sameSite: 'strict', expirationDate: Date.now() / 1000 + 9999 });
  }, Object.entries(machines).map(([id, m]) => [id, m.url]));
  await page.evaluate(() => window.desktop.refresh());
  await page.locator('[data-nav=tunnel]').click();
  await page.getByRole('heading', { name: 'Tunnel', exact: true }).waitFor();
}
const socket = (place, network) => page.locator('.tunnel-socket[data-place="' + place + '"][data-network="' + network + '"]');
const says = async text => { await page.locator('.tunnel-here [role=status]').filter({ hasText: text }).waitFor(); };
const plugged = (place, network) => page.waitForFunction(([p, n]) => {
  const s = document.querySelector('.tunnel-socket[aria-pressed=true]');
  return s?.dataset.place === p && s.dataset.network === n && document.querySelector('#tunnel').dataset.state === 'connected';
}, [place, network]);
// The end of the cable is where it is drawn: in the middle of its socket.
const atSocket = () => page.evaluate(() => {
  const mid = e => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
  const [x, y] = mid(document.querySelector('.tunnel-plug')), [a, b] = mid(document.querySelector('.tunnel-socket[aria-pressed=true] .tunnel-ring'));
  return Math.hypot(x - a, y - b);
});
async function shot(name) {
  for (const [width, height, suffix] of [[390, 844, '-narrow'], [760, 1100, '-stacked'], [1080, 1500, '-tall'], [1120, 790, '']]) {
    await win.evaluate((w, size) => w.setContentSize(...size), [width, height]);
    await page.waitForFunction(w => innerWidth === w, width);
    await delay(250);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ' overflows at ' + width);
    await page.screenshot({ path: join(out, name + suffix + '.png') });
  }
}
async function pull(to, { let: letGo = true } = {}) {
  const from = await page.locator('.tunnel-plug').boundingBox(), target = await to.locator('.tunnel-ring').boundingBox();
  await page.mouse.move(from.x + 10, from.y + 12);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(from.x + 10 + (target.x + 15 - from.x - 10) * i / 8, from.y + 12 + (target.y + 15 - from.y - 12) * i / 8);
  if (letGo) await page.mouse.up();
}
const ask = page => page.locator('#ask[open]');

try {
  await launch();
  await socket('studio', 'home').waitFor();
  await socket('workshop', 'lab').waitFor();
  await says('Not plugged in');
  assert.equal(await page.locator('#tunnel [role=switch]').count(), 0, 'Nothing to switch yet');
  assert.match(await socket('studio', 'home').innerText(), /home\s*2 devices/);
  await shot('first');

  // Let go anywhere else, or changing your mind, does nothing.
  await pull(socket('studio', 'home'), { let: false });
  await page.locator('.tunnel-socket.over').waitFor();
  await page.screenshot({ path: join(out, 'pulling.png') });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await pull(socket('studio', 'home'));
  await ask(page).getByRole('heading', { name: 'Plug in to studio?' }).waitFor();
  assert.match(await ask(page).innerText(), /Devices on home can reach this computer/);
  await page.screenshot({ path: join(out, 'ask.png') });
  await ask(page).getByRole('button', { name: 'Cancel' }).click();
  await says('Not plugged in');
  assert.deepEqual([calls, asked], [[], []]);

  // The password: the page says what it waits for. Saying no puts it back.
  waiting = true;
  await pull(socket('studio', 'home'));
  await ask(page).getByRole('button', { name: 'Plug in' }).click();
  await says('Enter your password');
  await page.screenshot({ path: join(out, 'password.png') });
  answer = 403;
  waiting = false;
  await says('Not plugged in');
  assert.equal(await page.locator('#notice:not([hidden])').count(), 0, 'Saying no is not an error');
  assert.deepEqual(calls, [['studio', 'POST', 'head/codes'], ['studio', 'DELETE', 'head/codes/c1']]);

  answer = 200;
  await pull(socket('studio', 'home'));
  await ask(page).getByRole('button', { name: 'Plug in' }).click();
  await plugged('studio', 'home');
  assert(await atSocket() < 1, 'The plug is in its socket');
  await shot('connected');

  // Its own machine moves it at once. The keyboard does the same as a hand.
  calls.length = asked.length = 0;
  await socket('studio', 'guests').focus();
  await page.keyboard.press('Enter');
  await plugged('studio', 'guests');
  assert.deepEqual([calls, asked], [[['studio', 'PUT', 'head/nodes/laptop-studio']], []]);

  // Off and on, without a password.
  const button = page.locator('#tunnel [role=switch]');
  await button.click();
  await says('Off');
  assert.equal(await button.getAttribute('aria-checked'), 'false');
  await delay(1800);
  assert.equal(mesh.on, false);
  await shot('off');
  await button.click();
  await says('Connecting');
  await says('Connected');
  assert.deepEqual(asked, []);

  // To another machine: it says what is left behind.
  await pull(socket('workshop', 'tools'));
  await ask(page).getByRole('heading', { name: 'Move to workshop?' }).waitFor();
  assert.match(await ask(page).innerText(), /This computer will leave studio\./);
  await ask(page).getByRole('button', { name: 'Move' }).click();
  await plugged('workshop', 'tools');
  assert.equal(asked.length, 1);

  // Turned off by its owner.
  mesh.node.disabled = true;
  await says('Turned off in Fleet');
  mesh.node.disabled = false;

  // A failure says so, and the cable is still where it was.
  answer = 500;
  await socket('studio', 'home').click();
  await ask(page).getByRole('button', { name: 'Move' }).click();
  await page.locator('#notice.error').filter({ hasText: 'Couldn’t plug in to studio.' }).waitFor();
  assert(await page.evaluate(() => document.querySelector('#notice').getBoundingClientRect().top - document.querySelector('.tunnel').getBoundingClientRect().bottom) >= 10, 'The message touches the picture');
  await plugged('workshop', 'tools');
  await page.screenshot({ path: join(out, 'failed.png') });
  await page.getByRole('button', { name: 'Dismiss message' }).click();
  answer = 200;

  // Still there after a restart. A tunnel from before Desktop asks once.
  await launch();
  await plugged('workshop', 'tools');
  service.close();
  service.closeAllConnections();
  await page.getByRole('button', { name: 'Allow' }).waitFor();
  // Nobody knows where the cable goes, so there is none to pull.
  assert.equal(await page.locator('.tunnel-plug').count(), 0);
  assert.equal(await page.locator('.tunnel-socket:enabled').count(), 0);
  await shot('locked');
  await listen(service, join(root, 'control.sock'));
  await plugged('workshop', 'tools');

  await page.getByRole('button', { name: 'Remove from network' }).click();
  await ask(page).getByRole('button', { name: 'Remove' }).click();
  await says('Not plugged in');
  assert.equal(asked.at(-1)[0], 'leave');

  noNetworks = true;
  await launch();
  await page.getByRole('heading', { name: 'No private networks' }).waitFor();
  await shot('none');
  await launch({ TEST_TUNNEL_ON: 'win32' });
  await page.getByText('isn’t available on Windows yet').waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS');
} catch (error) {
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  console.log({ errors, calls, asked, mesh });
  throw error;
} finally {
  await app?.close();
  for (const m of Object.values(machines)) await m.close();
  for (const s of [door, admin, service]) { s.close(); s.closeAllConnections(); }
  await rm(root, { recursive: true, force: true });
}
