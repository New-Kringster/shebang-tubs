// The page a guest opens from an assist link: who wants to connect and what
// that allows, the one command to run for their system, the session's live
// state, and an E-Stop that cuts the connection at the hub at once.
import { escapeHtml } from './http.ts';
import type { AssistSession } from './hub.ts';

export interface AssistPageInput {
  session: AssistSession;
  /** This browser opened the link first, so it is shown the command. */
  mine: boolean;
  /** The code for the command, while the session waits for the guest. */
  code?: string;
  publicUrl: string;
  token: string;
  nonce: string;
}

const ENDED: Record<string, string> = {
  stopped: 'You stopped the session. The connection is cut and nothing was left on this computer.',
  ended: 'The helper ended the session. The connection is cut.',
  expired: 'The session ran out of time. The connection is cut.',
  left: 'The program was stopped on this computer, so the session ended. Nothing was left behind.',
  lost: 'This computer stopped answering, so the session ended. The connection is cut.',
  suspended: 'The session was ended by shebang.',
};

export function assistPageHtml(p: AssistPageInput): string {
  const s = p.session;
  const who = escapeHtml(s.ownerName);
  const forwards = s.forwards.length
    ? `<li>They can also reach ${s.forwards.map((f) => `${escapeHtml(f.name)} (port ${f.port})`).join(', ')} on this computer, through the same connection.</li>`
    : '';
  const unix = p.code ? `curl -fsSL ${p.publicUrl}/a/${p.code} | sh` : '';
  const win = p.code ? `irm ${p.publicUrl}/a/${p.code}.ps1 | iex` : '';
  const commands = p.code
    ? `<section class="card" id="run">
  <h2>Connect this computer</h2>
  <div class="tabs" role="tablist">
    <button role="tab" data-os="mac" aria-selected="true">macOS</button>
    <button role="tab" data-os="win" aria-selected="false">Windows</button>
    <button role="tab" data-os="linux" aria-selected="false">Linux</button>
  </div>
  <div class="os" data-for="mac"><p>Open Terminal (press Command and Space, type Terminal), paste this and press Return.</p><div class="cmd"><code>${escapeHtml(unix)}</code><button class="copy" data-copy="${escapeHtml(unix)}">Copy</button></div></div>
  <div class="os" data-for="win" hidden><p>Open PowerShell (press the Windows key, type PowerShell), paste this and press Enter.</p><div class="cmd"><code>${escapeHtml(win)}</code><button class="copy" data-copy="${escapeHtml(win)}">Copy</button></div></div>
  <div class="os" data-for="linux" hidden><p>Open a terminal, paste this and press Enter.</p><div class="cmd"><code>${escapeHtml(unix)}</code><button class="copy" data-copy="${escapeHtml(unix)}">Copy</button></div></div>
  <p class="small">The command works once. It needs no password and installs nothing.</p>
</section>`
    : s.state === 'waiting' && !p.mine
      ? `<section class="card"><h2>Connect this computer</h2><p>This link was opened on another device first, so the command is shown there. Ask ${who} for a new link if that wasn't you. You can still stop the session from here.</p></section>`
      : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex">
<title>shebang assist</title>
<style>
@font-face { font-family: "Archivo"; font-weight: 400 800; font-display: swap; src: url("/status/archivo.woff2") format("woff2"); }
:root {
  color-scheme: dark;
  --ground: oklch(0.115 0.012 22); --plate: oklch(0.165 0.012 22); --well: oklch(0.09 0.01 22); --edge: oklch(1 0 0 / 0.075);
  --ink: oklch(0.96 0.005 30); --ink-2: oklch(0.76 0.012 30); --ink-3: oklch(0.58 0.012 30);
  --ok: oklch(0.83 0.14 182); --warn: oklch(0.85 0.15 80); --bad: oklch(0.65 0.245 27);
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--ground); color: var(--ink); font: 15px/1.55 "Archivo", system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
main { max-width: 680px; margin: 0 auto; padding: 32px 16px 64px; }
.brand { font-size: 13px; font-weight: 650; color: var(--ink-3); letter-spacing: 0.01em; margin-bottom: 28px; }
h1 { font-size: 26px; line-height: 1.2; font-weight: 750; letter-spacing: -0.01em; margin: 0 0 8px; }
h2 { font-size: 15px; font-weight: 650; margin: 0 0 10px; }
.lede { color: var(--ink-2); margin: 0 0 24px; }
.card { background: var(--plate); border: 1px solid var(--edge); border-radius: 14px; padding: 18px 20px; margin: 0 0 14px; }
ul { margin: 0; padding-left: 18px; } li + li { margin-top: 6px; }
p { margin: 0 0 10px; } p:last-child { margin-bottom: 0; }
.small { font-size: 12.5px; color: var(--ink-3); }
.tabs { display: flex; gap: 6px; margin-bottom: 12px; }
.tabs button { font: inherit; font-size: 13.5px; font-weight: 600; color: var(--ink-2); background: transparent; border: 1px solid var(--edge); border-radius: 999px; padding: 5px 14px; cursor: pointer; }
.tabs button[aria-selected="true"] { color: var(--ground); background: var(--ink); border-color: var(--ink); }
.cmd { display: flex; gap: 8px; align-items: stretch; background: var(--well); border: 1px solid var(--edge); border-radius: 10px; padding: 10px 10px 10px 14px; margin-bottom: 10px; }
.cmd code { flex: 1; font: 13.5px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; overflow-wrap: anywhere; align-self: center; }
.copy { font: inherit; font-size: 13px; font-weight: 650; color: var(--ink); background: oklch(1 0 0 / 0.08); border: 0; border-radius: 8px; padding: 6px 12px; cursor: pointer; }
.state { display: flex; align-items: center; gap: 10px; font-weight: 650; }
.dot { width: 10px; height: 10px; border-radius: 50%; background: var(--ink-3); flex: none; }
.dot.ok { background: var(--ok); box-shadow: 0 0 0 4px oklch(0.83 0.14 182 / 0.18); } .dot.warn { background: var(--warn); } .dot.bad { background: var(--bad); }
#events { list-style: none; padding: 0; margin: 12px 0 0; font-size: 13.5px; color: var(--ink-2); }
#events li + li { margin-top: 4px; } #events time { color: var(--ink-3); font-variant-numeric: tabular-nums; margin-right: 8px; }
.stop { display: block; width: 100%; font: inherit; font-size: 18px; font-weight: 750; letter-spacing: 0.01em; color: #fff; background: var(--bad); border: 0; border-radius: 14px; padding: 18px; cursor: pointer; margin: 18px 0 8px; }
.stop:hover { filter: brightness(1.08); } .stop:active { transform: translateY(1px); }
.stop[disabled] { background: oklch(0.3 0.01 30); color: var(--ink-3); cursor: default; }
@media (prefers-reduced-motion: no-preference) { .dot.ok { transition: box-shadow 0.3s; } }
</style>
</head>
<body>
<main>
<div class="brand">shebang assist</div>
<h1>${who} wants to help with this computer</h1>
<p class="lede">${s.label ? escapeHtml(s.label) + '. ' : ''}Nothing happens until you run the command below, and you can stop it at any time.</p>

<section class="card">
  <h2>What this allows</h2>
  <ul>
    <li>${who} can open a terminal on this computer, as you, and run commands there. They don't need your password.</li>
    ${forwards}
    <li>Only ${who}'s own machines can connect, through shebang's hub. Nothing else on your network is reachable.</li>
    <li>It ends by itself at <time id="until" datetime="${escapeHtml(s.expiresAt)}">${escapeHtml(s.expiresAt.slice(11, 16))} UTC</time>, or when you press Stop, press Ctrl+C or close the window.</li>
  </ul>
</section>

${commands}

<section class="card" aria-live="polite">
  <div class="state"><span class="dot" id="dot"></span><span id="state">Checking...</span></div>
  <ul id="events"></ul>
</section>

<button class="stop" id="stop">Stop now</button>
<p class="small">Stop cuts the connection at shebang's hub straight away, even if this computer doesn't respond, and the program on this computer removes itself.</p>
</main>
<script nonce="${p.nonce}">
(() => {
  const token = ${JSON.stringify(p.token)};
  const ended = ${JSON.stringify(ENDED)};
  const $ = (id) => document.getElementById(id);
  const until = $('until');
  until.textContent = new Date(until.getAttribute('datetime')).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  const tabs = [...document.querySelectorAll('[role=tab]')];
  const pick = (os) => {
    for (const t of tabs) t.setAttribute('aria-selected', String(t.dataset.os === os));
    for (const p of document.querySelectorAll('.os')) p.hidden = p.dataset.for !== os;
  };
  for (const t of tabs) t.addEventListener('click', () => pick(t.dataset.os));
  const ua = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || navigator.userAgent;
  if (tabs.length) pick(/win/i.test(ua) ? 'win' : /linux|x11/i.test(ua) && !/android/i.test(ua) ? 'linux' : 'mac');
  for (const b of document.querySelectorAll('.copy')) b.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied'; } catch { b.textContent = 'Select and copy'; }
    setTimeout(() => (b.textContent = 'Copy'), 1800);
  });

  const what = (e) => ({
    opened: 'This page was opened',
    connected: 'This computer connected' + (e.detail ? ' (' + e.detail + ')' : ''),
    'ssh-open': 'A terminal was opened' + (e.detail ? ' by ' + e.detail : ''),
    'ssh-close': 'A terminal was closed',
    ended: 'The session ended',
  })[e.type] || e.type;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  let done = false;
  const show = (st) => {
    const dot = $('dot');
    if (st.state === 'ended') {
      done = true;
      dot.className = 'dot';
      $('state').textContent = ended[st.endedReason] || 'The session has ended.';
      $('stop').disabled = true;
      $('stop').textContent = 'Session ended';
      const run = $('run'); if (run) run.hidden = true;
    } else if (st.state === 'connected') {
      dot.className = st.online ? 'dot ok' : 'dot warn';
      $('state').textContent = st.online ? 'Connected. ' + ${JSON.stringify(s.ownerName)} + ' can reach this computer.' : 'Connected, waiting for this computer to answer...';
      const run = $('run'); if (run) run.hidden = true;
    } else {
      dot.className = 'dot';
      $('state').textContent = 'Waiting for this computer to run the command.';
    }
    $('events').innerHTML = st.events.slice().reverse().map((e) =>
      '<li><time>' + new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + '</time>' + esc(what(e)) + '</li>').join('');
  };
  const poll = async () => {
    try {
      const r = await fetch('/assist/' + token + '/status', { cache: 'no-store' });
      if (r.ok) show(await r.json());
    } catch {}
    if (!done) setTimeout(poll, 2000);
  };
  $('stop').addEventListener('click', async () => {
    const b = $('stop');
    b.disabled = true;
    b.textContent = 'Stopping...';
    try {
      const r = await fetch('/assist/' + token + '/stop', { method: 'POST', headers: { 'x-shebang-assist': '1' } });
      if (r.ok) show(await r.json());
      else throw new Error();
    } catch {
      b.disabled = false;
      b.textContent = 'Stop now (try again)';
    }
  });
  poll();
})();
</script>
</body>
</html>`;
}
