// Previews: each open pull request into the branch a tub follows
// runs as a sibling tub, <tub>-pr<N>, built from the pull request's head with
// empty data, and goes when the pull request closes. Everything here is a
// default an agent can change for a tub: whether forks get one, how many run,
// whether they get a public address, and a command that fills a new one with
// data (fake data, a fixture, a copy it fetched). A branch without a pull
// request can have one too, asked for by name: it stays until it is stopped
// or the branch is merged or deleted.
import { createHash } from 'node:crypto';
import { TUB_NAME } from './meta.ts';
import { TubError } from './errors.ts';

export interface PreviewSettings {
  /** Previews on for this tub. */
  on: boolean;
  /** Also pull requests from forks: a stranger's code running here. Default off. */
  forks?: boolean;
  /** Draft pull requests too. Default on. */
  drafts?: boolean;
  /** At most this many at once, newest pull requests first. Default 5. */
  max?: number;
  /** A public address <label>-pr<N> beside the tub's own, when the tub has one. Default on. */
  address?: boolean;
  /** Run once in a new preview after it starts, to fill it with data: a shell command in a service. */
  seed?: { service: string; command: string; timeout?: number };
}

export const DEFAULT_MAX_PREVIEWS = 5;
export const MAX_PREVIEWS = 20;

/** What the preview tub knows about where it came from. */
export interface PreviewOf {
  /** The tub it previews. */
  of: string;
  /** Its pull request; none for a branch previewed by name. */
  pr?: number;
  /** The commit it runs. */
  sha: string;
  title: string;
  url: string;
  author: string;
  branch: string;
  /** The pull request comes from another repository. */
  fork?: boolean;
  /** Deployed by hand (tub.preview.deploy): kept while its pull request is open, whatever the settings cover. */
  manual?: boolean;
  /** Whether the seed command ran, and how it went. */
  seeded?: { ok: boolean; at: string; output?: string };
}

/** <tub>-pr<N>, shortened at the front's end to fit a tub name. */
export function previewName(tub: string, pr: number): string {
  const suffix = `-pr${pr}`;
  let base = tub.slice(0, 32 - suffix.length).replace(/-+$/, '');
  if (base.length < 2) base = tub.slice(0, 2);
  const name = `${base}${suffix}`;
  if (!TUB_NAME.test(name)) throw new TubError(400, `no preview name fits ${tub} and pull request ${pr}`);
  return name;
}

/**
 * <tub>-<branch>. A branch whose name had to change to fit (feature/x), one
 * that would read as a pull request's (pr12) and one whose name is taken get
 * a few characters of its hash, so two branches never share a preview.
 */
export function branchPreviewName(tub: string, branch: string, taken: (name: string) => boolean = () => false): string {
  const slug = branch.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const plain = `${tub}-${slug}`;
  if (slug === branch && !/^pr\d+$/.test(slug) && plain.length <= 32 && TUB_NAME.test(plain) && !taken(plain)) return plain;
  const hash = createHash('sha256').update(branch).digest('hex').slice(0, 5);
  const base = tub.slice(0, 16).replace(/-+$/, '');
  const short = slug.slice(0, 32 - base.length - hash.length - 2).replace(/-+$/, '');
  const name = [base, short, hash].filter(Boolean).join('-');
  if (!TUB_NAME.test(name)) throw new TubError(400, `no preview name fits ${tub} and branch ${branch}`);
  return name;
}

/** The address label for a preview, from the tub's own address (notes.example.com, pr12: notes-pr12). */
export function previewLabel(hostname: string, suffix: string): { label: string; domain: string } {
  const dot = hostname.indexOf('.');
  const label = dot < 0 ? hostname : hostname.slice(0, dot);
  // The end tells previews apart, so the tub's part gives way.
  const end = `-${suffix}`.slice(-50);
  return { label: `${label.slice(0, 63 - end.length)}${end}`.replace(/--+/g, '-'), domain: dot < 0 ? '' : hostname.slice(dot + 1) };
}

/** Checks and fills in settings given by an agent or the owner. */
/** Settings as given: anything left out stays as it was; seed null removes the seed command. */
export type PreviewInput = Partial<Omit<PreviewSettings, 'seed'>> & { on: boolean; seed?: PreviewSettings['seed'] | null };

export function checkPreviewSettings(want: PreviewInput, prev?: PreviewSettings): PreviewSettings {
  const { seed, ...rest } = want;
  const out: PreviewSettings = { ...prev, ...rest };
  if (seed === null) delete out.seed;
  else if (seed) out.seed = seed;
  if (out.max !== undefined && (!Number.isInteger(out.max) || out.max < 1 || out.max > MAX_PREVIEWS)) throw new TubError(400, `max is 1 to ${MAX_PREVIEWS}`);
  if (out.seed) {
    if (!out.seed.service || !out.seed.command) throw new TubError(400, 'seed needs a service and a command');
    const t = out.seed.timeout;
    if (t !== undefined && (!Number.isInteger(t) || t < 1 || t > 3600)) throw new TubError(400, 'seed timeout is 1 to 3600 seconds');
  }
  return out;
}

/**
 * .env with .env.preview laid over it: each key in the overlay replaces the
 * same key, new keys are added, and everything else stays.
 */
export function overlayEnv(base: string, overlay: string): string {
  const key = (l: string) => /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/.exec(l)?.[1];
  const over = new Map<string, string>();
  for (const l of overlay.split('\n')) {
    const k = key(l);
    if (k) over.set(k, l.replace(/^\s*export\s+/, ''));
  }
  const seen = new Set<string>();
  const lines = base.split('\n').map((l) => {
    const k = key(l);
    if (k && over.has(k)) {
      seen.add(k);
      return over.get(k)!;
    }
    return l;
  });
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  for (const [k, l] of over) if (!seen.has(k)) lines.push(l);
  return lines.length ? `${lines.join('\n')}\n` : '';
}

/** Which pull requests get a preview: newest first, within the settings. */
export function wanted<P extends { number: number; fork: boolean; draft: boolean }>(pulls: P[], s: PreviewSettings): P[] {
  return pulls
    .filter((p) => (s.forks || !p.fork) && (s.drafts !== false || !p.draft))
    .sort((a, b) => b.number - a.number)
    .slice(0, s.max ?? DEFAULT_MAX_PREVIEWS);
}
