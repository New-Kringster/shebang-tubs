// Off-site copies: the encryption, and the settings.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { decryptFile, encryptFile, Offsite } from '../src/modules/offsite/offsite.ts';

const dirs: string[] = [];
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));
const tmp = async () => {
  const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-offsite-'));
  dirs.push(d);
  return d;
};

describe('off-site copies', () => {
  it('encrypt and decrypt a file, and refuse a wrong passphrase or a changed byte', async () => {
    const d = await tmp();
    const data = randomBytes(300_000);
    await writeFile(path.join(d, 'a.zip'), data);
    await encryptFile(path.join(d, 'a.zip'), path.join(d, 'a.enc'), 'correct horse');
    const enc = await readFile(path.join(d, 'a.enc'));
    assert.equal(enc.subarray(0, 8).toString(), 'TUBSENC1');
    assert.equal(enc.length, data.length + 8 + 16 + 12 + 16);
    await decryptFile(path.join(d, 'a.enc'), path.join(d, 'b.zip'), 'correct horse');
    assert.ok((await readFile(path.join(d, 'b.zip'))).equals(data));
    await assert.rejects(decryptFile(path.join(d, 'a.enc'), path.join(d, 'c.zip'), 'wrong'), /passphrase is wrong/);
    enc[1000] ^= 1;
    await writeFile(path.join(d, 'x.enc'), enc);
    await assert.rejects(decryptFile(path.join(d, 'x.enc'), path.join(d, 'c.zip'), 'correct horse'), /damaged/);
  });

  it('keep secrets out of reads and check what they are given', async () => {
    const o = new Offsite(await tmp());
    await assert.rejects(o.set({ on: true, endpoint: 'https://s3.example.com', bucket: 'bkt' }), /accessKeyId and secretAccessKey/);
    await assert.rejects(o.set({ endpoint: 'ftp://x' }), /http\(s\)/);
    await assert.rejects(o.set({ bucket: 'Bad_Bucket' }), /not a bucket/);
    const v = await o.set({ on: true, endpoint: 'https://s3.example.com/ignored', bucket: 'backups', accessKeyId: 'AK', secretAccessKey: 'SK', passphrase: 'pp', prefix: '/home/' });
    assert.equal(v.secretAccessKey, true);
    assert.equal(v.encrypted, true);
    assert.equal(v.endpoint, 'https://s3.example.com');
    assert.equal(v.prefix, 'home');
    assert.ok(!JSON.stringify(v).includes('SK') && !JSON.stringify(v).includes('"pp"'));
    assert.equal(o.active, true);
  });
});
