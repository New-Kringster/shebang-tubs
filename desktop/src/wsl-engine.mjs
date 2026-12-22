// Keep Docker in an application-owned WSL 2 distribution. Do not execute
// commands in a user's default Linux installation or mount their drives.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createGunzip } from 'node:zlib';
import { check, Notice } from './common.mjs';
import { download, execute } from './engine-tools.mjs';

const images = {
  x64: { arch: 'x86_64', size: 3722961, sha256: 'b1382140c8e6c1b83d2aa7a1e2f1ea96d049110e9e75f79ea64af63ec0fa5a53' },
  arm64: { arch: 'aarch64', size: 4048131, sha256: 'ec3045bc27d4fdb0a6f4405f7f8a71058477832225c03f853f062e949d442964' },
};

export function wslEngine(profile, {
  arch = process.arch, home = homedir(), system = process.env.SystemRoot,
  run = execute, fetchFile = download, launch = spawn,
} = {}) {
  if (!system || !['x64', 'arm64'].includes(arch)) return;
  const image = images[arch];
  const url = 'https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/' + image.arch +
    '/alpine-minirootfs-3.25.1-' + image.arch + '.tar.gz';
  const canonical = existsSync(profile) ? realpathSync.native(profile) : profile;
  const key = createHash('sha256').update(canonical.toLowerCase()).digest('hex').slice(0, 12);
  const name = 'Tubs-' + key;
  const root = join(home, 'AppData', 'Local', 'Tubs', key);
  const imported = join(root, 'imported');
  const ready = join(root, 'ready');
  const system32 = join(system, 'System32');
  const wsl = join(system32, 'wsl.exe');
  const tar = join(system32, 'tar.exe');
  const env = { SystemRoot: system, Path: system32, USERPROFILE: home, LOCALAPPDATA: join(home, 'AppData', 'Local') };
  const guest = ['--distribution', name, '--user', 'root', '--cd', '/', '--exec'];
  const prefix = [...guest, '/usr/bin/docker'];
  const endpoint = 'unix:///var/run/docker.sock';
  const installed = () => existsSync(ready) && existsSync(imported);

  async function install({ report, signal }) {
    if (installed()) return;
    signal.throwIfAborted();
    await mkdir(root, { recursive: true });
    try {
      await run(wsl, ['--version'], { env, timeout: 15000, signal });
    } catch {
      signal.throwIfAborted();
      report('Enabling WSL 2', 'Approve the Windows prompt to run Linux containers.');
      // Only the Windows feature installer can request elevation. It takes
      // no distribution name, destination, or arguments from the renderer.
      await run(join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoProfile', '-NonInteractive', '-Command',
          'Start-Process -FilePath "$env:SystemRoot\\System32\\wsl.exe" -ArgumentList "--install","--no-distribution" -Verb RunAs -Wait -ErrorAction Stop'],
        { env, timeout: 0 }).catch(() => { throw new Notice('Windows couldn’t enable WSL 2. Try again and approve the Windows prompt.'); });
      throw new Notice('Restart Windows to finish enabling WSL 2, then return to Full Tubs.');
    }
    if (!existsSync(imported)) {
      const temp = await mkdtemp(join(root, 'setup-'));
      try {
        report('Downloading Linux', 'Preparing a private WSL 2 environment.');
        const archive = join(temp, 'alpine.tar');
        const compressed = archive + '.gz';
        await fetchFile(compressed, { ...image, url }, { env, signal, curl: join(system32, 'curl.exe') });
        await pipeline(createReadStream(compressed), createGunzip(), createWriteStream(archive), { signal });
        // Set up isolation before the first boot. Supply the build context
        // later via stdin instead of exposing the Windows filesystem.
        await mkdir(join(temp, 'etc'));
        await writeFile(join(temp, 'etc', 'wsl.conf'),
          '[automount]\nenabled=false\nmountFsTab=false\n[interop]\nenabled=false\nappendWindowsPath=false\n');
        await run(tar, ['-rf', archive, '-C', temp, 'etc/wsl.conf'], { env, signal });
        signal.throwIfAborted();
        report('Setting up WSL 2', 'Creating a separate Linux environment for Tubs.');
        await run(wsl, ['--import', name, join(root, 'guest'), archive, '--version', '2'], { env, timeout: 300000 })
          .catch(() => { throw new Notice('Windows couldn’t create the Tubs environment. Check WSL 2 and hardware virtualization, then try again.'); });
        await writeFile(imported, name);
      } finally {
        await rm(temp, { recursive: true, force: true });
      }
    }
    signal.throwIfAborted();
    report('Installing Docker', 'Downloading verified packages for your Tubs environment.');
    // apk validates the repository signatures using the pinned image's keys.
    await run(wsl, [...guest, '/sbin/apk', '--no-cache', 'add', 'docker-engine', 'docker-cli', 'docker-cli-buildx'],
      { env, timeout: 900000 }).catch(() => { throw new Notice('Docker couldn’t finish installing. Check your connection and try again.'); });
    await writeFile(ready, name);
  }

  async function start({ report, signal }) {
    check(installed(), 'The Tubs WSL environment is unavailable. Restore it to reconnect this computer.');
    const online = () => run(wsl, [...prefix, '--host', endpoint, 'info', '--format', '{{.ID}}'],
      { env, timeout: 5000 }).then(() => true, () => false);
    signal.throwIfAborted();
    report('Starting Docker', 'Getting your Linux environment ready.');
    if (await online()) return;
    signal.throwIfAborted();
    const child = launch(wsl, [...guest, '/usr/bin/dockerd', '--host', endpoint],
      { env, detached: true, stdio: 'ignore', windowsHide: true });
    let failed = false;
    child.on('error', () => { failed = true; });
    child.unref();
    for (let attempt = 0; attempt < 45 && !failed; attempt++) {
      await delay(1000, null, { signal });
      if (await online()) return;
      if (child.exitCode != null) break;
    }
    throw new Notice('Docker couldn’t start in WSL 2. Check that Windows virtualization is enabled and try again.');
  }

  return {
    id: 'wsl', endpoint, virtualized: true, client: { command: wsl, prefix, env, tar },
    description: 'Tubs will install Docker in a private Linux environment. Windows may ask you to enable WSL 2 and restart.',
    installed, install, start,
    stop: () => run(wsl, ['--terminate', name], { env }),
  };
}
