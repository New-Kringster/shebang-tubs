// Sharing: what friends with a Tubs of their own may use of this one, and the other way round. Off, they are out and it is all kept.
import { defineModule, type ShareDesk } from 'tubd/module';
import { sharingActions, type SharingFeature } from './actions.ts';
import { Sharing } from './sharing.ts';

export default defineModule<SharingFeature>({
  id: 'sharing',
  title: 'Sharing',
  about: 'Share addresses and services with other Tubs owners',
  actions: sharingActions,
  start(ctx) {
    const relay = ctx.use<ShareDesk | undefined>('relay');
    if (!relay) return {};
    const sharing = new Sharing(relay);
    ctx.onStop(() => sharing.close());
    ctx.onStop(relay.attach(sharing));
    // Friends don't wait for the next look at the directory.
    void relay.pollConnect().catch((err: Error) => ctx.log(err.message));
    return { sharing };
  },
  // Tubs may have been killed with friends let in.
  clear: async (ctx) => ctx.use<ShareDesk | undefined>('relay')?.allow([]),
  losing: ({ sharing }) => (sharing?.shares ? `${sharing.shares} ${sharing.shares === 1 ? 'share' : 'shares'}` : undefined),
  without: 'will stop working but stay saved.',
});
