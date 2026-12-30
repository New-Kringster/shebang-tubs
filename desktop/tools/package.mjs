// Native portable packages, using a locally provisioned Electron distribution.
// Builds offline. macOS can optionally use an installed signing identity.
import { cp, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { runtime } from './runtime.mjs';

const mac = process.platform === 'darwin';
const win = process.platform === 'win32';
const { productName: title, version } = JSON.parse(await readFile('package.json', 'utf8'));
const output = resolve('dist', process.platform + '-' + process.arch);
const bundle = mac ? join(output, title + '.app') : output;
const resources = join(bundle, mac ? 'Contents/Resources' : 'resources');
const root = join(resources, 'app');
const source = mac ? resolve(dirname(runtime()), '../..') : dirname(runtime());
const copy = (from, to) => cp(from, to, { recursive: true, verbatimSymlinks: true });
await mkdir('dist', { recursive: true });
await mkdir(output).catch(() => {
  throw Error('Move the previous package out of ' + output + ' first.');
});
// The offline runtime can also hold the staged Docker context and the tunnel's
// program. Ship them once, in resources, where the app expects them.
const stagedServer = resolve('.runtime/server'), tunnel = resolve('.runtime/mesh');
const staged = ['server', 'mesh'].map(name => resolve(source, name));
await cp(source, bundle, {
  recursive: true, verbatimSymlinks: true,
  filter: path => !staged.includes(resolve(path)),
});
await rm(join(resources, 'default_app.asar'), { force: true });
await mkdir(root);
for (const path of ['src', 'ui', 'package.json', 'node_modules/ws']) {
  await copy(path, join(root, path));
}
await copy('../LICENSE', join(root, 'LICENSE'));
await copy(stagedServer, join(resources, 'server'));
if (!win) await copy(tunnel, join(resources, 'mesh'));
for (const path of ['desktop.mjs', 'transport.mjs']) await copy('../setup/' + path, join(resources, 'setup', path));
await copy('../../shebang-services/src/tubs-preferences-client.mjs', join(resources, 'preferences.mjs'));
if (mac) {
  const file = join(bundle, 'Contents/Info.plist');
  // Electron checks the executable name to distinguish a packaged app
  // from a development runtime. The .app directory alone isn't enough.
  const binaries = join(bundle, 'Contents/MacOS');
  await rename(join(binaries, 'Electron'), join(binaries, title));
  for (const [key, value] of Object.entries({
    CFBundleIdentifier: 'pro.shebang.tubs.desktop',
    CFBundleExecutable: title,
    CFBundleDisplayName: title,
    CFBundleName: title,
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
    NSLocalNetworkUsageDescription: 'Tubs finds nearby machines ready to pair and connects to your local dashboards.',
  })) execFileSync('plutil', ['-replace', key, '-string', value, file]);

  // Finder and the Dock read the bundle icon, not BrowserWindow.icon.
  const temp = await mkdtemp(join(tmpdir(), 'tubs-icon-'));
  try {
    const set = join(temp, 'Tubs.iconset');
    await mkdir(set);
    for (const size of [16, 32, 128, 256, 512]) {
      for (const scale of [1, 2]) {
        const side = String(size * scale);
        const name = 'icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png';
        execFileSync('sips', ['-z', side, side, 'ui/assets/tubbie.png', '--out', join(set, name)]);
      }
    }
    await rm(join(resources, 'electron.icns'), { force: true });
    execFileSync('iconutil', ['-c', 'icns', set, '-o', join(resources, 'Tubs.icns')]);
    execFileSync('plutil', ['-replace', 'CFBundleIconFile', '-string', 'Tubs.icns', file]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  const distribution = dirname(source);
  for (const name of ['LICENSE', 'LICENSES.chromium.html'])
    await copy(join(distribution, name), join(resources, name === 'LICENSE' ? 'LICENSE.electron' : name));
  // An ad hoc signature changes on every build. A release builder can
  // select the same certificate across updates so Keychain recognizes Tubs.
  const identity = process.env.TUBS_MAC_SIGN_IDENTITY ?? '-';
  if (identity !== '-' && !/^[0-9a-f]{40}$/i.test(identity))
    throw Error('Use the SHA-1 fingerprint of an installed Mac signing certificate.');
  execFileSync('codesign', ['--force', '--deep', '--sign', identity, bundle]);
  execFileSync('codesign', ['--verify', '--strict', '--deep', bundle]);
} else {
  await rename(join(bundle, win ? 'electron.exe' : 'electron'), join(bundle, win ? title + '.exe' : 'tubs-desktop'));
}
console.log(bundle);
