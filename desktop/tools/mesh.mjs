// The program that holds this computer's tunnel (mesh/client), built for this
// system into .runtime/mesh. Uses Go when it is installed, otherwise the same
// image Tubs builds its own copies with. There is none for Windows yet.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const os = { linux: 'linux', darwin: 'darwin' }[process.platform];
const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
if (!os || !arch) {
  console.log('No tunnel for ' + process.platform + '-' + process.arch + '.');
} else {
  const root = resolve(import.meta.dirname, '../..'), out = resolve(import.meta.dirname, '../.runtime/mesh');
  await mkdir(out, { recursive: true });
  const build = ['build', '-trimpath', '-ldflags', '-s -w', '-o'];
  const env = { CGO_ENABLED: '0', GOOS: os, GOARCH: arch };
  if (!spawnSync('go', ['version']).error) {
    execFileSync('go', [...build, out + '/shebang-mesh', '.'], { cwd: root + '/mesh/client', env: { ...process.env, ...env }, stdio: 'inherit' });
  } else {
    const [, image] = /^FROM (golang:\S+) AS meshclient$/m.exec(await readFile(root + '/tubd/Dockerfile', 'utf8'));
    // It writes as the person who runs this. What it downloads stays for the next build.
    const cache = resolve(import.meta.dirname, '../node_modules/.cache/mesh');
    await mkdir(cache, { recursive: true });
    execFileSync('docker', ['run', '--rm', '--user', process.getuid() + ':' + process.getgid(),
      '-v', root + '/mesh/client:/src:ro', '-v', out + ':/out', '-v', cache + ':/cache', '-w', '/src',
      '-e', 'GOCACHE=/cache/build', '-e', 'GOMODCACHE=/cache/mod', '-e', 'GOFLAGS=-modcacherw', ...Object.entries(env).flatMap(([k, v]) => ['-e', k + '=' + v]),
      image, 'go', ...build, '/out/shebang-mesh', '.'], { stdio: 'inherit' });
  }
  console.log(out + '/shebang-mesh');
}
