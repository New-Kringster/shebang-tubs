// Instance state: which host port each tub holds. Kept in <tubs>/.tubd so the
// tub folders themselves stay free of anything host-specific.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { BuildChoice } from './buildpacks.ts';
import type { PreviewOf, PreviewSettings } from './previews.ts';
import type { ProviderId } from './providers.ts';

/** A public address. `service` names the public service it reaches; absent means the main one. */
export interface Address {
  host: string;
  service?: string;
}

/** A way in from outside that tubd does not run: a reverse proxy, a port forward, another tunnel. */
export interface External {
  /** Where people reach it, such as https://notes.example.com. */
  url: string;
  /** What routes it, in a few words: "Nginx Proxy Manager", "port forward". */
  via?: string;
  /** The service it reaches; absent means the main one. */
  service?: string;
}

/** A preview that would not deploy. Those from before branches had previews hold only the first three. */
export interface PreviewFailure {
  sha: string;
  error: string;
  at: string;
  /** The preview's name: its deploys have the log, even when it never ran. */
  tub?: string;
  branch?: string;
  pr?: number;
  url?: string;
  fork?: boolean;
}

/** A GitHub repository a tub follows: a new commit on the branch is deployed. */
export interface Source {
  /** owner/name. */
  repo: string;
  /** Where git fetches it from. */
  url: string;
  branch: string;
  /** The tub's folder inside the repository; '' for its root. Must hold the tub.yaml and everything the tub needs. */
  dir: string;
  /** The GitHub commit the tub runs. */
  sha?: string;
  /** When tubd last asked GitHub for the branch. */
  checkedAt?: string;
  /** Why tubd could not reach the branch the last time it asked. */
  error?: string;
  /** A commit that would not deploy, and why. Tried again only for a newer commit, or on Deploy now. */
  failed?: { sha: string; error: string; at: string };
  /** The webhook tubd added so GitHub reports pushes at once, and where it points. */
  hook?: { id: number; url: string };  /** How to build the folder when it has no compose file: a build pack and its settings. */
  build?: BuildChoice;
  /** revert: a commit that deploys but then fails goes back to the version before. Default keep. */
  onFailure?: 'keep' | 'revert';
  /** false: new commits wait in `pending` until someone deploys them (check with force). Default on. */
  autoDeploy?: boolean;
  /** A commit there that waits for a deploy, while autoDeploy is off. */
  pending?: { sha: string; at: string };
  /** The last commit not deployed on purpose: [skip cd] in its message, or the tub's folder unchanged. */
  skipped?: { sha: string; why: string; at: string };
  /** Whether it is somebody else's code: the owner can't push there. Absent: followed since before tubd asked. */
  outside?: boolean;
  /** A preview tub for each open pull request into the branch. */
  previews?: PreviewSettings;
  /** Previews that would not deploy, by pull request number or branch:<name>: tried again for a newer commit. */
  previewFailed?: Record<string, PreviewFailure>;
}

export interface TubRecord {
  nightlyScan?: boolean;
  /** Scheduled tasks (tub.yaml tasks) switched off: they run only when asked. */
  tasksOff?: string[];
  /** The host port of the main public service. */
  port?: number;
  /** Host ports of the other public services, by service. */
  ports?: Record<string, number>;
  /** Host ports the tub's other services publish (LAN-only services such as MQTT). */
  fixedPorts: number[];
  createdAt: string;
  /** Public hostname through the instance's tunnel, such as notes.example.com: the main service's main address. */
  domain?: string;
  /** Every other public address: more for the main service, or any for another public service. */
  addresses?: Address[];
  /** Addresses that are paused: their records stay, but the tunnel does not route them. */
  paused?: string[];
  /** A password in front of every public address (HTTP basic auth through tubd's Caddy). Only the bcrypt hash is kept. */
  gate?: { user: string; hash: string; since: string };
  /** A deploy hook for CI: the sha256 of its token (the token is shown once). */
  hook?: { hash: string; since: string };
  /** Down for maintenance: every public address shows a 503 page instead of the tub. */
  maintenance?: { message?: string; since: string };
  redirect?: { from: string; to: string };
  /** Addresses someone set up outside tubd (a reverse proxy, a port forward). Recorded, not routed. */
  external?: External[];
  /** Before 0.9.1: more addresses for the main service. Read as `addresses`. */
  aliases?: string[];
  /** The sign-in client tubd made for the tub, and the callback URLs it holds. */
  auth?: {
    provider: ProviderId;
    client?: string;
    redirects: string[];
    /** A Clerk application of the tub's own that the owner has not claimed yet: where they claim it. Secret. */
    claimUrl?: string;
    /** Whether shebang services has this account down as the owner of the sign-in app (recorded), or says the app has an owner already (owned). Absent: not done yet. */
    owner?: 'recorded' | 'owned';
    /** The client `owner` is about. Any other than `client`, or none: not done yet (ownerKnown). */
    ownerOf?: string;
  };
  /**
   * The suite the tub's sign-in app was last put in, with every tub in it
   * then. While tub.yaml says the same, nothing is asked. It is about the app
   * whose credentials .env holds, so it outlives a change of provider or
   * address and goes when the tub starts a new app (syncSuites).
   * unsure: the last call got no clear answer, so ask again.
   * was: the name its suite still has if that call changed nothing.
   */
  suite?: { name: string; tubs: string[]; unsure?: true; was?: string };
  /** The tub's hosted app or its fleet relay app (relay:host/node/tub). */
  shebang?: { app: string; id: string };
  /**
   * On the owner's mesh: its own sidecar, which reports this hostname
   * (<tub>-<instance>). Tailscale on the tubs mesh (loginServer is Headscale),
   * or with `hub` shebang-mesh on the mesh hub (loginServer is services), run
   * from the client build it names.
   */
  // A move uses a separate state folder and gateway per destination.
  // Existing installations keep their original location until they move.
  mesh?: { scope?: string; fleet?: boolean; hostname: string; loginServer: string; hub?: { client: { url: string; sha256: string }; head?: { network: string; endpoint: string } } };
  /** Its own disk (btrfs subvolume or sparse file) under data/; absent: a plain folder. */
  disk?: import('./disks.ts').TubDisk;
  /** Each of the tub's own networks and the small subnet tubd gave it (src/subnets.ts). */
  subnets?: Record<string, string>;
  /** Fair or Capped (absent: Off). */
  limits?: import('./limits.ts').Limits;
  /** Explicit membership survives a temporary instance-wide shutdown. */
  meshWanted?: true;
  /** Explicit opt-out, including records from before opt-in. */
  meshOff?: true;
  /** The commit in the tub's history (.tubd/history) that its folder holds. */
  version?: string;
  /** The GitHub repository the tub follows. */
  source?: Source;
  /** A pull request's preview: the tub it previews and the pull request. */
  preview?: PreviewOf;
  /** Its owner has something to set up before it starts, or for an update (src/setup.ts). */
  setup?: import('./setup.ts').SetupRecord;
  /** Made by someone else (the catalogue, a repository the owner can't push to): it gets no shared key unless the owner says so. */
  outside?: true;
  /** Shared keys the owner gave such an app: it gets their new values too. */
  granted?: string[];
  /** Counted as somebody else's only because nobody could tell: the shared keys it had. The next one's owner did not give it those. */
  guessed?: string[];
}

export interface InstanceState {
  tubs: Record<string, TubRecord>;
}

export class StateFile {
  private readonly file: string;
  constructor(stateDir: string) {
    this.file = path.join(stateDir, 'state.json');
  }

  async read(): Promise<InstanceState> {
    try {
      const state = JSON.parse(await readFile(this.file, 'utf8')) as InstanceState;
      for (const rec of Object.values(state.tubs)) {
        if (rec.aliases) {
          rec.addresses = [...rec.aliases.map((host) => ({ host })), ...(rec.addresses ?? [])];
          delete rec.aliases;
        }
      }
      return state;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { tubs: {} };
      throw err;
    }
  }

  async write(state: InstanceState): Promise<void> {
    for (const rec of Object.values(state.tubs)) {
      if (rec.redirect && ![rec.redirect.from, rec.redirect.to].every(host => hostnamesOf(rec).includes(host))) delete rec.redirect;
    }
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 }); // holds Clerk claim links
    await rename(tmp, this.file);
  }
}

/** Every public hostname of the tub, its main address first. */
export function hostnamesOf(rec: Pick<TubRecord, 'domain' | 'addresses'> | undefined): string[] {
  return [...(rec?.domain ? [rec.domain] : []), ...(rec?.addresses ?? []).map((a) => a.host)];
}

/** Every address with the service it reaches spelled out (`main` for those that name none). */
export function addressesOf(rec: Pick<TubRecord, 'domain' | 'addresses'> | undefined, main: string): Required<Address>[] {
  return [...(rec?.domain ? [{ host: rec.domain, service: main }] : []), ...(rec?.addresses ?? []).map((a) => ({ host: a.host, service: a.service ?? main }))];
}

/** Every host port held by a tub other than `except`, mapped to its holder. */
export function takenPorts(state: InstanceState, except?: string): Map<number, string> {
  const taken = new Map<number, string>();
  for (const [name, rec] of Object.entries(state.tubs)) {
    if (name === except) continue;
    if (rec.port !== undefined) taken.set(rec.port, `tub ${name}`);
    for (const p of Object.values(rec.ports ?? {})) taken.set(p, `tub ${name}`);
    for (const p of rec.fixedPorts) taken.set(p, `tub ${name}`);
  }
  return taken;
}

export function allocatePort(
  state: InstanceState,
  range: readonly [number, number],
  alsoTaken: ReadonlySet<number> = new Set(),
): number {
  const taken = takenPorts(state);
  for (let p = range[0]; p <= range[1]; p++) {
    if (!taken.has(p) && !alsoTaken.has(p)) return p;
  }
  throw new Error(`no free port in ${range[0]}-${range[1]}`);
}
