// SSH between the owner's machines (ssh.ts). Agents say where they run and
// ask for certificates; only the signed-in owner decides who gets in.
import { TubError, actionsFor, s, type AgentRoster, type CallCtx } from 'tubd/module';
import type { AgentSsh } from './ssh.ts';

export interface SshFeature {
  ssh: AgentSsh;
  agents: AgentRoster;
  /** Where Tubs runs: 'here', or a fleet worker's id, with its address or name. */
  places: () => { id: string; host: string }[];
}
const action = actionsFor<SshFeature>();

/** The agent that calls. */
function caller(c: CallCtx): string {
  if (c.caller.kind !== 'key' || !c.caller.agent) throw new TubError(400, 'only an agent signed in with the command line tool can do this');
  return c.caller.agent.id;
}

/** Even with full access: an agent must not open machines to itself, or give itself sudo. */
function ownerOnly(c: CallCtx): void {
  if (c.caller.kind !== 'owner') throw new TubError(403, 'only the owner changes this, on the Fleet page');
}

export const sshActions = [
  action({
    id: 'ssh.list', method: 'GET', path: '/v1/ssh', group: 'agents',
    title: 'List machines and agents', doc: 'Machines agents run on, and each agent\'s access to the others: {machines: [{id, name, user, os, root, docker, sshd, waiting, instance?}], agents: [{id, name, machine?, state, access: {<machine id>: {ssh, sudo}}}]}. instance is here for the machine this instance runs on, or the id of the fleet worker there.',
    input: {},
    run: (_i, _c, { ssh, agents, places }) => ssh.view(agents.list(), places()),
  }),
  action({
    id: 'ssh.allow', method: 'POST', path: '/v1/ssh/agents/:id/allow', group: 'agents',
    title: 'Allow an agent on your machines', done: 'Allowed an agent on the machines',
    doc: 'Owner only. Adds the agent\'s machine, and turns on SSH both ways between it and the others. Sudo stays off.',
    input: { id: s.str('the agent') },
    run: (i, c, { ssh }) => { ownerOnly(c); return ssh.allow(i.id); },
  }),
  action({
    id: 'ssh.set', method: 'PUT', path: '/v1/ssh/agents/:id/machines/:machine', group: 'agents',
    title: 'Change an agent\'s access to a machine', done: 'Changed an agent\'s access to a machine',
    doc: 'Owner only. ssh and sudo for one agent on one machine. Sudo needs SSH. On a machine whose account is root they are one switch.',
    input: { id: s.str('the agent'), machine: s.str('the machine\'s id'), ssh: s.opt(s.bool('may connect')), sudo: s.opt(s.bool('may use sudo there')) },
    run: (i, c, { ssh }) => {
      ownerOnly(c);
      return ssh.set(i.id, i.machine, { ...(i.ssh === undefined ? {} : { ssh: i.ssh }), ...(i.sudo === undefined ? {} : { sudo: i.sudo }) });
    },
  }),
  action({
    id: 'ssh.machine.remove', method: 'DELETE', path: '/v1/ssh/machines/:id', group: 'agents', destructive: true,
    title: 'Remove a machine', done: 'Removed a machine', doc: 'Owner only. No agent can open it any more, and agents on it open nothing until allowed again, which also brings it back.',
    input: { id: s.str('the machine\'s id') },
    run: (i, c, { ssh }) => { ownerOnly(c); return ssh.removeMachine(i.id); },
  }),
  action({
    id: 'ssh.self', method: 'GET', path: '/v1/ssh/self', group: 'read',
    title: 'List machines this agent can reach', doc: 'For the calling agent: {state: on|waiting|off|unknown, machines: [{name, user, os, ssh, sudo}]}. `shebang-tubs ssh` shows it.',
    input: {},
    run: (_i, c, { ssh }) => ssh.reach(caller(c)),
  }),
  action({
    id: 'ssh.enroll', method: 'POST', path: '/v1/ssh/self', group: 'read',
    title: 'Set up SSH on this agent\'s machine', done: 'Set up SSH on its machine',
    doc: 'Used by the command line tool, which gathers what it needs when it signs in and keeps it current by itself. -> {authority, principal, machine, state}. A new agent waits until the owner allows it.',
    input: { publicKey: s.str('the agent\'s ed25519 public key'), machine: s.obj('what the machine is'), previous: s.opt(s.str('the agent key this sign-in replaces')), auto: s.opt(s.bool('the tool updating itself: never brings back a machine the owner removed')) },
    run: (i, c, { ssh, agents }) => ssh.enroll(caller(c), i.publicKey, i.machine, { previous: i.previous ? agents.idOf(i.previous) : undefined, auto: i.auto }),
  }),
  action({
    id: 'ssh.certificate', method: 'POST', path: '/v1/ssh/self/certificate', group: 'read',
    title: 'Open SSH to {machine}', done: 'Opened SSH to {machine}',
    doc: 'Used by `shebang-tubs ssh <machine>`: a certificate for one machine that lasts five minutes, with its addresses and host keys.',
    input: { machine: s.str('its name') },
    run: (i, c, { ssh }) => ssh.certificate(caller(c), i.machine),
  }),
];
