import { accessSync, constants, existsSync } from 'node:fs';
import { check, Notice } from './common.mjs';

// Electron on Linux can pass open profile locks and sockets to children at
// arbitrary descriptor numbers. The VM outlives Electron. Close those handles
// before starting it. Only fixed code goes to Bash, all paths are argv entries.
export function linuxGuest(command, args) {
  const closeHandles = [
    'test -d /proc/self/fd',
    'for path in /proc/self/fd/[0-9]*; do',
    '  fd=${path##*/}',
    '  if ((fd > 2)); then exec {fd}>&-; fi',
    'done',
    'exec "$@"',
  ].join('\n');
  return ['/bin/bash', ['--noprofile', '--norc', '-epc', closeHandles, 'tubs-guest', command, ...args]];
}

function canVirtualize() {
  try { accessSync('/dev/kvm', constants.R_OK | constants.W_OK); return true; }
  catch { return false; }
}

// Use the OS package manager and its normal desktop approval prompt only
// when virtualization tools are missing. Never add a user to docker or kvm,
// run a downloaded script as root, or pass the app's environment to root.
export function virtualization(arch, exists = existsSync, available = canVirtualize) {
  const arm = arch === 'arm64';
  const executables = [arm ? 'qemu-system-aarch64' : 'qemu-system-x86_64', 'qemu-img', 'curl', 'ssh', 'ssh-keygen'];
  const missing = () => executables.some(tool => !exists('/usr/bin/' + tool));
  const packages = exists('/usr/bin/apt-get')
    ? ['/usr/bin/apt-get', '--yes', '--no-remove', '--no-upgrade', 'install',
      arm ? 'qemu-system-arm' : 'qemu-system-x86', 'qemu-utils', arm ? 'qemu-efi-aarch64' : 'ovmf', 'openssh-client', 'curl']
    : exists('/usr/bin/dnf') ? ['/usr/bin/dnf', '-y', 'install', arm ? 'qemu-system-aarch64' : 'qemu-system-x86',
      'qemu-img', arm ? 'edk2-aarch64' : 'edk2-ovmf', 'openssh-clients', 'curl'] : undefined;
  const needsApproval = !!packages && exists('/usr/bin/pkexec') && missing();
  async function prepare({ signal, report }, run) {
    signal.throwIfAborted();
    check(available(), 'This computer needs access to KVM to start a private engine. You can also use an existing local Docker Engine.');
    if (needsApproval && missing()) {
      report('Preparing this computer', 'Approve the virtualization tools in your system dialog.');
      try {
        // Killing the package manager mid-install can leave a broken system.
        await run('/usr/bin/pkexec', ['--disable-internal-agent', ...packages], {
          cwd: '/', env: { PATH: '/usr/bin:/bin', LANG: 'C' }, timeout: 0,
        });
      } catch {
        throw new Notice('The system couldn’t install QEMU. Check your connection and approve the system prompt to try again.');
      }
      signal.throwIfAborted();
    }
    check(!missing(), 'This Linux distribution needs QEMU, OpenSSH and curl. You can also use a running Docker Engine.');
  }
  return { needsApproval, prepare };
}
