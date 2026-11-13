// tubd entry point. Configured by environment:
//   TUBD_DIR           root folder (required, absolute; same path inside and outside the container)
//   TUBD_PORT          API and dashboard port (default 7070)
//   TUBD_HOST_ADDRESS  host name used in tub URLs (default localhost)
//   TUBD_PORT_RANGE    host ports handed to tubs (default 20000-20999)
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHandler } from './api.ts';
import { Auth } from './auth.ts';
import { Downloads } from './downloads.ts';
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

const store = new TubStore({ dir, hostAddress, portRange: [lo, hi] });
await store.init();
const auth = new Auth(store.stateDir);
const started = await auth.init();
const web = await WebAssets.load(path.join(root, 'web'));

const handler = createHandler({
  store,
  auth,
  web,
  downloads: new Downloads(),
  instance: { version, hostAddress, portRange: [lo, hi] },
});

http.createServer(handler).listen(port, () => {
  console.log(`tubd ${version} listening on :${port}; tubs in ${store.tubsDir}`);
  // The state folder is root-owned when tubd runs in Docker, so show these here.
  if (started.createdKey) console.log(`created API key (also in ${path.join(store.stateDir, 'api-key')}): ${started.createdKey}`);
  if (started.setupCode) {
    console.log(`no owner yet: open the dashboard and enter setup code ${started.setupCode}`);
  }
});
