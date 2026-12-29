// SSH between the owner's machines, for their agents. tubd is a small SSH
// certificate authority: every machine an agent signed in on trusts it once
// (a cert-authority line in the owner's own authorized_keys, written there by
// the command line tool), and an agent asks here each time for a certificate
// for one machine. It lasts minutes, so switching access off needs no word to
// any machine, and a machine that was away can't miss it.
//
// SSH is on between all of them once the owner lets an agent in; sudo is off.
// Agents log in as the owner's account, which may itself be allowed sudo, so a
// certificate without sudo carries a command that starts the session where
// nothing can gain rights (no_new_privs on Linux, a sandbox on macOS). That is
// a guard rail, not a wall: see docs/agent-access.md. An account that is root
// already has nothing to hold back, so SSH to it is off until the owner says so.
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import { TubError, run } from 'tubd/module';

/** What a machine says about itself when an agent on it signs in. */
export interface MachineFacts {
  /** Made from the machine's own id and the account, so it survives a rename. */
  id: string;
  name: string;
  user: string;
  os: 'linux' | 'macos';
  kind: 'laptop' | 'server';
  /** The account is root. */
  root: boolean;
  /** The account can use Docker, which can act as root. */
  docker: boolean;
  /** Whether anything answered on its SSH port. */
  sshd: boolean;
  port: number;
  addresses: string[];
  /** "ssh-ed25519 AAAA…", pinned: an agent connects to nothing else. */
  hostKeys: string[];
}
export interface Machine extends MachineFacts { seenAt: string }
export interface Access { ssh: boolean; sudo: boolean }

interface Agent {
  publicKey: string;
  machine: string;
  allowed: boolean;
  /** The owner removed its machine. It stays away until they allow it again, or someone there asks to come back. */
  off?: boolean;
  /** Its machine as it describes it, kept here until the owner lets the agent in. */
  facts?: Machine;
}
interface State {
  machines: Record<string, Machine>;
  agents: Record<string, Agent>;
  /** By agent, then machine: only what the owner changed. */
  rules: Record<string, Record<string, Access>>;
}

const MINUTES = 5;
const KEY = /^(ssh-ed25519|ecdsa-sha2-nistp(?:256|384|521)|ssh-rsa) [A-Za-z0-9+/]{40,1500}={0,3}$/;
const AGENT_KEY = /^ssh-ed25519 [A-Za-z0-9+/]{68}$/;
const ID = /^[a-f0-9]{16}$/;

/**
 * Runs the session where sudo can't work, or not at all. sshd gives this to
 * the account's own shell, whichever it is, so all of it is one sh command.
 */
export const WITHOUT_SUDO = `exec /bin/sh -c '${[
  'if command -v setpriv >/dev/null 2>&1; then set -- setpriv --no-new-privs',
  'elif [ -x /usr/bin/sandbox-exec ]; then set -- /usr/bin/sandbox-exec -p "(version 1)(allow default)"',
  'else echo "This machine cannot hold back sudo, so Tubs refused the connection." >&2; exit 126; fi',
  'if [ -n "$SSH_ORIGINAL_COMMAND" ]; then exec "$@" "\${SHELL:-/bin/sh}" -c "$SSH_ORIGINAL_COMMAND"; fi',
  'exec "$@" "\${SHELL:-/bin/sh}" -l',
].join('; ')}'`;

const unreadable = () => new TubError(500, 'The SSH permissions can’t be read (.tubd/ssh/access.json).');
const stateOf = (a: Agent | undefined) => (!a ? 'unknown' as const : a.allowed ? 'on' as const : a.off ? 'off' as const : 'waiting' as const);

/** The one name a certificate for a machine carries, and the only one that machine accepts. */
const principal = (id: string) => `tubs-${id}`;

export class AgentSsh {
  private readonly dir: string;
  private readonly file: string;
  private readonly exec: typeof run;
  private state: State = { machines: {}, agents: {}, rules: {} };
  private tail: Promise<unknown> = Promise.resolve();
  private authority?: Promise<string>;

  /** @param dir its folder: who may go where, and the authority's key */
  constructor(dir: string, exec: typeof run = run) {
    this.dir = dir;
    this.file = path.join(this.dir, 'access.json');
    this.exec = exec;
  }

  /** Reads who may go where. What can't be read is never taken for nobody. */
  async init(): Promise<void> {
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw unreadable();
    }
    try { this.state = JSON.parse(text) as State; } catch { throw unreadable(); }
    if (!this.state?.machines || !this.state.agents || !this.state.rules) throw unreadable();
  }

  /** Until what was asked so far is on disk. */
  async idle(): Promise<void> {
    await this.tail;
  }

  /** The agents that can open some other machine now. */
  get reaching(): number {
    return Object.keys(this.state.agents).filter((a) => this.reach(a).machines.some((m) => m.ssh)).length;
  }

  /** Forgets every agent but these. */
  async keep(agents: string[]): Promise<void> {
    const gone = [...Object.keys(this.state.agents), ...Object.keys(this.state.rules)].filter((id) => !agents.includes(id));
    for (const id of new Set(gone)) await this.forget(id);
  }

  /** One change at a time, kept only once it is on disk. */
  private change<T>(fn: (next: State) => T): Promise<T> {
    const task = this.tail.then(async () => {
      const next = structuredClone(this.state);
      const result = fn(next);
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.${randomBytes(4).toString('hex')}.tmp`;
      await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
      await rename(tmp, this.file);
      this.state = next;
      return result;
    });
    this.tail = task.catch(() => undefined);
    return task;
  }

  /** The authority's public key, made the first time an agent needs it. */
  private ca(): Promise<string> {
    this.authority ??= (async () => {
      const key = path.join(this.dir, 'ca');
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      const known = await readFile(`${key}.pub`, 'utf8').catch(() => undefined);
      if (!known) await this.exec('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'shebang-tubs', '-f', key]);
      return (known ?? await readFile(`${key}.pub`, 'utf8')).trim().split(' ').slice(0, 2).join(' ');
    })();
    this.authority.catch(() => { this.authority = undefined; });
    return this.authority;
  }

  /**
   * An agent telling where it runs. A new one waits for the owner, and what it
   * says about its machine waits with it: the connect code alone opens nothing.
   * `previous`: the agent this sign-in replaces, whose place it takes.
   * `auto`: the tool keeping itself current, with nobody asking. That can't
   * bring back a machine the owner removed, or move an agent to another one
   * (a home folder shared by two machines would pass it back and forth).
   */
  async enroll(agent: string, publicKey: string, given: Record<string, unknown>, { previous, auto = false }: { previous?: string; auto?: boolean } = {}): Promise<{ authority: string; principal: string; machine: string; state: 'on' | 'waiting' | 'off' }> {
    if (!AGENT_KEY.test(publicKey)) throw new TubError(400, 'publicKey must be an ed25519 public key');
    const facts = readFacts(given);
    const authority = await this.ca();
    return this.change((s) => {
      const known = s.machines[facts.id];
      if (known && !known.hostKeys.some((k) => facts.hostKeys.includes(k)))
        throw new TubError(409, `${known.name} is known with different SSH host keys. If you reinstalled SSH there, the owner removes the machine on the Fleet page, then you run this again.`);
      const was = s.agents[agent] ?? (previous ? s.agents[previous] : undefined);
      if (auto && was && was.machine !== facts.id) throw new TubError(409, 'this agent is set up on another machine');
      const off = auto && was?.off === true;
      const allowed = !!known && was?.allowed === true && was.machine === facts.id;
      const machine: Machine = { ...facts, seenAt: new Date().toISOString() };
      s.agents[agent] = { publicKey, machine: facts.id, allowed, ...(allowed ? {} : { facts: machine }), ...(off ? { off } : {}) };
      if (allowed) {
        s.machines[facts.id] = { ...machine, name: known.name };
        if (previous && s.rules[previous] && !s.rules[agent]) s.rules[agent] = s.rules[previous];
      }
      return { authority, principal: principal(facts.id), machine: known?.name ?? facts.name, state: allowed ? 'on' : off ? 'off' : 'waiting' };
    });
  }

  /** The owner lets an agent in, and its machine with it. */
  allow(agent: string): Promise<{ machine: string }> {
    return this.change((s) => {
      const a = s.agents[agent];
      if (!a) throw new TubError(404, 'that agent has not said which machine it runs on');
      a.allowed = true;
      delete a.off;
      if (a.facts) {
        const taken = new Set(Object.values(s.machines).filter((m) => m.id !== a.machine).map((m) => m.name));
        let name = s.machines[a.machine]?.name ?? a.facts.name;
        for (let n = 2; taken.has(name); n++) name = `${a.facts.name}-${n}`;
        s.machines[a.machine] = { ...a.facts, name };
        delete a.facts;
      }
      return { machine: s.machines[a.machine]!.name };
    });
  }

  /** An agent signed out or was revoked. */
  async forget(agent: string): Promise<void> {
    if (!this.state.agents[agent] && !this.state.rules[agent]) return;
    await this.change((s) => {
      delete s.agents[agent];
      delete s.rules[agent];
    });
  }

  /** A machine leaves: nothing opens it, and the agents on it open nothing until the owner allows them again. */
  removeMachine(id: string): Promise<{ removed: string }> {
    return this.change((s) => {
      const name = s.machines[id]?.name;
      const on = Object.entries(s.agents).filter(([, a]) => a.machine === id);
      if (!name && !on.length) throw new TubError(404, 'no such machine');
      for (const [agent, a] of on) {
        Object.assign(a, { allowed: false, off: true, facts: a.facts ?? s.machines[id] });
        delete s.rules[agent];
      }
      for (const r of Object.values(s.rules)) delete r[id];
      delete s.machines[id];
      return { removed: name ?? id };
    });
  }

  private access(s: State, agent: string, m: Machine): Access {
    return s.rules[agent]?.[m.id] ?? { ssh: !m.root, sudo: false };
  }

  /** Sudo needs SSH. On an account that is root they are the same thing. */
  set(agent: string, id: string, want: Partial<Access>): Promise<Access> {
    return this.change((s) => {
      const m = s.machines[id];
      const a = s.agents[agent];
      if (!m || !a) throw new TubError(404, 'no such agent or machine');
      if (!a.allowed) throw new TubError(409, 'allow this agent first');
      if (a.machine === id) throw new TubError(400, 'the agent already runs on this machine');
      const next = { ...this.access(s, agent, m), ...want };
      if (m.root) next.ssh = next.sudo = want.ssh ?? want.sudo ?? next.ssh;
      else if (want.sudo && want.ssh === undefined) next.ssh = true;
      if (!next.ssh) next.sudo = false;
      (s.rules[agent] ??= {})[id] = next;
      return next;
    });
  }

  /** Everything, for the owner's map. */
  /** @param instances where Tubs runs, by address or name: 'here', or a fleet worker's id */
  view(names: { id: string; name: string }[], instances: { id: string; host: string }[] = []) {
    const on = (m: MachineFacts) => instances.find(({ host }) => m.addresses.includes(host) ||
      !isIP(host) && host.split('.')[0]!.toLowerCase() === m.name.split('.')[0]!.toLowerCase())?.id;
    const s = this.state;
    const waiting = names.flatMap(({ id }) => {
      const a = s.agents[id];
      return a && !a.allowed && !a.off && a.facts && !s.machines[a.machine] ? [{ ...a.facts, waiting: true }] : [];
    });
    const machines = [...Object.values(s.machines).map((m) => ({ ...m, waiting: false })), ...new Map(waiting.map((m) => [m.id, m])).values()];
    return {
      machines: machines.map((m) => {
        const { id, name, user, os, kind, root, docker, sshd, seenAt, waiting } = m, instance = on(m);
        return { id, name, user, os, kind, root, docker, sshd, seenAt, waiting, ...(instance ? { instance } : {}) };
      }),
      agents: names.map(({ id, name }) => {
        const a = s.agents[id];
        return {
          id, name, ...(a?.off ? { was: a.facts!.name } : a ? { machine: a.machine } : {}), state: stateOf(a),
          access: Object.fromEntries(a?.allowed ? Object.values(s.machines).filter((m) => m.id !== a.machine).map((m) => [m.id, this.access(s, id, m)]) : []),
        };
      }),
    };
  }

  /** What an agent itself can reach. */
  reach(agent: string) {
    const a = this.state.agents[agent];
    return {
      state: stateOf(a),
      machines: a?.allowed ? Object.values(this.state.machines).filter((m) => m.id !== a.machine)
        .map((m) => ({ name: m.name, user: m.user, os: m.os, ...this.access(this.state, agent, m) })) : [],
    };
  }

  /** A certificate for one machine, and how to find and recognise it. */
  async certificate(agent: string, name: string) {
    const a = this.state.agents[agent];
    if (!a) throw new TubError(409, 'this machine is not set up for SSH yet: run `shebang-tubs ssh setup`');
    if (!a.allowed) throw new TubError(403, 'the owner has not allowed this agent yet: ask them to press Allow on the Fleet page');
    const m = Object.values(this.state.machines).find((x) => x.name === name || x.id === name);
    if (!m) throw new TubError(404, `no machine called ${name}; \`shebang-tubs ssh\` lists them`);
    if (m.id === a.machine) throw new TubError(400, `you are already on ${m.name}`);
    const access = this.access(this.state, agent, m);
    if (!access.ssh) throw new TubError(403, `the owner has not given this agent SSH to ${m.name}; they can on the Fleet page`);
    await this.ca();
    const dir = await mkdtemp(path.join(this.dir, 'sign-'));
    try {
      const pub = path.join(dir, 'agent.pub');
      await writeFile(pub, a.publicKey + '\n', { mode: 0o600 });
      await this.exec('ssh-keygen', ['-q', '-s', path.join(this.dir, 'ca'), '-I', `tubs-agent-${agent}`, '-n', principal(m.id), '-V', `-5m:+${MINUTES}m`,
        '-O', 'no-agent-forwarding', '-O', 'no-x11-forwarding',
        ...(access.sudo ? [] : ['-O', `force-command=${WITHOUT_SUDO}`]), pub]);
      return {
        certificate: (await readFile(path.join(dir, 'agent-cert.pub'), 'utf8')).trim(), expiresAt: new Date(Date.now() + MINUTES * 60_000).toISOString(),
        id: m.id, machine: m.name, user: m.user, port: m.port, addresses: m.addresses, hostKeys: m.hostKeys, sudo: access.sudo,
      };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

/** What a machine said, checked: it ends up in ssh's arguments and in known_hosts on other machines. */
function readFacts(v: Record<string, unknown>): MachineFacts {
  const bad = (what: string): never => { throw new TubError(400, `machine.${what} is missing or not valid`); };
  const text = (k: string, re: RegExp) => (typeof v[k] === 'string' && re.test(v[k]) ? v[k] : bad(k));
  const list = (k: string, re: RegExp, max: number) =>
    (Array.isArray(v[k]) && v[k].length > 0 && v[k].length <= max && v[k].every((x) => typeof x === 'string' && re.test(x)) ? v[k] as string[] : bad(k));
  const port = v.port;
  return {
    id: text('id', ID),
    name: text('name', /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/),
    user: text('user', /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/),
    os: v.os === 'linux' || v.os === 'macos' ? v.os : bad('os'),
    kind: v.kind === 'laptop' ? 'laptop' : 'server',
    root: v.root === true,
    docker: v.docker === true,
    sshd: v.sshd === true,
    port: Number.isInteger(port) && (port as number) > 0 && (port as number) < 65536 ? port as number : bad('port'),
    addresses: list('addresses', /^[0-9a-fA-F.:]{3,45}$/, 16),
    hostKeys: list('hostKeys', KEY, 8),
  };
}
