// SSH for agents: lets the owner's agents open the machines the owner allowed them. Off, no new certificate is made, and
// the last ones run out within five minutes.
import { defineModule, type AgentRoster } from 'tubd/module';
import { sshActions, type SshFeature } from './actions.ts';
import { AgentSsh } from './ssh.ts';

export default defineModule<SshFeature>({
  id: 'ssh',
  title: 'SSH for agents',
  about: 'Let agents use SSH on machines you approve',
  // Agents with full access can turn features on, and must not open machines to themselves.
  ownerOnly: true,
  actions: sshActions,
  older: ['ssh'],
  async start(ctx) {
    const agents = ctx.use<AgentRoster>('agents'), ssh = new AgentSsh(ctx.path('ssh'));
    await ssh.init();
    ctx.onStop(() => ssh.idle());
    ctx.onStop(agents.onGone((id) => ssh.forget(id).catch((err: Error) => ctx.log(err.message))));
    // Those that left while this was off.
    await ssh.keep(agents.list().map((a) => a.id));
    return { ssh, agents, places: ctx.use<SshFeature['places']>('tubs-places') };
  },
  losing: ({ ssh }) => (ssh.reaching ? `${ssh.reaching} ${ssh.reaching === 1 ? 'agent' : 'agents'}` : undefined),
  without: 'won’t be able to open new SSH connections after about 5 minutes, but you’ll keep their permissions.',
});
