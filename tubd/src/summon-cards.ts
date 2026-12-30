// The cards an agent can put in front of the owner, and when it may. Each is a
// section of the dashboard's Settings or of a tub's (web/app.js draws them).
//
// The rule: an agent that can do it, does it. A card is refused when the
// agent's own access covers what the card does. It is allowed when the agent
// lacks that access, or when only a person can finish the job (`person`) and
// it is still to do (`settled`). An agent that can do part of a card names the
// action it can't do (`needs`), so it is never shown for the rest.
import { allowed, type Caller } from './access.ts';
import { registry } from './actions/catalog/index.ts';
import { sensitiveFor, type CallCtx } from './actions/registry.ts';
import type { HandlerDeps } from './api.ts';
import { TubError } from './errors.ts';

export interface Card {
  /** As the card is headed in the dashboard. */
  title: string;
  /** What the owner does there, for agents. */
  about: string;
  /** The actions that do what the card does. */
  does: readonly string[];
  /** Why only a person can finish it. */
  person?: string;
  /** Whether that is done already. Left out: it never is. */
  settled?: (d: HandlerDeps, tub: string) => Promise<boolean> | boolean;
  /** One tub's card: the request names the tub. */
  tub?: true;
}

const CREDENTIALS = 'it needs credentials only the owner has';

/** What a read answers, or undefined when it doesn't: the feature it belongs to may be off. */
async function ask<T>(id: string, d: HandlerDeps): Promise<T | undefined> {
  try { return await registry.get(id)!.run({}, {} as CallCtx, d) as T; } catch { return undefined; }
}

export const CARDS: Record<string, Card> = {
  // --- the instance's Settings
  profile: { title: 'Name and icon', about: 'name the instance and pick its icon', does: ['instance.set', 'instance.icon.set'] },
  updates: { title: 'Updates', about: 'the release channel, automatic updates, updating now, restarting tubs waiting for a restart', does: ['updates.save', 'updates.request', 'updates.finish'] },
  account: { title: 'Your account', about: 'how the owner signs in: password, linked Shebang account', does: ['owner.password'], person: 'only the owner can change how they sign in' },
  github: {
    title: 'GitHub', about: 'connect GitHub, or connect it again after it signed out', does: ['github.connect', 'github.disconnect'],
    person: 'the owner approves it on GitHub',
    settled: async (d) => {
      await d.code?.account?.check();
      const s = d.code?.account?.status();
      return !!s?.connected && !s.refused;
    },
  },
  services: {
    title: 'Shebang services', about: 'agree to Shebang services and connect the account', does: ['services.toggle', 'services.consent', 'services.connect'],
    person: 'the owner agrees to the terms and signs in',
    settled: async (d) => !!d.store.servicesConsent().agreed && !!(await d.services?.status())?.connected,
  },
  signin: { title: 'Sign-in for your apps', about: 'the sign-in providers apps can use', does: ['providers.set'], person: CREDENTIALS },
  keys: { title: 'Shared keys', about: 'keys kept once for every tub; for one key, a secret step is quicker', does: ['keys.set'], person: 'only the owner has the keys' },
  public: {
    title: 'Web addresses', about: 'connect a domain, so tubs get public addresses', does: ['proxy.add', 'tunnel.main'],
    person: 'the owner signs in to Cloudflare',
    settled: async (d) => (await d.store.tunnelStatus()).enabled,
  },
  connect: { title: 'Connect', about: 'Fleet and remote control of this machine', does: [], person: 'only the owner can let another machine in' },
  sharing: { title: 'Sharing', about: 'share services with other people', does: ['relay.sharing'] },
  mesh: { title: 'Mesh', about: 'the private network tubs join', does: ['mesh.head.set', 'instance.set'] },
  relay: { title: 'App services', about: 'MQTT, TURN, port relay and email for apps, and where they run', does: ['relay.configure'] },
  agents: { title: 'Connected agents', about: 'what agents may do', does: ['agents.approve', 'agents.grant', 'access.set'] },
  rules: { title: 'House rules', about: 'what every agent reads before it starts', does: ['rules.set'] },
  key: { title: 'Instance API key', about: 'show or replace the API key', does: ['apikey.get', 'apikey.rotate'] },
  snapshots: { title: 'Snapshots', about: 'how often snapshots are taken and how many stay', does: ['snapshots.defaults.set'] },
  offsite: {
    title: 'Off-site copies', about: 'the bucket snapshots are copied to', does: ['offsite.set'], person: CREDENTIALS,
    settled: async (d) => { const o = await ask<{ on: boolean; secretAccessKey: boolean }>('offsite.get', d); return !!o?.on && o.secretAccessKey; },
  },
  disks: { title: 'Disks', about: 'space on the machine and old images', does: ['images.prune', 'instance.set'] },
  // --- one tub's settings
  'tub-general': { tub: true, title: 'General', about: 'a tub\'s icon and folder, export and delete', does: ['tub.icon.set', 'tub.organize', 'tub.export', 'tub.delete'] },
  'tub-addresses': { tub: true, title: 'Addresses', about: 'where a tub answers', does: ['tub.address.add', 'tub.address.move', 'tub.address.remove', 'tub.address.pause', 'tub.address.resume', 'tub.external.add', 'tub.external.remove', 'tub.mesh.set'] },
  'tub-environment': {
    tub: true, title: 'Environment', about: 'a tub\'s settings and secrets', does: ['tub.env.set'], person: 'only the owner has the missing values',
    settled: async (d, tub) => !(await d.store.env(tub, {})).missing.length,
  },
  'tub-limits': { tub: true, title: 'Limits', about: 'a tub\'s share of CPU, memory and disk', does: ['tub.limits.set', 'tub.disk.set'] },
  'tub-automation': { tub: true, title: 'Automation', about: 'a tub\'s deploys, previews and tasks', does: ['tub.source.settings', 'tub.previews.set', 'tub.task.set'] },
};

const kinds = () => Object.keys(CARDS).join(', ');

/** A card by name, checked against whether a tub was named. */
export function cardOf(id: string, tub: string | undefined): Card {
  const c = Object.hasOwn(CARDS, id) ? CARDS[id]! : undefined;
  if (!c) throw new TubError(400, `no card named ${id}; the cards are ${kinds()}`);
  if (c.tub && !tub) throw new TubError(400, `${id} is one tub's card: name the tub`);
  if (!c.tub && tub) throw new TubError(400, `${id} is the instance's card, not a tub's`);
  return c;
}

export type Verdict = { show: true; why: string } | { show: false; use: string[]; why: string; needs?: string[] };

/** Whether this agent needs the owner for a card, or does it itself. */
export async function judge(id: string, tub: string | undefined, caller: Caller, d: HandlerDeps, needs?: string): Promise<Verdict> {
  const c = cardOf(id, tub);
  if (needs && !c.does.includes(needs)) throw new TubError(400, `${id} doesn't do ${needs}${c.does.length ? `; it does ${c.does.join(', ')}` : ''}`);
  if (tub) await d.store.get(tub); // a 404 of its own when there is no such tub
  const settled = c.person ? await (c.settled?.(d, tub ?? '') ?? false) : false;
  if (c.person && !settled) return { show: true, why: c.person };
  const grant = caller.kind === 'key' ? caller.agent?.grant : undefined;
  const refused = c.does.filter((a) => {
    const x = registry.get(a)!;
    return !allowed(d.settings?.access ?? 'scoped', caller, { group: x.group, sensitive: sensitiveFor(x, {}) }, grant).ok;
  });
  const own = c.does.filter((a) => !refused.includes(a));
  if (refused.length && (!own.length || (needs && refused.includes(needs)))) return { show: true, why: `your access doesn't cover ${needs ?? refused.join(', ')}` };
  if (needs && own.includes(needs)) return { show: false, use: [needs], why: `you can do this yourself: use ${needs}` };
  if (refused.length) return { show: false, use: own, needs: refused, why: `you can do part of this yourself: use ${own.join(', ')}. If it is for what you can't do, ask again with needs: one of ${refused.join(', ')}` };
  return { show: false, use: [...c.does], why: `${settled ? 'that is set up already, and ' : ''}you can do this yourself: use ${c.does.join(', ')}` };
}
