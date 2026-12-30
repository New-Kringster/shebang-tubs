// Alerts: what the core reports goes to the phone app's feed and to the owner's channels.
import path from 'node:path';
import { defineModule, type AlertDesk } from 'tubd/module';
import { alertActions } from './actions.ts';
import { Alerts } from './alerts.ts';

/** The core removes old images by itself. The limit is set with the alerts, and holds while they are off. */
export interface ImageCleanup { above(percent: number): Promise<void> }

export default defineModule<Alerts>({
  id: 'alerts',
  title: 'Alerts',
  about: 'Get notified when something goes wrong with your apps or server',
  actions: alertActions,
  older: ['alerts.json', 'alerts-log.json'],
  async start(ctx) {
    const cleanup = ctx.use<ImageCleanup>('image-cleanup');
    const alerts = new Alerts(path.dirname(ctx.path('alerts.json')), { cleanAbove: (percent) => cleanup.above(percent) });
    await alerts.start();
    ctx.onStop(() => alerts.close());
    // First out, so nothing new comes in while the last ones are sent.
    ctx.onStop(ctx.use<AlertDesk>('alert-desk').attach(alerts));
    return alerts;
  },
  losing: ({ channels }) => (channels ? `${channels} ${channels === 1 ? 'channel' : 'channels'}` : undefined),
  without: 'and your settings will stay saved, but you’ll stop getting alerts, even in the phone app.',
});
