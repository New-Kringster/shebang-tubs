import { actionsFor, s } from 'tubd/module';
import { FORMATS, type Alerts } from './alerts.ts';

const action = actionsFor<Alerts>();
export const alertActions = [
  action({
    id: 'alerts.get', method: 'GET', path: '/v1/alerts', group: 'read',
    title: 'Show alerts', doc: 'Alert settings (events on or off, quietMinutes, diskPercent, channels without their secrets), every event with its meaning, and the recent alerts, newest first.',
    input: { limit: s.opt(s.int('recent alerts to show, default 50', { min: 0, max: 200 })) },
    run: (i, _c, alerts) => alerts.get({ limit: i.limit ?? 50 }),
  }),
  action({
    id: 'alerts.set', method: 'PUT', path: '/v1/alerts', group: 'settings',
    title: 'Change alerts', done: 'Changed alerts',
    doc: 'events: {<event>: true|false} turns events on or off (deploy.done and images.pruned are off by default). quietMinutes: how long before an alert that keeps happening is sent again (default 60). diskPercent: disk.full above this (default 90). memoryPercent and memoryMinutes: tub.memory when a tub stays at that share of its memory limit that long (default 90 % for 5 minutes). pruneAbovePercent: above this share of the disk used, old images are removed by themselves (default 85; 0 never). expiryDays: expiry.soon this many days before (default 7).',
    input: {
      events: s.opt(s.obj('{<event>: true|false}')),
      quietMinutes: s.opt(s.int('minutes', { min: 1, max: 10080 })),
      diskPercent: s.opt(s.int('percent', { min: 50, max: 99 })),
      memoryPercent: s.opt(s.int('percent of the tub\'s memory limit', { min: 50, max: 100 })),
      memoryMinutes: s.opt(s.int('minutes', { min: 1, max: 60 })),
      pruneAbovePercent: s.opt(s.int('percent of the disk; 0 never', { min: 0, max: 99 })),
      expiryDays: s.opt(s.int('days', { min: 1, max: 60 })),
    },
    run: (i, _c, alerts) => {
      const { events, ...numbers } = i;
      return alerts.set({ ...(events ? { events: events as Record<string, boolean> } : {}), ...numbers });
    },
  }),
  action({
    id: 'alerts.channel.add', method: 'POST', path: '/v1/alerts/channels', group: 'settings',
    title: 'Add an alert channel', done: 'Added an alert channel',
    doc: 'Discord uses a native webhook URL. Telegram and Pushover take token and target. Email uses Resend and also needs from. Webhook format json (default) is signed: header x-tubs-signature is t=<unix>,sha256=<hex HMAC-SHA256 of "<t>.<body>"> with the secret in the reply, which is shown only now. format ntfy posts to an ntfy topic URL (https://ntfy.sh/<topic> pushes to a phone); slack posts {text} (Slack, Discord\'s /slack URL, Mattermost). events limits it to some events.',
    input: { url: s.opt(s.str('webhook, ntfy, Slack or Discord URL')), token: s.opt(s.str('Telegram bot token, Pushover application token or Resend API key')), target: s.opt(s.str('chat id, Pushover user key or recipient email')), from: s.opt(s.str('verified email sender')), format: s.opt(s.str('delivery format', { enum: FORMATS })), events: s.opt(s.strs('only these events')), name: s.opt(s.str('a name for it')) },
    run: (i, _c, alerts) => alerts.addChannel(i),
  }),
  action({
    id: 'alerts.channel.remove', method: 'DELETE', path: '/v1/alerts/channels/:id', group: 'settings',
    title: 'Stop sending alerts to channel {id}', done: 'Stopped sending alerts to channel {id}', doc: 'Removes a webhook channel.',
    input: { id: s.str('the channel') },
    run: async (i, _c, alerts) => {
      await alerts.removeChannel(i.id);
      return { removed: i.id };
    },
  }),
  action({
    id: 'alerts.channel.test', method: 'POST', path: '/v1/alerts/channels/:id/test', group: 'settings',
    title: 'Test alert channel {id}', done: 'Tested alert channel {id}', doc: 'Sends a test alert to one channel now: {at, ok, status?, error?}.',
    input: { id: s.str('the channel') },
    run: (i, _c, alerts) => alerts.test(i.id),
  }),
];
