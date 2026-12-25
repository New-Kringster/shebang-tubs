// A backup is complete only when the encrypted index has been committed.
// Each stream is authenticated separately so one recovery needs one temporary file.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { createReadStream, createWriteStream, openAsBlob } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';

function derive(password, salt) {
  if (!password || password.length < 12) throw Error('Set --passphrase-env to a variable holding at least 12 characters');
  return scryptSync(password, salt, 32, { N: 65536, maxmem: 128 * 1024 * 1024 });
}
function component(value) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(value)) throw Error('Invalid backup identifier');
  return value;
}
function binding(item) {
  return Buffer.from(JSON.stringify([item.index, item.kind, item.host, item.name, item.key]));
}

export async function backup(dir, password, request) {
  const salt = randomBytes(16);
  const key = derive(password, salt);
  const inventory = await (await request('GET', 'backup')).json();
  const items = [];
  const add = async (info, method, route) => {
    const item = { ...info, index: items.length };
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(binding(item));
    const response = await request(method, route);
    if (!response.body || (info.kind === 'tub' && response.headers.get('content-type') !== 'application/zip'))
      throw Error('Invalid backup response');
    await pipeline(response.body, cipher, createWriteStream(path.join(dir, item.index + '.enc'), { flags: 'wx', mode: 0o600 }));
    items.push({ ...item, iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex') });
  };
  await mkdir(dir, { mode: 0o700 });
  try {
    for (const { id, tubs } of inventory.hosts) for (const name of tubs)
      await add({ kind: 'tub', host: id, name }, 'POST', 'backup/' + component(id) + '/' + component(name));
    for (const { name, keys } of inventory.collections) for (const k of keys)
      await add({ kind: 'object', name, key: k }, 'GET', 'objects/' + component(name) + '/' + component(k));
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([cipher.update(JSON.stringify({ at: new Date().toISOString(), inventory, items })), cipher.final()]);
    await writeFile(path.join(dir, 'pending'), Buffer.concat([Buffer.from('TUB1'), salt, iv, cipher.getAuthTag(), body]), { mode: 0o600, flag: 'wx' });
    await rename(path.join(dir, 'pending'), path.join(dir, 'index.enc'));
    return { dir, items: items.length };
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
}

export async function recover(dir, password, request, selection) {
  const buf = await readFile(path.join(dir, 'index.enc'));
  if (buf.length < 49 || buf.subarray(0, 4).toString() !== 'TUB1') throw Error('Unsupported backup format');
  const key = derive(password, buf.subarray(4, 20));
  const cipher = createDecipheriv('aes-256-gcm', key, buf.subarray(20, 32));
  cipher.setAuthTag(buf.subarray(32, 48));
  const { items, inventory, at } = JSON.parse(Buffer.concat([cipher.update(buf.subarray(48)), cipher.final()]).toString());
  if (selection && (!Number.isInteger(selection.index) || !items[selection.index] || selection.confirm !== items[selection.index].name))
    throw Error('Specify the item number from verify and --confirm NAME');
  for (const item of selection ? [items[selection.index]] : items) {
    const decrypt = createDecipheriv('aes-256-gcm', key, Buffer.from(item.iv, 'hex'));
    decrypt.setAuthTag(Buffer.from(item.tag, 'hex'));
    decrypt.setAAD(binding(item));
    const input = createReadStream(path.join(dir, item.index + '.enc'));
    if (!selection) {
      await pipeline(input, decrypt, new Writable({ write(_chunk, _enc, done) { done(); } }));
      continue;
    }
    const tmp = await mkdtemp(path.join(tmpdir(), 'tubs-dr-'));
    try {
      const file = path.join(tmp, 'payload');
      await pipeline(input, decrypt, createWriteStream(file, { mode: 0o600, flags: 'wx' }));
      if (item.kind === 'object' && selection.target !== 'local') throw Error('Shared objects restore to local');
      const route = item.kind === 'object' ? 'objects/' + component(item.name) + '/' + component(item.key)
        : 'recover/' + component(selection.target) + '/' + component(item.name);
      return await (await request('PUT', route, { body: await openAsBlob(file) })).json();
    } finally { await rm(tmp, { recursive: true, force: true }); }
  }
  return { verified: true, at, pools: inventory.pools, items: items.map(({ index, kind, host, name, key }) => ({ index, kind, host, name, key })) };
}
