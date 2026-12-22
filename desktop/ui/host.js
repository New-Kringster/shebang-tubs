import { loadXterm, pruneSheets } from './assets/xterm-csp.js';

const api = window.desktop;
let current;
api.onSsh((event) => {
  const s = current;
  if (!s) return;
  if (!s.key) {
    s.early.push(event);
    return;
  }
  show(s, event);
});

function show(s, { key, message, bytes }) {
  if (s.key !== key || s.ended) return;
  if (message) {
    s.ended = true;
    s.term.options.disableStdin = true;
    document.querySelector('#host-state').textContent = message;
    document.querySelector('[data-key=sshStop]').textContent = 'Back to terminals';
    return;
  }
  s.term.write(bytes, () => {
    if (current === s) api.sshInput({ key, consumed: bytes.length });
  });
}

export async function connect(start) {
  const { Terminal, FitAddon } = await loadXterm();
  const term = new Terminal({
    cursorBlink: !matchMedia('(prefers-reduced-motion: reduce)').matches,
    fontFamily: 'ui-monospace, Menlo, Consolas, monospace',
    fontSize: 14,
    scrollback: 3000,
    theme: { background: '#141517', foreground: '#f6f6f2' },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const container = document.querySelector('#host-screen');
  term.open(container);
  fit.fit();
  const resize = new ResizeObserver(() => fit.fit());
  resize.observe(container);
  const s = (current = { term, resize, early: [] });
  term.onData((input) => {
    if (!s.key || s.ended || current !== s) return;
    for (let i = 0; i < input.length; i += 32768) api.sshInput({ key: s.key, input: input.slice(i, i + 32768) });
  });
  s.key = await start();
  if (!s.key) return false;
  document.querySelector('#host-state').textContent = 'SSH session';
  for (const event of s.early) show(s, event);
  s.early.length = 0;
  term.focus();
  return true;
}

export function dispose() {
  if (!current) return;
  current.resize.disconnect();
  current.term.dispose();
  current = undefined;
  pruneSheets();
}
