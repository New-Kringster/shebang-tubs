// @ts-check
// shebang tubs dashboard. Plain browser JavaScript, no build step; typechecked
// with `npx tsc -p web`. All text from the API goes in through textContent
// (the h() helper), never innerHTML.

/**
 * @typedef {{ service: string, state: string, health: string, exitCode: number }} Service
 * @typedef {{ name: string, port?: number, url?: string, domain?: string, publicUrl?: string, authProvider?: string, authClaimable?: boolean, createdAt: string, services: Service[], activity?: string }} Tub
 * @typedef {{ id: 'sherlock' | 'clerk' | 'auth0', enabled: boolean, detail?: string, shared?: boolean, env: string[], guide: string }} Provider
 * @typedef {{ default: string, providers: Provider[], usedBy: Record<string, string[] | undefined> }} Providers
 * @typedef {{ connected: boolean, url: string, email?: string, tier?: string, services: { id: 'mqtt' | 'turn', env: string[], guide: string }[], appEnv: string[] }} ShebangServicesStatus
 * @typedef {{ enabled: boolean, connect: boolean, via?: 'login' | 'sign-in' | 'token', login?: { state: 'waiting' | 'setting-up' | 'failed', url?: string, error?: string }, zones?: string[], domain?: string, tunnelName?: string, status?: string, connections?: number, connector?: string, error?: string }} Tunnel
 * @typedef {{ state: 'idle' | 'waiting' | 'connected' | 'failed', url?: string, code?: string, error?: string }} Auth0Connect
 * @typedef {{ level: string, service?: string, message: string }} Issue
 * @typedef {{ version: string, hostAddress: string, portRange: [number, number], onboarded: boolean }} Instance
 * @typedef {{ id: number, at: string, actor: 'owner' | 'agent', summary: string, tub?: string, ok: boolean, error?: string, ms: number }} Receipt
 * @typedef {{ password: boolean, sherlock: boolean }} Methods
 */

const TUB_NAME = /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/;
/** @type {Record<string, string>} */
const PROVIDER_NAMES = { sherlock: 'Sherlock (shebang accounts)', clerk: 'Clerk', auth0: 'Auth0' };
const POLL_MS = 5000;

// ---- API --------------------------------------------------------------------

class ApiError extends Error {
  /** @param {number} status @param {string} message @param {Issue[]} [issues] */
  constructor(status, message, issues) {
    super(message);
    this.status = status;
    this.issues = issues;
  }
}

/**
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 * @returns {Promise<any>}
 */
async function api(method, path, body) {
  /** @type {Record<string, string>} */
  const headers = { 'x-tubd-csrf': '1' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  // Every change prints a receipt, and the button that asked for it shows it is working.
  const what = method === 'GET' ? undefined : describe(method, path.split('?')[0]);
  const slip = what ? printSlip(what) : undefined;
  const trigger = document.activeElement instanceof HTMLButtonElement ? document.activeElement : undefined;
  trigger?.setAttribute('aria-busy', 'true');
  try {
    const res = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = res.headers.get('content-type') ?? '';
    const data = type.includes('json') ? await res.json() : await res.text();
    if (!res.ok) {
      if (res.status === 401 && path !== '/v1/session') {
        slip?.remove();
        return void showSignIn();
      }
      throw new ApiError(res.status, (data && (data.message || data.error)) || `request failed (${res.status})`, data?.issues);
    }
    slip?.done(true);
    return data;
  } catch (err) {
    slip?.done(false, err instanceof Error ? err.message : String(err));
    throw err;
  } finally {
    trigger?.removeAttribute('aria-busy');
  }
}

/**
 * Words for a change, as tubd's receipts word it. Undefined for requests not
 * worth a slip (signing in, finishing a step the page reports itself).
 * @param {string} method @param {string} path
 * @returns {string | undefined}
 */
function describe(method, path) {
  const t = /^\/v1\/tubs\/([^/]+)(?:\/([a-z-]+))?$/.exec(path);
  if (t) {
    const name = decodeURIComponent(t[1]);
    /** @type {Record<string, string>} */
    const words = {
      'DELETE ': `Delete ${name}`,
      'POST start': `Start ${name}`,
      'POST stop': `Stop ${name}`,
      'POST export': `Export ${name}`,
      'PUT domain': `Make ${name} public`,
      'DELETE domain': `Make ${name} private`,
      'POST clerk-claim': `Check ${name}'s Clerk app`,
    };
    return words[`${method} ${t[2] ?? ''}`];
  }
  /** @type {Record<string, string>} */
  const words = {
    'PUT /v1/tunnel': 'Turn public addresses on',
    'DELETE /v1/tunnel': 'Turn public addresses off',
    'POST /v1/tunnel/login': 'Connect Cloudflare',
    'PUT /v1/auth-providers': 'Save sign-in providers',
    'POST /v1/auth-providers/auth0/connect': 'Connect Auth0',
    'POST /v1/services/connect': 'Connect shebang services',
    'DELETE /v1/services': 'Disconnect shebang services',
    'POST /v1/api-key/rotate': 'Replace the API key',
    'POST /v1/owner/password': 'Change the password',
    'POST /v1/owner/shebang/unlink': 'Unlink the shebang account',
    'POST /v1/setup': 'Create the owner account',
    'POST /v1/onboarding': 'Finish setup',
  };
  return words[`${method} ${path}`];
}

/**
 * Uploads a tub zip with progress. Resolves with the deploy result.
 * @param {string} name @param {File} file @param {string} passphrase
 * @param {(fraction: number) => void} onProgress
 * @returns {Promise<any>}
 */
function uploadTub(name, file, passphrase, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', `/v1/tubs/${encodeURIComponent(name)}`);
    xhr.setRequestHeader('x-tubd-csrf', '1');
    xhr.setRequestHeader('content-type', 'application/zip');
    if (passphrase) xhr.setRequestHeader('x-tub-passphrase', passphrase);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.upload.onload = () => onProgress(1);
    xhr.onerror = () => reject(new ApiError(0, 'the connection to tubd was lost'));
    xhr.onload = () => {
      let data;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = { error: xhr.responseText };
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new ApiError(xhr.status, data.message || data.error || `deploy failed (${xhr.status})`, data.issues));
    };
    xhr.send(file);
  });
}

// ---- DOM helpers ------------------------------------------------------------

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {Record<string, any>} [props]
 * @param {...any} children
 * @returns {HTMLElementTagNameMap[K]}
 */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    // Through the CSSOM: tubd's Content-Security-Policy refuses style attributes.
    else if (k === 'style') el.style.cssText = String(v);
    else if (k in el && typeof v !== 'string') /** @type {any} */ (el)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const main = /** @type {HTMLElement} */ (document.getElementById('main'));
const topbar = /** @type {HTMLElement} */ (document.querySelector('.topbar'));

/** @param {...Node} nodes */
function render(...nodes) {
  main.replaceChildren(...nodes);
}

// ---- Receipts -----------------------------------------------------------------

const slips = /** @type {HTMLElement} */ (document.getElementById('toasts'));
/** The last slip printed, so a message about the same action lands on it instead of on a new one. */
let lastSlip = /** @type {{ el: HTMLElement, at: number, ok?: boolean } | undefined} */ (undefined);

/** @param {Date} d */
const clock = (d) => d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
/** @param {number} ms */
const took = (ms) => (ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

/**
 * Prints a receipt slip for an action that is starting: a lit lamp, a running
 * clock, and a light scanning along the bottom until done() settles it.
 * @param {string} what
 * @param {{ who?: string }} [opts]
 */
function printSlip(what, opts = {}) {
  const began = Date.now();
  const lamp = h('span', { class: 'lamp', dataset: { tone: 'busy' } });
  const status = h('b', {}, 'working');
  const time = h('span', {}, '0.0 s');
  const bar = h('i');
  const el = h(
    'div',
    { class: 'slip', dataset: { tone: 'busy' }, role: 'status', title: 'Open receipts', onclick: () => openReceipts() },
    h('div', { class: 'head' }, lamp, h('span', { class: 'what' }, opts.who ? h('span', { class: 'who', dataset: { who: opts.who } }, opts.who) : null, what), h('span', { class: 'stamp' }, clock(new Date()))),
    h('div', { class: 'meta' }, status, time),
    h('div', { class: 'bar' }, bar),
  );
  slips.prepend(el);
  while (slips.children.length > 5) slips.lastElementChild?.remove();
  const tick = setInterval(() => (time.textContent = took(Date.now() - began)), 100);
  const entry = { el, at: Date.now(), ok: /** @type {boolean | undefined} */ (undefined) };
  lastSlip = entry;
  const tearOff = (/** @type {number} */ ms) =>
    setTimeout(() => {
      el.classList.add('out');
      el.addEventListener('animationend', () => el.remove(), { once: true });
    }, ms);
  return {
    /** @param {boolean} ok @param {string} [error] @param {number} [ms] */
    done(ok, error, ms) {
      clearInterval(tick);
      const ttl = ok ? 5000 : 12_000;
      el.dataset.tone = ok ? 'ok' : 'bad';
      lamp.dataset.tone = ok ? 'ok' : 'bad';
      el.style.setProperty('--ttl', `${ttl}ms`);
      status.textContent = ok ? 'done' : 'failed';
      time.textContent = took(ms ?? Date.now() - began);
      if (error) el.append(h('div', { class: 'err' }, error));
      entry.ok = ok;
      entry.at = Date.now();
      tearOff(ttl);
    },
    remove() {
      clearInterval(tick);
      el.remove();
    },
    /** @param {string} text */
    note(text) {
      el.append(h('div', { class: 'note' }, text));
    },
  };
}

// The flare: every press of a button lights it for a moment.
document.addEventListener('pointerdown', (e) => {
  const btn = e.target instanceof Element ? e.target.closest('.btn') : null;
  if (!btn || /** @type {HTMLButtonElement} */ (btn).disabled) return;
  const f = h('span', { class: 'flare', 'aria-hidden': 'true' });
  btn.append(f);
  f.addEventListener('animationend', () => f.remove(), { once: true });
});

// ---- The receipts drawer: everything done here, by you or an agent ----------

let lastSeen = Number(localStorage.getItem('tubd.receipts.seen') ?? 0);
let newestId = 0;
/** @type {Receipt[]} */
let receipts = [];
const unseen = /** @type {HTMLElement} */ (document.getElementById('unseen'));

/** @param {string} iso */
function ago(iso) {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return when(iso);
}

/** @param {Receipt} r */
function receiptRow(r) {
  return h(
    'div',
    { class: 'receipt' },
    h('span', { class: 'lamp', dataset: { tone: r.ok ? 'ok' : 'bad' } }),
    h('span', { class: 'what' }, h('span', { class: 'who', dataset: { who: r.actor } }, r.actor === 'agent' ? 'agent' : 'you'), r.summary),
    h('span', { class: 'when', title: new Date(r.at).toLocaleString() }, ago(r.at)),
    h('span', { class: 'meta' }, `#${r.id} · ${r.ok ? 'done' : 'failed'} in ${took(r.ms)} · ${clock(new Date(r.at))}`),
    r.error ? h('span', { class: 'err' }, r.error) : null,
  );
}

function setUnseen() {
  const n = receipts.filter((r) => r.id > lastSeen).length;
  unseen.hidden = n === 0;
  unseen.textContent = n > 99 ? '99+' : String(n);
}

/** New receipts since the last look. Agents' work prints a slip, so it is seen as it happens. */
async function pullReceipts() {
  /** @type {Receipt[] | undefined} */
  const fresh = await api('GET', `/v1/activity?after=${newestId}`).catch(() => undefined);
  if (!fresh?.length) return;
  const first = newestId === 0;
  receipts = [...fresh, ...receipts].slice(0, 300);
  newestId = Math.max(newestId, ...fresh.map((r) => r.id));
  if (!first) {
    for (const r of [...fresh].reverse()) {
      if (r.actor !== 'agent') continue;
      printSlip(r.summary, { who: 'agent' }).done(r.ok, r.error, r.ms);
    }
  }
  setUnseen();
}

function openReceipts() {
  const list = h('div', { class: 'list' });
  const draw = () =>
    list.replaceChildren(
      ...(receipts.length
        ? receipts.map(receiptRow)
        : [h('p', { class: 'muted small', style: 'padding: 16px 8px' }, 'Nothing yet. Every change you or an agent makes leaves a receipt here.')]),
    );
  const d = h('dialog', { class: 'drawer', 'aria-label': 'Receipts' });
  d.append(
    h(
      'header',
      {},
      h('div', {}, h('h2', {}, 'Receipts'), h('p', { class: 'muted small' }, 'Every change on this instance, by you or an agent.')),
      h('button', { class: 'btn btn-small btn-quiet', type: 'button', onclick: () => d.close() }, 'Close'),
    ),
    list,
  );
  d.addEventListener('click', (e) => e.target === d && d.close()); // a click on the backdrop
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  draw();
  d.showModal();
  lastSeen = newestId;
  localStorage.setItem('tubd.receipts.seen', String(lastSeen));
  setUnseen();
  pullReceipts().then(draw);
}
document.getElementById('receipts')?.addEventListener('click', openReceipts);

/**
 * A message for the person. Said right after a receipt for the same action,
 * it is added to that receipt; otherwise it prints as a slip of its own.
 * @param {string} text @param {'ok' | 'bad'} [tone]
 */
function toast(text, tone = 'ok') {
  const recent = lastSlip && Date.now() - lastSlip.at < 2500 && lastSlip.el.isConnected && lastSlip.ok === (tone === 'ok');
  if (recent && lastSlip) {
    if (!lastSlip.el.querySelector('.err')?.textContent?.includes(text)) lastSlip.el.append(h('div', { class: tone === 'ok' ? 'note' : 'err' }, text));
    return;
  }
  const slip = printSlip(text);
  slip.done(tone === 'ok');
}

/** @param {unknown} err @returns {HTMLElement} */
function errorBox(err) {
  const e = err instanceof ApiError ? err : new ApiError(0, String(/** @type {any} */ (err)?.message ?? err));
  return h(
    'div',
    { class: 'form-error', role: 'alert' },
    e.message,
    e.issues?.length
      ? h('ul', {}, e.issues.map((i) => h('li', {}, `${i.level}${i.service ? ` in ${i.service}` : ''}: ${i.message}`)))
      : null,
  );
}

/** @param {string} iso */
function when(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * A summary of a tub's state from its services.
 * One-shot services (a restore that ran and exited 0) count as fine.
 * @param {Tub} tub
 * @returns {{ label: string, tone: 'ok' | 'warn' | 'bad' | 'busy' | 'off' }}
 */
function tubStatus(tub) {
  if (tub.activity) return { label: tub.activity[0].toUpperCase() + tub.activity.slice(1), tone: 'busy' };
  const s = tub.services;
  const running = s.filter((x) => x.state === 'running');
  if (!s.length || !running.length) return { label: 'Stopped', tone: 'off' };
  if (running.some((x) => x.health === 'unhealthy')) return { label: 'Unhealthy', tone: 'bad' };
  if (s.some((x) => x.state === 'restarting' || (x.state === 'exited' && x.exitCode !== 0))) return { label: 'Needs attention', tone: 'warn' };
  if (running.some((x) => x.health === 'starting')) return { label: 'Starting', tone: 'warn' };
  return { label: 'Running', tone: 'ok' };
}

/** @param {Tub} tub @param {boolean} [big] */
function statusBadge(tub, big) {
  const { label, tone } = tubStatus(tub);
  return h('span', { class: 'status', dataset: { tone } }, h('span', { class: big ? 'lamp big' : 'lamp', dataset: { tone } }), label);
}

/** One service's light. @param {Service} s */
function serviceTone(s) {
  if (s.state !== 'running') return s.state === 'exited' && s.exitCode === 0 ? 'off' : s.state === 'exited' || s.state === 'restarting' ? 'bad' : 'off';
  if (s.health === 'unhealthy') return 'bad';
  if (s.health === 'starting') return 'warn';
  return 'ok';
}

// ---- Polling ----------------------------------------------------------------

/** @type {number | undefined} */
let pollTimer;
/** @param {() => Promise<void>} fn */
function poll(fn) {
  stopPolling();
  pollTimer = window.setInterval(() => {
    if (!document.hidden && !document.querySelector('dialog[open]')) fn().catch(() => undefined);
  }, POLL_MS);
}
function stopPolling() {
  if (pollTimer !== undefined) clearInterval(pollTimer);
  pollTimer = undefined;
}

// ---- Sign-in and setup ------------------------------------------------------

function brandLarge() {
  return h(
    'div',
    { class: 'brand' },
    h('span', { class: 'app-name app-shebang' }, 'shebang', h('span', { class: 'suffix' }, '!')),
    h('span', { class: 'brand-sub' }, 'tubs'),
  );
}

/** Whether sherlock will send people back to this address (https, or this machine itself). */
function shebangHere() {
  return location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname);
}

/**
 * The Sign in with shebang button: a plain link, since the whole page goes to
 * sherlock and comes back signed in.
 * @param {'setup' | 'login' | 'link'} mode @param {string} label
 */
function shebangButton(mode, label) {
  if (!shebangHere()) {
    return h(
      'div',
      {},
      h('button', { class: 'btn btn-shebang', type: 'button', disabled: true }, label),
      h('p', { class: 'note' }, 'shebang only signs people in on https or on this machine itself. Open the dashboard at its Tailscale or public https address to use it.'),
    );
  }
  const q = new URLSearchParams({ mode, origin: location.origin });
  return h(
    'a',
    { class: `btn ${mode === 'link' ? '' : 'btn-primary btn-shebang'}`, href: `/v1/owner/shebang/start?${q}` },
    mode === 'link' ? label : [h('span', {}, 'Sign in with'), h('span', { class: 'app-name app-shebang' }, 'shebang', h('span', { class: 'suffix' }, '!'))],
  );
}

/** @param {Methods} [methods] */
async function showSignIn(methods) {
  stopPolling();
  topbar.hidden = true;
  if (!methods) {
    const st = await api('GET', '/v1/setup').catch(() => undefined);
    methods = st?.methods ?? { password: true, sherlock: false };
  }
  const m = /** @type {Methods} */ (methods);
  const error = h('div');
  const user = h('input', { type: 'text', name: 'username', autocomplete: 'username', required: true });
  const pass = h('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true });
  const submit = h('button', { class: m.sherlock ? 'btn' : 'btn btn-primary', type: 'submit' }, 'Sign in');
  const form = h(
    'form',
    {
      onsubmit: async (/** @type {SubmitEvent} */ e) => {
        e.preventDefault();
        submit.disabled = true;
        error.replaceChildren();
        try {
          await api('POST', '/v1/session', { username: user.value, password: pass.value });
          start();
        } catch (err) {
          error.replaceChildren(errorBox(err));
          submit.disabled = false;
          pass.select();
        }
      },
    },
    error,
    h('label', { class: 'field' }, h('span', {}, 'User name'), user),
    h('label', { class: 'field' }, h('span', {}, 'Password'), pass),
    h('div', { class: 'actions' }, submit),
  );
  render(
    h(
      'section',
      { class: 'auth' },
      brandLarge(),
      h('h1', {}, 'Sign in'),
      h('p', {}, 'Sign in as the owner of this instance.'),
      h(
        'div',
        { class: 'card' },
        m.sherlock ? shebangButton('login', 'Sign in with shebang') : null,
        m.sherlock && m.password ? h('div', { class: 'or' }, 'or with your password') : null,
        m.password ? form : null,
      ),
    ),
  );
  if (m.password && !m.sherlock) user.focus();
}

/** @param {boolean} shebang whether this tubd offers Sign in with shebang */
function showSetup(shebang) {
  stopPolling();
  topbar.hidden = true;
  const error = h('div');
  const user = h('input', { type: 'text', name: 'username', autocomplete: 'username', required: true, pattern: '[A-Za-z0-9._@\\-]{1,64}' });
  const pass = h('input', { type: 'password', name: 'password', autocomplete: 'new-password', required: true, minLength: 10 });
  const again = h('input', { type: 'password', name: 'again', autocomplete: 'new-password', required: true });
  const submit = h('button', { class: shebang ? 'btn' : 'btn btn-primary', type: 'submit' }, 'Create owner account');
  const form = h(
    'form',
    {
      onsubmit: async (/** @type {SubmitEvent} */ e) => {
        e.preventDefault();
        error.replaceChildren();
        if (pass.value !== again.value) return error.replaceChildren(errorBox(new ApiError(400, 'the passwords do not match')));
        submit.disabled = true;
        try {
          await api('POST', '/v1/setup', { username: user.value, password: pass.value });
          start();
        } catch (err) {
          error.replaceChildren(errorBox(err));
          submit.disabled = false;
        }
      },
    },
    error,
    h('label', { class: 'field' }, h('span', {}, 'User name'), user),
    h('label', { class: 'field' }, h('span', {}, 'Password'), pass, h('span', { class: 'hint' }, 'At least 10 characters.')),
    h('label', { class: 'field' }, h('span', {}, 'Password again'), again),
    h('div', { class: 'actions' }, submit),
  );
  render(
    h(
      'section',
      { class: 'auth' },
      brandLarge(),
      h('h1', {}, 'Make this instance yours'),
      h('p', {}, 'Create the owner account. You sign in with it to deploy, publish, export and delete tubs. You can add the other way to sign in later, in Settings.'),
      h(
        'div',
        { class: 'card' },
        shebang ? shebangButton('setup', 'Sign in with shebang') : null,
        shebang ? h('p', { class: 'note' }, 'Uses your shebang account. Nothing else to remember.') : null,
        shebang ? h('div', { class: 'or' }, 'or make a local account') : null,
        form,
      ),
    ),
  );
  if (!shebang) user.focus();
}

// ---- Tub list ---------------------------------------------------------------

async function showTubs() {
  const grid = h('div', { class: 'tub-rows' });
  const body = h('div', {}, h('p', { class: 'loading' }, 'Loading tubs'));
  render(
    h(
      'div',
      { class: 'page-head' },
      h('div', {}, h('h1', {}, 'Tubs'), h('p', {}, 'Each tub is one app with its own services, data and secrets.')),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => deployDialog() }, 'Deploy a tub'),
    ),
    body,
  );

  const refresh = async () => {
    /** @type {Tub[]} */
    const tubs = await api('GET', '/v1/tubs');
    if (!tubs) return;
    if (!tubs.length) {
      body.replaceChildren(
        h(
          'div',
          { class: 'card empty' },
          h('span', { class: 'lamp big', dataset: { tone: 'off' } }),
          h('h2', {}, 'No tubs yet'),
          h('p', {}, 'Deploy a tub zip: one an agent built, or one exported from another instance. Its data comes with it.'),
          h('button', { class: 'btn btn-primary', type: 'button', onclick: () => deployDialog() }, 'Deploy a tub'),
        ),
      );
      return;
    }
    grid.replaceChildren(
      ...tubs.map((t) => {
        const { label, tone } = tubStatus(t);
        const where = t.domain ?? (t.url ? t.url.replace(/^https?:\/\//, '') : 'no public service');
        return h(
          'a',
          { class: 'tub-row', href: `#/tub/${encodeURIComponent(t.name)}`, dataset: { tone }, style: `view-transition-name: tub-${t.name}` },
          h('span', { class: 'lamp big', dataset: { tone } }),
          h('span', { style: 'min-width: 0' }, h('span', { class: 'name' }, t.name), h('span', { class: 'where' }, where)),
          h(
            'span',
            { class: 'svc-lamps', title: t.services.map((s) => `${s.service}: ${s.state}${s.health ? `, ${s.health}` : ''}`).join('\n') },
            t.services.map((s) => h('span', { class: 'lamp', dataset: { tone: serviceTone(s) } })),
          ),
          h('span', { class: 'row' }, h('span', { class: 'status', dataset: { tone } }, label), h('span', { class: 'go', 'aria-hidden': 'true' }, '→')),
        );
      }),
    );
    body.replaceChildren(grid);
  };
  await refresh();
  poll(refresh);
}

// ---- One tub ----------------------------------------------------------------

/** @param {string} name */
async function showTub(name) {
  const head = h('div', { class: 'page-head' });
  const details = h('div', { class: 'card' });
  const publicCard = h('section', { class: 'card section' });
  const services = h('div', { class: 'card section' });
  const logs = logsPanel(name);
  render(h('a', { class: 'back', href: '#/' }, 'All tubs'), head, details, publicCard, services, logs.el);
  /** @type {Tunnel | undefined} */
  let tunnel;
  let publicKey = '';
  /** Kept across polls, so its state survives the redraw. @type {HTMLButtonElement | undefined} */
  let claim;

  const refresh = async () => {
    /** @type {Tub} */
    let tub;
    try {
      tub = await api('GET', `/v1/tubs/${encodeURIComponent(name)}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        stopPolling();
        render(h('a', { class: 'back', href: '#/' }, 'All tubs'), h('div', { class: 'card empty' }, h('h2', {}, `No tub named ${name}`)));
        return;
      }
      throw err;
    }
    if (!tub) return;
    const busy = !!tub.activity;
    const running = tub.services.some((s) => s.state === 'running');
    head.replaceChildren(
      h('div', { class: 'stack' }, h('h1', { style: `view-transition-name: tub-${tub.name}` }, tub.name), statusBadge(tub, true)),
      h(
        'div',
        { class: 'row' },
        (tub.publicUrl || tub.url) && running
          ? h('a', { class: 'btn', href: tub.publicUrl || tub.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open')
          : null,
        running
          ? h('button', { class: 'btn', type: 'button', disabled: busy, onclick: () => act(name, 'stop', 'Stopped') }, 'Stop')
          : h('button', { class: 'btn', type: 'button', disabled: busy, onclick: () => act(name, 'start', 'Started') }, 'Start'),
        h('button', { class: 'btn', type: 'button', disabled: busy, onclick: () => exportDialog(name) }, 'Export'),
        h('button', { class: 'btn', type: 'button', disabled: busy, onclick: () => deployDialog(name) }, 'Update code'),
        h('button', { class: 'btn btn-danger', type: 'button', disabled: busy, onclick: () => deleteDialog(name) }, 'Delete'),
      ),
    );
    details.replaceChildren(
      h(
        'dl',
        { class: 'kv' },
        ...(tub.publicUrl
          ? [h('dt', {}, 'Public address'), h('dd', {}, h('a', { href: tub.publicUrl, target: '_blank', rel: 'noopener noreferrer' }, tub.publicUrl))]
          : []),
        h('dt', {}, 'On your network'),
        h('dd', {}, tub.url ? h('a', { href: tub.url, target: '_blank', rel: 'noopener noreferrer' }, tub.url) : 'No public service'),
        ...(tub.authProvider ? [h('dt', {}, 'Sign-in'), h('dd', {}, PROVIDER_NAMES[tub.authProvider] ?? tub.authProvider, tub.authClaimable ? (claim ??= claimButton(tub.name, refresh)) : null)] : []),
        h('dt', {}, 'Created'),
        h('dd', {}, when(tub.createdAt)),
      ),
    );
    services.replaceChildren(
      h('h2', {}, 'Services'),
      tub.services.length
        ? h(
            'table',
            {},
            h('thead', {}, h('tr', {}, h('th', {}, 'Service'), h('th', {}, 'State'), h('th', {}, 'Health'))),
            h(
              'tbody',
              {},
              tub.services.map((s) =>
                h(
                  'tr',
                  {},
                  h('td', { class: 'mono' }, h('span', { class: 'lamp', dataset: { tone: serviceTone(s) } }), s.service),
                  h('td', {}, s.state === 'exited' ? `exited (${s.exitCode})` : s.state),
                  h('td', { class: 'muted' }, s.health || '—'),
                ),
              ),
            ),
          )
        : h('p', { class: 'muted' }, 'No containers. Start the tub to create them.'),
    );
    logs.setServices(tub.services.map((s) => s.service));
    // Rebuilt only when something it shows changes, so typing survives polling.
    const key = [tub.domain, busy, !!tub.port, tunnel?.enabled].join('|');
    if (key !== publicKey) {
      publicKey = key;
      publicCard.replaceChildren(...publicPanel(tub, tunnel, refresh));
    }
  };

  /** @param {string} tub @param {'start' | 'stop'} action @param {string} done */
  async function act(tub, action, done) {
    try {
      await api('POST', `/v1/tubs/${encodeURIComponent(tub)}/${action}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'bad');
    }
    await refresh().catch(() => undefined);
  }

  tunnel = await api('GET', '/v1/tunnel').catch(() => undefined);
  await refresh();
  await logs.load();
  poll(refresh);
}

/**
 * Takes a tub's own Clerk application into the owner's Clerk account. The
 * claim link is fetched on click (it is as good as the app's keys).
 * @param {string} name @param {() => Promise<void>} refresh
 */
function claimButton(name, refresh) {
  let opened = false;
  const btn = h(
    'button',
    {
      class: 'btn btn-small claim',
      type: 'button',
      onclick: async () => {
        // Opened now, while the click still counts, so no popup blocker stops it.
        const win = opened ? null : window.open('about:blank', '_blank');
        btn.disabled = true;
        try {
          const r = await api('POST', `/v1/tubs/${encodeURIComponent(name)}/clerk-claim`);
          if (r.claimed) {
            win?.close();
            toast(`${name}'s Clerk application is in your Clerk account`);
            await refresh();
            return;
          }
          if (win) {
            win.opener = null;
            win.location.href = r.claimUrl;
            opened = true;
            btn.textContent = 'Claimed it? Check';
          } else {
            toast('Not claimed yet. Finish in the Clerk tab, then check again.', 'bad');
          }
        } catch (err) {
          win?.close();
          toast(err instanceof Error ? err.message : String(err), 'bad');
        } finally {
          btn.disabled = false;
        }
      },
    },
    'Claim in Clerk',
  );
  return btn;
}

/**
 * The tub page's public address section.
 * @param {Tub} tub @param {Tunnel | undefined} tunnel @param {() => Promise<void>} refresh
 * @returns {Node[]}
 */
function publicPanel(tub, tunnel, refresh) {
  const title = h('h2', {}, 'Public address');
  const path = `/v1/tubs/${encodeURIComponent(tub.name)}/domain`;
  const busy = !!tub.activity;
  if (!tub.port) {
    return [title, h('p', { class: 'muted' }, 'This tub has no public service, so it has no address. Its tub.yaml names one under public.')];
  }
  if (!tunnel?.enabled) {
    return [
      title,
      h('p', { class: 'muted' }, 'Public addresses are off for this instance. ', h('a', { href: '#/settings' }, 'Set up Cloudflare Tunnel'), ' to give tubs a web address.'),
    ];
  }
  const error = h('div');
  if (tub.domain) {
    const off = h(
      'button',
      {
        class: 'btn btn-danger',
        type: 'button',
        disabled: busy,
        onclick: async () => {
          off.disabled = true;
          try {
            await api('DELETE', path);
          } catch (err) {
            error.replaceChildren(errorBox(err));
          }
          await refresh().catch(() => undefined);
        },
      },
      'Make private',
    );
    return [
      title,
      h(
        'p',
        { class: 'muted' },
        'Anyone can reach this tub at ',
        h('a', { href: `https://${tub.domain}`, target: '_blank', rel: 'noopener noreferrer' }, `https://${tub.domain}`),
        '. Making it private deletes the DNS record; the tub keeps running on your network.',
      ),
      error,
      h('div', { class: 'row section' }, off),
    ];
  }
  const label = h('input', {
    type: 'text',
    value: tub.name,
    required: true,
    maxLength: 63,
    pattern: '[a-z0-9]([a-z0-9\\-]*[a-z0-9])?',
    autocomplete: 'off',
    spellcheck: 'false',
    'aria-label': 'Subdomain',
  });
  const submit = h('button', { class: 'btn btn-primary', type: 'submit', disabled: busy }, 'Make public');
  const form = h(
    'form',
    {
      onsubmit: async (/** @type {SubmitEvent} */ e) => {
        e.preventDefault();
        error.replaceChildren();
        submit.disabled = true;
        submit.textContent = 'Publishing';
        try {
          /** @type {Tub} */
          const t = await api('PUT', path, { label: label.value });
          toast(`${tub.name} is live at ${t.domain}`);
        } catch (err) {
          error.replaceChildren(errorBox(err));
          submit.disabled = false;
          submit.textContent = 'Make public';
        }
        await refresh().catch(() => undefined);
      },
    },
    error,
    h('div', { class: 'field' }, h('span', {}, 'Address'), h('div', { class: 'domain-input' }, h('span', { class: 'muted' }, 'https://'), label, h('span', { class: 'muted' }, `.${tunnel.domain}`))),
    h('div', { class: 'actions' }, submit),
  );
  return [title, h('p', { class: 'muted' }, 'Private: reachable only on your network. Making it public creates a DNS record that points at this instance\'s tunnel.'), form];
}

/** @param {string} name */
function logsPanel(name) {
  const service = h('select', { 'aria-label': 'Service' }, h('option', { value: '' }, 'All services'));
  const tail = h(
    'select',
    { 'aria-label': 'Lines' },
    [100, 200, 1000].map((n) => h('option', { value: String(n), selected: n === 200 }, `Last ${n} lines`)),
  );
  const pre = h('pre', { class: 'logs', tabindex: '0' }, 'Loading logs');
  const load = async () => {
    const q = new URLSearchParams({ tail: tail.value });
    if (service.value) q.set('service', service.value);
    try {
      const text = await api('GET', `/v1/tubs/${encodeURIComponent(name)}/logs?${q}`);
      pre.textContent = text || 'No log lines.';
      pre.scrollTop = pre.scrollHeight;
    } catch (err) {
      pre.textContent = err instanceof Error ? err.message : String(err);
    }
  };
  service.addEventListener('change', load);
  tail.addEventListener('change', load);
  const el = h(
    'section',
    { class: 'card section' },
    h('h2', {}, 'Logs'),
    h('div', { class: 'row section' }, service, tail, h('button', { class: 'btn btn-small', type: 'button', onclick: load }, 'Refresh')),
    pre,
  );
  /** @type {string[]} */
  let known = [];
  return {
    el,
    load,
    /** @param {string[]} names */
    setServices(names) {
      if (names.join() === known.join()) return;
      known = names;
      const current = service.value;
      service.replaceChildren(h('option', { value: '' }, 'All services'), ...names.map((n) => h('option', { value: n, selected: n === current }, n)));
    },
  };
}

// ---- Dialogs ----------------------------------------------------------------

/**
 * Opens a modal dialog and removes it when closed.
 * @param {(close: () => void) => Node[]} build
 */
function dialog(build) {
  const d = h('dialog', {});
  const close = () => d.close();
  d.append(...build(close));
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
  return d;
}

/** Deploy a new tub, or update one when `existing` is given. @param {string} [existing] */
function deployDialog(existing) {
  dialog((close) => {
    const error = h('div');
    const file = h('input', { type: 'file', accept: '.zip,application/zip', required: true });
    const name = h('input', {
      type: 'text',
      required: true,
      readOnly: !!existing,
      value: existing ?? '',
      // Escaped dash: browsers compile pattern attributes with the v flag.
      pattern: '[a-z][a-z0-9\\-]{1,30}[a-z0-9]',
      autocomplete: 'off',
      spellcheck: 'false',
    });
    const pass = h('input', { type: 'password', autocomplete: 'off' });
    const bar = h('progress', { max: 1, value: 0, hidden: true });
    const note = h('p', { class: 'muted small' });
    const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, existing ? 'Update' : 'Deploy');
    const cancel = h('button', { class: 'btn btn-quiet', type: 'button', onclick: close }, 'Cancel');

    file.addEventListener('change', () => {
      const f = file.files?.[0];
      if (!f || existing || name.value) return;
      const guess = f.name.replace(/(\.tub)?\.zip$/i, '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
      if (TUB_NAME.test(guess)) name.value = guess;
    });

    const form = h(
      'form',
      {
        onsubmit: async (/** @type {SubmitEvent} */ e) => {
          e.preventDefault();
          const f = file.files?.[0];
          if (!f) return;
          error.replaceChildren();
          submit.disabled = true;
          cancel.disabled = true;
          bar.hidden = false;
          note.textContent = 'Uploading';
          const slip = printSlip(`${existing ? 'Update' : 'Deploy'} ${name.value}`);
          slip.note(`${f.name} · ${(f.size / 1024 / 1024).toFixed(1)} MB`);
          try {
            const r = await uploadTub(name.value, f, pass.value, (x) => {
              bar.value = x;
              if (x >= 1) {
                bar.removeAttribute('value'); // indeterminate while tubd works
                note.textContent = 'Deploying. Building images can take a few minutes.';
              }
            });
            slip.done(true);
            close();
            toast(r.created ? 'A new tub.' : 'The code is new; its data was kept.');
            for (const w of r.warnings ?? []) slip.note(`Warning${w.service ? ` in ${w.service}` : ''}: ${w.message}`);
            const target = `#/tub/${encodeURIComponent(r.name)}`;
            if (location.hash === target) route();
            else location.hash = target; // hashchange routes
          } catch (err) {
            slip.done(false, err instanceof Error ? err.message : String(err));
            error.replaceChildren(errorBox(err));
            submit.disabled = false;
            cancel.disabled = false;
            bar.hidden = true;
            note.textContent = '';
          }
        },
      },
      error,
      h('label', { class: 'field' }, h('span', {}, 'Tub zip'), file),
      h(
        'label',
        { class: 'field' },
        h('span', {}, 'Name'),
        name,
        h('span', { class: 'hint' }, existing ? 'The code is replaced; data, secrets and the port stay.' : 'Lowercase letters, digits and dashes. Using an existing name updates that tub.'),
      ),
      h('label', { class: 'field' }, h('span', {}, 'Passphrase'), pass, h('span', { class: 'hint' }, 'Only for an encrypted zip.')),
      bar,
      note,
      h('div', { class: 'actions' }, cancel, submit),
    );
    return [
      h('h2', {}, existing ? `Update ${existing}` : 'Deploy a tub'),
      h('p', { class: 'lead' }, existing ? 'Upload a new version of this tub.' : 'Upload a tub zip. If it carries data, the tub starts with it.'),
      form,
    ];
  });
}

/** @param {string} name */
function exportDialog(name) {
  dialog((close) => {
    const error = h('div');
    const offline = h('input', { type: 'checkbox' });
    const pass = h('input', { type: 'password', autocomplete: 'new-password' });
    const again = h('input', { type: 'password', autocomplete: 'new-password' });
    const bar = h('progress', { hidden: true });
    const note = h('p', { class: 'muted small' });
    const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Export');
    const cancel = h('button', { class: 'btn btn-quiet', type: 'button', onclick: close }, 'Cancel');
    const form = h(
      'form',
      {
        onsubmit: async (/** @type {SubmitEvent} */ e) => {
          e.preventDefault();
          error.replaceChildren();
          if (pass.value !== again.value) return error.replaceChildren(errorBox(new ApiError(400, 'the passphrases do not match')));
          submit.disabled = true;
          cancel.disabled = true;
          bar.hidden = false;
          note.textContent = 'Exporting. Services that write data pause while the database is saved.';
          try {
            const r = await api('POST', `/v1/tubs/${encodeURIComponent(name)}/export`, {
              offline: offline.checked,
              passphrase: pass.value || undefined,
              download: true,
            });
            const a = h('a', { href: r.url, download: r.filename, hidden: true });
            document.body.append(a);
            a.click();
            a.remove();
            close();
          } catch (err) {
            error.replaceChildren(errorBox(err));
            submit.disabled = false;
            cancel.disabled = false;
            bar.hidden = true;
            note.textContent = '';
          }
        },
      },
      error,
      h(
        'label',
        { class: 'check' },
        offline,
        h('span', {}, 'Include every image', h('br'), h('span', { class: 'muted small' }, 'Runs with no internet access. Much larger.')),
      ),
      h('label', { class: 'field' }, h('span', {}, 'Passphrase'), pass, h('span', { class: 'hint' }, 'Optional. Encrypts everything except the run guide.')),
      h('label', { class: 'field' }, h('span', {}, 'Passphrase again'), again),
      bar,
      note,
      h('div', { class: 'actions' }, cancel, submit),
    );
    return [
      h('h2', {}, `Export ${name}`),
      h('p', { class: 'lead' }, 'One zip with the code, data and secrets. It runs on another instance, or anywhere with Docker Compose.'),
      form,
    ];
  });
}

/** @param {string} name */
function deleteDialog(name) {
  dialog((close) => {
    const error = h('div');
    const confirm = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false' });
    const submit = h('button', { class: 'btn btn-primary', type: 'submit', disabled: true }, 'Delete tub');
    confirm.addEventListener('input', () => (submit.disabled = confirm.value !== name));
    const form = h(
      'form',
      {
        onsubmit: async (/** @type {SubmitEvent} */ e) => {
          e.preventDefault();
          submit.disabled = true;
          try {
            await api('DELETE', `/v1/tubs/${encodeURIComponent(name)}?confirm=${encodeURIComponent(confirm.value)}`);
            close();
            location.hash = '#/';
          } catch (err) {
            error.replaceChildren(errorBox(err));
            submit.disabled = false;
          }
        },
      },
      error,
      h('label', { class: 'field' }, h('span', {}, `Type ${name} to confirm`), confirm),
      h('div', { class: 'actions' }, h('button', { class: 'btn btn-quiet', type: 'button', onclick: close }, 'Cancel'), submit),
    );
    return [
      h('h2', {}, `Delete ${name}`),
      h('p', { class: 'lead' }, 'This stops the tub and deletes its folder, data, secrets and images. It cannot be undone. Export it first if you might need it.'),
      form,
    ];
  });
}

// ---- Settings ---------------------------------------------------------------

async function showSettings() {
  /** @type {[{ username?: string, methods?: Methods, shebangEmail?: string }, Instance]} */
  const [me, inst] = await Promise.all([api('GET', '/v1/session'), api('GET', '/v1/instance')]);
  if (!me || !inst) return;
  const hasPassword = me.methods?.password !== false;

  const pwError = h('div');
  const current = h('input', { type: 'password', autocomplete: 'current-password', required: hasPassword });
  const next = h('input', { type: 'password', autocomplete: 'new-password', required: true, minLength: 10 });
  const again = h('input', { type: 'password', autocomplete: 'new-password', required: true });
  const pwSubmit = h('button', { class: 'btn', type: 'submit' }, hasPassword ? 'Change password' : 'Set a password');
  const pwForm = h(
    'form',
    {
      onsubmit: async (/** @type {SubmitEvent} */ e) => {
        e.preventDefault();
        pwError.replaceChildren();
        if (next.value !== again.value) return pwError.replaceChildren(errorBox(new ApiError(400, 'the new passwords do not match')));
        pwSubmit.disabled = true;
        try {
          await api('POST', '/v1/owner/password', { current: current.value, next: next.value });
          pwForm.reset();
          toast('Other sessions were signed out.');
          if (!hasPassword) await showSettings();
        } catch (err) {
          pwError.replaceChildren(errorBox(err));
        }
        pwSubmit.disabled = false;
      },
    },
    pwError,
    // Tells password managers which account this is.
    h('input', { type: 'text', name: 'username', autocomplete: 'username', value: me.username ?? '', hidden: true, readOnly: true }),
    hasPassword ? h('label', { class: 'field' }, h('span', {}, 'Current password'), current) : null,
    h('label', { class: 'field' }, h('span', {}, 'New password'), next, h('span', { class: 'hint' }, 'At least 10 characters.')),
    h('label', { class: 'field' }, h('span', {}, 'New password again'), again),
    h('div', { class: 'actions' }, pwSubmit),
  );

  const keyBox = h('div', { class: 'stack' });
  const showKey = async () => {
    const { key } = await api('GET', '/v1/api-key');
    keyBox.replaceChildren(
      h('code', { class: 'secret' }, key),
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            class: 'btn btn-small',
            type: 'button',
            onclick: async () => {
              try {
                await navigator.clipboard.writeText(key);
                toast('API key copied');
              } catch {
                toast('Copy is blocked here; select the key and copy it', 'bad');
              }
            },
          },
          'Copy',
        ),
        h('button', { class: 'btn btn-small btn-quiet', type: 'button', onclick: hideKey }, 'Hide'),
      ),
    );
  };
  const hideKey = () =>
    keyBox.replaceChildren(
      h(
        'div',
        { class: 'row' },
        h('button', { class: 'btn', type: 'button', onclick: () => showKey().catch((e) => toast(e.message, 'bad')) }, 'Show key'),
        h('button', { class: 'btn btn-danger', type: 'button', onclick: rotateDialog }, 'Replace key'),
      ),
    );
  function rotateDialog() {
    dialog((close) => {
      const error = h('div');
      const go = h(
        'button',
        {
          class: 'btn btn-primary',
          type: 'button',
          onclick: async () => {
            go.disabled = true;
            try {
              await api('POST', '/v1/api-key/rotate');
              close();
              await showKey();
            } catch (err) {
              error.replaceChildren(errorBox(err));
              go.disabled = false;
            }
          },
        },
        'Replace key',
      );
      return [
        h('h2', {}, 'Replace the API key'),
        h('p', { class: 'lead' }, 'Agents using the current key stop working until you give them the new one.'),
        error,
        h('div', { class: 'actions' }, h('button', { class: 'btn btn-quiet', type: 'button', onclick: close }, 'Cancel'), go),
      ];
    });
  }
  hideKey();

  render(
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Settings'))),
    h(
      'section',
      { class: 'card' },
      h('h2', {}, 'Owner account'),
      h('p', { class: 'muted' }, 'Signed in as ', h('strong', {}, me.username ?? '')),
      h(
        'div',
        { class: 'section signin-methods' },
        h('h3', { class: 'small' }, 'Sign in with shebang'),
        me.shebangEmail
          ? h(
              'div',
              { class: 'linked' },
              h('span', { class: 'lamp', dataset: { tone: 'ok' } }),
              h('span', {}, 'Linked to ', h('strong', {}, me.shebangEmail)),
              h(
                'button',
                {
                  class: 'btn btn-small btn-danger',
                  type: 'button',
                  disabled: !hasPassword,
                  title: hasPassword ? undefined : 'Set a password first, or you could not sign in at all',
                  onclick: async () => {
                    try {
                      await api('POST', '/v1/owner/shebang/unlink');
                      await showSettings();
                    } catch {
                      // the receipt says why
                    }
                  },
                },
                'Unlink',
              ),
            )
          : h('div', { class: 'linked' }, h('span', { class: 'lamp', dataset: { tone: 'off' } }), h('span', { class: 'muted' }, 'Not linked.'), shebangButton('link', 'Link your shebang account')),
      ),
      h('div', { class: 'section' }, h('h3', { class: 'small' }, hasPassword ? 'Password' : 'Password (none yet)'), h('div', { style: 'margin-top: 12px' }, pwForm)),
    ),
    h(
      'section',
      { class: 'card section' },
      h('h2', {}, 'API key'),
      h(
        'p',
        { class: 'muted' },
        'Agents and scripts use this key to deploy and manage tubs. Send it as ',
        h('code', {}, 'Authorization: Bearer <key>'),
        '.',
      ),
      h('div', { class: 'section' }, keyBox),
    ),
    tunnelCard(),
    providersCard(),
    servicesCard(),
    h(
      'section',
      { class: 'card section' },
      h('h2', {}, 'Instance'),
      h(
        'dl',
        { class: 'kv' },
        h('dt', {}, 'Version'),
        h('dd', {}, inst.version),
        h('dt', {}, 'Tub address'),
        h('dd', {}, inst.hostAddress),
        h('dt', {}, 'Tub ports'),
        h('dd', {}, `${inst.portRange[0]}–${inst.portRange[1]}`),
      ),
    ),
  );
}

/** Settings: public addresses through Cloudflare Tunnel. */
function tunnelCard() {
  const card = h('section', { class: 'card section' }, h('h2', {}, 'Public addresses'), h('p', { class: 'loading' }, 'Checking the tunnel'));
  const draw = async () => {
    /** @type {Tunnel} */
    const t = await api('GET', '/v1/tunnel');
    if (!t) return;
    card.replaceChildren(h('h2', {}, 'Public addresses'), ...(t.enabled ? tunnelOn(t, draw) : t.zones ? pickZone(t.zones, draw) : tunnelOff(t, draw)));
    // Connect Cloudflare finishes on its own once the owner authorizes: keep looking.
    const busy = !t.enabled && (t.login?.state === 'waiting' || t.login?.state === 'setting-up');
    if (busy) {
      setTimeout(() => {
        if (card.isConnected) draw().catch((err) => card.replaceChildren(h('h2', {}, 'Public addresses'), errorBox(err)));
      }, 3000);
    } else if (t.enabled && wasBusy) {
      toast(`Public addresses are on for ${t.domain}`);
    }
    wasBusy = busy;
  };
  let wasBusy = false;
  draw().catch((err) => card.replaceChildren(h('h2', {}, 'Public addresses'), errorBox(err)));
  return card;
}

/** After Connect Cloudflare: which of the account's domains tubs use. @param {string[]} zones @param {() => Promise<void>} redraw */
function pickZone(zones, redraw) {
  const error = h('div');
  const domain = h('select', { required: true }, zones.map((z) => h('option', { value: z }, z)));
  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Turn on');
  const hint = h('span', { class: 'hint' });
  const example = () => (hint.textContent = `Tubs get addresses like notes.${domain.value}.`);
  domain.addEventListener('change', example);
  example();
  if (!zones.length) {
    return [
      h('p', { class: 'muted' }, 'Cloudflare is connected, but it gave tubd no domains. Add a domain to your Cloudflare account, or allow access to one, then connect again.'),
      h('div', { class: 'row section' }, connectButton('Connect again')),
    ];
  }
  return [
    h('p', { class: 'muted' }, 'Cloudflare is connected. Pick the domain your tubs get addresses under.'),
    h('div', { class: 'section' }, h(
      'form',
      {
        onsubmit: async (/** @type {SubmitEvent} */ e) => {
          e.preventDefault();
          error.replaceChildren();
          submit.disabled = true;
          submit.textContent = 'Creating the tunnel';
          try {
            await api('PUT', '/v1/tunnel', { domain: domain.value });
            await redraw();
          } catch (err) {
            error.replaceChildren(errorBox(err));
            submit.disabled = false;
            submit.textContent = 'Turn on';
          }
        },
      },
      error,
      h('label', { class: 'field' }, h('span', {}, 'Domain'), domain, hint),
      h('div', { class: 'actions' }, submit),
    )),
  ];
}

/** Starts Connect Cloudflare: off to Cloudflare, back through the relay page to #/connect/cloudflare. @param {string} label */
function connectButton(label) {
  const btn = h(
    'button',
    {
      class: 'btn btn-primary',
      type: 'button',
      onclick: async () => {
        btn.disabled = true;
        try {
          const { url } = await api('POST', '/v1/tunnel/connect', { returnTo: location.origin });
          location.href = url;
        } catch (err) {
          btn.disabled = false;
          toast(err instanceof Error ? err.message : String(err), 'bad');
        }
      },
    },
    label,
  );
  return btn;
}

/** @param {Tunnel} t @param {() => Promise<void>} redraw */
function tunnelOff(t, redraw) {
  const error = h('div');
  const domain = h('input', { type: 'text', required: true, placeholder: 'example.com', autocomplete: 'off', spellcheck: 'false' });
  const token = h('input', { type: 'password', required: true, autocomplete: 'off', spellcheck: 'false' });
  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Turn on');
  const form = h(
    'form',
    {
      onsubmit: async (/** @type {SubmitEvent} */ e) => {
        e.preventDefault();
        error.replaceChildren();
        submit.disabled = true;
        submit.textContent = 'Creating the tunnel';
        try {
          await api('PUT', '/v1/tunnel', { domain: domain.value, token: token.value });
          await redraw();
        } catch (err) {
          error.replaceChildren(errorBox(err));
          submit.disabled = false;
          submit.textContent = 'Turn on';
        }
      },
    },
    error,
    h('label', { class: 'field' }, h('span', {}, 'Domain'), domain, h('span', { class: 'hint' }, 'A domain on your Cloudflare account. Tubs get addresses like notes.example.com.')),
    h(
      'label',
      { class: 'field' },
      h('span', {}, 'Cloudflare API token'),
      token,
      h(
        'span',
        { class: 'hint' },
        'Create one at ',
        h('a', { href: 'https://dash.cloudflare.com/profile/api-tokens', target: '_blank', rel: 'noopener noreferrer' }, 'dash.cloudflare.com'),
        ' with Account > Cloudflare Tunnel > Edit, and Zone > Zone > Read and Zone > DNS > Edit for this domain only. tubd keeps it on this machine.',
      ),
    ),
    h('div', { class: 'actions' }, submit),
  );
  trackDirty(form);
  const intro = h(
    'p',
    { class: 'muted' },
    'Give tubs a web address through Cloudflare Tunnel. tubd creates one tunnel for this instance and runs cloudflared beside your tubs: no port forward, reverse proxy or fixed IP. Tubs stay private until you make each one public.',
  );
  const login = t.login;
  /** @type {Node} */
  let action;
  if (login?.state === 'waiting') {
    action = h(
      'div',
      { class: 'section connect' },
      h(
        'p',
        { class: 'row' },
        h('a', { class: 'btn btn-primary', href: login.url ?? '#', target: '_blank', rel: 'noopener noreferrer' }, 'Open Cloudflare'),
        h('span', { class: 'muted small' }, 'In Cloudflare, pick your domain and click Authorize. This page carries on by itself.'),
      ),
      h('p', { class: 'muted small' }, 'Waiting for Cloudflare…'),
    );
  } else if (login?.state === 'setting-up') {
    action = h('p', { class: 'section muted' }, 'Cloudflare said yes. Creating the tunnel…');
  } else {
    action = h(
      'div',
      { class: 'section connect' },
      ...(login?.state === 'failed' ? [h('p', { class: 'error small' }, `Cloudflare was not connected: ${login.error ?? 'unknown error'}`)] : []),
      h('p', { class: 'row' }, loginButton(redraw), h('span', { class: 'muted small' }, 'Sign in to Cloudflare, pick your domain, click Authorize. tubd does the rest.')),
    );
  }
  return [intro, action, h('details', { class: 'alt section' }, h('summary', {}, 'Use an API token instead'), form)];
}

/** Connect Cloudflare: opens Cloudflare's tunnel login; tubd collects the key it makes. @param {() => Promise<void>} redraw */
function loginButton(redraw) {
  const btn = h(
    'button',
    {
      class: 'btn btn-primary',
      type: 'button',
      onclick: async () => {
        // Opened now, while the click still counts, so no popup blocker stops it.
        const win = window.open('about:blank', '_blank');
        btn.disabled = true;
        try {
          /** @type {Tunnel} */
          const t = await api('POST', '/v1/tunnel/login');
          if (win && t.login?.url) {
            win.opener = null;
            win.location.href = t.login.url;
          } else {
            win?.close();
          }
          await redraw();
        } catch (err) {
          win?.close();
          btn.disabled = false;
          toast(err instanceof Error ? err.message : String(err), 'bad');
        }
      },
    },
    'Connect Cloudflare',
  );
  return btn;
}

/** @param {Tunnel} t @param {() => Promise<void>} redraw */
function tunnelOn(t, redraw) {
  const healthy = t.status === 'healthy';
  const tone = t.error ? 'warn' : healthy ? 'ok' : t.status === 'degraded' || t.status === 'inactive' ? 'warn' : 'bad';
  const conn = t.error ? 'Could not ask Cloudflare' : `${t.status}, ${t.connections ?? 0} connection${t.connections === 1 ? '' : 's'}`;
  const off = () =>
    dialog((close) => {
      const error = h('div');
      const go = h(
        'button',
        {
          class: 'btn btn-primary',
          type: 'button',
          onclick: async () => {
            go.disabled = true;
            go.textContent = 'Turning off';
            try {
              await api('DELETE', '/v1/tunnel');
              close();
              await redraw();
            } catch (err) {
              error.replaceChildren(errorBox(err));
              go.disabled = false;
              go.textContent = 'Turn off';
            }
          },
        },
        'Turn off',
      );
      return [
        h('h2', {}, 'Turn off public addresses'),
        h('p', { class: 'lead' }, `Every tub's public address goes down and its DNS record is deleted. The tunnel is deleted and tubd forgets ${t.via === 'sign-in' ? 'its Cloudflare sign-in' : 'the token'}. Tubs keep running on your network.${t.via === 'login' ? ' The key Cloudflare made stays in your Cloudflare profile (My Profile > API Tokens, "Cloudflare Tunnel API Token"); delete it there if you are done with it.' : ''}`),
        error,
        h('div', { class: 'actions' }, h('button', { class: 'btn btn-quiet', type: 'button', onclick: close }, 'Cancel'), go),
      ];
    });
  return [
    h(
      'dl',
      { class: 'kv' },
      h('dt', {}, 'Domain'),
      h('dd', {}, t.domain ?? ''),
      h('dt', {}, 'Tunnel'),
      h('dd', { class: 'mono' }, t.tunnelName ?? ''),
      h('dt', {}, 'Connected with'),
      h('dd', {}, t.via === 'login' ? 'Connect Cloudflare' : t.via === 'sign-in' ? 'Cloudflare sign-in' : 'API token'),
      h('dt', {}, 'Cloudflare'),
      h('dd', {}, h('span', { class: 'status', dataset: { tone } }, conn)),
      h('dt', {}, 'Connector'),
      h('dd', {}, `cloudflared ${t.connector ?? 'unknown'}`),
    ),
    ...(t.error ? [h('p', { class: 'muted small' }, t.error)] : []),
    h(
      'div',
      { class: 'row section' },
      h('button', { class: 'btn btn-small', type: 'button', onclick: () => redraw().catch((e) => toast(e.message, 'bad')) }, 'Check again'),
      h('button', { class: 'btn btn-small btn-danger', type: 'button', onclick: off }, 'Turn off'),
    ),
  ];
}

/** Settings and onboarding: which sign-in providers tubs may use. */
function servicesCard() {
  const title = 'MQTT and TURN for your apps';
  const card = h('section', { class: 'card section' }, h('h2', {}, title), h('p', { class: 'loading' }, 'Loading'));
  const draw = async () => {
    /** @type {ShebangServicesStatus} */
    const st = await api('GET', '/v1/services');
    if (!st) return;
    card.replaceChildren(h('h2', {}, title), ...servicesBody(st, draw));
  };
  draw().catch((err) => card.replaceChildren(h('h2', {}, title), errorBox(err)));
  return card;
}

/** @param {ShebangServicesStatus} st @param {() => Promise<void>} redraw */
function servicesBody(st, redraw) {
  const error = h('div');
  const intro = h(
    'p',
    { class: 'muted' },
    'Shebang hosts an MQTT broker and a TURN server for WebRTC. Connect your shebang account once; then a tub that says ',
    h('code', {}, 'shebang: [mqtt, turn]'),
    ' in its tub.yaml gets an app of its own on your account, with its credentials in its .env.',
  );
  if (!st.connected) {
    const connect = h('button', { class: 'btn btn-primary', type: 'button' }, 'Connect shebang services');
    connect.addEventListener('click', async () => {
      error.replaceChildren();
      try {
        const r = await api('POST', '/v1/services/connect', { origin: location.origin });
        if (r?.url) location.assign(r.url);
      } catch (err) {
        error.replaceChildren(errorBox(err));
      }
    });
    return [intro, error, h('div', { class: 'actions' }, connect)];
  }
  const free = st.tier !== 'unlimited';
  const disconnect = h('button', { class: 'btn btn-quiet', type: 'button' }, 'Disconnect');
  disconnect.addEventListener('click', async () => {
    if (!confirm('Disconnect shebang services? Tubs keep their apps and credentials, but new tubs can no longer get them until you connect again.')) return;
    try {
      await api('DELETE', '/v1/services');
      await redraw();
    } catch (err) {
      error.replaceChildren(errorBox(err));
    }
  });
  return [
    intro,
    error,
    h('p', {}, 'Connected as ', h('strong', {}, st.email ?? 'your shebang account'), free ? ' on the free tier.' : ', approved: no limits.'),
    free ? h('p', { class: 'muted' }, 'Free: TURN allows 3 relayed sessions per app at once, at 500 kbit/s each. MQTT has no traffic limit.') : '',
    h('div', { class: 'actions' }, disconnect),
  ];
}

function providersCard() {
  const card = h('section', { class: 'card section' }, h('h2', {}, 'Sign-in for your apps'), h('p', { class: 'loading' }, 'Loading'));
  const draw = async () => {
    /** @type {Providers} */
    const st = await api('GET', '/v1/auth-providers');
    if (!st) return;
    card.replaceChildren(h('h2', {}, 'Sign-in for your apps'), ...providersForm(st, draw));
  };
  draw().catch((err) => card.replaceChildren(h('h2', {}, 'Sign-in for your apps'), errorBox(err)));
  return card;
}

/** @param {Providers} st @param {() => Promise<void>} redraw */
function providersForm(st, redraw) {
  const byId = Object.fromEntries(st.providers.map((p) => [p.id, p]));
  const error = h('div');
  /** @param {string} id */
  const used = (id) => (st.usedBy[id]?.length ? `Used by ${st.usedBy[id]?.join(', ')}.` : '');
  /** @param {Provider} p */
  const savedHint = (p) => (p.enabled ? 'Saved. Leave blank to keep it.' : '');

  const use = {
    sherlock: h('input', { type: 'checkbox', checked: byId.sherlock?.enabled }),
    clerk: h('input', { type: 'checkbox', checked: byId.clerk?.enabled }),
    auth0: h('input', { type: 'checkbox', checked: byId.auth0?.enabled }),
  };
  const clerkOwn = !!byId.clerk?.shared;
  const clerkPk = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: clerkOwn ? 'Saved' : 'pk_test_... or pk_live_...' });
  const clerkSk = h('input', { type: 'password', autocomplete: 'off', placeholder: clerkOwn ? 'Saved' : 'sk_test_... or sk_live_...' });
  const clerkMode = {
    perTub: h('input', { type: 'radio', name: 'clerk-mode', value: 'per-tub', checked: !clerkOwn }),
    own: h('input', { type: 'radio', name: 'clerk-mode', value: 'own', checked: clerkOwn }),
  };
  const a0Domain = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'my-tenant.us.auth0.com', value: byId.auth0?.detail ?? '' });
  const a0Id = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: byId.auth0?.enabled ? 'Saved' : '' });
  const a0Secret = h('input', { type: 'password', autocomplete: 'off', placeholder: byId.auth0?.enabled ? 'Saved' : '' });
  const def = h('select', { 'aria-label': 'Default provider' });
  const fillDefault = () => {
    const on = /** @type {const} */ (['sherlock', 'clerk', 'auth0']).filter((id) => use[id].checked);
    const current = def.value || st.default;
    def.replaceChildren(...on.map((id) => h('option', { value: id, selected: id === current }, PROVIDER_NAMES[id])));
  };
  const clerkKeys = h(
    'div',
    {},
    h('label', { class: 'field' }, h('span', {}, 'Publishable key'), clerkPk),
    h('label', { class: 'field' }, h('span', {}, 'Secret key'), clerkSk, h('span', { class: 'hint' }, clerkOwn ? 'Saved. Leave blank to keep it.' : '')),
    h(
      'p',
      { class: 'hint' },
      'From ',
      h('a', { href: 'https://dashboard.clerk.com', target: '_blank', rel: 'noopener noreferrer' }, 'dashboard.clerk.com'),
      ' > your application > API keys. Every new tub shares this Clerk application and its users. A production Clerk application only works on subdomains of its own domain.',
    ),
  );
  const clerkFields = h(
    'div',
    { class: 'provider-fields' },
    h(
      'label',
      { class: 'check' },
      clerkMode.perTub,
      h('span', {}, 'A new Clerk app for each tub', h('br'), h('span', { class: 'muted small' }, 'Nothing to set up. Claim a tub\'s app into your Clerk account from its page when you want to keep it.')),
    ),
    h('label', { class: 'check' }, clerkMode.own, h('span', {}, 'One Clerk app of mine for every tub')),
    clerkKeys,
  );
  const a0Connect = auth0Connect(byId.auth0?.enabled ? byId.auth0.detail : undefined, redraw);
  const a0Fields = h(
    'div',
    { class: 'provider-fields' },
    a0Connect,
    h(
      'details',
      { class: 'alt' },
      h('summary', {}, 'Enter keys instead'),
      h('label', { class: 'field' }, h('span', {}, 'Domain'), a0Domain),
      h('label', { class: 'field' }, h('span', {}, 'Client ID'), a0Id),
      h('label', { class: 'field' }, h('span', {}, 'Client secret'), a0Secret, h('span', { class: 'hint' }, savedHint(byId.auth0))),
      h(
        'p',
        { class: 'hint' },
        'In ',
        h('a', { href: 'https://manage.auth0.com', target: '_blank', rel: 'noopener noreferrer' }, 'manage.auth0.com'),
        ', create a Machine to Machine application for the Auth0 Management API with the permissions create:clients, read:clients, update:clients, delete:clients, read:connections and update:connections.',
      ),
    ),
  );
  const sync = () => {
    clerkFields.hidden = !use.clerk.checked;
    clerkKeys.hidden = !clerkMode.own.checked;
    a0Fields.hidden = !use.auth0.checked;
    fillDefault();
  };
  for (const r of Object.values(clerkMode)) r.addEventListener('change', sync);
  for (const box of Object.values(use)) box.addEventListener('change', sync);
  sync();

  /** @param {'sherlock' | 'clerk' | 'auth0'} id @param {string} what @param {Node | null} fields */
  const row = (id, what, fields) =>
    h(
      'div',
      { class: 'provider' },
      h(
        'label',
        { class: 'check' },
        use[id],
        h(
          'span',
          {},
          h('strong', {}, PROVIDER_NAMES[id]),
          byId[id]?.enabled && byId[id]?.detail ? h('span', { class: 'muted small' }, ` · ${byId[id]?.detail}`) : null,
          h('br'),
          h('span', { class: 'muted small' }, [what, used(id)].filter(Boolean).join(' ')),
        ),
      ),
      fields,
    );

  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save');
  const form = h(
    'form',
    {
      onsubmit: async (/** @type {SubmitEvent} */ e) => {
        e.preventDefault();
        error.replaceChildren();
        submit.disabled = true;
        submit.textContent = 'Checking';
        try {
          await api('PUT', '/v1/auth-providers', {
            enabled: /** @type {const} */ (['sherlock', 'clerk', 'auth0']).filter((id) => use[id].checked),
            default: def.value,
            clerk: { shared: clerkMode.own.checked, publishableKey: clerkPk.value, secretKey: clerkSk.value },
            auth0: { domain: a0Domain.value, clientId: a0Id.value, clientSecret: a0Secret.value },
          });
          await redraw();
        } catch (err) {
          error.replaceChildren(errorBox(err));
          submit.disabled = false;
          submit.textContent = 'Save';
        }
      },
    },
    error,
    row('sherlock', 'Sign in with a shebang account. Nothing to set up; best for prototypes.', null),
    row('clerk', 'Hosted sign-in pages, social logins and user management. Nothing to set up.', clerkFields),
    row('auth0', 'Enterprise-grade sign-in; each tub gets its own Auth0 application. Connect your Auth0 account once.', a0Fields),
    h('label', { class: 'field' }, h('span', {}, 'Default for new tubs'), def, h('span', { class: 'hint' }, 'Agents use this unless you ask for another.')),
    h('div', { class: 'actions' }, submit),
  );
  trackDirty(form);
  return [
    h('p', { class: 'muted' }, 'Choose how people sign in to the apps your agents build. Connect each provider once; agents then set up sign-in for every new tub themselves.'),
    h('div', { class: 'section' }, form),
  ];
}

/**
 * Connect Auth0: the owner approves in Auth0 (a code to confirm), then tubd
 * makes itself an Auth0 application and turns Auth0 on.
 * @param {string | undefined} connected the tenant domain, when Auth0 is connected
 * @param {() => Promise<void>} redraw
 */
function auth0Connect(connected, redraw) {
  const box = h('div', { class: 'connect' });
  /** @param {Auth0Connect} st */
  const show = (st) => {
    if (st.state === 'waiting') {
      box.replaceChildren(
        h(
          'p',
          {},
          h('a', { class: 'btn btn-primary', href: st.url ?? '#', target: '_blank', rel: 'noopener noreferrer' }, 'Approve in Auth0'),
          ' ',
          h('span', { class: 'muted small' }, 'Check that Auth0 shows the code '),
          h('strong', { class: 'mono' }, st.code ?? ''),
          h('span', { class: 'muted small' }, ', pick your tenant and accept.'),
        ),
        h('p', { class: 'muted small' }, 'Waiting for Auth0…'),
      );
      return;
    }
    const btn = h('button', { class: connected ? 'btn btn-small' : 'btn', type: 'button', onclick: begin }, connected ? 'Connect another tenant' : 'Connect Auth0');
    box.replaceChildren(
      ...(st.state === 'failed' ? [h('p', { class: 'error small' }, `Auth0 was not connected: ${st.error ?? 'unknown error'}`)] : []),
      h('p', { class: 'row' }, btn, h('span', { class: 'muted small' }, connected ? `Connected to ${connected}.` : 'Sign in to Auth0 and approve; tubd sets up the rest.')),
    );
  };
  const watch = async () => {
    if (!box.isConnected) return; // the card was redrawn or left
    /** @type {Auth0Connect} */
    const st = await api('GET', '/v1/auth-providers/auth0/connect').catch(() => ({ state: 'failed', error: 'tubd did not answer' }));
    if (st.state === 'connected') {
      // Redrawing would throw away anything else typed into the form.
      if (box.closest('form[data-dirty]')) {
        /** @type {Providers} */
        const ps = await api('GET', '/v1/auth-providers');
        connected = ps?.providers.find((p) => p.id === 'auth0')?.detail ?? 'Auth0';
        show({ state: 'idle' });
        toast('Auth0 is connected. Save your other changes.');
      } else {
        toast('Auth0 is connected');
        await redraw();
      }
      return;
    }
    show(st);
    if (st.state === 'waiting') setTimeout(watch, 2000);
  };
  async function begin() {
    try {
      /** @type {Auth0Connect} */
      const st = await api('POST', '/v1/auth-providers/auth0/connect');
      show(st);
      window.open(st.url, '_blank', 'noopener');
      setTimeout(watch, 2000);
    } catch (err) {
      show({ state: 'failed', error: err instanceof Error ? err.message : String(err) });
    }
  }
  show({ state: 'idle' });
  return box;
}

/** Marks a form data-dirty once someone changes it; it is redrawn after saving. @param {HTMLFormElement} form */
function trackDirty(form) {
  const mark = () => form.setAttribute('data-dirty', '');
  form.addEventListener('input', mark);
  form.addEventListener('change', mark);
}

// ---- Onboarding -------------------------------------------------------------

const WELCOME_STEPS = ['Public addresses', 'Sign-in', 'Agents'];

/** @param {number} step 1-3 */
async function showWelcome(step) {
  step = Math.min(Math.max(step, 1), WELCOME_STEPS.length);
  // A form someone typed into but didn't submit would be lost by moving on.
  const unsaved = () => {
    if (!document.querySelector('main form[data-dirty]')) return false;
    toast('Save your changes first, or clear them', 'bad');
    return true;
  };
  const go = (/** @type {number} */ n) => {
    if (n < step || !unsaved()) location.hash = `#/welcome/${n}`;
  };
  const finish = async () => {
    if (unsaved()) return;
    try {
      await api('POST', '/v1/onboarding');
      location.hash = '#/';
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'bad');
    }
  };
  const steps = h(
    'ol',
    { class: 'steps', 'aria-label': 'Setup steps' },
    WELCOME_STEPS.map((label, i) => h('li', { class: i + 1 === step ? 'on' : i + 1 < step ? 'done' : '', 'aria-current': i + 1 === step ? 'step' : null }, label)),
  );
  /** @type {Node} */
  let body;
  if (step === 1) {
    body = h(
      'div',
      {},
      h('h1', {}, 'Give your apps web addresses'),
      h('p', { class: 'lead' }, 'Connect Cloudflare once and agents can put any tub online at its own address. You can skip this and do it later in Settings.'),
      tunnelCard(),
    );
  } else if (step === 2) {
    body = h(
      'div',
      {},
      h('h1', {}, 'Choose how people sign in'),
      h('p', { class: 'lead' }, 'Sherlock and Clerk work with no setup. Connect Auth0 with one sign-in if you want it. Agents use the default unless you ask for another.'),
      providersCard(),
    );
  } else {
    body = h('div', {}, h('h1', {}, 'Connect your agents'), h('p', { class: 'lead' }, 'Give an agent these instructions and it can build, deploy and publish tubs on this instance.'), agentCard());
  }
  render(
    steps,
    body,
    h(
      'div',
      { class: 'row wizard-nav' },
      step > 1 ? h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => go(step - 1) }, 'Back') : h('span'),
      h(
        'div',
        { class: 'row' },
        step < WELCOME_STEPS.length ? h('button', { class: 'btn btn-quiet', type: 'button', onclick: finish }, 'Skip setup') : null,
        step < WELCOME_STEPS.length
          ? h('button', { class: 'btn', type: 'button', onclick: () => go(step + 1) }, 'Continue')
          : h('button', { class: 'btn btn-primary', type: 'button', onclick: finish }, 'Go to my tubs'),
      ),
    ),
  );
}

/** The instructions an owner pastes into an agent. The key is filled in only when copied. */
function agentCard() {
  /** @param {string} key */
  const text = (key) =>
    [
      'You can deploy apps to my shebang tubs instance.',
      `API: ${location.origin}`,
      `Send every request with the header: Authorization: Bearer ${key}`,
      '',
      'A tub is one folder: a compose.yaml that runs with plain docker compose, a tub.yaml, and all data under the folder.',
      'Format and a complete example: https://github.com/New-Kringster/shebang-tubs (docs/design.md, examples/notes).',
      '',
      '- Deploy or update: PUT /v1/tubs/<name> with the tub zipped as the body.',
      '- Sign-in: GET /v1/auth-providers lists the providers I connected, the default and how to wire each.',
      '  Put "auth: <provider>" (or "auth: default") in tub.yaml; tubd writes the credentials into the tub\'s .env.',
      '  Pass them to your service in compose.yaml (environment: AUTH0_CLIENT_ID: ${AUTH0_CLIENT_ID} and so on).',
      '- MQTT and TURN: GET /v1/services says whether I connected shebang services and how to use each.',
      '  Put "shebang: [mqtt, turn]" (or just the one you need) in tub.yaml; tubd writes the credentials into the tub\'s .env.',
      '- Public address: PUT /v1/tubs/<name>/domain gives it https://<name>.<my domain>.',
      '- Check it: GET /v1/tubs/<name> and GET /v1/tubs/<name>/logs.',
    ].join('\n');
  const pre = h('pre', { class: 'logs agent-prompt', tabindex: '0' }, text('<API key>'));
  return h(
    'section',
    { class: 'card section' },
    pre,
    h(
      'div',
      { class: 'row section' },
      h(
        'button',
        {
          class: 'btn',
          type: 'button',
          onclick: async () => {
            try {
              const { key } = await api('GET', '/v1/api-key');
              await navigator.clipboard.writeText(text(key));
              toast('Copied, with your API key');
            } catch {
              toast('Copy is blocked here; get the key from Settings', 'bad');
            }
          },
        },
        'Copy with API key',
      ),
      h('span', { class: 'muted small' }, 'The copied text includes the key. Replace it any time in Settings.'),
    ),
  );
}

/**
 * Where Cloudflare's answer lands (through the relay page). Hands the code to
 * tubd, then goes back to where the owner started: onboarding or Settings.
 * @param {URLSearchParams} q
 */
async function finishCloudflare(q) {
  /** @type {Instance} */
  const inst = await api('GET', '/v1/instance');
  const back = inst?.onboarded ? '#/settings' : '#/welcome/1';
  render(h('div', { class: 'card' }, h('p', { class: 'loading' }, 'Connecting Cloudflare')));
  try {
    if (q.get('error')) throw new Error(q.get('error_description') || (q.get('error') === 'access_denied' ? 'access was not allowed' : q.get('error') || ''));
    await api('POST', '/v1/tunnel/connect/finish', { code: q.get('code') ?? '', state: q.get('state') ?? '' });
    toast('Cloudflare is connected. Pick a domain.');
  } catch (err) {
    toast(`Cloudflare was not connected: ${err instanceof Error ? err.message : String(err)}`, 'bad');
  }
  // Replace, so Back doesn't replay a used code.
  location.replace(back);
}

// ---- Router -----------------------------------------------------------------

function route() {
  stopPolling();
  const hash = location.hash || '#/';
  const tub = /^#\/tub\/([^/]+)$/.exec(hash);
  for (const a of document.querySelectorAll('[data-nav]')) {
    const nav = /** @type {HTMLElement} */ (a).dataset.nav;
    const on = (nav === 'settings') === hash.startsWith('#/settings');
    if (on) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  const welcome = /^#\/welcome(?:\/(\d))?$/.exec(hash);
  const connect = /^#\/connect\/cloudflare\?(.*)$/.exec(hash);
  const go = () => {
    const show = connect
      ? finishCloudflare(new URLSearchParams(connect[1]))
      : welcome
        ? showWelcome(Number(welcome[1] ?? 1))
        : tub
          ? showTub(decodeURIComponent(tub[1]))
          : hash === '#/settings'
            ? showSettings()
            : showTubs();
    show.catch((err) => render(errorBox(err)));
    main.focus({ preventScroll: true });
  };
  // Pages cross-fade, and a tub's name carries from the list into its page.
  const vt = /** @type {any} */ (document).startViewTransition;
  if (vt && !matchMedia('(prefers-reduced-motion: reduce)').matches && main.childElementCount) vt.call(document, go);
  else go();
}

/** @type {number | undefined} */
let receiptTimer;

async function start() {
  // Sign in with shebang comes back with ?error= when something went wrong.
  const q = new URLSearchParams(location.search);
  const back = q.get('error');
  if (back) {
    history.replaceState(null, '', location.pathname + location.hash);
    toast(back, 'bad');
  }
  try {
    const setup = await api('GET', '/v1/setup');
    if (setup.needed) return showSetup(setup.shebang);
    const me = await fetch('/v1/session', { credentials: 'same-origin' });
    if (!me.ok) return showSignIn(setup.methods);
    topbar.hidden = false;
    if (receiptTimer === undefined) {
      await pullReceipts();
      receiptTimer = window.setInterval(() => {
        if (!document.hidden && !topbar.hidden) pullReceipts();
      }, POLL_MS);
    }
    /** @type {Instance} */
    const inst = await api('GET', '/v1/instance');
    if (inst && !inst.onboarded && !location.hash.startsWith('#/welcome') && !location.hash.startsWith('#/connect/')) {
      location.hash = '#/welcome';
      return; // hashchange routes
    }
    route();
  } catch (err) {
    render(errorBox(err));
  }
}

document.getElementById('signout')?.addEventListener('click', async () => {
  await api('DELETE', '/v1/session').catch(() => undefined);
  showSignIn();
});
window.addEventListener('hashchange', () => {
  if (!topbar.hidden) route();
});
start();
