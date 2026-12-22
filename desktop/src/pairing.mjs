import { randomBytes } from 'node:crypto';
import { check, Notice } from './common.mjs';

export class Pairing {
  constructor(begin, copy, changed) {
    this.begin = begin;
    this.copy = copy;
    this.changed = changed;
  }

  view() {
    const p = this.pending;
    if (!p) return null;
    const { source, mode, state, label, address, saved, preferences } = p;
    const command = ['waiting', 'found'].includes(state) ? p.handle?.command : undefined;
    const expiresAt = command && Number.isSafeInteger(p.handle.expiresAt) ? p.handle.expiresAt : undefined;
    return { source, mode, state, label, address, pinned: !!p.pinned, command, expiresAt, saved, preferences };
  }

  async start({ source = 'desktop', mode }, preferences, account, servicesUrl, candidate) {
    check(this.begin, 'The setup adapter is unavailable in this build. Use local setup or add an existing machine.');
    check(mode === 'local' || (mode === 'connect' && account?.accessToken), 'Sign in to use Shebang Connect.');
    check(!this.pending && ['desktop', 'website'].includes(source));
    const p = (this.pending = { source, mode, preferences, pinned: !!candidate, state: 'waiting' });
    const onState = (event) => {
      if (this.pending !== p) return;
      if (p.state === 'finishing' && ['expired', 'error', 'cancelled'].includes(event?.state)) {
        p.ended = event.state;
        return;
      }
      if (!['waiting', 'found', 'paired'].includes(p.state)) return;
      if (!['waiting', 'found', 'paired', 'expired', 'cancelled', 'error'].includes(event?.state)) return;
      if (p.state === 'paired' && !['expired', 'cancelled', 'error'].includes(event.state)) return;
      if (source === 'website' && event.state === 'paired' && !p.confirming) return;
      p.state = event.state;
      if (['cancelled', 'error', 'expired'].includes(p.state)) {
        p.password = undefined;
        p.saved = false;
      }
      // Never relay arbitrary server messages, URLs with credentials or handles.
      if (typeof event.label === 'string') p.label = event.label.slice(0, 80);
      if (typeof event.address === 'string' && /^[a-zA-Z0-9.:[\]%-]{1,255}$/.test(event.address)) p.address = event.address;
      if (p.state === 'paired') p.password = randomBytes(24).toString('base64url');
      if (p.handle) this.changed();
    };
    try {
      const handle = await this.begin({
        source,
        mode,
        onState,
        ...(candidate ? { candidate } : {}),
        ...(mode === 'connect' ? { accessToken: account.authorize ? await account.authorize() : account.accessToken, servicesUrl } : {}),
      });
      if (this.pending !== p) return await handle.cancel();
      p.handle = handle;
      check(source === 'website' ? !handle.command : typeof handle.command === 'string' && handle.command.length);
    } catch {
      if (this.pending === p) await this.cancel();
      throw new Notice('Couldn’t start setup. Check the adapter and connection or use local setup.');
    }
  }

  async match(method, value) {
    const p = this.pending;
    check(p?.handle && ['waiting', 'found'].includes(p.state) && typeof value === 'string');
    if (method === 'code') {
      check(p.source === 'website' && /^\d{4}[ -]?\d{4}$/.test(value), 'Enter all eight digits.');
      check(p.mode === 'connect' || p.state === 'found', 'Wait for discovery or enter the private address first.');
      p.confirming = true;
      try {
        await p.handle.enterCode(value.replace(/\D/g, ''));
      } catch {
        p.confirming = false;
        throw new Notice('Couldn’t confirm this machine. Check the eight digits on the server. Each installation allows five attempts.');
      }
    } else {
      check(
        method === 'address' && /^[\w.:[\]%-]{1,255}$/.test(value),
        'Use the address and port printed by the installer.',
      );
      try {
        await p.handle.connectAddress(value);
      } catch {
        throw new Notice('Couldn’t verify this machine. Check the installer’s address and port.');
      }
    }
  }

  copySecret(which) {
    const p = this.pending;
    if (which === 'command') {
      check(this.view()?.command);
      this.copy(p.handle.command);
    } else {
      check(which === 'password' && p?.state === 'paired' && p.password);
      this.copy(p.password);
      p.saved = true;
    }
  }

  async finish({ name, username, confirmed, domain, role, invitation }, approval) {
    const p = this.pending;
    check(p?.state === 'paired' && p.saved && confirmed === true, 'Save your new password first.');
    check(
      typeof name === 'string' &&
        typeof username === 'string' &&
        /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name) &&
        /^[a-zA-Z0-9_.@-]{1,64}$/.test(username),
      'Check the machine name and username.',
    );
    check(typeof p.handle.finish === 'function', 'The setup adapter cannot confirm ownership. Use local setup.');
    check(role === undefined || role === 'leader' || role === 'node');
    if (invitation) check(!approval && typeof invitation === 'string' && invitation.length <= 512 &&
      /^https:\/\/[^/#?@\s]+\/#tub-leader=[\w-]{43}(&standby=1)?$/.test(invitation) &&
      (role === 'node' || invitation.endsWith('&standby=1')), 'Use the private invitation for this role.');
    const preferences = { ...p.preferences };
    if (domain === '') delete preferences.webChoice;
    else if (domain === 'own' || domain === 'none') preferences.webChoice = domain;
    p.state = 'finishing';
    try {
      const result = await p.handle.finish({ name, username, password: p.password,
        ...(role && { role, profile: { icon: 'server', color: '#2ec4b6' } }), ...(invitation && { invitation }),
        ...(approval ? { fleet: approval.permission } : {}) });
      check(result?.ready === true && this.pending === p);
      this.pending = null;
      const link = approval && result.directoryId === approval.id ? { remoteId: approval.id } :
        approval || invitation && !result.joined ? { connectIncomplete: true } : {};
      return { name: result.name || name, ...(role && { role, profile: { icon: 'server', color: '#2ec4b6' } }), preferences, address: p.address, ...link };
    } catch {
      p.state = p.ended || 'paired';
      throw new Notice(
        'The machine hasn’t confirmed setup. Keep your saved password and retry, or check the server console.',
      );
    }
  }

  async cancel() {
    const p = this.pending;
    check(p?.state !== 'finishing', 'Wait for the machine to confirm setup.');
    this.pending = null;
    await p?.handle?.cancel();
  }
}
