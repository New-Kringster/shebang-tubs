import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { check, Notice } from './common.mjs';
import { vmEngine } from './vm-engine.mjs';
import { wslEngine } from './wsl-engine.mjs';

export function engineFor(profile) {
  return process.platform === 'win32' ? wslEngine(profile) : vmEngine(profile);
}

// Only a fresh local installation may choose another engine. Once a
// controller exists its exact engine and data volume stay pinned.
export function dockerOffer(node, reason) {
  const engine = node.engine;
  if (!engine || node.invalid || (node.record && !node.managed)) return;
  const ready = reason === 'desktop';
  if (ready && (!engine.virtualized || node.managed)) return;
  if (!ready && !['missing', 'stopped', 'local', 'retry'].includes(reason)) return;
  const installed = engine.installed();
  return {
    existing: ready,
    installed,
    description: installed ? 'Tubs will start the Docker Engine on this computer.' : engine.description,
    size: installed ? undefined : engine.size,
  };
}

function desktopApp() {
  if (process.platform === 'darwin') return '/Applications/Docker.app';
  if (process.platform === 'win32')
    return join(process.env.ProgramFiles || 'C:\\Program Files', 'Docker', 'Docker', 'Docker Desktop.exe');
}

// An old controller can still belong to Docker Desktop. Never start the
// GUI automatically or redirect that controller to a new, empty runtime.
export function dockerHelp(node, reason) {
  const desktop = desktopApp();
  return {
    start: !node.managed && !!desktop && existsSync(desktop) && ['missing', 'stopped'].includes(reason),
    guide: !node.managed,
  };
}

export async function helpWithDocker(action, available, open, launch) {
  check(available, 'Check Docker first.');
  if (action === 'guide' && available.guide) return open('https://docs.docker.com/engine/install/');
  check(action === 'start' && available.start && desktopApp() && existsSync(desktopApp()), 'Check Docker first.');
  if (await launch(desktopApp())) throw new Notice('Open Docker Desktop from your applications.');
}
