import { app } from 'electron';
import { run } from './app.mjs';

if (!app.requestSingleInstanceLock()) app.quit();
else {
  const pairing = await import('../../setup/desktop.mjs').catch(() => null);
  const preferences = await (
    app.isPackaged ? import('../../preferences.mjs') : import('../../../shebang-services/src/tubs-preferences-client.mjs')
  ).catch(() => null);
  void run({ localServer: true, watchNearby: pairing?.watchNearby, begin: pairing?.begin, client: preferences?.createPreferencesClient });
}
