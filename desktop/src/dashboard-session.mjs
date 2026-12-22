import { dashboardOrigin, request } from './common.mjs';

const day = 86400;

// Direct dashboards each have their own persistent browser partition. Only
// the foreground dashboard may extend its cookie, never a Fleet status poll.
export class DashboardSessions {
  constructor(send = request) {
    this.send = send;
    this.next = new WeakMap();
  }

  async read(jar, address, active) {
    const origin = dashboardOrigin(address);
    const name = new URL(origin).hostname.endsWith('.tubs.dev') ? '__Host-tubd_session' : 'tubd_session';
    const read = async () =>
      (await jar.get({ url: origin + '/v1/session', name })).find(
        c => c.httpOnly && c.hostOnly && c.path === '/' && (!name.startsWith('__Host-') || c.secure),
      );
    const cookie = await read();
    if (!cookie) return;
    const header = name + '=' + cookie.value;
    const now = Math.floor(Date.now() / 1000);
    if (cookie.expirationDate > now && cookie.expirationDate <= now + 29 * day && !(this.next.get(jar) > now) && active()) {
      this.next.set(jar, now + 300);
      // Renewal is optional. A temporarily offline or older controller
      // must not delay the current read or remove its working login.
      void this.renew(jar, origin, name, { ...cookie }, header, now, read, active).catch(() => {});
    }
    return header;
  }

  async renew(jar, origin, name, cookie, header, now, read, active) {
    const reply = await this.send(
      origin + '/v1/session/renew',
      {
        method: 'POST',
        headers: { cookie: header, 'x-tubd-csrf': '1' },
      },
      5000,
    );
    if (!reply.ok) {
      if (reply.status === 404 || reply.status === 405) this.next.set(jar, now + day);
      return;
    }
    const seconds = reply.data?.seconds;
    if (!Number.isInteger(seconds) || seconds <= 60 || seconds > 30 * day) return;
    this.next.set(jar, now + day);
    const expirationDate = now + seconds - 60;
    if (expirationDate <= cookie.expirationDate) return;
    // A server response may arrive after sign-out, removal or a new login.
    const current = await read();
    if (!active() || current?.value !== cookie.value || current.expirationDate !== cookie.expirationDate) return;
    await jar.set({
      url: origin,
      name,
      value: cookie.value,
      path: '/',
      httpOnly: true,
      secure: cookie.secure || origin.startsWith('https:'),
      sameSite: 'strict',
      expirationDate,
    });
    await jar.flushStore();
  }
}
