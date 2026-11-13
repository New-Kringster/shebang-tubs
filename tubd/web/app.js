// @ts-check
// shebang tubs dashboard. Plain browser JavaScript, no build step; typechecked
// with `npx tsc -p web`. All text from the API goes in through textContent
// (the h() helper), never innerHTML.

/**
 * @typedef {{ service: string, state: string, health: string, exitCode: number }} Service
 * @typedef {{ name: string, port?: number, url?: string, createdAt: string, services: Service[], activity?: string }} Tub
 * @typedef {{ level: string, service?: string, message: string }} Issue
 * @typedef {{ version: string, hostAddress: string, portRange: [number, number] }} Instance
 */

const TUB_NAME = /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/;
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
  const res = await fetch(path, {
    method,
    headers,
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const type = res.headers.get('content-type') ?? '';
  const data = type.includes('json') ? await res.json() : await res.text();
  if (!res.ok) {
    if (res.status === 401 && path !== '/v1/session') return void showSignIn();
    throw new ApiError(res.status, (data && (data.message || data.error)) || `request failed (${res.status})`, data?.issues);
  }
  return data;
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

/** @param {string} text @param {'ok' | 'bad'} [tone] */
function toast(text, tone = 'ok') {
  const el = h('div', { class: 'toast', dataset: { tone } }, text);
  document.getElementById('toasts')?.append(el);
  setTimeout(() => el.remove(), tone === 'bad' ? 8000 : 4000);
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

/** @param {Tub} tub */
function statusBadge(tub) {
  const { label, tone } = tubStatus(tub);
  return h('span', { class: 'status', dataset: { tone } }, label);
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

function showSignIn() {
  stopPolling();
  topbar.hidden = true;
  const error = h('div');
  const user = h('input', { type: 'text', name: 'username', autocomplete: 'username', required: true });
  const pass = h('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true });
  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Sign in');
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
        }
      },
    },
    error,
    h('label', { class: 'field' }, h('span', {}, 'User name'), user),
    h('label', { class: 'field' }, h('span', {}, 'Password'), pass),
    h('div', { class: 'actions' }, submit),
  );
  render(h('section', { class: 'auth' }, brandLarge(), h('h1', {}, 'Sign in'), h('p', {}, 'Sign in as the owner of this instance.'), form));
  user.focus();
}

function showSetup() {
  stopPolling();
  topbar.hidden = true;
  const error = h('div');
  const code = h('input', { type: 'text', name: 'code', autocomplete: 'off', required: true, placeholder: 'XXXX-XXXX-XXXX', spellcheck: 'false' });
  const user = h('input', { type: 'text', name: 'username', autocomplete: 'username', required: true, pattern: '[A-Za-z0-9._@\\-]{1,64}' });
  const pass = h('input', { type: 'password', name: 'password', autocomplete: 'new-password', required: true, minLength: 10 });
  const again = h('input', { type: 'password', name: 'again', autocomplete: 'new-password', required: true });
  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Create owner account');
  const form = h(
    'form',
    {
      onsubmit: async (/** @type {SubmitEvent} */ e) => {
        e.preventDefault();
        error.replaceChildren();
        if (pass.value !== again.value) return error.replaceChildren(errorBox(new ApiError(400, 'the passwords do not match')));
        submit.disabled = true;
        try {
          await api('POST', '/v1/setup', { code: code.value, username: user.value, password: pass.value });
          toast('Owner account created');
          start();
        } catch (err) {
          error.replaceChildren(errorBox(err));
          submit.disabled = false;
        }
      },
    },
    error,
    h(
      'label',
      { class: 'field' },
      h('span', {}, 'Setup code'),
      code,
      h('span', { class: 'hint' }, 'tubd printed it when it first started. Run ', h('code', {}, 'docker compose logs tubd'), ' where you installed it.'),
    ),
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
      h('h1', {}, 'Set up this instance'),
      h('p', {}, 'Create the owner account. You sign in with it to run, export and delete tubs.'),
      form,
    ),
  );
  code.focus();
}

// ---- Tub list ---------------------------------------------------------------

async function showTubs() {
  const grid = h('div', { class: 'tub-grid' });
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
          h('h2', {}, 'No tubs yet'),
          h('p', {}, 'Deploy a tub zip: one an agent built, or one exported from another instance. Its data comes with it.'),
          h('button', { class: 'btn btn-primary', type: 'button', onclick: () => deployDialog() }, 'Deploy a tub'),
        ),
      );
      return;
    }
    grid.replaceChildren(
      ...tubs.map((t) =>
        h(
          'a',
          { class: 'card tub-card', href: `#/tub/${encodeURIComponent(t.name)}` },
          h('div', { class: 'row' }, h('span', { class: 'name' }, t.name)),
          statusBadge(t),
          h('div', { class: 'meta' }, [t.port ? `Port ${t.port}` : 'No public port', `${t.services.length} services`, `Since ${when(t.createdAt)}`].join(' · ')),
        ),
      ),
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
  const services = h('div', { class: 'card section' });
  const logs = logsPanel(name);
  render(h('a', { class: 'back', href: '#/' }, 'All tubs'), head, details, services, logs.el);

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
      h('div', { class: 'stack' }, h('h1', {}, tub.name), statusBadge(tub)),
      h(
        'div',
        { class: 'row' },
        tub.url && running ? h('a', { class: 'btn', href: tub.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open') : null,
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
        h('dt', {}, 'Address'),
        h('dd', {}, tub.url ? h('a', { href: tub.url, target: '_blank', rel: 'noopener noreferrer' }, tub.url) : 'No public service'),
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
                  h('td', { class: 'mono' }, s.service),
                  h('td', {}, s.state === 'exited' ? `exited (${s.exitCode})` : s.state),
                  h('td', { class: 'muted' }, s.health || '—'),
                ),
              ),
            ),
          )
        : h('p', { class: 'muted' }, 'No containers. Start the tub to create them.'),
    );
    logs.setServices(tub.services.map((s) => s.service));
  };

  /** @param {string} tub @param {'start' | 'stop'} action @param {string} done */
  async function act(tub, action, done) {
    try {
      await api('POST', `/v1/tubs/${encodeURIComponent(tub)}/${action}`);
      toast(`${done} ${tub}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'bad');
    }
    await refresh().catch(() => undefined);
  }

  await refresh();
  await logs.load();
  poll(refresh);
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
          try {
            const r = await uploadTub(name.value, f, pass.value, (x) => {
              bar.value = x;
              if (x >= 1) {
                bar.removeAttribute('value'); // indeterminate while tubd works
                note.textContent = 'Deploying. Building images can take a few minutes.';
              }
            });
            close();
            toast(r.created ? `Deployed ${r.name}` : `Updated ${r.name}; its data was kept`);
            for (const w of r.warnings ?? []) toast(`Warning${w.service ? ` in ${w.service}` : ''}: ${w.message}`, 'bad');
            const target = `#/tub/${encodeURIComponent(r.name)}`;
            if (location.hash === target) route();
            else location.hash = target; // hashchange routes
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
            toast(`Exported ${name}`);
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
            toast(`Deleted ${name}`);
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
  /** @type {[{ username?: string }, Instance]} */
  const [me, inst] = await Promise.all([api('GET', '/v1/session'), api('GET', '/v1/instance')]);
  if (!me || !inst) return;

  const pwError = h('div');
  const current = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const next = h('input', { type: 'password', autocomplete: 'new-password', required: true, minLength: 10 });
  const again = h('input', { type: 'password', autocomplete: 'new-password', required: true });
  const pwSubmit = h('button', { class: 'btn', type: 'submit' }, 'Change password');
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
          toast('Password changed; other sessions were signed out');
        } catch (err) {
          pwError.replaceChildren(errorBox(err));
        }
        pwSubmit.disabled = false;
      },
    },
    pwError,
    // Tells password managers which account this is.
    h('input', { type: 'text', name: 'username', autocomplete: 'username', value: me.username ?? '', hidden: true, readOnly: true }),
    h('label', { class: 'field' }, h('span', {}, 'Current password'), current),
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
              toast('API key replaced');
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
      h('div', { class: 'section' }, pwForm),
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
  const show = tub ? showTub(decodeURIComponent(tub[1])) : hash === '#/settings' ? showSettings() : showTubs();
  show.catch((err) => render(errorBox(err)));
  main.focus({ preventScroll: true });
}

async function start() {
  try {
    const setup = await api('GET', '/v1/setup');
    if (setup.needed) return showSetup();
    const me = await fetch('/v1/session', { credentials: 'same-origin' });
    if (!me.ok) return showSignIn();
    topbar.hidden = false;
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
