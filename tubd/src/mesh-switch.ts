// Staged Mesh handover. Never overwrite the old state.json, even when the
// gateway is shared by several tubs. A gateway is named by its state root.
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { TubError } from './errors.ts';
import { save } from './fleet-data.ts';

export const scopeFor = (server: string) =>
  createHash('sha256').update(server.replace(/\/$/, '')).digest('hex').slice(0, 24);

// Register an empty gateway link before touching Compose. No application
// shares this link yet. Its short heartbeat expires on a controller crash.
// When Compose starts, the leaf renews the heartbeat itself.
export async function prepareGateway(dir: string, gateway: { router: string; via: string }) {
  const file = join(dir, 'uplink.json');
  const since = Date.now();
  await save(file, { router: gateway.router, via: gateway.via, heartbeat: true });
  const pulse = setInterval(() => {
    const now = new Date();
    void utimes(file, now, now).catch(() => {});
  }, 4000).unref();
  // A fresh key can miss the agent's first poll and a full keepalive interval.
  try { await waitForHandshake(dir, since, 42000); }
  finally { clearInterval(pulse); }
}

// The control API may be up while UDP is blocked. A fresh report from
// the gateway with no recent handshake is evidence of a broken data path.
// Stopped, paused or disabled devices and startup gaps cast no vote.
export function handshake(state: unknown, now = Date.now() / 1000): 'live' | 'stale' | 'unknown' {
  if (!state || typeof state !== 'object') return 'unknown';
  const s = state as { updatedAt: number; lastHandshake: number; node?: { disabled?: boolean }; controlStale?: boolean };
  if (s.node?.disabled || !Number.isSafeInteger(s.updatedAt) || s.updatedAt < now - 15 ||
      s.updatedAt > now + 5 || !Number.isSafeInteger(s.lastHandshake) || s.lastHandshake > now + 5) return 'unknown';
  return !s.controlStale && s.lastHandshake > now - 180 ? 'live' : 'stale';
}

export async function waitForHandshake(dir: string, since: number, timeout = 25000) {
  const end = Date.now() + timeout;
  do {
    const s = await readFile(join(dir, 'status.json'), 'utf8').then(raw => JSON.parse(raw)).catch(() => undefined);
    // A gateway can have an existing handshake for this server, but the
    // per-tub status must be fresh and include a live control response.
    if (s && s.updatedAt >= Math.floor(since / 1000) && handshake(s) === 'live') return;
    if (Date.now() >= end) break;
    await delay(500);
  } while (true);
  throw new TubError(503, 'No Mesh handshake from the new head. Tubs kept the previous enrollment.');
}

// Offline heads cannot immediately revoke the old identity. Keep only its
// scoped leave credential, never its WireGuard private key. Each retry uses
// the exact original server and token, never a node found by its hostname.
export class Departures {
  private path: string;
  private request: typeof fetch;
  private sweeping = false;
  constructor(dir: string, request = fetch) {
    this.path = join(dir, 'mesh-departures');
    this.request = request;
  }
  async queue(dir: string, server: string) {
    const state = await readFile(join(dir, 'state.json'), 'utf8').then(JSON.parse).catch(() => undefined);
    if (!state?.token || state.server !== server || !state.config?.node?.id) return;
    if (typeof state.token !== 'string' || !/^[\w.-]{8,256}$/.test(state.token)) return;
    await mkdir(this.path, { recursive: true, mode: 0o700 });
    await save(join(this.path, scopeFor(server + '\0' + state.token)), { server, token: state.token });
    void this.sweep();
  }
  async sweep() {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const names = await readdir(this.path).catch(() => []);
      for (const name of names) {
        if (!/^[a-f0-9]{24}$/.test(name)) continue;
        const file = join(this.path, name);
        try {
          const { server, token } = JSON.parse(await readFile(file, 'utf8'));
          if (name !== scopeFor(server + '\0' + token)) continue;
          const reply = await this.request(server + '/hub/v1/node', { method: 'DELETE', redirect: 'error',
            signal: AbortSignal.timeout(3500), headers: { authorization: 'Bearer ' + token } });
          await reply.body?.cancel();
          if (reply.ok || [401, 403, 404, 410].includes(reply.status)) await rm(file, { force: true });
        } catch { /* The old head may still be offline. */ }
      }
    } finally { this.sweeping = false; }
  }
}
