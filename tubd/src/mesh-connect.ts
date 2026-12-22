import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Hub } from '../../mesh/src/hub.ts';
import type { BrokerReply } from '../../mesh/src/private-bridge.ts';
import { TubError } from './errors.ts';

export class MeshConnect {
  private chain: Promise<unknown> = Promise.resolve();
  private credentials: () => Promise<string | undefined>;
  private current: () => Hub | undefined;
  private request: typeof fetch;
  constructor(dir: string, owner: () => string | undefined, current: () => Hub | undefined, request = fetch) {
    this.current = current;
    this.request = request;
    this.credentials = async () => {
      const data = JSON.parse(await readFile(path.join(dir, 'directory.json'), 'utf8').catch(() => '{}'));
      if (data.connect && data.sub && data.sub === owner() && /^tub_[\w-]{43}$/.test(data.key)) return data.key as string;
    };
  }
  start() {
    let busy = false;
    const tick = async () => {
      if (busy || !this.current()) return;
      busy = true;
      try {
        await this.change({ op: 'sync' });
      } catch {
      } finally {
        busy = false;
      }
    };
    void tick();
    setInterval(tick, 5000).unref();
  }
  change(input: Record<string, unknown>) {
    const run = this.chain.then(async () => {
      const hub = this.current();
      if (!hub) throw new TubError(409, 'Turn on your private head first.');
      const key = await this.credentials();
      if (!key) {
        await hub.receiveHead([], false);
        if (input.op === 'sync') return {};
        throw new TubError(403, 'Link the same Shebang account under Settings → Your account and turn on Connect to share tunnels.');
      }
      let body = input;
      const attach = input.op === 'attach' ? { id: String(input.id), target: input.target } : undefined;
      if (attach && !hub.view({ sub: 'owner' }).tunnels?.some((t) => t.id === attach.id && !t.pending))
        throw new TubError(409, 'Wait for your friend to join.');
      if (input.op === 'attach' || input.op === 'detach') {
        try {
          if (!attach) await hub.linkHead(String(input.id), input.op, input.target);
        } catch (e) {
          throw new TubError(400, (e as Error).message);
        }
        body = { op: 'sync' };
      }
      let publish;
      try {
        publish = hub.publishHead(attach);
      } catch (e) {
        throw new TubError(409, (e as Error).message);
      }
      const r = await this.request('https://services.shebang.pro/v1/tubs/instances/tunnels', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(6500),
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
        body: JSON.stringify({ ...body, ...publish }),
      }).catch(() => {
        throw new TubError(503, 'Could not reach Shebang Connect.');
      });
      if (!r.ok) {
        if (r.status === 401 || r.status === 403) await hub.receiveHead([], false);
        throw new TubError(r.status, (await r.json().catch(() => ({}))).error || 'Could not sync this tunnel.');
      }
      const reply = (await r.json()) as BrokerReply;
      if (this.current() !== hub || (await this.credentials()) !== key) {
        await hub.receiveHead([], false);
        throw new TubError(409, 'Your head or Connect account changed.');
      }
      if (attach) {
        if (!reply.tunnels.some((t) => t.id === attach.id)) throw new TubError(409, 'The tunnel has been removed.');
        await hub.linkHead(attach.id, 'attach', attach.target);
      }
      await hub.receiveHead(reply.tunnels);
      return { id: reply.id ?? input.id, code: reply.code };
    });
    this.chain = run.catch(() => {});
    return run;
  }
}
