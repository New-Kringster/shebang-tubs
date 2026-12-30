import { TubError, actionsFor, s } from 'tubd/module';
import type { TubAnalytics } from './analytics.ts';

const action = actionsFor<TubAnalytics>();
export const analyticsActions = [
  action({
    id: 'analytics.get', method: 'GET', path: '/v1/analytics', group: 'read',
    title: 'Show web analytics',
    doc: 'Web analytics: {mode: local|off (whether this machine counts the tag\'s pageviews and events), traffic (whether tubd\'s Caddy counts every request), tag, tubs: [{name, off, visitors24h?, pageviews24h?, requests24h?, trafficVisitors24h?}]}.',
    input: {},
    run: (_i, _c, a) => a.settings(),
  }),
  action({
    id: 'analytics.set', method: 'PUT', path: '/v1/analytics', group: 'settings',
    title: 'Change analytics', done: 'Changed analytics',
    doc: 'For every tub at once. mode: whether this machine counts the tag\'s pageviews and events (local or off). traffic: true puts tubd\'s Caddy in front of every tunnel and tubs.dev address and counts each request (traffic analytics); false sends them to the tubs straight.',
    input: { mode: s.opt(s.any('local or off')), traffic: s.opt(s.bool('count every request through tubd\'s Caddy')) },
    run: async (i, _c, a) => {
      if (i.mode === undefined && i.traffic === undefined) throw new TubError(400, 'give mode, traffic or both');
      if (i.traffic !== undefined) await a.setTraffic(i.traffic);
      return i.mode === undefined ? a.settings() : a.setMode(i.mode as never);
    },
  }),
  action({
    id: 'analytics.traffic', method: 'GET', path: '/v1/analytics/traffic', group: 'read',
    title: 'Show traffic across tubs',
    doc: 'The last 24 hours through tubd\'s Caddy: {traffic (on), series: requests and 5xx errors per hour, tubs: [{tub, requests, visitors, bytesOut, s5xx, bots}] busiest first}.',
    input: {},
    run: (_i, _c, a) => a.fleetTraffic(),
  }),
  action({
    id: 'analytics.totals', method: 'GET', path: '/v1/analytics/totals', group: 'read',
    title: 'Show total traffic and visitors',
    doc: 'Every tub together, deleted ones too, since this instance began counting: {since (first day, or null), bytesOut, visitors (null when nothing counts them), days: [{day, bytesOut, visitors}] for the last 30 days, UTC}. A visitor counts once a day for each tub.',
    input: {},
    run: (_i, _c, a) => a.totals(),
  }),
  action({
    id: 'tub.analytics', method: 'GET', path: '/v1/tubs/:name/analytics', group: 'read',
    title: 'Show {name}\'s analytics',
    doc: 'The tub\'s figures: the tag\'s (source local: visitors, pageviews, pages, referrers, events) at the top level, and traffic (every request through tubd\'s Caddy: requests, visitors, bandwidth, status codes, response times p50/p95/p99, paths, bots and AI agents). basis says which one the visitor figures come from: tag where the tub\'s pages carry it, else traffic.',
    input: { name: s.str('the tub'), range: s.opt(s.str('24h, 7d, 30d or 90d', { enum: ['24h', '7d', '30d', '90d'] as const })), tz: s.opt(s.str('minutes east of UTC')) },
    run: (i, _c, a) => {
      const q = new URLSearchParams();
      if (i.range) q.set('range', i.range);
      if (i.tz) q.set('tz', i.tz);
      return a.report(i.name, q);
    },
  }),
  action({
    id: 'tub.analytics.set', method: 'PUT', path: '/v1/tubs/:name/analytics', group: 'apps',
    title: '{off?Turn off:Turn on} {name}\'s analytics', done: '{off?Turned off:Turned on} {name}\'s analytics',
    doc: 'off: true stops counting the tub\'s visits; what was counted stays.',
    input: { name: s.str('the tub'), off: s.bool('off or on') },
    run: (i, _c, a) => a.setTubOff(i.name, i.off),
  }),
];
