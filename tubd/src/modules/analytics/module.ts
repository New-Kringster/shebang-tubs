// Visitor analytics: who visits the tubs' public addresses, from the tag their pages carry and from Caddy's access log.
import { defineModule, type VisitDesk } from 'tubd/module';
import { analyticsActions } from './actions.ts';
import { TubAnalytics } from './analytics.ts';

export default defineModule<TubAnalytics>({
  id: 'analytics',
  title: 'Visitor analytics',
  about: 'Track visitors, popular pages and events on your own machine',
  actions: analyticsActions,
  older: ['analytics.json', 'analytics.db', 'traffic.db'],
  async start(ctx) {
    const visits = ctx.use<VisitDesk>('visits');
    const analytics = new TubAnalytics({
      path: ctx.path, tubs: () => visits.tubs(), clientAddress: (req) => visits.clientAddress(req), trafficLog: visits.log, onTraffic: () => visits.rerouted(),
    });
    await analytics.init();
    ctx.onStop(() => analytics.close());
    ctx.onStop(visits.attach(analytics));
    // Caddy's log, counted every 10 seconds.
    ctx.every(10_000, () => analytics.ingest());
    ctx.every(10 * 60_000, () => analytics.tidy());
    void analytics.look().catch((err: Error) => ctx.log(err.message));
    return analytics;
  },
  losing: ({ counted }) => (counted ? `${counted} ${counted === 1 ? 'app' : 'apps'}` : undefined),
  without: 'will stop collecting new data, but you’ll keep past results.',
});
