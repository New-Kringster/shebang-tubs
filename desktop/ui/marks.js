import { drawings } from './assets/drawings.js';
import { lookClass } from './onboarding.js';

// The two faces used everywhere: an app's own drawing in its own color, and
// the machine it runs on. Colors are checked values from a machine view.
const tones = { running: 'ok', problem: 'bad', partial: 'warn', busy: 'warn', stopped: 'off' };
export function appMark(app, look, size = '') {
  const color = /^#[0-9a-f]{6}$/.test(app.color) ? app.color : '#c3c6c9';
  const drawing = Object.hasOwn(drawings, app.icon ?? '') ? drawings[app.icon] : drawings.box;
  return `<span class="mark ${size}" aria-hidden="true"><svg viewBox="0 0 40 40"><rect width="40" height="40" rx="11" fill="${color}" fill-opacity=".17"/>
    <g transform="translate(9.2 9.2) scale(.9)" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${drawing}</g></svg>
    ${look ? machineMark(look, 'corner') : ''}<i class="dot" data-tone="${tones[app.state] ?? 'off'}"></i></span>`;
}
export const machineMark = (look, size = '') => `<span class="device-look ${lookClass(look)} ${size}" aria-hidden="true"></span>`;
// All machines at once: their colors side by side.
export const fleetMark = (looks, size = '') => {
  const some = [...looks.values()].slice(0, 4);
  return `<span class="fleet-look ${size}" data-count="${some.length}" aria-hidden="true">${some.map(l => `<i class="${lookClass(l).split(' ')[1]}"></i>`).join('')}</span>`;
};
