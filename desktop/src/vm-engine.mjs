// A private Docker Engine on Apple Virtualization or Linux KVM. Colima
// provides the Linux guest without a system Docker service or login items.
import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rename, rm, statfs } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { check, Notice } from './common.mjs';
import { download, execute, startGuest } from './engine-tools.mjs';
import { virtualization } from './linux-virtualization.mjs';
import releases from './vm-releases.json' with { type: 'json' };

export function vmEngine(profile, {
  os = process.platform, arch = process.arch, home = homedir(),
  fetchFile = download, run = execute, launch = startGuest, space = statfs,
} = {}) {
  if (!['darwin', 'linux'].includes(os) || !['arm64', 'x64'].includes(arch)) return;
  const mac = os === 'darwin';
  const linux = mac ? null : virtualization(arch);
  const release = { ...releases[os][arch], disk: releases.disk[arch] };
  // Lima's Unix sockets need short paths without spaces. Use a stable
  // per-profile directory, independent of the application bundle version.
  // macOS can report the same user data folder under /var and /private/var.
  const canonical = existsSync(profile) ? realpathSync.native(profile) : profile;
  const key = createHash('sha256').update(canonical).digest('hex').slice(0, 12);
  const root = join(home, mac ? 'Library/Tubs' : '.local/share/tubs', key);
  const vm = join(root, 'vm');
  const version = createHash('sha256').update(JSON.stringify(release)).digest('hex').slice(0, 12);
  const tools = join(root, version);
  const bin = join(tools, 'bin');
  const command = join(bin, 'docker');
  const endpoint = 'unix://' + join(vm, 'default/docker.sock');
  const env = {
    PATH: bin + ':/usr/bin:/bin:/usr/sbin:/sbin', HOME: join(root, 'home'),
    COLIMA_HOME: vm, DOCKER_CONFIG: join(tools, 'config'), LANG: 'en_US.UTF-8',
  };
  const disk = join(tools, 'docker.raw.gz');
  const installed = () => existsSync(command) && existsSync(join(bin, 'colima')) &&
    existsSync(join(bin, 'lima')) && existsSync(join(env.DOCKER_CONFIG, 'cli-plugins/docker-buildx')) && existsSync(disk);
  const total = Object.values(release).reduce((sum, t) => sum + t.size, 0);

  async function install({ signal, report }) {
    if (linux) await linux.prepare({ signal, report }, run);
    if (installed()) return;
    await mkdir(root, { recursive: true, mode: 0o700 });
    const { bavail, bsize } = await space(root);
    check(bavail * bsize > 6 * 1024 ** 3, 'Free at least 6 GB on this computer to set up Docker.');
    await mkdir(env.HOME, { recursive: true, mode: 0o700 });
    await mkdir(vm, { recursive: true, mode: 0o700 });
    const temp = await mkdtemp(join(root, '.install-'));
    const file = name => join(temp, name);
    const cli = file('bin');
    const plugins = file('config/cli-plugins');
    try {
      await mkdir(cli);
      await mkdir(plugins, { recursive: true });
      let received = 0;
      const update = bytes => report('Downloading Docker', 'Tubs will verify the download before installing it.',
        Math.floor(100 * (received + bytes) / total));
      for (const [name, target] of Object.entries(release)) {
        signal.throwIfAborted();
        update(0);
        await fetchFile(file(name), target, { signal, env, progress: update });
        received += target.size;
      }
      signal.throwIfAborted();
      report('Setting up Docker', 'Preparing a private Linux environment for your apps.');
      await run('/usr/bin/tar', ['-xzf', file('lima'), '-C', temp, './bin/lima', './bin/limactl', './share/lima'], { env, signal });
      await run('/usr/bin/tar', ['-xzf', file('docker'), '-C', cli, '--strip-components', '1', 'docker/docker'], { env, signal });
      await rename(file('colima'), join(cli, 'colima'));
      await rename(file('buildx'), join(plugins, 'docker-buildx'));
      await rename(file('disk'), file('docker.raw.gz'));
      await chmod(join(cli, 'colima'), 0o700);
      await chmod(join(plugins, 'docker-buildx'), 0o700);
      await rm(file('lima'));
      await rm(file('docker'));
      signal.throwIfAborted();
      // Only replace damaged tools. Never replace the VM, volumes or config
      // outside this private, release-specific directory.
      if (existsSync(tools)) await rm(tools, { recursive: true });
      await rename(temp, tools);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }

  async function start({ signal, report, existing = false }) {
    check(installed(), 'Reinstall the Docker tools in Full Tubs to start this computer.');
    check(!existing || existsSync(join(vm, '_lima/colima/disk')),
      'This computer’s Docker disk is missing. Restore it to reconnect your apps.');
    signal.throwIfAborted();
    report('Starting Docker', 'The first start can take a few minutes.');
    // Keep the user's Docker context, SSH config, credentials and files out
    // of this VM. Let a start already in progress finish safely on Back.
    try {
      await launch(join(bin, 'colima'), ['start', '--runtime', 'docker', '--mount', 'none',
        '--activate=false', '--ssh-config=false', '--template=false', ...(mac ? ['--vm-type', 'vz'] : []),
        '--cpus', '2', '--memory', '4', '--disk', '32', '--disk-image', disk],
      { cwd: root, env, timeout: 5 * 60000 });
    } catch {
      throw new Notice('Docker couldn’t start its Linux environment. Check that this computer has enough free memory and disk space, then try again.');
    }
  }
  return {
    id: 'colima', endpoint, virtualized: true, client: { command, env },
    description: linux?.needsApproval ? 'Tubs will set up Docker in the background. Your system will ask to install QEMU and its tools.' :
      'Tubs will install and start Docker in the background. No Docker Desktop needed.',
    size: Math.ceil(total / 1e6), installed, install, start,
    stop: () => run(join(bin, 'colima'), ['stop'], { cwd: root, env }),
  };
}
