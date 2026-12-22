import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

export const binary = { linux: 'electron', win32: 'electron.exe', darwin: 'Electron.app/Contents/MacOS/Electron' }[
  process.platform
];
export function runtime() {
  const local = resolve(import.meta.dirname, '..', '.runtime', binary);
  if (process.env.ELECTRON_PATH) return resolve(process.env.ELECTRON_PATH);
  if (existsSync(local)) return local;
  try {
    return createRequire(import.meta.url)('electron');
  } catch {
    throw new Error(
      'Install Electron with npm install --prefix tools electron@40.10.2 or set ELECTRON_PATH to its executable.',
    );
  }
}
