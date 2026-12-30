// This computer's own tunnel into a private network: where it goes, its
// switch, and plugging it in somewhere else. The program that holds the
// tunnel (mesh/client) runs as a service. Its switch is a socket that only
// this person can open, so turning the tunnel on and off asks for nothing.
// Joining, moving to another head and leaving ask for an admin password.
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request as ask } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { rackColor } from '../ui/assets/vlan.js';
import { check, Notice, post, request } from './common.mjs';
import { execute } from './engine-tools.mjs';

const SOCKET = '/var/run/shebang-mesh/control.sock';
const UNITS = { linux: '/etc/systemd/system/shebang-mesh.service', darwin: '/Library/LaunchDaemons/pro.shebang.mesh.plist' };
const networkName = /^[a-z0-9][a-z0-9-]{0,62}$/;
// WireGuard shakes hands every two minutes at the latest.
const QUIET = 180e3;

// The only thing that runs with admin rights. Everything that varies is an
// argument, and was checked before. The code to join with comes in a file:
// anyone on this computer can read a program's arguments. The program puts a
// copy of itself where only root can change it, and the service runs that.
const SCRIPT = `set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
case "$1" in
  join)
    SHEBANG_MESH_CODE=$(cat "$3")
    export SHEBANG_MESH_CODE
    exec "$2" join --server "$4" --control "$5" --replace ;;
  control) exec "$2" control "$3" ;;
  leave) exec "$2" leave ;;
esac
exit 64`;

function elevated(platform, words) {
  const program = ['/bin/sh', '-c', SCRIPT, 'tubs-tunnel', ...words];
  if (platform === 'linux') return ['/usr/bin/pkexec', ['--disable-internal-agent', ...program]];
  const lines = ['on run argv', 'set all to ""', 'repeat with one in argv', 'set all to all & quoted form of (one as text) & " "', 'end repeat',
    'do shell script all with prompt "Tubs Desktop wants to change this computer’s tunnel." with administrator privileges', 'end run'];
  return ['/usr/bin/osascript', [...lines.flatMap(line => ['-e', line]), ...program]];
}

export class Tunnel {
  constructor({ fleet, client, platform = process.platform, uid = process.getuid?.(), socket = SOCKET, unit = UNITS[platform], run = execute, patience = 6000 }) {
    Object.assign(this, { fleet, client, platform, uid, socket, unit, run, patience });
    this.found = undefined;
    this.readAt = 0;
  }

  /** One word with the service. */
  talk(change) {
    return new Promise((resolve, reject) => {
      const req = ask({ socketPath: this.socket, path: '/', method: change ? 'PUT' : 'GET', timeout: 3000 }, res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', part => { text += part; if (text.length > 65536) req.destroy(new Error('Too long')); });
        res.on('error', reject);
        res.on('end', () => {
          try { check(res.statusCode === 200); resolve(JSON.parse(text)); } catch (error) { reject(error); }
        });
      });
      req.on('timeout', () => req.destroy(new Error('No answer')));
      req.on('error', reject);
      req.end(change && JSON.stringify(change));
    });
  }

  async here() {
    if (!UNITS[this.platform]) return { state: 'unsupported' };
    let v;
    try {
      v = await this.talk();
    } catch {
      if (!existsSync(this.unit)) {
        this.last = undefined;
        return { state: 'none' };
      }
      // Switched, it starts over and is gone for a moment.
      if (this.last && Date.now() - this.last.at < this.patience) return this.last;
      return { state: 'locked' };
    }
    const { id, name, network, address, disabled } = v.node ?? {};
    const state = !v.on ? 'off' : disabled ? 'disabled' : v.lastHandshake && Date.now() - v.lastHandshake * 1000 < QUIET ? 'connected' : 'connecting';
    return this.last = { state, id, name, network, address, server: v.server, at: Date.now() };
  }

  /** The networks one machine can let a computer into. */
  async place(row) {
    const { choice, own } = await this.fleet.direct(row, 'mesh/head', {}, 6000);
    const hosted = choice?.kind === 'shebang' && choice.via === 'hub';
    if (!hosted && !(choice?.kind === 'own' && own?.on && own.ready)) return;
    const path = hosted ? 'mesh/hosted' : 'mesh/head';
    const hub = await this.fleet.direct(row, path + '/hub', {}, 6000);
    if (!hub.ready || !Array.isArray(hub.networks) || !Array.isArray(hub.nodes)) return;
    return {
      // Machines on one Shebang account share its network.
      key: hosted ? 'shebang ' + hub.block : row.id, kind: hosted ? 'hosted' : 'own', name: hosted ? 'Shebang services' : row.name, machine: row.id,
      networks: hub.networks.filter(n => networkName.test(n?.name)).map(n => ({ name: n.name, color: rackColor(n), devices: Number(n.machines) || 0 })),
      open: hosted || !!choice.publicUrl, row, path, nodes: new Set(hub.nodes.map(n => n?.id)),
    };
  }

  async places() {
    const rows = this.fleet.view().filter(r => r.origin && r.access === 'full' && r.status !== 'Offline');
    const all = await Promise.all(rows.map(row => this.place(row).catch(() => undefined)));
    this.found = [...new Map(all.filter(p => p?.networks.length).map(p => [p.key, p])).values()];
    this.readAt = Date.now();
    return this.found;
  }

  /** What the page shows. Slow machines never hold up the switch. */
  async view() {
    const here = await this.here();
    if (here.state === 'unsupported') return { state: here.state, places: [] };
    if (Date.now() - this.readAt > 8000) this.reading ??= this.places().catch(() => {}).finally(() => { this.reading = undefined; });
    const places = (this.found ?? []).map(({ key, name, kind, machine, networks }) => ({ key, name, kind, machine, networks }));
    let at;
    if (here.id) {
      let place = this.found?.find(p => p.nodes.has(here.id))?.key;
      if (!place && this.found) {
        place = 'away';
        places.push({ key: place, kind: 'away', name: URL.parse(here.server)?.host ?? 'Another network', networks: [{ name: here.network, color: rackColor({ name: here.network, address: here.address }) }] });
      }
      at = { place, network: here.network };
    }
    return { state: here.state, ...(here.id ? { name: here.name, address: here.address } : {}), ...(at?.place ? { at } : {}), places, loading: !this.found, ...(this.asking ? { asking: true } : {}) };
  }

  async turn(on) {
    check(typeof on === 'boolean');
    try { await this.talk({ on }); }
    catch { throw new Notice('This computer’s tunnel didn’t respond. Try again.'); }
    if (this.last) Object.assign(this.last, { state: on ? 'connecting' : 'off', at: Date.now() });
  }

  /** Put the cable into a network. False when the person said no to the password. */
  async plug({ place: key, network }) {
    const here = await this.here();
    check(here.state !== 'unsupported', 'The tunnel isn’t available on Windows yet.');
    check(here.state !== 'locked', 'Tubs needs permission to switch this tunnel.');
    const place = (await this.places()).find(p => p.key === key);
    check(place?.networks.some(n => n.name === network), 'This network no longer exists.');
    if (here.id && place.nodes.has(here.id)) {
      if (here.network !== network) await this.fleet.direct(place.row, place.path + '/nodes/' + here.id,
        { ...post({ network }), method: 'PUT' }, 15000);
      if (here.state === 'off') await this.turn(true);
      await this.until(v => v.network === network);
      return true;
    }
    check(existsSync(this.client), 'Couldn’t plug in to ' + place.name + '. Try again.');
    check(place.open, place.name + ' didn’t provide a way to connect. Check its network in Fleet.');
    const made = await this.fleet.direct(place.row, place.path + '/codes', post({ network, deviceType: 'external', uses: 1, ttlMinutes: 10 }), 15000);
    const folder = await mkdtemp(join(tmpdir(), 'tubs-tunnel-')), file = join(folder, 'code');
    let joined = false;
    try {
      const [, code, address] = /^shebang-mesh join ([A-Z0-9]{4}(?:-[A-Z0-9]{4}){2}) --server (\S{1,300})$/.exec(made.commands?.join) ?? [];
      const server = URL.parse(address);
      check(server && ['http:', 'https:'].includes(server.protocol) && address === server.origin, place.name + ' didn’t provide a way to connect. Check its network in Fleet.');
      // Before a password is asked for something that can't work.
      const usable = await request(server.origin + '/hub/v1/join/check', post({ code })).catch(() => ({}));
      check(usable.ok, 'This computer can’t reach ' + place.name + '. Check its address in Fleet.');
      await writeFile(file, code, { mode: 0o600 });
      if (!await this.asAdmin(['join', this.client, file, server.origin, String(this.uid)], 'Couldn’t plug in to ' + place.name + '. Try again.')) return false;
      joined = true;
    } finally {
      await rm(folder, { recursive: true, force: true }).catch(() => {});
      // Never leave a way in behind that nobody used.
      if (!joined && made.id) await this.fleet.direct(place.row, place.path + '/codes/' + encodeURIComponent(made.id), { method: 'DELETE' }).catch(() => {});
    }
    await this.until(v => v.id && v.id !== here.id);
    await this.places();
    return true;
  }

  /** Lets this person switch a tunnel that was set up without them. */
  async allow() {
    check(existsSync(this.client), 'Couldn’t set up the switch. Try again.');
    if (!await this.asAdmin(['control', this.client, String(this.uid)], 'Couldn’t set up the switch. Try again.')) return false;
    await this.until(v => v.id);
    return true;
  }

  async remove() {
    check(existsSync(this.client), 'Couldn’t remove the tunnel. Try again.');
    if (!await this.asAdmin(['leave', this.client], 'Couldn’t remove the tunnel. Try again.')) return false;
    this.last = undefined;
    await this.until(v => v.state === 'none');
    this.readAt = 0;
    return true;
  }

  // The service takes a moment to do what it was told.
  async until(done) {
    for (const end = Date.now() + 10000; Date.now() < end; await delay(200)) if (done(await this.here())) return;
  }

  async asAdmin(words, failed) {
    const [file, args] = elevated(this.platform, words);
    this.asking = true;
    try {
      await this.run(file, args, { cwd: '/', env: { PATH: '/usr/bin:/bin', LANG: 'C' }, timeout: 0 });
      return true;
    } catch (error) {
      if (this.platform === 'linux' ? error.code === 126 : /\(-128\)/.test(error.message)) return false;
      throw new Notice(error.code === 127 || error.code === 'ENOENT' ? 'Couldn’t open the password window.' : failed);
    } finally {
      this.asking = false;
    }
  }
}
