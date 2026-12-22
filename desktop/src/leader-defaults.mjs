import { check, post } from './common.mjs';
import { defaults, DefaultsSync } from './connect.mjs';

// This is a separate, owner-authenticated sync target. A node can serve
// its pinned local copy while it is reconnecting to its leader. Never
// substitute the Connect account or pass a bearer to a dashboard.
export function leaderDefaults(fleet, target, options, saved) {
  const { id, group } = target;
  const exchange = async (revision, preferences) => {
    const machine = fleet.row(id);
    check(machine.origin && machine.leader?.group === group && machine.direct && options.current(),
      'Open the selected fleet and sign in to sync.');
    const input = revision === undefined ? undefined : post({ group, defaults: { revision, preferences } });
    const result = await fleet.direct(machine, 'leader/defaults', input, 15000);
    if (result?.status === 'conflict') return { status: 'conflict' };
    check(result?.group === group && fleet.row(id).leader?.group === group &&
      Number.isSafeInteger(result.revision) && result.revision >= 0 &&
      (revision === undefined || result.revision === revision + 1), 'Check the selected leader before syncing.');
    return { status: 'ok', revision: result.revision,
      preferences: result.preferences === null ? null : defaults(result.preferences) };
  };
  return new DefaultsSync(undefined, () => ({
    get: () => exchange(),
    put: (revision, value) => exchange(revision, value),
    delete: revision => exchange(revision, null),
  }), undefined, options, saved);
}
