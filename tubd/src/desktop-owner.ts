// Native Desktop's private entry. Only available inside its own Docker
// container. Nothing here listens on TCP or trusts a browser's loopback URL.
import { once } from 'node:events';
import { chmod, mkdir, rm } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Auth, SESSION_DAYS } from './auth.ts';
import { ServicesConsent } from './consent.ts';
import { ICON_NAME, ICON_COLOR } from './icons.ts';
import { InstanceSettings, type FleetRole } from './instance.ts';
import { LABEL_RE } from './names.ts';
import { Onboarding } from './onboarding.ts';

const endpoint = '/run/tubs-desktop.sock';

// Run in a new, unshared data volume BEFORE exposing any port. A retry
// after a crash can only complete the original profile's initialization.
export async function prepareDesktop(dir: string, name: string, proof: string, device?: { icon: string; color: string; role: FleetRole }) {
  const state = join(dir, '.tubd');
  if (!LABEL_RE.test(name)) throw Error('Choose a machine name.');
  if (device && (!ICON_NAME.test(device.icon) || device.icon.length > 48 || !ICON_COLOR.test(device.color) ||
      !['leader', 'node'].includes(device.role))) throw Error('Choose a device icon, color and role.');
  await mkdir(state, { recursive: true, mode: 0o700 });
  const auth = new Auth(state);
  await auth.init();
  if (auth.needsSetup) await auth.createDesktopOwner(proof);
  if (!auth.isDesktopOwner(proof)) throw Error('This instance already has an owner.');
  const onboarding = new Onboarding(state);
  await onboarding.init();
  if (onboarding.done) return;
  const settings = new InstanceSettings(state);
  await settings.init();
  await settings.set({ name, dashboardPublic: false });
  if (device) {
    await settings.setProfile({ icon: device.icon, color: device.color });
    await settings.setRole(device.role);
  }
  const consent = new ServicesConsent(state);
  await consent.init(false);
  if (consent.choice === undefined) await consent.set(false);
  // Creating the private owner is only the first part of setup. Desktop
  // opens the standard welcome steps, and the owner decides when to finish.
}

export async function desktopSessions(auth: Auth, address = endpoint) {
  if (!auth.methods.desktop) return;
  await rm(address, { force: true });
  const server = createServer({ allowHalfOpen: true }, client => {
    client.setTimeout(4000, () => client.destroy());
    client.on('error', () => client.destroy());
    let proof = '';
    client.on('data', chunk => {
      proof += chunk;
      if (proof.length > 43) client.destroy();
    });
    client.once('end', () => {
      if (client.destroyed) return;
      void auth.desktopSession(proof).then(token => {
        client.end(JSON.stringify({ token, seconds: SESSION_DAYS * 86400 }));
      }, () => client.end());
    });
  });
  server.listen(address);
  await once(server, 'listening');
  await chmod(address, 0o600);
  return server;
}

// Credentials travel over stdin/stdout only, never through argv, Docker
// labels, container logs, renderer IPC, URLs or the daemon environment.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let proof = '';
  for await (const part of process.stdin) {
    proof += part;
    if (proof.length > 43) throw Error('Invalid Desktop profile.');
  }
  if (process.argv[2] === 'prepare' && process.env.TUBD_DIR) {
    const [, , , name, icon, color, role] = process.argv;
    await prepareDesktop(process.env.TUBD_DIR, name, proof, icon ? { icon, color, role: role as FleetRole } : undefined);
  } else if (process.argv[2] === 'session') {
    const socket = createConnection(endpoint);
    socket.setTimeout(4000, () => socket.destroy());
    socket.pipe(process.stdout);
    socket.end(proof);
  } else throw Error('Choose a Desktop operation.');
}
