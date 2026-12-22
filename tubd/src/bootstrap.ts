// Opt-in only for fresh installations made by setup/install.mjs. Expiry must
// lock first claim, even across restarts. Only a local operator can renew it.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { isRole, profile } from './fleet-data.ts';
import { TubError } from './errors.ts';
import { LABEL_RE, normalName } from './names.ts';
import { localUI } from './remote-ui.ts';
import type { HandlerDeps } from './api.ts';

export class Bootstrap {
  private file: string;
  protected = false;
  constructor(dir: string) {
    this.file = path.join(dir, 'installer.json');
  }
  async init() {
    try {
      await readFile(this.file);
      this.protected = true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }

  private async live() {
    const state = JSON.parse(await readFile(this.file, 'utf8'));
    if (!Number.isSafeInteger(state.until) || state.until <= Date.now() || !/^[a-f0-9]{64}$/.test(state.installer)) return;
    try {
      await stat(this.file + '.' + state.installer + '.cancelled');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return state;
      throw e;
    }
  }

  async cancel(proof: string) {
    const id = createHash('sha256').update(proof).digest('hex');
    await writeFile(this.file + '.' + id + '.cancelled', '', { mode: 0o600 });
  }

  async browserAvailable() {
    return !!(await this.live())?.link;
  }

  // Exclusive creates share one five-try budget across browser, direct and
  // Connect and survive a tubd restart. A new installation proof rotates it.
  async attempt(kind: 'link' | 'installer', proof: string) {
    const state = await this.live();
    if (!state?.link || !this.matches(state[kind], proof)) return false;
    for (let n = 0; n < 5; n++) {
      try {
        await writeFile(this.file + '.' + state.installer + '.' + n, '', { flag: 'wx', mode: 0o600 });
        return true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
    throw new TubError(429, 'Too many attempts. Request a fresh link on the server.');
  }

  async confirm(proof: string, code: string) {
    if (!/^\d{8}$/.test(code) || !await this.attempt('link', proof)) return;
    const token = createHash('sha256').update(proof + code).digest('base64url');
    if (await this.allows('browser', token)) return token;
  }

  async allows(kind: 'browser' | 'installer' | 'link', proof?: string) {
    return this.protected && this.matches((await this.live())?.[kind], proof);
  }

  private matches(digest?: string, proof?: string) {
    if (!proof || !/^[\w-]{43}$/.test(proof)) return false;
    const expected = Buffer.from(digest ?? '', 'hex');
    return expected.length === 32 && timingSafeEqual(expected, createHash('sha256').update(proof).digest());
  }
}

export function privateHost(req: IncomingMessage) {
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(req.headers.host ?? '') &&
    !Object.keys(req.headers).some(h => /^(forwarded$|x-forwarded-|cf-connecting-ip$|x-real-ip$)/.test(h));
}

// A fragment never reaches access logs. Strip it from history before asking
// for a short-lived, HttpOnly cookie, then use the ordinary dashboard wizard.
export function browserLink(res: ServerResponse) {
  const nonce = randomBytes(16).toString('hex');
  const { css, header } = localUI();
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'content-security-policy': `default-src 'none'; img-src data:; font-src data:; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
  });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark">
    <title>Confirm installation · Tubs</title><link rel="icon" href="data:,">
    <style nonce="${nonce}">${css}
      .admin-input { position: relative; display: flex; align-items: center; color: var(--ink-3); }
      .admin-input .icon { position: absolute; left: 16px; pointer-events: none; }
      .admin-input:focus-within .icon { color: #9cc9ff; }
      .admin-input input { padding-left: 46px; border-radius: 14px; font-family: var(--font-mono); letter-spacing: .12em; }
      .admin-input input::placeholder { color: #999da2; }
      .actions .icon { transform: rotate(180deg); }
    </style></head>
    <body class="onboarding"><main><section class="setup-shell setup-admin">${header}
    <form class="setup-page">
      <h1>Confirm this installation</h1>
      <p>Enter the eight-digit code shown on your server.</p>
      <label class="admin-field" for="code">Setup code
        <span class="admin-input">
          <svg class="icon" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>
          </svg>
          <input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="9" required placeholder="0000 0000" aria-describedby="error">
        </span>
      </label>
      <div class="actions"><button class="btn btn-primary">Continue
        <svg class="icon" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M19 12H5M12 19l-7-7 7-7"/>
        </svg>
      </button></div>
      <div class="notice" data-tone="bad" role="alert" id="error"></div>
    </form></section></main>
    <script nonce="${nonce}">
      const proof = location.hash.slice(1), field = document.querySelector('input'), error = document.querySelector('[role=alert]');
      history.replaceState(null, '', '/_setup');
      function retry(message) {
        error.textContent = message;
        field.setAttribute('aria-invalid', 'true');
        field.focus();
        field.select();
      }
      document.querySelector('form').onsubmit = async e => {
        e.preventDefault();
        const code = field.value.replace(/[ -]/g,'');
        if (!/^[0-9]{8}$/.test(code)) return retry('Enter all eight digits.');
        field.removeAttribute('aria-invalid');
        error.textContent = '';
        const button = document.querySelector('button');
        button.disabled = true;
        try {
          const r = await fetch('/v1/bootstrap/browser', {method:'POST', headers:{'x-tubd-csrf':'1'}, body:JSON.stringify({proof,code})});
          if (r.ok) return location.replace('/');
          if (r.status === 429) error.textContent = 'Too many attempts. Request a fresh link on the server.';
          else retry('Check the code or request a fresh link on the server.');
        } catch { error.textContent = 'Could not reach the server. Try again.'; }
        button.disabled = false;
      };
    </script></body></html>`);
}

// The installer can only finish first run, without minting a dashboard
// session. If a later write fails, the new owner signs in to resume the wizard.
export async function finishBootstrap(d: HandlerDeps, b: Record<string, unknown>) {
  if (typeof b.name !== 'string' || !LABEL_RE.test(normalName(b.name)) ||
      typeof b.username !== 'string' || typeof b.password !== 'string') throw new TubError(400, 'Check your machine name, username and password.');
  if (b.role !== undefined && !isRole(b.role)) throw new TubError(400, 'Choose a fleet role.');
  if (b.profile !== undefined && !profile(b.profile)) throw new TubError(400, 'Check the device icon.');
  if (b.invitation !== undefined && (typeof b.invitation !== 'string' || b.invitation.length > 512 || b.fleet))
    throw new TubError(400, 'Choose a single fleet connection.');
  await d.auth.createPasswordOwner(b.username, b.password);
  const { name } = await d.store.renameInstance(b.name);
  if (isRole(b.role)) await d.settings?.setRole?.(b.role);
  if (b.profile) await d.settings?.setProfile?.(profile(b.profile));
  // Otherwise the pre-consent migration would infer agreement on next boot.
  await d.store.setServicesConsent(false);
  await d.onboarding.finish();
  if (b.invitation) {
    const joined = !!d.fleetLeader && await d.fleetLeader.change({ action: 'join', role: b.role ?? 'node', invitation: b.invitation })
      .then(() => true, () => false);
    return { ready: true, name, username: d.auth.username, joined };
  }
  if (b.fleet) {
    // Ownership already succeeded. A Connect outage must not trap the
    // user in a half-finished wizard or cause a second ownership attempt.
    try {
      const input = b.fleet as Record<string, unknown>;
      if (d.remoteDashboard && (input.scope === 'manage' || input.scope === 'show')) {
        const result = await d.remoteDashboard.connect(input);
        if (result.connected && result.id) return { ready: true, name, username: d.auth.username, directoryId: result.id };
      }
    } catch { /* finish locally; the owner can reconnect in Settings */ }
  }
  return { ready: true, name, username: d.auth.username };
}
