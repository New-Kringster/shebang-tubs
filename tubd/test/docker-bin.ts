// A stand-in for the docker command, for code that runs it straight: a test puts it on PATH as
// `docker` (see useDocker) and says in world.json what this machine has. Each call is added to calls.log.
import { appendFileSync, chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

export interface World {
  containers: Record<string, { state: string; image: string; labels?: Record<string, string>; project?: string; service?: string; /** Why it last failed to start, and the container whose network it shares. */ error?: string; shares?: string }>;
  networks: Record<string, { subnet: string; labels?: Record<string, string>; on?: string[] }>;
  /** Commands that fail: a pattern for the arguments, and what docker says. */
  fail?: Record<string, string>;
}

/** Puts the stand-in first on PATH. */
export function useDocker(dir: string, world: World) {
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'docker'), `#!/bin/sh\nFAKE_DOCKER='${dir}' exec '${process.execPath}' --no-warnings '${import.meta.filename}' "$@"\n`);
  chmodSync(path.join(bin, 'docker'), 0o755);
  const was = process.env.PATH;
  process.env.PATH = `${bin}:${was}`;
  const file = path.join(dir, 'world.json');
  const log = path.join(dir, 'calls.log');
  const set = (w: World) => writeFileSync(file, JSON.stringify(w));
  const get = () => JSON.parse(readFileSync(file, 'utf8')) as World;
  set(world);
  writeFileSync(log, '');
  return {
    get,
    change(fn: (w: World) => void) {
      const w = get();
      fn(w);
      set(w);
    },
    /** The calls so far that change something. */
    changes: () => readFileSync(log, 'utf8').split('\n').filter((l) => /^(run|rm|start|stop|restart|build|network (create|connect|disconnect|rm)|compose .* (up|down|stop|start))( |$)/.test(l)),
    restore: () => void (process.env.PATH = was),
  };
}

function main(dir: string, args: string[]): string {
  const file = path.join(dir, 'world.json');
  const w = JSON.parse(readFileSync(file, 'utf8')) as World;
  const all = args.join(' ');
  appendFileSync(path.join(dir, 'calls.log'), all.replaceAll('\n', ' ') + '\n');
  const save = () => writeFileSync(file, JSON.stringify(w));
  const fail = (message: string): never => {
    console.error(message);
    process.exit(1);
  };
  for (const [pattern, message] of Object.entries(w.fail ?? {})) if (new RegExp(pattern).test(all)) fail(message);
  const flag = (...names: string[]) => names.map((n) => args.indexOf(n)).filter((i) => i >= 0).map((i) => args[i + 1]!)[0];
  const last = args.at(-1)!;

  if (args[0] === 'compose') {
    const project = flag('-p')!;
    const mine = Object.entries(w.containers).filter(([, c]) => c.project === project);
    const override = args.filter((_, i) => args[i - 1] === '-f').at(-1)!;
    const rest = args.slice(args.lastIndexOf('-f') + 2);
    if (args.includes('config')) return JSON.stringify(parse(readFileSync(flag('-f')!, 'utf8')));
    if (rest[0] === 'ps' && rest.includes('--format')) return mine.map(([, c]) => JSON.stringify({ Service: c.service, State: c.state })).join('\n');
    if (rest[0] === 'ps') return mine.filter(([, c]) => rest.includes('--status') ? c.state === 'paused' : c.service === last).map(([n]) => n).join('\n');
    if (rest[0] === 'stop') for (const [, c] of mine) c.state = 'exited';
    if (rest[0] === 'up') {
      const text = readFileSync(override, 'utf8');
      const sidecar = /^ {2}"tubd-mesh":\n(?: {4}.*\n)*? {4}image: (.*)$/m.exec(text)?.[1];
      for (const [, c] of mine) {
        c.state = 'running';
        if (c.service === 'tubd-mesh' && sidecar) c.image = sidecar;
      }
      for (const [, net, subnet] of text.matchAll(/^ {2}"([^"]+)":\n {4}ipam:\n {6}config:\n {8}- subnet: "([^"]+)"/gm)) w.networks[`${project}_${net}`] = { subnet: subnet! };
    }
    save();
    return '';
  }
  if (args[0] === 'network') {
    const [, cmd] = args;
    if (cmd === 'ls') {
      if (all.includes('dangling')) return '';
      const label = /label=([^= ]+)=(\S+)/.exec(all);
      return Object.entries(w.networks).filter(([, n]) => !label || n.labels?.[label[1]!] === label[2]).map(([n]) => n).join('\n');
    }
    if (cmd === 'inspect') {
      const format = flag('--format', '-f');
      const names = args.slice(2).filter((a, i, l) => !a.startsWith('-') && !l[i - 1]?.startsWith('-'));
      const found = names.map((n) => [n, w.networks[n] ?? fail(`Error response from daemon: network ${n} not found`)] as const);
      if (format) return found.map(([n, net]) => format.replace('{{.Name}}', n).replace(/\{\{range .*\{\{end\}\}/, net.subnet)).join('\n');
      return JSON.stringify(found.map(([n, net]) => ({ Name: n, Internal: true, Labels: net.labels ?? {}, IPAM: { Config: [{ Subnet: net.subnet }] }, Containers: Object.fromEntries((net.on ?? []).map((c) => [c, { Name: c }])) })));
    }
    if (cmd === 'create') w.networks[last] = { subnet: flag('--subnet') ?? '172.30.0.0/16', labels: Object.fromEntries([flag('--label')!.split('=') as [string, string]]) };
    if (cmd === 'connect') (w.networks[args.at(-2)!]!.on ??= []).push(last);
    if (cmd === 'rm') for (const n of args.slice(2)) delete w.networks[n];
    save();
    return '';
  }
  if (args[0] === 'image' || args[0] === 'build' || args[0] === 'tag') return 'sha256:x';
  if (args[0] === 'version') return '1.50';
  if (args[0] === 'ps' && args.includes('status=exited')) return Object.entries(w.containers).filter(([, c]) => c.state === 'exited').map(([n]) => n).join('\n');
  if (args[0] === 'ps') {
    const label = /label=([^= ]+)=(\S+)/.exec(all);
    if (label) return Object.entries(w.containers).filter(([, c]) => c.labels?.[label[1]!] === label[2]).map(([n]) => n).join('\n');
  }
  if (args[0] === 'inspect' && !flag('--format', '-f')) return JSON.stringify(args.slice(1).map((n) => [n, w.containers[n]!] as const).map(([Id, c]) => ({
    Id, Config: { Labels: { 'com.docker.compose.project': c.project, 'com.docker.compose.service': c.service } }, State: { Error: c.error ?? '' },
    HostConfig: { NetworkMode: c.shares ? `container:${c.shares}` : 'default', RestartPolicy: { Name: 'unless-stopped' } },
  })));
  if (args[0] === 'start') w.containers[last]!.state = 'running', save();
  if (args[0] === 'inspect') {
    const c = w.containers[last] ?? fail(`Error response from daemon: No such object: ${last}`);
    return flag('--format', '-f')!
      .replace('{{.State.Running}}', String(c.state === 'running'))
      .replace('{{.State.Status}}', c.state)
      .replace('{{.Config.Image}}', c.image)
      .replace(/\{\{index \.Config\.Labels "([^"]+)"\}\}/g, (_, l: string) => c.labels?.[l] ?? '');
  }
  if (args[0] === 'rm') {
    for (const n of args.slice(1).filter((a) => !a.startsWith('-'))) {
      delete w.containers[n];
      for (const net of Object.values(w.networks)) net.on = net.on?.filter((c) => c !== n);
    }
    save();
  }
  if (args[0] === 'run') {
    const labels = Object.fromEntries(args.filter((_, i) => args[i - 1] === '--label').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    const image = args.find((a) => a.startsWith('shebang-tubs/') || a.startsWith('caddy:') || a.startsWith('cloudflare/'))!;
    w.containers[flag('--name')!] = { state: 'running', image, labels };
    save();
  }
  return '';
}

if (import.meta.main) process.stdout.write(main(process.env.FAKE_DOCKER!, process.argv.slice(2)));
