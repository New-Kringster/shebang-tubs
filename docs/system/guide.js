const $ = selector => document.querySelector(selector);
const all = selector => [...document.querySelectorAll(selector)];
const deck = $('.specimen .deck');
deck.querySelector('[data-open=History]').remove();
deck.querySelector('.wordmark').lastElementChild.textContent = 'Overview';
$('.help').append(icon('info', 19));
$('.help').onclick = () => $('dialog').showModal();
$('dialog button').onclick = () => $('dialog').close();

const states = [
  [.12, 'Below 25%'], [.43, '25–59%'], [.70, '60–84%'],
  [.92, '85–99%'], [1.1, '100% and up'], [null, 'No data'],
];
let reading;
function showPressure(value) {
  reading = value;
  const { peak } = pressure({ cpus: 1, load: [0, value], memory: null, disk: null });
  $('#score').replaceChildren(...(peak ? [String(Math.round(peak.value * 100)), h('small', {}, '%')] : ['–']));
  $('#condition').textContent = peak?.word ?? 'Unavailable';
  $('.status').dataset.tone = peak?.tone ?? 'off';
  all('#presets button').forEach((button, i) => button.setAttribute('aria-pressed', String(value === states[i][0])));
  drawSea(deck, value);
}
states.forEach(([value, label]) => {
  const { peak } = pressure({ cpus: 1, load: [0, value], memory: null, disk: null });
  $('#presets').append(h('button', { dataset: {tone: peak?.tone ?? 'off'}, onclick: () => showPressure(value) },
    h('i'), h('strong', {}, peak?.word ?? 'Unavailable'), h('span', {}, label)));
});
new ResizeObserver(() => drawSea(deck, reading)).observe(deck);
showPressure(.7);

const tokens = [
  ['ground', 'Frame'], ['surface', 'Panel'], ['raised', 'Raised'], ['well', 'Inset'],
  ['ink', 'Text'], ['ink-2', 'Body'], ['ink-3', 'Muted'],
  ['ok', 'Healthy'], ['warn', 'Warning'], ['bad', 'Critical'], ['paused', 'Paused'], ['off', 'Inactive'],
];
tokens.forEach(([token, label], index) => {
  const swatch = h('button', { title: '--' + token }, h('i', { style: 'background:var(--' + token + ')' }), label);
  swatch.onclick = () => {
    all('.swatches button').forEach(el => el.setAttribute('aria-pressed', String(el === swatch)));
    const value = getComputedStyle(document.body).getPropertyValue('--' + token).trim();
    $('#css-value').textContent = '--' + token + ': ' + value;
  };
  $(index < 7 ? '#neutrals' : '#tones').append(swatch);
});
$('#neutrals button').click();
for (const name of ['compass', 'grid', 'clock', 'gear', 'cpu', 'memory', 'drive', 'gauge', 'shield', 'terminal', 'camera', 'layers']) {
  $('#icons').append(h('div', {}, icon(name, 22), h('span', {}, name)));
}
for (const name of ['sm', 'md', 'lg', 'pill']) {
  const radius = getComputedStyle(document.body).getPropertyValue('--r-' + name).trim();
  $('#radii').append(h('div', {style:'border-radius:' + radius}, name === 'pill' ? 'Pill' : radius));
}
for (const space of [4, 8, 12, 16, 24, 32]) {
  $('#spacing').append(h('div', {}, h('i', {style:'height:' + space + 'px'}), space));
}

const original = { machine: { cpus: 24, memoryBytes: 24 * GiB }, cpus: 1.5, memory: GiB, memoryHigh: 768 * MiB, pids: 500 };
const choice = (name, value, label, checked) => h('label', {class:'seg-opt'}, h('input', {type:'radio', name, value, checked}), label);
for (const label of ['Off', 'Fair', 'Capped']) $('#mode').append(choice('mode', label, label, label === 'Capped'));
const caps = capControls(original);
const fair = h('div', {class:'seg', role:'group', 'aria-label':'Share'}, ['Low','Normal','High'].map(v => choice('share', v, v, v === 'Normal')));
$('#fields').append(caps, fair);
function updateMode() {
  const mode = $('#mode :checked').value;
  caps.hidden = mode !== 'Capped';
  fair.hidden = mode !== 'Fair';
  $('#advice').textContent = {
    Off: 'This tub can use any available resources.',
    Fair: 'Set its share when tubs compete for CPU or disk.',
    Capped: 'Use M or G for memory. Clear a field to remove a limit.',
  }[mode];
}
function feedback(text, dirty) {
  $('#feedback').textContent = text;
  $('#save').disabled = !dirty;
  $('#save').classList.toggle('btn-primary', dirty);
}
$('.control-panel').addEventListener('input', () => {
  updateMode();
  feedback('Not saved', true);
});
$('#reset').onclick = () => {
  caps.querySelectorAll('.slider-exact').forEach(field => {
    field.value = field.defaultValue;
    field.dispatchEvent(new Event('input'));
  });
  $('#mode [value=Capped]').checked = true;
  $('#fields [value=Normal]').checked = true;
  updateMode();
  feedback('Sample values', false);
};
$('#save').onclick = () => {
  if (!caps.hidden) {
    const val = key => caps.querySelector('[name=' + key + ']').value.trim();
    const hard = sizeBytes(val('memory'));
    const soft = sizeBytes(val('memoryHigh'));
    const reserved = sizeBytes(val('memoryLow'));
    if (val('cpus') && !(+val('cpus') >= .05 && +val('cpus') <= 24)) return feedback('CPU must be between 0.05 and 24.', true);
    if (['memory','memoryHigh','memoryLow'].some(k => val(k) && !Number.isFinite(sizeBytes(val(k))))) return feedback('Use a size like 512M or 2G.', true);
    if (hard < 32*MiB || soft < 32*MiB) return feedback('Memory limits start at 32M.', true);
    if (soft > hard || reserved > hard) return feedback('Soft and reserved limits must fit in memory.', true);
    const pids = +val('pids');
    if (val('pids') && (!Number.isInteger(pids) || pids < 16 || pids > 1000000)) return feedback('Use 16 to 1,000,000 processes.', true);
    if (!['cpus','memory','memoryHigh','pids'].some(val)) return feedback('Set a cap or choose Off.', true);
  }
  feedback('Saved in this example only', false);
};
const actions = {
  Save: 'Give the primary action a white fill once a change is ready to save. Use only one primary action per form.',
  Cancel: 'Use a neutral outline for a secondary action. Cancel should leave the original values intact.',
  Delete: 'Reserve red for destructive actions. Name the affected tub and explain what will be lost before asking for confirmation.',
};
all('.examples button').forEach(button => button.onclick = () => {
  $('#action-copy').textContent = actions[button.textContent];
});
$('#advanced').onchange = () => $('#advanced-copy').hidden = !$('#advanced').checked;
updateMode();

const captions = {
  'settings-network': 'Keep the menu of pages on the left, and make it the first screen on phones. Give each section one card. Lead with what people come for, make the rest smaller, and fold away what is used once.',
  'settings-alerts': 'Show how many alerts are enabled in each group. Open a group to change its switches or a recent alert to read the details.',
  'settings-snapshots': 'Show the schedule and the limits per tub side by side, so they read at a glance.',
  'settings-agents-setup': 'Keep connected agents visible. Open instructions and permissions only when someone starts setup.',
  overview: 'Start with pressure and the tubs that need attention. On wide screens, use the extra column for apps and mesh.',
  'overview-advanced': 'Keep the same meter and navigation. Show which tubs use the selected resource and how much of each allowance remains.',
  tub: 'Keep the tub’s image, name and warnings together. Stack failures above slowdowns, then compare usage and traffic visually.',
  'tub-limits': 'Show current usage first. Place each exact value beside its slider on wide screens and above the track on phones.',
};
const narrow = matchMedia('(max-width:600px)');
let screenName = 'overview', device = narrow.matches ? 'mobile' : 'desktop';
narrow.onchange = () => { device = narrow.matches ? 'mobile' : 'desktop'; layout(); };
function layout() {
  const key = screenName + '.' + device;
  $('#sample').dataset.key = key;
  $('#sample').src = examples[key];
  $('#sample').alt = screenName + ' on ' + device + '. ' + captions[screenName];
  $('#layout-copy').textContent = captions[screenName];
  all('[data-screen], [data-device]').forEach(button => button.setAttribute('aria-pressed',
    String(button.dataset.screen === screenName || button.dataset.device === device)));
}
all('[data-screen]').forEach(button => button.onclick = () => { screenName = button.dataset.screen; layout(); });
all('[data-device]').forEach(button => button.onclick = () => { device = button.dataset.device; layout(); });
layout();

function navigate() {
  const pages = all('[role=main] > section');
  const active = pages.find(section => '#' + section.id === location.hash) ?? pages[0];
  pages.forEach(section => section.hidden = section !== active);
  all('.mast a').forEach(link => link.hash === '#' + active.id ? link.setAttribute('aria-current','page') : link.removeAttribute('aria-current'));
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', navigate);
navigate();
