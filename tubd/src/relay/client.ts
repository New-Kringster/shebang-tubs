// Only app provisioning uses this connection. It grants no dashboard, account,
// mesh administration or hosted Shebang access.
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from '../errors.ts';
import type { ProvisionedApp, ServiceId } from '../shebang-services.ts';

export const guestId = /^guest-[a-z2-7]{20}$/;
export type Guest = {id:string;access:'mqtt'|'turn'|'both'|'custom';rules?:import('./share-policy.ts').ShareRules};
export function guestKey(signingKey:string,id:string) {
  if (!guestId.test(id)) throw Error('Invalid guest identity');
  return createHmac('sha256',signingKey).update('connect:'+id).digest('base64url');
}

export interface Connection { host: string; name: string; key: string }

export function validate(c: Connection) {
  if (typeof c.host !== 'string' || c.host.length > 253 || !/^(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$/.test(c.host)
    || typeof c.name !== 'string' || !/^[a-z][a-z0-9-]{0,30}$/.test(c.name)
    || typeof c.key !== 'string' || !/^[\w-]{43}$/.test(c.key)) throw Error('Invalid fleet relay connection');
}

export async function relayClient(dir: string) {
  const file = path.join(dir, 'relay', 'connection.json');
  try {
    return new RelayClient(JSON.parse(await readFile(file, 'utf8')));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

export class RelayClient {
  private connection: Connection;
  private url: string;

  constructor(c: Connection) {
    validate(c);
    this.connection = c;
    this.url = 'https://' + c.host + ':8443';
  }

  appName(tub: string) {
    return 'relay:' + this.connection.host + '/' + this.connection.name + '/' + tub;
  }

  private async call(method: string, tub: string, uses?: ServiceId[]) {
    const res = await fetch(this.url + '/v1/apps/' + encodeURIComponent(tub), {
      method, redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { authorization: 'Bearer ' + this.connection.key, 'content-type': 'application/json' },
      body: uses && JSON.stringify({ uses }),
    });
    if (!res.ok) throw new TubError(502, 'Fleet relay refused app provisioning (' + res.status + ')');
    return res;
  }

  async appUsage() {
    const res=await fetch(this.url+'/v1/usage',{redirect:'error',signal:AbortSignal.timeout(3000),
      headers:{authorization:'Bearer '+this.connection.key}});
    if (!res.ok) return [];
    const data=await res.json() as {apps:{id:string;clients?:number;published?:number;issued?:number}[]};
    return data.apps.map(({id,clients,published,issued})=>({id,clients,published,issued}));
  }

  async provision(tub: string, uses: ServiceId[]): Promise<ProvisionedApp> {
    if (uses.includes('email')) throw new TubError(409, 'The fleet relay supports MQTT and TURN. Use your own mail provider for email.');
    return await (await this.call('PUT', tub, uses)).json() as ProvisionedApp;
  }

  async release(tub: string) {
    await this.call('DELETE', tub);
  }
}
