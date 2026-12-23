import { readFileSync } from 'node:fs';
import path from 'node:path';

export type RelaySwitches = {mqtt:boolean; turn:boolean; ports:boolean};
export function relaySwitches(root:string, configured=true, ports=configured):RelaySwitches {
  try {
    const flags = JSON.parse(readFileSync(path.join(root,'switches.json'),'utf8'));
    return {mqtt:flags.mqtt===true,turn:flags.turn===true,ports:flags.ports===true};
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code!=='ENOENT') throw e;
    // Existing installations keep their current services until the owner changes them.
    return {mqtt:configured,turn:configured,ports};
  }
}

// The hosted connector also carries web addresses. Keep web proxies running
// and retain the allocated ports on the server for when forwarding resumes.
export function withoutPorts(toml:string) {
  return toml.split(/(?=^\[\[proxies\]\])/m).filter(block=>!/^type\s*=\s*"(tcp|udp)"/m.test(block)).join('');
}
