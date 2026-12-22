// The store's side of machine-view.mjs, for a view that travels through
// Shebang Connect. Only the read paths a view needs exist here: this is not a
// way to call the API.
import type { Activity } from './activity.ts';
import { buildView, type MachineView, type ViewQuery } from './machine-view.mjs';
import type { TubStore } from './store.ts';

type Source = Pick<TubStore, 'list' | 'get' | 'stats' | 'usage' | 'logs'>;

export function viewSource(store: Source, activity: Pick<Activity, 'since'>) {
  // Docker takes a second or two to answer. Several windows share one reading.
  const recent = new Map<string, { at: number; value: Promise<MachineView> }>();
  const read = async (p: string): Promise<unknown> => {
    const url = new URL(p, 'http://tubd/');
    const q = url.searchParams;
    const [root, name, what] = url.pathname.slice(1).split('/');
    if (root === 'activity') return activity.since(0, 500).filter(r => !q.has('tub') || r.tub === q.get('tub'));
    if (root === 'stats') return store.stats();
    if (root === 'metrics') return store.usage(null, q.get('range') ?? undefined);
    if (root !== 'tubs') throw new Error('Unknown view.');
    if (!name) return store.list();
    if (!what) return store.get(name);
    if (what === 'stats') return store.stats(name);
    if (what === 'metrics') return store.usage(name, q.get('range') ?? undefined);
    if (what === 'logs') return store.logs(name, q.get('service') ?? undefined, 300);
    throw new Error('Unknown view.');
  };
  return (query: ViewQuery): Promise<MachineView> => {
    const key = JSON.stringify(query);
    const now = Date.now();
    for (const [k, r] of recent) if (r.at < now - 2000) recent.delete(k);
    const hit = recent.get(key);
    if (hit) return hit.value;
    const value = buildView(query, read);
    recent.set(key, { at: now, value });
    value.catch(() => recent.delete(key));
    return value;
  };
}
