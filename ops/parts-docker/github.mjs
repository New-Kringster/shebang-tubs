// Stands in for GitHub, over TLS and under its own names, and for shebang services, on one address of the lab's.
//
//   node github.mjs ADDRESS FEED
//
// It serves /lab/builds as releases, of which FEED is the nightly one. The lab breaks it on port 9000: /fault?is=NAME.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { pipeline } from 'node:stream/promises';

const [ADDRESS, FEED] = process.argv.slice(2);
const DOMAIN = 'parts-lab.test';
const RELEASE = /^\/New-Kringster\/shebang-tubs\/releases\/download\/([\w.-]+)\/([\w.-]+)$/;
/** What the lab can ask for: which fault there is, what was fetched since, and whether a download waits half way. */
const state = { fault: '', asked: [], stalled: false, unknown: [] };
let goOn = () => {};
/** The addresses tubd routes through the tunnel. */
let routes = [];

// --- GitHub --------------------------------------------------------------------

async function github(req, res) {
  const url = new URL(req.url, 'https://' + req.headers.host);
  state.asked.push(url.href);
  const [, tag, name] = RELEASE.exec(url.pathname) ?? [];
  const file = `/lab/builds/${tag === 'nightly' ? FEED : tag?.replace(/^v/, '')}/${name}`;
  if (!tag || !existsSync(file)) return res.writeHead(404).end();
  // As GitHub does.
  if (url.host === 'github.com') return res.writeHead(302, { location: 'https://release-assets.githubusercontent.com' + url.pathname }).end();
  if (name === 'tubs.signed.json') return sendList(res, file);
  return sendArchive(res, file);
}

function sendList(res, file) {
  const list = JSON.parse(readFileSync(file, 'utf8'));
  // The same list to anyone who only parses it.
  if (state.fault === 'signature') list.body += ' ';
  res.end(JSON.stringify(list));
}

async function sendArchive(res, file) {
  const { size } = statSync(file), half = size >> 1;
  res.setHeader('content-length', size);
  await pipeline(createReadStream(file, { end: half - 1 }), res, { end: false });
  if (state.fault === 'stall') {
    state.stalled = true;
    await new Promise((resolve) => (goOn = resolve));
    state.stalled = false;
  }
  if (state.fault !== 'hash') return pipeline(createReadStream(file, { start: half }), res);
  const rest = readFileSync(file).subarray(half);
  rest[rest.length >> 1] ^= 1;
  res.end(rest);
}

// --- shebang services ----------------------------------------------------------

const tunnel = (name) => [
  `serverAddr = "${ADDRESS}"`, 'serverPort = 7000', `user = "${name}"`, 'loginFailExit = false',
  ...routes.flatMap(({ hostname, service }) => {
    const { hostname: to, port } = new URL(service);
    const names = [`name = "web:${hostname}"`, `customDomains = ["${hostname}"]`];
    return ['', '[[proxies]]', 'type = "http"', ...names, `localIP = "${to}"`, `localPort = ${port}`];
  }),
].join('\n') + '\n';

/** What the relay of tubs.dev answers about the name of an instance. */
function relay(method, name, rest, body) {
  const hostname = `${name}.${DOMAIN}`;
  if (rest === '/ports') return { ports: [] };
  if (rest.startsWith('/hostnames/')) return { hostname: rest.slice(11), available: true };
  if (rest === '/routes') {
    ({ routes } = JSON.parse(body));
    return {};
  }
  if (rest) return undefined;
  if (method === 'DELETE') return {};
  if (method !== 'PUT') return { status: 'healthy', connections: 1 };
  return { name, domain: DOMAIN, hostname, frp: { serverAddr: ADDRESS, serverPort: 7000, user: name, token: 'lab' } };
}

async function services(req, res) {
  let body = '';
  for await (const chunk of req) body += chunk;
  const { pathname } = new URL(req.url, 'http://services'), what = `${req.method} ${pathname}`;
  const account = { email: 'lab@example.com', tier: 'approved', access: 'beta' };
  const known = {
    'POST /v1/connect/token': { key: 'lab', account }, 'GET /v1/account': account, 'PUT /v1/tubs/services': {},
  };
  const [, asked] = /^\/v1\/relay\/names\/([\w-]+)$/.exec(pathname) ?? [];
  const [, name, rest = ''] = /^\/v1\/relay\/([\w-]+)(\/.*)?$/.exec(pathname) ?? [];
  if (name && rest === '/frpc.toml') return res.end(tunnel(name));
  const free = asked && { name: asked, hostname: `${asked}.${DOMAIN}`, available: true };
  const answer = known[what] ?? free ?? (name && relay(req.method, name, rest, body));
  if (!answer) {
    state.unknown.push(what);
    res.statusCode = 404;
  }
  res.setHeader('content-type', 'application/json').end(JSON.stringify(answer ?? {}));
}

// --- both of them, and what the lab asks ---------------------------------------

const tls = { key: readFileSync('/lab/tls.key'), cert: readFileSync('/lab/tls.pem') };
const secure = https.createServer(tls, (req, res) => void github(req, res).catch(() => res.destroy()));
secure.listen(443, ADDRESS);
http.createServer((req, res) => void services(req, res).catch(() => res.writeHead(500).end())).listen(80, ADDRESS);
http.createServer((req, res) => {
  const url = new URL(req.url, 'http://control');
  if (url.pathname === '/fault') {
    state.fault = url.searchParams.get('is');
    state.asked = [];
    if (state.fault === 'down') {
      secure.close();
      secure.closeAllConnections();
    } else if (!secure.listening) secure.listen(443, ADDRESS);
  }
  if (url.pathname === '/go-on') goOn();
  res.end(JSON.stringify(state));
}).listen(9000, ADDRESS);
