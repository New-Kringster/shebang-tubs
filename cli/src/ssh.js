// @ts-check
// SSH from this machine to the owner's others. The instance signs a
// certificate for one machine at a time (tubd/src/modules/ssh/ssh.ts); this keeps the
// agent's key, tells the instance about this machine, and runs the system's
// own ssh with the certificate, pinned to the host keys the instance knows.

import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir, hostname, networkInterfaces, tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { configDir } from './credentials.js';

const exec = promisify(execFile);
const sshDir = () => path.join(configDir(), 'ssh');
const keyFile = () => path.join(sshDir(), 'id_ed25519');
const hash = (/** @type {string} */ s) => createHash('sha256').update(s).digest('hex').slice(0, 16);
/** Networks that exist only inside a machine: an address on one would be some other machine's own. */
const INSIDE = /^(docker|br-|veth|virbr|vnet|vmnet|cni|flannel|podman|lxc|lxd|bridge)/;

/**
 * @typedef {{ certificate: string, expiresAt: string, id: string, machine: string, user: string, port: number, addresses: string[], hostKeys: string[], sudo: boolean }} Pass
 */

/** @param {string} file */
const text = (file) => { try { return readFileSync(file, 'utf8').trim(); } catch { return ''; } };
/** @param {string} cmd @param {string[]} args */
const ask = (cmd, ...args) => exec(cmd, args, { timeout: 8000 }).then((r) => r.stdout.trim(), () => '');

/** This agent's public key, made the first time. The private half never leaves this machine. */
export async function publicKey() {
  mkdirSync(sshDir(), { recursive: true, mode: 0o700 });
  if (!existsSync(keyFile())) await exec('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'shebang-tubs', '-f', keyFile()]);
  return text(`${keyFile()}.pub`).split(' ').slice(0, 2).join(' ');
}

/** Where other machines may find this one. */
const addressesHere = () => Object.entries(networkInterfaces()).flatMap(([name, list]) => (INSIDE.test(name) ? [] : (list ?? [])
  .filter((a) => !a.internal && !/^(fe80:|169\.254\.)/i.test(a.address)).map((a) => a.address))).slice(0, 16);

/** What the instance needs to know about this machine. @param {number} port */
export async function facts(port = 22) {
  const os = process.platform === 'darwin' ? 'macos' : process.platform === 'linux' ? 'linux' : undefined;
  if (!os) throw new Error('SSH between machines works on Linux and macOS for now');
  const me = userInfo();
  const id = os === 'linux' ? text('/etc/machine-id') || text('/var/lib/dbus/machine-id') : (/"IOPlatformUUID" = "([^"]+)"/.exec(await ask('ioreg', '-rd1', '-c', 'IOPlatformExpertDevice')) ?? [])[1];
  const model = os === 'macos' ? await ask('sysctl', '-n', 'hw.model') : '';
  const battery = os === 'linux' && existsSync('/sys/class/power_supply') && readdirSync('/sys/class/power_supply').some((f) => f.startsWith('BAT'));
  const label = os === 'macos' ? await ask('scutil', '--get', 'LocalHostName') : '';
  let hostKeys = ['ed25519', 'ecdsa', 'rsa'].map((t) => text(`/etc/ssh/ssh_host_${t}_key.pub`).split(' ').slice(0, 2).join(' ')).filter(Boolean);
  if (!hostKeys.length) hostKeys = (await ask('ssh-keyscan', '-T', '3', '-p', String(port), '127.0.0.1')).split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(' ').slice(1, 3).join(' '));
  return {
    // Made from both, so two accounts on one computer stay apart.
    id: hash(`${id || hostKeys[0] || hostname()}:${me.username}`),
    name: (label || (hostname().split('.')[0] ?? '')).replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 63) || 'machine',
    user: me.username, os, kind: battery || /book/i.test(model) ? 'laptop' : 'server',
    root: me.uid === 0, docker: me.uid !== 0 && / docker /.test(` ${await ask('id', '-nG')} `),
    sshd: await answers('127.0.0.1', port), port, addresses: addressesHere(), hostKeys,
  };
}

/** @param {string} host @param {number} port @returns {Promise<boolean>} */
const answers = (host, port) => new Promise((done) => {
  const c = connect({ host, port, timeout: 2000 });
  /** @param {boolean} yes */
  const end = (yes) => { c.destroy(); done(yes); };
  c.once('connect', () => end(true)).once('error', () => end(false)).once('timeout', () => end(false));
});

const keysFile = () => path.join(homedir(), '.ssh', 'authorized_keys');

/** Lets certificates this instance signs for this machine, and only those, open this account. @param {string} authority @param {string} principal */
export function trust(authority, principal) {
  // This becomes a line that opens the account: nothing but exactly what is expected goes in.
  if (!/^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(authority) || !/^tubs-[a-f0-9]{16}$/.test(principal)) throw new Error('the instance gave an answer that is not a certificate authority');
  const was = text(keysFile());
  if (was.split('\n').some((l) => l.includes(authority) && l.includes(`"${principal}"`))) return false;
  mkdirSync(path.dirname(keysFile()), { recursive: true, mode: 0o700 });
  const raw = existsSync(keysFile()) ? readFileSync(keysFile(), 'utf8') : '';
  appendFileSync(keysFile(), `${raw && !raw.endsWith('\n') ? '\n' : ''}cert-authority,principals="${principal}" ${authority} shebang-tubs\n`, { mode: 0o600 });
  if (!raw) chmodSync(keysFile(), 0o600);
  return true;
}

/** Takes the line back out, and nothing else in the file. @param {string} authority */
export function distrust(authority) {
  if (!existsSync(keysFile())) return false;
  const lines = readFileSync(keysFile(), 'utf8').split('\n');
  const left = lines.filter((l) => !(l.startsWith('cert-authority,principals="tubs-') && l.includes(authority)));
  if (left.length === lines.length) return false;
  // Written in place: the file can be a link, and its owner and mode stay.
  writeFileSync(keysFile(), left.join('\n'));
  return true;
}

/** Which authority this machine was told to trust, by instance, so it can be taken back later. */
const trustFile = () => path.join(sshDir(), 'trusted.json');
/** @returns {Record<string, string>} */
export const trusted = () => { try { return JSON.parse(text(trustFile())); } catch { return {}; } };
/** @param {string} url @param {string | undefined} authority */
export function remember(url, authority) {
  const all = trusted();
  if (authority) all[url] = authority; else delete all[url];
  mkdirSync(sshDir(), { recursive: true, mode: 0o700 });
  const tmp = `${trustFile()}.${randomBytes(4).toString('hex')}`;
  writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 });
  renameSync(tmp, trustFile());
}

/**
 * What this machine last told each instance, so it speaks up again only when
 * something changed. off: SSH was turned down here, and stays so.
 * @typedef {{ off?: boolean, port?: number, seen?: string, at?: number }} Told
 */
const toldFile = () => path.join(sshDir(), 'told.json');
/** @returns {Record<string, Told>} */
const allTold = () => { try { return JSON.parse(text(toldFile())); } catch { return {}; } };
/** @param {string} url @returns {Told} */
export const told = (url) => allTold()[url] ?? {};
/** @param {string} url @param {Told} now */
export function tell(url, now) {
  mkdirSync(sshDir(), { recursive: true, mode: 0o700 });
  const tmp = `${toldFile()}.${randomBytes(4).toString('hex')}`;
  writeFileSync(tmp, JSON.stringify({ ...allTold(), [url]: now }), { mode: 0o600 });
  renameSync(tmp, toldFile());
}

const HOUR = 3_600_000;
/** What tends to change, read without starting anything. */
const glance = () => hash(JSON.stringify([hostname(), addressesHere()]));
/** Told just now: nothing to say until something changes, or half a day has gone by. @param {string} url @param {number} [port] */
export const toldNow = (url, port) => tell(url, { ...(port ? { port } : {}), seen: glance(), at: Date.now() });
/** It could not be told: try again in an hour. @param {string} url */
export const tellLater = (url) => tell(url, { ...told(url), seen: glance(), at: Date.now() - 11 * HOUR });
/** @param {string} url */
export function due(url) {
  const t = told(url);
  return !t.off && (t.seen !== glance() || Date.now() - (t.at ?? 0) > 12 * HOUR);
}

const passFile = (/** @type {string} */ url, /** @type {string} */ machine) => path.join(sshDir(), `pass-${hash(url + ' ' + machine)}.json`);

/** Forgets the certificates kept for a few minutes, as after signing out. */
export function dropPasses() {
  if (!existsSync(sshDir())) return;
  for (const f of readdirSync(sshDir())) if (/^pass-[a-f0-9]{16}\.json$/.test(f)) rmSync(path.join(sshDir(), f), { force: true });
}

/**
 * The certificate for a machine: the one from a moment ago while it lasts, so
 * a run of commands asks the instance once.
 * @param {string} url @param {string} machine @param {() => Promise<Pass>} fetchPass @returns {Promise<Pass>}
 */
export async function passFor(url, machine, fetchPass) {
  const file = passFile(url, machine);
  try {
    const p = JSON.parse(readFileSync(file, 'utf8'));
    if (Date.parse(p.expiresAt) - Date.now() > 45_000) return p;
  } catch { /* none yet */ }
  const p = await fetchPass();
  mkdirSync(sshDir(), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(p), { mode: 0o600 });
  return p;
}

/** The first of its addresses where the machine itself answers, told by its host key. @param {Pass} p @returns {Promise<string>} */
async function find(p) {
  /** @param {string} address */
  const scan = async (address) => {
    const seen = await ask('ssh-keyscan', '-T', '4', '-p', String(p.port), address);
    if (!seen.split('\n').some((l) => p.hostKeys.includes(l.split(' ').slice(1, 3).join(' ')))) throw new Error('not it');
    return address;
  };
  return Promise.any(p.addresses.map(scan)).catch(() => {
    throw new Error(`${p.machine} did not answer on ${p.addresses.join(', ')} (port ${p.port}). It may be off, on another network, or have SSH turned off.`);
  });
}

/** Runs ssh, with this terminal and its exit code. @param {Pass} p @param {string[]} command @returns {Promise<number>} */
export async function open(p, command) {
  const address = await find(p);
  const dir = mkdtempSync(path.join(tmpdir(), 'tubs-ssh-'));
  try {
    const alias = `tubs-${p.id}`;
    writeFileSync(path.join(dir, 'known'), p.hostKeys.map((k) => `${alias} ${k}\n`).join(''), { mode: 0o600 });
    writeFileSync(path.join(dir, 'cert.pub'), p.certificate + '\n', { mode: 0o600 });
    /** @type {Record<string, string>} */
    const o = {
      CertificateFile: path.join(dir, 'cert.pub'), IdentitiesOnly: 'yes', IdentityAgent: 'none', BatchMode: 'yes',
      HostKeyAlias: alias, StrictHostKeyChecking: 'yes', UserKnownHostsFile: path.join(dir, 'known'), GlobalKnownHostsFile: '/dev/null',
      ConnectTimeout: '8', ServerAliveInterval: '30', LogLevel: 'ERROR',
    };
    // Not the person's own ssh settings: a rule for the same address there must not change where this goes.
    const args = ['-F', '/dev/null', '-i', keyFile(), ...Object.entries(o).flatMap(([k, v]) => ['-o', `${k}=${v}`]), '-p', String(p.port), '-l', p.user, address, ...(command.length ? ['--', ...command] : [])];
    return await new Promise((done, fail) => {
      const child = spawn('ssh', args, { stdio: 'inherit' });
      child.once('error', fail);
      child.once('close', (code, signal) => done(code ?? (signal ? 130 : 255)));
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
