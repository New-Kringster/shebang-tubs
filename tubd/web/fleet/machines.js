import { machineMark } from './marks.js';
import { bytes } from './words.js';

// The Machines page: one row for each, with its name, whether it answers and
// the main action in line as the list grows. What runs on it and what is less
// common open in place. The app around it adds what only it can do.
const states = {
  Online: ['circle-check', 'Online', 'ok'],
  Offline: ['cloud-off', 'Offline', 'warn'],
  Disabled: ['lock-keyhole', 'Remote control off'],
  'Sign in': ['key-round', 'Needs sign-in'],
  Unchecked: ['circle-dashed', 'Not checked'],
};
const SHOWN = 8;

/** @typedef {{ route?: string, open?: string, tools?: string, hint?: string, meta?: [string, string][], more?: string, actions?: string, current?: boolean }} Own */
export function machineList({ esc, icon, button, faces }) {
  /** Which machines show their details. @type {Set<string>} */
  const details = new Set();
  function hint(m, own) {
    if (m.status === 'Disabled') return 'Turn it on in Fleet → Connect on ' + m.name + '.';
    if (m.status === 'Offline') return 'Check the machine’s connection.';
    if (own) return own;
    if (m.access === 'basic') return 'Update Tubs on this machine for full access.';
    if (m.glance?.cpu === undefined || m.status !== 'Online' && m.remoteStatus !== 'online') return '';
    return 'CPU ' + Math.round(m.glance.cpu) + '%' + (m.glance.memory ? ' · ' + bytes(m.glance.memory.used).replace(' ', '\u00a0') + '\u00a0RAM' : '');
  }
  function apps(m) {
    if (!m.tubs?.length) return '';
    const up = m.tubs.filter(t => t.state !== 'stopped').length;
    const chip = t => `<button type="button" class="app-chip" data-key="open" data-id="${esc(m.id + '/' + t.name)}">
        <span class="app-state" data-state="${['running', 'problem', 'partial', 'busy'].includes(t.state) ? t.state : 'stopped'}"><i aria-hidden="true"></i></span>${esc(t.name)}${t.state === 'stopped' ? '<small>Stopped</small>' : ''}</button>`;
    return `<div class="app-chips" aria-label="Apps on ${esc(m.name)}, ${up} of ${m.tubs.length} running">
      ${m.tubs.toSorted((a, b) => +(a.state === 'stopped') - +(b.state === 'stopped')).slice(0, SHOWN).map(chip).join('')}
      ${m.tubs.length > SHOWN ? `<button type="button" class="app-chip" data-key="scope" data-id="${esc(m.id)}">${m.tubs.length - SHOWN} more</button>` : ''}</div>`;
  }
  // `own` is what the app says of this machine and can do with it.
  /** @param {any} m @param {Own} [own] */
  function row(m, own = {}) {
    const { route = '', open = '', tools = '', meta = [], more = '', actions = '', current = false } = own;
    const [glyph, status, tone = ''] = states[m.status] ?? states.Unchecked, says = hint(m, own.hint), shown = details.has(m.id);
    return `<section class="panel machine"${current ? ' data-current' : ''} data-machine="${esc(m.id)}" aria-labelledby="name-${esc(m.id)}">
    <div class="machine-top">
      <div class="row identity">${machineMark(faces().get(m.id), 'icon-box')}<div>
        <h2 id="name-${esc(m.id)}">${esc(m.name)}</h2>
        ${route ? `<small>${esc(route)}</small>` : ''}${m.leads && !['off', 'offline'].includes(m.access) ? `<small class="leads">${icon('crown')}Tub leader</small>` : ''}
      </div></div>
      <div class="health"><span class="status ${tone}">${icon(glyph)}${status}</span>${says ? `<small>${esc(says)}</small>` : ''}</div>
      <div class="actions">
        ${open}
        ${tools}
        <button type="button" class="btn btn-icon" title="Machine details" aria-label="Machine details · ${esc(m.name)}" aria-controls="details-${esc(m.id)}" aria-expanded="${shown}" data-key="details" data-id="${esc(m.id)}">${icon('ellipsis')}</button>
      </div>
    </div>
    <div class="machine-details" id="details-${esc(m.id)}" ${shown ? '' : 'hidden'}>
      <div class="meta">${meta.map(([name, value]) => `<div>${esc(name)}<b>${esc(value)}</b></div>`).join('')}</div>
      ${more}
      <div class="actions">${actions}</div>
    </div>
    ${apps(m)}
  </section>`;
  }
  return { row, details };
}

// When it was last heard of, in words a person would use.
export const lastContact = m => m.status === 'Online' ? 'Now' : m.lastContact ? new Date(m.lastContact).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'No contact yet';

// Asked before a machine can no longer be used from elsewhere. `hide` also
// takes it out of Fleet. One reached through the account can't be asked back.
export function ending(m, hide) {
  const back = m.gateway ? ' You can ' + (hide ? 'link it again' : 'turn remote control back on') + ' only from ' + m.name + ' itself.' : '';
  return hide
    ? { title: 'Remove ' + m.name + ' from Fleet?', act: 'Remove from Fleet', text: m.name + ' will leave your Shebang account and lose its shared connections. Its tubs will keep running.' + back }
    : { title: 'Turn off remote control on ' + m.name + '?', act: 'Turn off', text: 'Remote sessions will close immediately. ' + m.name + ' will stay in Fleet and its tubs will keep running.' + back };
}
// The machine, Fleet, and whether something joins them.
/** @param {{ esc: (s: any) => string, icon: (name: string) => string, face?: any, name: string, linked?: boolean, broken?: string }} o */
export const shareRoute = ({ esc, icon, face, name, linked, broken }) => `<div class="share-route">
    <span>${face ? machineMark(face, 'big') : `<i>${icon('server')}</i>`}${esc(name)}</span>
    <div class="share-line ${broken ? 'broken' : linked ? 'linked' : ''}">${icon(broken || (linked ? 'cloud-check' : 'cloud'))}</div>
    <span><i>${icon('monitor')}</i>Fleet</span></div>`;

// Before there is anything to list: what to do first, over the dashboard's water.
export const scene = `<div class="sea" aria-hidden="true"><div class="waves"></div><div class="sailor"></div><div class="water"></div><div class="kelp"></div><div class="bubbles"></div><div class="fan"></div></div>`;
export const hero = (body, kind = '', live = false) => `<section class="panel hero${kind ? ' ' + kind : ''}"${live ? ' aria-live="polite"' : ''}><div>${body}</div>${scene}</section>`;
