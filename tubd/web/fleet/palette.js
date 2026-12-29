import { fleetMark, machineMark } from './marks.js';
import { readable } from './readings.js';

// Search every machine, app and tool by name. Only used where no dashboard
// supplies its own search.
export function palette({ esc, icon, getState, faces, tools, choose }) {
  const dialog = /** @type {HTMLDialogElement} */ (document.querySelector('#palette'));
  const input = dialog.querySelector('input'), list = dialog.querySelector('ul');
  let rows = [], at = 0;
  function search() {
    const terms = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const { machines } = getState(), face = faces();
    const all = [...machines.length > 1 ? [{ key: 'scope', id: 'fleet', label: 'Fleet', detail: 'All machines', mark: fleetMark(face) }] : [],
      ...machines.flatMap(m => [
        { key: 'scope', id: m.id, label: m.name, detail: 'Machine', mark: machineMark(face.get(m.id)) },
        ...(readable(m) && m.tubs || []).map(t => ({ key: 'open', id: m.id + '/' + t.name, label: t.name, detail: m.name, mark: machineMark(face.get(m.id)) })),
      ]),
      ...[['go-tubs', 'Tubs', 'layout-grid', 'apps'], ['go-settings', 'Settings', 'settings', 'alerts rules leader']].map(([key, label, image, words]) => ({ key, id: '', label, detail: '', image, words })),
      ...tools.map(t => ({ key: t.key, id: '', label: t.label, detail: '', words: t.words, image: t.key === 'account' ? 'connect' : t.icon }))];
    return all.filter(r => terms.every(t => (r.label + ' ' + r.detail + ' ' + (r.words ?? '')).toLowerCase().includes(t)))
      .sort((a, b) => terms.length ? b.label.toLowerCase().startsWith(terms[0]) - a.label.toLowerCase().startsWith(terms[0]) : 0).slice(0, 9);
  }
  function find() {
    rows = search();
    at = 0;
    draw();
  }
  const same = (a, b) => a.key === b.key && a.id === b.id;
  // Machines and apps can go while this is open. What was marked stays
  // marked, and nothing takes its place under a finger on Enter.
  function refresh() {
    if (!dialog.open) return;
    const next = search(), marked = rows[at];
    if (next.length === rows.length && next.every((r, i) => same(r, rows[i]) && r.label === rows[i].label && r.detail === rows[i].detail)) return;
    rows = next;
    at = marked ? rows.findIndex(r => same(r, marked)) : -1;
    draw();
  }
  function draw() {
    list.innerHTML = rows.map((r, i) => `<li role="option" id="found-${i}" data-found="${i}" aria-selected="${i === at}">${r.mark ?? icon(r.image)}<b>${esc(r.label)}</b><small>${esc(r.detail)}</small></li>`).join('') ||
      '<li class="none">Nothing with that name.</li>';
    input.setAttribute('aria-activedescendant', rows[at] ? 'found-' + at : '');
  }
  function pick(i) {
    const row = rows[i];
    if (!row) return;
    // Only what is there right now can be opened.
    if (!search().some(r => same(r, row))) return refresh();
    dialog.close();
    choose(row.key, row.id);
  }
  input.addEventListener('input', find);
  input.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (rows.length) at = event.key === 'ArrowDown' ? (at + 1) % rows.length : (Math.max(at, 0) + rows.length - 1) % rows.length;
      draw();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      pick(at);
    }
  });
  dialog.addEventListener('click', (/** @type {any} */ event) => {
    const found = event.target.closest('[data-found]');
    if (found) pick(Number(found.dataset.found));
    else if (event.target === dialog) dialog.close();
  });
  return { refresh, open() {
    input.value = '';
    find();
    dialog.showModal();
  } };
}
