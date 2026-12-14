// Who may run which action. The owner may run everything. Agents get what the
// instance's access mode gives them, chosen at setup and changeable in
// Settings:
//
//   full     agents can do everything the owner can, including approving
//            other agents and changing the owner's sign-in. Whoever has the
//            machine can still take the instance back with a console
//            recovery code.
//   scoped   each agent gets groups, chosen when it is approved and changed
//            later; it can ask for more. By default it gets every group but
//            "agents", secrets included: it builds, deploys and changes
//            settings without asking. The owner's say is kept for access
//            itself: the owner's own account (group "owner") never goes to a
//            scoped agent, and approving or scoping agents is "agents". The
//            owner can narrow any agent; actions marked sensitive (secrets:
//            .env, full exports, snapshot downloads, the API key) then need
//            its "secrets" switch as well.
//
// Instances from before 0.36 have no mode: they act as scoped, and keys from
// then (and the instance API key) get the default.
import type { AgentKey } from './agents.ts';
import { TubError } from './errors.ts';

export const GROUPS = ['read', 'apps', 'builds', 'settings', 'terminal', 'agents', 'owner'] as const;
export type Group = (typeof GROUPS)[number];
/** The groups the owner can give a scoped agent. */
export const GRANTABLE = ['apps', 'builds', 'settings', 'terminal', 'agents'] as const satisfies readonly Group[];
export type Grantable = (typeof GRANTABLE)[number];
export const GROUP_WORDS: Record<Group, string> = {
  read: 'See the instance (always on)',
  apps: 'Apps: deploy, run, logs, addresses, files, snapshots, history, limits',
  builds: 'Builds and previews: GitHub, build packs, pull-request previews',
  settings: 'Instance settings and integrations: web addresses, Cloudflare, GitHub account, sign-in providers, tubs.dev, the API key',
  terminal: 'Terminal: shells and commands inside running tubs',
  agents: 'Other agents: approve, scope and revoke them',
  owner: "The owner's own account: password, sign-in, the shebang account and its agreement, phones, access mode",
};

export type AccessMode = 'full' | 'scoped';

export interface Grant {
  groups: Grantable[];
  secrets: boolean;
}

/**
 * What a scoped agent gets unless the owner narrows it, and what keys from
 * before access modes get: everything but access itself (other agents, and
 * the owner's account, which is never grantable).
 */
export const DEFAULT_GRANT: Grant = { groups: ['apps', 'builds', 'settings', 'terminal'], secrets: true };

export type Caller = { kind: 'owner'; session: string } | { kind: 'key'; agent?: AgentKey };

export interface Rule {
  group: Group;
  sensitive: boolean;
}

export type Verdict = { ok: true } | { ok: false; reason: string; group: Group; secrets?: true };

/**
 * Whether `caller` may run an action with this rule. `grant` is the agent's
 * (undefined for the instance API key and keys from before 0.36: the default).
 */
export function allowed(mode: AccessMode, caller: Caller, rule: Rule, grant: Grant | undefined): Verdict {
  if (caller.kind === 'owner' || mode === 'full') return { ok: true };
  if (rule.group === 'read') return { ok: true };
  const g = grant ?? DEFAULT_GRANT;
  if (rule.group === 'owner') return { ok: false, group: 'owner', reason: "only the owner, or an agent while agents have full access, can change the owner's own account" };
  if (!(g.groups as readonly string[]).includes(rule.group)) {
    return { ok: false, group: rule.group, reason: `this agent hasn't been given "${GROUP_WORDS[rule.group].split(':')[0]}"; ask for it with POST /v1/agents/self/requests {groups: ["${rule.group}"]} (or \`tubs request ${rule.group}\`)` };
  }
  if (rule.sensitive && !g.secrets) {
    return { ok: false, group: rule.group, secrets: true, reason: 'this shows secrets, and this agent may not see them; ask for them with POST /v1/agents/self/requests {secrets: true}' };
  }
  return { ok: true };
}

export function isGrantable(g: string): g is Grantable {
  return (GRANTABLE as readonly string[]).includes(g);
}

/** A grant from loose input: unknown groups are refused. */
export function readGrant(groups: unknown, secrets: unknown): Grant {
  const list = Array.isArray(groups) ? groups : [];
  const bad = list.filter((g) => typeof g !== 'string' || !isGrantable(g));
  if (bad.length) throw new TubError(400, `unknown group ${String(bad[0])}; the groups are ${GRANTABLE.join(', ')}`);
  return { groups: [...new Set(list as Grantable[])], secrets: secrets === true };
}
