const $ = selector => document.querySelector(selector);
const board = $('main'), status = $('p'), output = $('output');
let key, dragging, snapshot, busy = false;
async function request(path, method = 'GET', action) {
  const res = await fetch(path, { method, headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify(action) });
  const value = await res.json();
  if (!res.ok) throw Error(value.error);
  return value;
}
function attempt(fn) {
  return async e => {
    e?.preventDefault();
    try { await fn(e); } catch (err) { status.textContent = err.message; }
  };
}
const commit = async action => { await request('/actions', 'POST', action); await refresh(); };
function note(item) {
  const { id, revision, author, text, x, y } = item;
  const b = document.createElement('button'), by = document.createElement('small');
  b.className = 'note ' + author;
  by.textContent = author === 'agent' ? 'Agent' : 'You';
  b.append(by, text);
  const place = (x, y) => {
    b.style.left = 'calc((100% - var(--note-width)) * ' + x/100 + ')';
    b.style.top = 'calc((100% - 150px) * ' + y/100 + ')';
  };
  place(x, y);
  const move = (x, y) => commit({ type: 'move', id, revision, x, y });
  b.onpointerdown = e => {
    if (dragging) return;
    dragging = b;
    b.setPointerCapture(e.pointerId);
    const clamp = n => Math.max(0, Math.min(100, Math.round(n)));
    let nx = x, ny = y;
    b.onpointermove = ev => {
      nx = clamp(x + 100*(ev.clientX-e.clientX)/(board.clientWidth-b.offsetWidth));
      ny = clamp(y + 100*(ev.clientY-e.clientY)/(board.clientHeight-150));
      place(nx, ny);
    };
    b.onlostpointercapture = attempt(async () => {
      b.onpointermove = null;
      dragging = null;
      if (nx !== x || ny !== y) { snapshot = null; await move(nx, ny); }
    });
  };
  b.onkeydown = attemptKey;
  function attemptKey(e) {
    if (e.key === 'Delete') return attempt(() => commit({ type: 'remove', id, revision }))(e);
    const delta = { ArrowLeft: [-5,0], ArrowRight: [5,0], ArrowUp: [0,-5], ArrowDown: [0,5] }[e.key];
    if (delta) return attempt(() => move(...[x,y].map((n,i) => Math.max(0, Math.min(100,n+delta[i])))))(e);
  }
  b.dataset.id = id;
  return b;
}
async function refresh() {
  if (busy || dragging) return;
  busy = true;
  try {
    const items = await request('/state');
    const next = JSON.stringify(items);
    if (!dragging && snapshot !== next) {
      const focus = document.activeElement.dataset.id;
      board.replaceChildren(...items.map(note));
      if (focus) board.querySelector('[data-id="' + focus + '"]')?.focus();
      snapshot = next;
      status.textContent = 'Drag notes or use arrow keys to move. Press Delete to remove a selected note.';
    }
  } finally { busy = false; }
}
$('#login').onsubmit = attempt(async () => {
  key = $('#login input').value;
  await refresh();
  $('#login').reset();
  $('#login').hidden = true;
  for (const el of document.querySelectorAll('#add,#invite,#revoke')) el.hidden = false;
  setInterval(attempt(refresh), 1500);
});
$('#add').onsubmit = attempt(async () => {
  const n = board.children.length;
  await commit({ type: 'add', text: $('#add input').value, x: (n%3)*50, y: (Math.floor(n/3)%3)*50 });
  $('#add').reset();
});
$('#invite').onclick = attempt(async () => {
  const { token } = await request('/agent', 'POST');
  output.textContent = 'One-hour board key. Share privately with your agent. ' + token;
  $('#hide').hidden = false;
});
$('#hide').onclick = () => { output.textContent = ''; $('#hide').hidden = true; };
$('#revoke').onclick = attempt(async () => {
  await request('/agent', 'DELETE');
  $('#hide').click();
  status.textContent = 'Agent access revoked.';
});
