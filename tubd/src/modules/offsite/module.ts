// Off-site copies: every snapshot is copied to an S3-compatible bucket of the owner's.
import path from 'node:path';
import { defineModule, type AlertDesk, type SnapshotShelf } from 'tubd/module';
import { offsiteActions } from './actions.ts';
import { Copies } from './copies.ts';
import { Offsite } from './offsite.ts';

export default defineModule<Copies>({
  id: 'offsite',
  title: 'Off-site copies',
  about: 'Save a copy of every snapshot in your own S3 bucket',
  // Settings › Storage › Off-site copies.
  ownSwitch: true,
  actions: offsiteActions,
  older: ['offsite.json'],
  async start(ctx) {
    const storage = new Offsite(path.dirname(ctx.path('offsite.json'))), shelf = ctx.use<SnapshotShelf>('snapshots');
    await storage.start();
    const copies = new Copies({ storage, shelf, alerts: ctx.use<AlertDesk>('alert-desk'), waiting: ctx.path('waiting.json'), log: ctx.log });
    ctx.onStop(() => copies.close());
    await copies.start();
    ctx.onStop(shelf.onTaken((tub, id) => copies.take(tub, id)));
    return copies;
  },
});
