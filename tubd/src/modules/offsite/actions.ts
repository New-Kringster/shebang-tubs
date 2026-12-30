import { actionsFor, s } from 'tubd/module';
import type { Copies } from './copies.ts';

const action = actionsFor<Copies>();
export const offsiteActions = [
  action({
    id: 'offsite.get', method: 'GET', path: '/v1/offsite', group: 'read',
    title: 'Show off-site storage',
    doc: 'Where snapshots are copied off-site (an S3-compatible bucket): {on, endpoint, region, bucket, prefix, accessKeyId, secretAccessKey (whether set), encrypted, keep, last}. Each snapshot, once taken, is copied there; the newest keep per tub stay.',
    input: {},
    run: (_i, _c, { storage }) => storage.get(),
  }),
  action({
    id: 'offsite.set', method: 'PUT', path: '/v1/offsite', group: 'settings',
    title: 'Change off-site storage', done: 'Changed off-site storage',
    doc: 'Sets where snapshots are copied: endpoint (https://s3.<region>.amazonaws.com, https://<account>.r2.cloudflarestorage.com, a MinIO URL), region (auto for R2), bucket, prefix (default tubs), accessKeyId, secretAccessKey, passphrase (encrypts each copy; keep it somewhere else too, as a copy can\'t be read without it), keep (copies per tub, default 30) and on. Fields left out keep their value. Run offsite.test after, then offsite.sync to copy the snapshots there now.',
    input: {
      on: s.opt(s.bool('copy each new snapshot')),
      endpoint: s.opt(s.str('the storage\'s URL')),
      region: s.opt(s.str('the bucket\'s region; auto for R2')),
      bucket: s.opt(s.str('the bucket')),
      prefix: s.opt(s.str('the folder in the bucket')),
      accessKeyId: s.opt(s.str('the access key id')),
      secretAccessKey: s.opt(s.str('the secret key; never shown again')),
      passphrase: s.opt(s.str('encrypts the copies; empty: plain zips')),
      keep: s.opt(s.int('copies kept per tub', { min: 1, max: 1000 })),
    },
    run: (i, _c, { storage }) => storage.set(i),
  }),
  action({
    id: 'offsite.test', method: 'POST', path: '/v1/offsite/test', group: 'settings',
    title: 'Test off-site storage', doc: 'Writes, reads back and deletes a small object in the bucket: {ok, ms}, or why it failed.',
    input: {},
    run: (_i, _c, { storage }) => storage.test(),
  }),
  action({
    id: 'offsite.sync', method: 'POST', path: '/v1/offsite/sync', group: 'settings',
    title: 'Copy snapshots off-site now', done: 'Copied snapshots off-site',
    doc: 'Copies every snapshot not off-site yet, and waits: {copied: ["tub/id"]}.',
    input: {},
    run: (_i, _c, copies) => copies.sync(),
  }),
  action({
    id: 'offsite.list', method: 'GET', path: '/v1/offsite/copies', group: 'read',
    title: 'List off-site copies', doc: 'The snapshot copies in the bucket, newest first: [{tub, id, key, bytes, at, encrypted}], for one tub or every one (also tubs no longer here).',
    input: { tub: s.opt(s.str('only this tub\'s', { in: 'query' })) },
    run: (i, _c, copies) => copies.list(i.tub),
  }),
  action({
    id: 'tub.offsite.pull', method: 'POST', path: '/v1/tubs/:name/offsite/:id/pull', group: 'apps',
    title: 'Fetch snapshot {id} of {name} from off-site', done: 'Fetched snapshot {id} of {name} from off-site',
    doc: 'Copies an off-site copy (offsite.list) back as one of the tub\'s snapshots; restore it with tub.snapshot.restore. Decrypts it with the passphrase set now.',
    input: { name: s.str('the tub'), id: s.str('the copy\'s id') },
    run: (i, c, copies) => copies.pull(i.name, i.id, c.by),
  }),
];
