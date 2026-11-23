// tubd entry point. Configured by environment:
//   TUBD_DIR           root folder (required, absolute; same path inside and outside the container)
//   TUBD_PORT          API and dashboard port (default 7070)
//   TUBD_HOST_ADDRESS  host name used in tub URLs (default localhost)
//   TUBD_PORT_RANGE    host ports handed to tubs (default 20000-20999)
//   TUBD_RESERVED_NAMES  comma-separated labels tubs may not take as public
//                      addresses (default www,mail,api,auth,dash,docs,admin,status)
//   TUBD_SHERLOCK_ISSUER sherlock's OIDC issuer (default https://auth.shebang.pro/auth/v1)
//   TUBD_CLOUDFLARE_CLIENT_ID  OAuth client for Connect Cloudflare (default: shebang's; "off" turns it off)
//   TUBD_OAUTH_RELAY   the relay page registered as that client's redirect URI (default shebang's)
//   TUBD_SERVICES_URL  shebang services, MQTT and TURN for tubs (default https://services.shebang.pro; "off" turns it off)
//   TUBD_DASHBOARD_LABEL  also publish the dashboard at https://<label>.<domain> once the
//                      tunnel is on (tubd must run in Docker; off unless set)
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHandler } from './api.ts';
import { Auth } from './auth.ts';
import { Downloads } from './downloads.ts';
import { CloudflareConnect, DEFAULT_CLOUDFLARE_CLIENT, DEFAULT_OAUTH_RELAY } from './cloudflare-connect.ts';
import { DEFAULT_RESERVED, Edge } from './edge.ts';
import { Onboarding } from './onboarding.ts';
import { OwnerShebang } from './owner-shebang.ts';
import { Providers, SHERLOCK_ISSUER } from './providers.ts';
import { ShebangServices } from './shebang-services.ts';
import { Activity } from './activity.ts';
import { TubStore } from './store.ts';
import { WebAssets } from './web.ts';

const dir = process.env.TUBD_DIR;
if (!dir || !path.isAbsolute(dir)) {
  console.error('TUBD_DIR must be set to an absolute path');
  process.exit(1);
}
const [lo, hi] = (process.env.TUBD_PORT_RANGE ?? '20000-20999').split('-').map(Number);
if (!(lo > 0 && hi >= lo && hi < 65536)) {
  console.error('TUBD_PORT_RANGE must look like 20000-20999');
  process.exit(1);
}
const hostAddress = process.env.TUBD_HOST_ADDRESS ?? 'localhost';
const port = Number(process.env.TUBD_PORT ?? 7070);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as { version: string };

const reservedEnv = process.env.TUBD_RESERVED_NAMES?.trim(); // compose passes '' when unset
const reserved = reservedEnv ? reservedEnv.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) : DEFAULT_RESERVED;
const cfEnv = process.env.TUBD_CLOUDFLARE_CLIENT_ID?.trim(); // compose passes '' when unset
const cfClient = cfEnv === 'off' ? '' : cfEnv || DEFAULT_CLOUDFLARE_CLIENT;
const connect = cfClient ? new CloudflareConnect(cfClient, process.env.TUBD_OAUTH_RELAY || DEFAULT_OAUTH_RELAY) : undefined;
const dashboardLabel = process.env.TUBD_DASHBOARD_LABEL?.trim().toLowerCase();
// In Docker the hostname is the container id, which `docker network connect` takes.
const dashboard = dashboardLabel ? { label: dashboardLabel, container: os.hostname(), port: 7070 } : undefined;
const edge = new Edge(path.join(dir, '.tubd'), { reserved, connect, dashboard });
const providers = new Providers(path.join(dir, '.tubd'), {
  sherlockIssuer: process.env.TUBD_SHERLOCK_ISSUER || undefined,
  instanceId: () => edge.instanceId,
});
const servicesEnv = process.env.TUBD_SERVICES_URL?.trim(); // compose passes '' when unset
const services = servicesEnv === 'off' ? undefined : new ShebangServices(path.join(dir, '.tubd'), {
  url: servicesEnv || undefined,
  instanceId: () => edge.instanceId,
  clientName: `shebang tubs on ${hostAddress}`,
});
const store = new TubStore({ dir, hostAddress, portRange: [lo, hi], edge, providers, shebang: services });
await store.init();
await services?.init();
await edge.init();
await providers.init();
const onboarding = new Onboarding(store.stateDir);
await onboarding.init();
const auth = new Auth(store.stateDir);
const started = await auth.init();
const web = await WebAssets.load(path.join(root, 'web'));
const activity = new Activity(store.stateDir);
await activity.init();
const sherlockIssuer = process.env.TUBD_SHERLOCK_ISSUER || SHERLOCK_ISSUER;

const handler = createHandler({
  store,
  auth,
  web,
  downloads: new Downloads(),
  instance: { version, hostAddress, portRange: [lo, hi] },
  onboarding,
  trustedProxy: () => edge.connectorAddress(),
  activity,
  shebang: new OwnerShebang(store.stateDir, { issuer: sherlockIssuer }),
  services,
});
await store.syncDashboard().catch((e: Error) => console.error(`dashboard not published: ${e.message}`));

// Browsers send every cookie for the parent domain (shebang sign-in cookies
// are large); Node's 16 KB default would answer 431 on a public address.
http.createServer({ maxHeaderSize: 64 * 1024 }, handler).listen(port, () => {
  console.log(`tubd ${version} listening on :${port}; tubs in ${store.tubsDir}`);
  // The state folder is root-owned when tubd runs in Docker, so show these here.
  if (started.createdKey) console.log(`created API key (also in ${path.join(store.stateDir, 'api-key')}): ${started.createdKey}`);
  if (auth.needsSetup) console.log('no owner yet: open the dashboard to create one');
});
