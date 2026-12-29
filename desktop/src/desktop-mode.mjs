import { validLook, defaultIcon } from '../ui/assets/fleet/devices.js';
import { check } from './common.mjs';

// A Desktop's job is a property of this profile. It never follows the user
// through defaults sync or a setup invitation.
export function initialMode(data, hasController) {
  if (['full', 'remote'].includes(data.desktopMode)) return data.desktopMode;
  if (hasController || data.machines.some(m => m.owned || m.here)) return 'full';
  return data.machines.length ? 'remote' : null;
}

export function deviceProfile(input) {
  check(validLook(input), 'Choose an icon and a color.');
  return { name: machineName(input.name), icon: input.icon, color: input.color };
}
export function readDevice(saved, name) {
  try { return deviceProfile(saved); }
  catch { return { name, ...defaultIcon }; }
}

export function machineName(value) {
  const name = typeof value === 'string' && value.trim().toLowerCase().replace(/\s+/g, '-');
  check(name && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name),
    'Use letters, numbers and dashes. Start and end with a letter or number.');
  return name;
}

// The native form already named the machine. The real dashboard owns
// optional services, addresses, sign-in, source control, rules and agents.
export function welcomePath(row) {
  if (row.owned && Number.isInteger(row.setupStep) && row.setupStep >= 1 && row.setupStep <= 7)
    return '/#/welcome/' + row.setupStep;
}
