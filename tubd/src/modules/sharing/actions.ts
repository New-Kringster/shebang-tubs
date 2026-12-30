import { TubError, actionsFor, s } from 'tubd/module';
import type { Sharing } from './sharing.ts';

/** What the sharing action works with. */
export interface SharingFeature {
  /** Missing where this machine can't have a relay. */
  sharing?: Sharing;
}

const action = actionsFor<SharingFeature>();
export const sharingActions = [
  action({
    id: 'relay.sharing', method: 'POST', path: '/v1/relay/sharing', group: 'owner', sensitive: true, destructive: true,
    title: 'Manage relay sharing', done: 'Changed relay sharing ({kind})',
    doc: 'Shebang Connect only. Invite creates a single-use code for 15 minutes. Claim takes just the code. Use access, revoke or leave with the guest ID from relay settings.',
    input: {
      kind: s.str('operation', { enum: ['invite', 'claim', 'access', 'revoke', 'leave', 'forward', 'addAddress', 'deleteAddress'] }),
      rules: s.opt(s.obj('Per friend: mqtt clients, turn credentials/hour, web {domain,max} for up to 50 guest-selected subdomains, ports {port,limit,protocol}. Omit unshared services.')),
      hostname: s.opt(s.str('full address for addAddress, deleteAddress or forward', { max: 253 })),
      channel: s.opt(s.str('forwarding service', { enum: ['web', 'ports'] })),
      tub: s.opt(s.str('public tub to forward, empty to stop', { max: 32 })),
      port: s.opt(s.int('target container port for TCP or UDP', { min: 1, max: 65535 })),
      access: s.opt(s.str('allowed relay services', { enum: ['mqtt', 'turn', 'both'] })),
      code: s.opt(s.str('single-use Connect code', { max: 64 })),
      peer: s.opt(s.str('guest ID', { max: 32 })),
    },
    run: (i, _c, { sharing }) => {
      if (!sharing) throw new TubError(409, 'Relay setup needs Docker.');
      return sharing.change(i);
    },
  }),
];
