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
    case 'no_owner': return `Connect Shebang services in Settings for suite "${suite}", then deploy its tubs again.`;
    case 'different_owner': return `All tubs in suite "${suite}" must have the same owner. If another shebang account owns one of their apps, that account must first release it at auth.shebang.pro/account. Then deploy each tub again with Shebang services connected in Settings.`;
    case 'in_another_suite': return `Suite "${suite}" can't take a tub whose app is in another suite. Take it out of that suite first.`;
    case 'failed': return `Couldn't update suite "${suite}". The next deploy will try again.`;
    default: return undefined;
  }
}
/** For a tub that drops its suite while its app is in one tubd didn't make. */
const leftNote = (tub: string, suite: string) => `Left "${tub}" in suite "${suite}" because it was set up outside Tubs. Its owner can turn it off at auth.shebang.pro/account.`;
/** For 'unknown', after a deploy or as what stops one or an address change. Waiting doesn't help: only a new client does, which is a new app. */
export const unknownNote = (tub: string) => `The shebang account no longer knows the sign-in for ${tub}, so nobody can sign in. Remove auth from tub.yaml and deploy, then put it back and deploy again. People may then get new IDs in ${tub}.`;

/** Whether the owner result is about the client the tub signs in with now. An older tubd copies it to a new client, or saved no client with it. */
export const ownerKnown = (auth: TubRecord['auth']): boolean => !!auth?.owner && auth.ownerOf === auth.client;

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
 *     A tub and its copy (import --name) are one app with two clients, so a
 *     suite can list fewer apps than it has tubs, and an app leaves only when
 *     none of its tubs stays.
 *  2. Leaving comes first, called by a tub that stays, naming those that stay.
 *     When nobody stays and others are still in it, the tub itself calls with
 *     only itself, which puts the others out. If this fails, no tub of that
 *     suite is named in another one or turns it off in this deploy. Nor is one
 *     that is still in it afterwards, because its copy stays.
 *  3. Then a tub in the suite names everyone who should be. When none is, one
 *     whose old suite nobody stays in calls, and the server renames that suite;
 *     otherwise the tub itself, which makes a new one. So people keep their
 *     suite_id only when a suite of one app gets a new name. Tubs are deployed
 *     one at a time: of two or more, the first leaves for a new suite with new
 *     suite_ids, the others follow, and the old suite ends.
 *  4. A tub that drops its `suite` turns off the one it is in by then, if any.
 *     The last tub that is deleted doesn't: its app may have moved to another
 *     instance.
 *  5. A suite made elsewhere is never changed, so a tub in it never calls. It
 *     is tubd's only by a record with its name, or when each app in it is a
 *     tub's. Suites have no other identity here: one with the same name counts.
 *  6. Only what the server confirmed is recorded, so what was refused or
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
  if (goal !== undefined && !me!.id) note(`This tub will join suite "${goal}" the first time you deploy it with a public address.`);
  const mention = tubs.filter((t) => t.rec.suite?.tubs.includes(name) && t.rec.suite.name !== goal);
  if (settled(joining()) && !mention.length) return done();
  const about = goal ?? mention[0]!.rec.suite!.name;

  // Which suite each tub is in now. One object per suite; `apps` has a client of each app in it, also of apps that aren't these tubs'.
  type Suite = { name: string; apps: string[] };
  const at = new Map<SuiteTub, Suite>();
  const inIt = (s: Suite | undefined) => tubs.filter((t) => s && at.get(t) === s);
  const views = await Promise.all(tubs.map(async (t) => ({ t, ...(t.client ? await account.viewSuite(t.client, signal) : { answer: undefined, suite: undefined }) })));
  if (views.some((v) => v.answer === 'unsupported')) return done();
  const byApps = new Map<string, Suite>();
  for (const { t, answer, suite } of views) {
    if (answer === undefined) continue;
    if (answer === 'unknown') {
      if (t === me) note(unknownNote(t.name));
      delete t.id;
      delete t.client;
    } else if (answer !== 'ok') {
      note(suiteNote('failed', about));
      return done();
    }
    if (suite) {
      const key = suite.apps.join();
      if (!byApps.has(key)) byApps.set(key, { name: suite.name, apps: suite.apps });
      at.set(t, byApps.get(key)!);
    } else if (t.rec.suite) record(t, undefined);
  }
  // One without its secret can't ask: it is where the others its record names are.
  for (const t of tubs.filter((x) => (x.id || x.wants === undefined) && !x.client && x.rec.suite)) {
    const mate = tubs.find((x) => x.client && t.rec.suite!.tubs.includes(x.name) && at.get(x)?.name === t.rec.suite!.name);
    if (mate) at.set(t, at.get(mate)!);
  }

  /** Whether tubd made it. A record of another suite is no proof, nor is the number of tubs in it: a tub and its copy are one app. A suite of one app can only be the tub's that asked, also when it is listed by an older client. */
  const ours = (s: Suite) => inIt(s).some(({ rec: { suite } }) => suite && (suite.name === s.name || suite.was === s.name)) || s.apps.length === 1 || s.apps.every((a) => inIt(s).some((t) => t.id === a));

  const put = async (by: SuiteTub | undefined, suite: string, members: SuiteTub[]): Promise<boolean> => {
    if (!by?.client) return note(suiteNote('failed', suite)), false;
    const from = at.get(by);
    const touched = new Set([...members, ...inIt(from)]);
    const { answer, note: why } = await account.syncSuite(by.client, suite, members.filter((t) => t !== by).map((t) => t.id!), signal);
    if (answer === 'ok') {
      const now = { name: suite, apps: members.map((t) => t.id!) };
      for (const t of touched) {
        const stays = members.includes(t);
        // One left out may still be in it, when its copy is a member. That matters only if it is to join another.
        record(t, stays ? { name: suite, tubs: namesOf(members) } : t.wants === undefined ? undefined : { name: suite, tubs: namesOf([...members, t]), unsure: true });
        if (stays) at.set(t, now);
        else at.delete(t);
      }
      return true;
    }
    // Made or not: each of them looks again at its next deploy.
    if (answer === 'failed' || answer === 'unknown') {
      // Not one in a suite made elsewhere, which its record would claim. All are looked at before any record changes.
      const unclear = [...touched].map((t) => ({ t, s: at.get(t) })).filter(({ s }) => !s || ours(s));
      for (const { t, s } of unclear) record(t, { name: suite, tubs: namesOf(touched), unsure: true, ...(s && s.name !== suite ? { was: s.name } : {}) });
    }
    // Released or handed over since its owner was recorded: the next deploy records it again.
    const again = (t: SuiteTub) => {
      if (!t.rec.auth?.owner) return;
      delete t.rec.auth.owner;
      delete t.rec.auth.ownerOf;
      changed = true;
    };
    if (answer === 'no_owner') again(by);
    if (answer === 'different_owner') {
      // Apps in one suite have one owner, so it is one that isn't in it yet. When one has no result, that explains it.
      const maybe = members.filter((t) => !from || at.get(t) !== from);
      const missing = maybe.some((t) => !ownerKnown(t.rec.auth));
      for (const t of maybe) if (t === me ? !o.recordedNow : !missing) again(t);
    }
    if (answer === 'no_owner' && o.connected) note(`Suite "${suite}" is waiting for ${by.name}. Deploy ${by.name} again.`);
    else if (answer === 'turned_off_by_owner') note(suiteNote(answer, from?.name ?? suite)); // the name its owner sees
    else if (answer === 'unknown') note(unknownNote(by.name));
    else note(why);
    return false;
  };

  const staying = (s: Suite) => (s.name === goal ? [] : inIt(s).filter((t) => t.wants === s.name && t.id));
  const first = (list: SuiteTub[]) => list.filter((t) => t.client).sort((a, b) => Number(b === me) - Number(a === me))[0];
  const joiners = joining();

  // The suite the goal is made from: the one with its name and most of its tubs, or one nobody stays in.
  const rank = (s: Suite) => (s.name === goal ? 1000 : 0) + inIt(s).filter((t) => joiners.includes(t)).length;
  const home = [...new Set(joiners.flatMap((t) => at.get(t) ?? []))].filter((s) => ours(s) && !staying(s).length).sort((a, b) => rank(b) - rank(a))[0];

  const stuck = new Set<Suite>();
  for (const s of new Set([...(me ? [me] : []), ...joiners, ...mention].flatMap((t) => at.get(t) ?? []))) {
    if (s === home || !ours(s)) continue;
    const stay = staying(s);
    if (stay.length) {
      // Sure that only those that stay are in it: each is listed itself. One that isn't may be a copy, or have a newer client.
      if (s.apps.length !== stay.length || inIt(s).length > stay.length || !stay.every((t) => s.apps.includes(t.id!))) {
        const movers = inIt(s).filter((t) => joiners.includes(t));
        if (!(await put(first(stay), s.name, stay))) {
          stuck.add(s);
          continue;
        }
        for (const t of movers) {
          const { answer, suite } = t.client ? await account.viewSuite(t.client, signal) : { answer: 'ok', suite: undefined };
          if (answer === 'ok' && !suite) continue;
          // Its copy keeps the app in there: calling as this one would change that suite.
          note(suiteNote(answer === 'ok' ? 'in_another_suite' : 'failed', goal!));
          at.set(t, s);
          stuck.add(s);
        }
      } else if (!stay.some((t) => !t.rec.suite || t.rec.suite.unsure)) {
        for (const t of stay) record(t, { name: s.name, tubs: namesOf(stay) }); // the one that left is out already
      }
    } else {
      const mover = first(inIt(s).filter((t) => joiners.includes(t)));
      if (mover && s.apps.length > 1 && !(await put(mover, s.name, [mover]))) stuck.add(s);
    }
  }
  const free = (t: SuiteTub) => !at.has(t) || !stuck.has(at.get(t)!);

  if (goal !== undefined) {
    const members = joiners.filter(free);
    if (settled(members)) return done();
    const alone = members.filter((t) => !at.has(t));
    // Not from a suite made elsewhere: its call would change that one.
    const may = members.filter((t) => !at.has(t) || ours(at.get(t)!));
    if (members.length && !may.length) note(suiteNote('in_another_suite', goal));
    else await put(first(home ? inIt(home).filter((t) => members.includes(t)) : alone.length ? alone : may), goal, members);
  } else if (me?.rec.suite && free(me)) {
    const s = at.get(me);
    if (!me.client) {
      // It can't call without its secret, and may still be in a suite that is on.
      record(me, { ...me.rec.suite, unsure: true });
      note(suiteNote('failed', me.rec.suite.name));
    } else if (!s) record(me, undefined);
    else if (!ours(s)) {
      // It is out of the one tubd made, which is all that dropping its suite asks.
      record(me, undefined);
      note(leftNote(me.name, s.name));
    } else if (s.apps.length === 1 || (await put(me, s.name, [me]))) {
      const { answer } = await account.syncSuite(me.client, undefined, [], signal);
      // It is off for its copy too, which asks again if it comes back to this suite.
      for (const t of inIt(at.get(me))) if (t !== me && t.rec.suite) record(t, { ...t.rec.suite, unsure: true });
      if (answer === 'ok') record(me, undefined);
      else {
        record(me, { ...me.rec.suite, unsure: true });
        note(answer === 'unknown' ? unknownNote(me.name) : suiteNote(answer, s.name));
      }
    }
  }
  return done();
}
