// App suites: which tubs' apps can recognise the same person, kept at the
// shebang account as the tub.yaml files say. Providers makes the calls and
// TubStore keeps the records.
import type { Providers } from './providers.ts';
import type { TubRecord } from './state.ts';

/** The account server's reasons for not changing a suite. */
export const SUITE_REFUSALS = ['no_owner', 'different_owner', 'turned_off_by_owner', 'in_another_suite'] as const;
/** 'unsupported': a server without the calls. 'unknown': it doesn't know the client that called, which was deleted. */
export type SuiteAnswer = 'ok' | 'unsupported' | 'unknown' | 'failed' | (typeof SUITE_REFUSALS)[number];
export interface SuiteView { name: string; on: boolean; apps: string[] }
/** The most a deploy waits for all its suite calls together. */
export const SUITE_TIMEOUT = 20_000;

/** What a deploy says about a suite that is not as its tub.yaml asks. */
export function suiteNote(answer: SuiteAnswer, suite: string): string | undefined {
  switch (answer) {
    case 'turned_off_by_owner': return `Suite "${suite}" is off. Its owner turned it off at auth.shebang.pro/account.`;
    case 'no_owner': return `Suite "${suite}" needs Shebang services connected in Settings.`;
    case 'different_owner': return `Suite "${suite}" needs all its tubs to have the same owner. Deploy each one again with Shebang services connected in Settings.`;
    case 'in_another_suite': return `Suite "${suite}" can't take a tub whose app is in another suite. Take it out of that suite first.`;
    case 'unknown':
    case 'failed': return `Suite "${suite}" couldn't be updated. The next deploy tries again.`;
    default: return undefined;
  }
}

/** `wants`: the suite its tub.yaml names. `id`: its sign-in client. `client`: the same with its secret, when it can call. */
export interface SuiteTub {
  name: string;
  rec: Pick<TubRecord, 'suite' | 'auth'>;
  wants?: string;
  id?: string;
  client?: { id: string; secret: string };
}

/**
 * Makes the suites at the shebang account match what the tubs want, for the
 * suites `name` joins, stays in or leaves, once it is deployed or deleted.
 * `tubs` are those that name a suite or are recorded in one. Changes their
 * records; the caller saves them.
 *
 * Who calls. A PUT replaces the suite its caller is in, or makes one when it
 * is in none, so the wrong caller changes the wrong suite.
 *  1. While the records say every suite is as tub.yaml asks, nothing is sent:
 *     the owner's "off" stays. Something else to do, and each tub first asks
 *     (GET) which suite it is in. A record can be wrong: the owner releases an
 *     app, a client is deleted, an answer is lost. Tubs that are told of the
 *     same apps are in one suite. A client the server doesn't know is left out.
 *  2. Leaving comes first, called by a tub that stays, naming those that stay.
 *     When nobody stays and others are still in it, the tub itself calls with
 *     only itself, which puts the others out. If this fails, no tub of that
 *     suite is named in another one or turns it off in this deploy.
 *  3. Then a tub in the suite names everyone who should be. When none is, one
 *     whose old suite nobody stays in calls, so the server renames that suite
 *     and its people keep their suite_id; otherwise the tub itself.
 *  4. A tub that drops its `suite` turns off the one it is in by then, if any.
 *     The last tub that is deleted doesn't: its app may have moved to another
 *     instance.
 *  5. Only what the server confirmed is recorded, so what was refused or
 *     failed is asked again at the next deploy of a tub in it.
 */
export async function syncSuites(
  name: string,
  tubs: SuiteTub[],
  account: Pick<Providers, 'syncSuite' | 'viewSuite'>,
  /** connected: to Shebang services. recordedNow: this deploy recorded who owns the tub's app. */
  o: { connected?: boolean; recordedNow?: boolean } = {},
): Promise<{ notes: string[]; changed: boolean }> {
  const notes = new Set<string>();
  const note = (n: string | undefined) => void (n && notes.add(n));
  let changed = false;
  const done = () => ({ notes: [...notes], changed });
  const signal = AbortSignal.timeout(SUITE_TIMEOUT);
  const namesOf = (list: Iterable<SuiteTub>) => [...list].map((t) => t.name).sort();
  const record = (t: SuiteTub, suite: TubRecord['suite']) => {
    if (suite) t.rec.suite = suite;
    else delete t.rec.suite;
    changed = true;
  };

  const me = tubs.find((t) => t.name === name);
  const goal = me?.wants;
  const joining = () => tubs.filter((t) => goal !== undefined && t.wants === goal && t.id);
  const settled = (list: SuiteTub[]) => {
    const names = namesOf(list).join();
    return list.every(({ rec: { suite } }) => suite && !suite.unsure && suite.name === goal && suite.tubs.join() === names);
  };
  if (goal !== undefined && !me!.id) note(`Suite "${goal}" gets this tub at its first deploy with a public address.`);
  const mention = tubs.filter((t) => t.rec.suite?.tubs.includes(name) && t.rec.suite.name !== goal);
  if (settled(joining()) && !mention.length) return done();
  const about = goal ?? mention[0]!.rec.suite!.name;

  // Which suite each tub is in now. One object per suite; `size` counts apps that aren't these tubs' too.
  type Suite = { name: string; size: number };
  const at = new Map<SuiteTub, Suite>();
  const inIt = (s: Suite | undefined) => tubs.filter((t) => s && at.get(t) === s);
  const views = await Promise.all(tubs.map(async (t) => ({ t, ...(t.client ? await account.viewSuite(t.client, signal) : { answer: undefined, suite: undefined }) })));
  if (views.some((v) => v.answer === 'unsupported')) return done();
  const byApps = new Map<string, Suite>();
  for (const { t, answer, suite } of views) {
    if (answer === undefined) continue;
    if (answer === 'unknown') {
      if (t === me && goal !== undefined) note(suiteNote(answer, goal));
      delete t.id;
      delete t.client;
    } else if (answer !== 'ok') {
      note(suiteNote('failed', about));
      return done();
    }
    if (suite) {
      const key = suite.apps.join();
      if (!byApps.has(key)) byApps.set(key, { name: suite.name, size: suite.apps.length });
      at.set(t, byApps.get(key)!);
    } else if (t.rec.suite) record(t, undefined);
  }
  // One without its secret can't ask: it is where the others its record names are.
  for (const t of tubs.filter((x) => x.id && !x.client && x.rec.suite)) {
    const mate = tubs.find((x) => x.client && t.rec.suite!.tubs.includes(x.name) && at.get(x)?.name === t.rec.suite!.name);
    if (mate) at.set(t, at.get(mate)!);
  }

  const put = async (by: SuiteTub | undefined, suite: string, members: SuiteTub[]): Promise<boolean> => {
    if (!by?.client) return note(suiteNote('failed', suite)), false;
    const from = at.get(by);
    const touched = new Set([...members, ...inIt(from)]);
    const { answer, note: why } = await account.syncSuite(by.client, suite, members.filter((t) => t !== by).map((t) => t.id!), signal);
    if (answer === 'ok') {
      const now = { name: suite, size: members.length };
      for (const t of touched) {
        const stays = members.includes(t);
        record(t, stays ? { name: suite, tubs: namesOf(members) } : undefined);
        if (stays) at.set(t, now);
        else at.delete(t);
      }
      return true;
    }
    // Made or not: each of them looks again at its next deploy.
    if (answer === 'failed' || answer === 'unknown') for (const t of touched) record(t, { name: suite, tubs: namesOf(touched), unsure: true });
    // Released since it was recorded: the next deploy records it again. A result from this deploy stands.
    const again = (t: SuiteTub) => {
      if (t.rec.auth?.owner !== 'recorded' || (t === me && o.recordedNow)) return;
      delete t.rec.auth.owner;
      changed = true;
    };
    if (answer === 'no_owner') again(by);
    if (answer === 'different_owner') {
      // Apps in one suite have one owner, so it is one that isn't in it yet. When one has no result, that explains it.
      const maybe = members.filter((t) => !from || at.get(t) !== from);
      const missing = maybe.some((t) => !t.rec.auth?.owner);
      for (const t of maybe) if (t === me || !missing) again(t);
    }
    if (answer === 'no_owner' && o.connected) note(`Suite "${suite}" is waiting for ${by.name}. Deploy ${by.name} again.`);
    else if (answer === 'turned_off_by_owner') note(suiteNote(answer, from?.name ?? suite)); // the name its owner sees
    else note(why);
    return false;
  };

  const staying = (s: Suite) => (s.name === goal ? [] : inIt(s).filter((t) => t.wants === s.name && t.id));
  /** Whether tubd made it, or everyone in it is a tub: not one that an agent made with other apps. */
  const ours = (s: Suite) => inIt(s).some((t) => t.rec.suite) || inIt(s).length === s.size;
  const first = (list: SuiteTub[]) => list.filter((t) => t.client).sort((a, b) => Number(b === me) - Number(a === me))[0];
  const joiners = joining();

  // The suite the goal is made from: the one with its name and most of its tubs, or one nobody stays in.
  const rank = (s: Suite) => (s.name === goal ? 1000 : 0) + inIt(s).filter((t) => joiners.includes(t)).length;
  const home = [...new Set(joiners.flatMap((t) => at.get(t) ?? []))].filter((s) => ours(s) && !staying(s).length).sort((a, b) => rank(b) - rank(a))[0];

  const stuck = new Set<Suite>();
  for (const s of new Set([...(me ? [me] : []), ...joiners, ...mention].flatMap((t) => at.get(t) ?? []))) {
    if (s === home) continue;
    const stay = staying(s);
    if (stay.length) {
      if (s.size > stay.length) {
        if (!(await put(first(stay), s.name, stay))) stuck.add(s);
      } else if (!stay.some((t) => !t.rec.suite || t.rec.suite.unsure)) {
        for (const t of stay) record(t, { name: s.name, tubs: namesOf(stay) }); // the one that left is out already
      }
    } else {
      const mover = first(inIt(s).filter((t) => joiners.includes(t)));
      if (mover && s.size > 1 && ours(s) && !(await put(mover, s.name, [mover]))) stuck.add(s);
    }
  }
  const free = (t: SuiteTub) => !at.has(t) || !stuck.has(at.get(t)!);

  if (goal !== undefined) {
    const members = joiners.filter(free);
    if (settled(members)) return done();
    // Not from a suite made elsewhere while another can: its call would change that one.
    const alone = members.filter((t) => !at.has(t));
    await put(first(home ? inIt(home).filter((t) => members.includes(t)) : alone.length ? alone : members), goal, members);
  } else if (me?.rec.suite && free(me)) {
    const s = at.get(me);
    if (!s || !me.client) record(me, undefined);
    else if (s.size === 1 || (await put(me, s.name, [me]))) {
      const { answer } = await account.syncSuite(me.client, undefined, [], signal);
      if (answer === 'ok') record(me, undefined);
      else {
        record(me, { ...me.rec.suite, unsure: true });
        note(suiteNote(answer, s.name));
      }
    }
  }
  return done();
}
