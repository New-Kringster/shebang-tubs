// The deploy graph: a tub's deploys and its previews' as one tree. Every dot
// is a deploy, every line a branch. This works out, from the deploy records
// alone, where each branch leaves and joins the followed one, which lane it is
// drawn in, and what may be done with each deploy (go back to it, or publish
// it). The dashboard only draws the answer.
import type { DeployRecord, EndedBranch } from './deploy-log.ts';

/** A branch with a preview, or one whose first preview would not deploy. */
export interface OpenBranch {
  /** The preview tub, or the name it would have had. */
  tub: string;
  branch: string;
  pr?: number;
  url?: string;
  fork?: boolean;
  openUrl?: string;
  /** Asked for by name rather than through a pull request, so it can be stopped by name. */
  byHand?: boolean;
  records: DeployRecord[];
}

export interface GraphBranch {
  key: string;
  /** Absent for a tub that follows no repository. */
  name?: string;
  main?: true;
  lane: number;
  /** 0 is the followed branch. */
  color: number;
  state: 'main' | 'open' | 'merged' | 'closed' | 'stopped';
  pr?: number;
  url?: string;
  /** Its running preview. */
  tub?: string;
  openUrl?: string;
  byHand?: true;
  /** From another repository: its builds are not published from here. */
  fork?: true;
  /** The deploy of the followed branch it began at; null when that is older than the graph. */
  split?: string | null;
  /** The deploy of the followed branch that brought it in. */
  merge?: string;
}

export interface GraphDeploy {
  id: string;
  /** The tub that has its log: GET /v1/tubs/<tub>/deploys/<id>. */
  tub: string;
  branch: string;
  at: string;
  ms?: number;
  state: 'ok' | 'failed' | 'running';
  title: string;
  /** When it put back code that had run before. */
  did?: 'reverted' | 'redeployed' | 'restored' | 'published';
  by?: string;
  error?: string;
  version?: string;
  sha?: string;
  live?: true;
  can?: 'revert' | 'publish';
  from?: DeployRecord['from'];
}

export interface Graph {
  followed?: string;
  /** What runs now: its deploy, and the tub's version (a saved file changes the version without a deploy). */
  live?: { id: string; version?: string };
  branches: GraphBranch[];
  deploys: GraphDeploy[];
}

/** Colours the dashboard has; 0 is the followed branch's. */
export const COLORS = 8;
/** Branches that ended share the last of these lanes rather than widen the graph. */
const LANES = 6;
/** GitHub's clock and this machine's may differ by this much. */
const SLACK_MS = 30_000;

const at = (iso: string | undefined) => (iso ? Date.parse(iso) : NaN);

/** What a deploy put in place, from its message: "Deployed o/r@abc1234: Add search" is "Add search". */
export function titleOf(message: string): string {
  const inner = /^(?:Reverted to|Redeployed|Published) [0-9a-f]{7,40} \((.*)\)(?: without the build cache)?$/s.exec(message)?.[1];
  if (inner) return titleOf(inner);
  return /^(?:Deployed \S+@[0-9a-f]{7,40}|Published \S+): (.+)$/s.exec(message)?.[1]
    ?? /^Preview of \S+: (.+) \([0-9a-f]{7,40}\)$/s.exec(message)?.[1]
    ?? message;
}

/** A branch's colour comes from its name, so it keeps it; one in use moves on to the next free. */
export function pickColor(name: string, used: Set<number>): number {
  let n = 0;
  for (const c of name) n = (n * 31 + c.codePointAt(0)!) >>> 0;
  const first = n % (COLORS - 1);
  for (let i = 0; i < COLORS - 1; i++) {
    const c = 1 + ((first + i) % (COLORS - 1));
    if (!used.has(c)) {
      used.add(c);
      return c;
    }
  }
  return 1 + first;
}

const didOf = (r: DeployRecord): GraphDeploy['did'] =>
  /^Reverted to /.test(r.message) ? 'reverted'
  : /^Redeployed /.test(r.message) ? 'redeployed'
  : /^Restored /.test(r.message) ? 'restored'
  : r.from || /^Published /.test(r.message) ? 'published'
  : undefined;

/** The commit a deploy ran, whole or (in records from before commits were kept) its first characters. */
const commitOf = (r: DeployRecord) => r.git?.sha ?? (/^Deployed \S+@([0-9a-f]{7,40}): /.exec(r.message) ?? /^Preview of \S+: .* \(([0-9a-f]{7,40})\)$/s.exec(r.message))?.[1];
const sameCommit = (a: string | undefined, b: string | undefined) => !!a && !!b && (a.startsWith(b) || b.startsWith(a));

interface Line {
  key: string;
  info: GraphBranch;
  records: DeployRecord[];
  /** The tub that has its logs. */
  logs: string;
  fork?: boolean;
  end?: EndedBranch;
}

export function buildGraph(input: {
  name: string;
  followed?: string;
  version?: string;
  main: DeployRecord[];
  open: OpenBranch[];
  ended: (EndedBranch & { records: DeployRecord[] })[];
}): Graph {
  const older = (a: DeployRecord, b: DeployRecord) => at(a.startedAt) - at(b.startedAt) || a.id.localeCompare(b.id);
  const newest = (list: DeployRecord[]) => [...list].sort((a, b) => older(b, a));
  const main = newest(input.main);

  // The code each main deploy put in place, and when it first ran.
  const codeOf = (r: DeployRecord): { version?: string; at: number } => {
    if (r.code) return { version: r.code.version ?? r.version, at: at(r.code.at) };
    // Before that was kept, only the message says so.
    const short = /^(?:Reverted to|Redeployed) ([0-9a-f]{7,40}) /.exec(r.message)?.[1];
    const first = short ? main.find((m) => m.id !== r.id && m.version?.startsWith(short)) : undefined;
    if (first) return codeOf(first);
    // The same version deployed again is the same code, first run then.
    return { version: r.version, at: Math.min(...main.filter((m) => m.ok && r.version && m.version === r.version).map((m) => at(m.startedAt)), at(r.startedAt)) };
  };
  const liveRec = main.find((r) => r.ok);
  const live = liveRec && codeOf(liveRec);

  // A preview that was stopped and started again goes on along the same line.
  const lines: Line[] = [];
  const latest = new Map<string, Line>();
  const add = (l: Line) => {
    lines.push(l);
    latest.set(`${l.fork ? `#${l.info.pr}` : ''}${l.info.name}`, l);
  };
  for (const o of input.open) {
    if (!o.records.length) continue;
    add({
      key: o.tub, records: o.records, logs: o.tub, fork: o.fork,
      info: { key: o.tub, name: o.branch, lane: 0, color: 0, state: 'open', tub: o.tub, ...(o.pr ? { pr: o.pr } : {}), ...(o.url ? { url: o.url } : {}), ...(o.openUrl ? { openUrl: o.openUrl } : {}), ...(o.byHand ? { byHand: true as const } : {}), ...(o.fork ? { fork: true as const } : {}) },
    });
  }
  const logsAt = new Map<string, string>();
  for (const e of input.ended) {
    if (!e.records.length) continue;
    for (const r of e.records) logsAt.set(r.id, input.name);
    const on = latest.get(`${e.fork ? `#${e.pr}` : ''}${e.branch}`);
    if (on && e.how === 'stopped') {
      on.records = [...on.records, ...e.records];
      continue;
    }
    add({
      key: `${e.tub}@${e.at}`, records: e.records, logs: input.name, fork: e.fork, end: e,
      info: { key: `${e.tub}@${e.at}`, name: e.branch, lane: 0, color: 0, state: e.how, ...(e.pr ? { pr: e.pr } : {}), ...(e.url ? { url: e.url } : {}), ...(e.fork ? { fork: true as const } : {}) },
    });
  }

  const mainKey = input.name;
  const rows = [
    ...main.map((r) => ({ r, key: mainKey, logs: input.name })),
    ...lines.flatMap((l) => l.records.map((r) => ({ r, key: l.key, logs: logsAt.get(r.id) ?? l.logs }))),
  ].sort((a, b) => older(b.r, a.r));
  const rowOf = new Map(rows.map((x, i) => [x.r.id, i]));

  // Where each line leaves main, and where it comes back.
  const good = main.filter((r) => r.ok);
  for (const l of lines) {
    const recs = newest(l.records);
    const first = recs.at(-1)!;
    const before = good.filter((r) => older(r, first) < 0);
    const base = [...recs].reverse().find((r) => r.base)?.base;
    // Code that was put back is not where a branch began.
    const own = before.filter((r) => !didOf(r));
    const split = !base ? before[0]
      : own.find((r) => sameCommit(commitOf(r), base.sha)) ?? own.find((r) => (at(r.git?.at) || at(r.startedAt)) <= at(base.at));
    l.info.split = split?.id ?? null;
    if (l.end?.how === 'merged') {
      const into = main.find((r) => r.id === l.end!.into)
        ?? [...good].reverse().find((r) => !didOf(r) && at(r.startedAt) >= at(l.end!.at) - SLACK_MS && older(r, recs[0]!) > 0);
      if (into) l.info.merge = into.id;
    }
  }

  // Lanes: a line covers the rows from where it begins to where it ends.
  const taken: [number, number][][] = [];
  const span = (l: Line): [number, number] => {
    const own = l.records.map((r) => rowOf.get(r.id)!);
    return [l.info.merge ? rowOf.get(l.info.merge)! : Math.min(...own), l.info.split ? rowOf.get(l.info.split)! : rows.length];
  };
  const byAge = (a: Line, b: Line) => span(b)[1] - span(a)[1] || span(b)[0] - span(a)[0];
  const used = new Set<number>();
  for (const l of [...lines.filter((x) => !x.end).sort(byAge), ...lines.filter((x) => x.end).sort(byAge)]) {
    const [top, bottom] = span(l);
    let lane = 1;
    while ((taken[lane] ?? []).some(([a, b]) => Math.max(a, top) < Math.min(b, bottom))) lane++;
    if (l.end) lane = Math.min(lane, LANES - 1);
    (taken[lane] ??= []).push([top, bottom]);
    l.info.lane = lane;
    l.info.color = pickColor(l.info.name!, used);
  }

  /** The newest successful build of each branch that could still be published. */
  const publishable = new Set(lines.filter((l) => !l.end && !l.fork).map((l) => newest(l.records).find((r) => r.ok)?.id));
  const canOf = (r: DeployRecord, key: string): GraphDeploy['can'] => {
    if (!r.ok) return undefined;
    if (key !== mainKey) {
      if (!input.followed || !publishable.has(r.id)) return undefined;
      // Something runs that no deploy here put there: any branch's build may take its place.
      if (!live) return input.version ? 'publish' : undefined;
      return at(r.startedAt) > live.at && !sameCommit(r.git?.sha, liveRec!.from?.sha) ? 'publish' : undefined;
    }
    if (!live) return undefined;
    // Since it was deployed a file was saved, or a deploy failed as it started: this puts it back.
    if (r.id === liveRec!.id) return r.version && input.version && r.version !== input.version ? 'revert' : undefined;
    const code = codeOf(r);
    if (!r.version || (code.version && code.version === live.version)) return undefined;
    return code.at > live.at ? 'publish' : 'revert';
  };

  return {
    ...(input.followed ? { followed: input.followed } : {}),
    ...(liveRec ? { live: { id: liveRec.id, ...(input.version ? { version: input.version } : {}) } } : {}),
    branches: [
      { key: mainKey, main: true, lane: 0, color: 0, state: 'main', ...(input.followed ? { name: input.followed } : {}) },
      ...lines.map((l) => l.info),
    ],
    deploys: rows.map(({ r, key, logs }) => {
      const can = canOf(r, key);
      const did = key === mainKey ? didOf(r) : undefined;
      const sha = commitOf(r);
      return {
        id: r.id, tub: logs, branch: key, at: r.startedAt,
        ...(r.finishedAt ? { ms: at(r.finishedAt) - at(r.startedAt) } : {}),
        state: !r.finishedAt ? 'running' : r.ok ? 'ok' : 'failed',
        title: r.code?.title ?? r.git?.subject ?? titleOf(r.message),
        ...(did ? { did } : {}),
        ...(r.by ? { by: r.by } : {}),
        ...(r.error ? { error: r.error } : {}),
        ...(r.version ? { version: r.version } : {}),
        ...(sha ? { sha } : {}),
        ...(r.id === liveRec?.id ? { live: true as const } : {}),
        ...(can ? { can } : {}),
        ...(r.from ? { from: r.from } : {}),
      };
    }),
  };
}
