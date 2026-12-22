// Build a local source archive for a pinned one-command install. Never
// package a whole working directory, .env, test state or machine logs.
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { hash, installCommand, service } from './transport.mjs';

const [out, url] = process.argv.slice(2);
if (!out) throw Error('Use node setup/pack.mjs output.tgz [https://host/path.tgz]');
const bytes = execFileSync('tar', [
  '--exclude=.env', '--exclude=node_modules', '--exclude=.git', '--exclude=*.log', '-czf', '-',
  'LICENSE', 'compose.yaml', 'guide', 'starters',
  'setup/install.mjs', 'setup/machine.mjs', 'setup/transport.mjs',
  'tubd/Dockerfile', 'tubd/package.json', 'tubd/package-lock.json', 'tubd/src', 'tubd/templates', 'tubd/web',
  'cli/LICENSE', 'cli/README.md', 'cli/package.json', 'cli/src',
  'mesh/agent.Dockerfile', 'mesh/gateway.Dockerfile', 'mesh/package.json', 'mesh/src', 'mesh/client',
], { cwd: new URL('../', import.meta.url), maxBuffer: 64 * 1024 * 1024 });
await writeFile(out, bytes, { flag: 'wx', mode: 0o600 });
console.log('SHA-256 ' + hash(bytes));
if (url) {
  const origin = process.env.TUBS_SETUP_CONNECT;
  if (origin) {
    service(origin);
    if (!/^https?:\/\/[a-zA-Z0-9.-]+(?::\d+)?$/.test(origin)) throw Error('Use a service origin without a path.');
  }
  const command = installCommand(undefined, url, hash(bytes));
  console.log(origin ? command.replace('&& node setup/', `&& TUBS_SETUP_CONNECT='${origin}' node setup/`) : command);
}
