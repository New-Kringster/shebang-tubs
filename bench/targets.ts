// Where the agent deploys, and what a person would paste into it to start.
// The words for tubs are the dashboard's own "Connect an agent" text, so the
// benchmark measures what a real owner hands their agent. Coolify gets the
// equivalent: its address and an API token the owner made in its dashboard.

import { execFileSync, spawnSync } from 'node:child_process';

export type Target = {
  id: 'tubs' | 'coolify';
  url: string;
  /** What the owner pastes into the agent before the request itself. */
  preamble: string;
  /** Extra environment for the agent's container (secrets: never logged). */
  env: () => Record<string, string>;
  /** Owner-side help while the run goes: tubs approves the agent's sign-in. Returns a stop function. */
  owner?: (log: (what: string) => void) => () => void;
  /** What the owner did before the run, counted as touches. */
  before: string[];
  /** Per-run setup, such as a tunnel whose address changes each time: words to add to the preamble, and a stop function. */
  prepare?: () => Promise<{ note: string; stop: () => void }>;
};

/** testtub's owner key, read with sudo and kept in memory only. */
function tubsOwnerKey(path: string): string {
  return execFileSync('sudo', ['-n', 'cat', path], { encoding: 'utf8' }).trim();
}

/** The version of the tool the instance serves (its /cli.tgz redirects to /cli/<version>.tgz), or null for the npm package. */
async function tubsCliVersion(url: string): Promise<string | null> {
  const r = await fetch(`${url}/cli.tgz`, { redirect: 'manual' }).catch(() => null);
  return /\/cli\/([^/]+)\.tgz$/.exec(r?.headers.get('location') ?? '')?.[1] ?? null;
}

/** The dashboard's "Connect an agent" text, word for word (agentCard in tubd/web/app.js). */
export function tubsCard(url: string, cliVersion: string | null): string {
  const cli = cliVersion ? `npx -y ${url}/cli/${cliVersion}.tgz` : 'npx -y shebang-tubs@latest';
  return [
    `You can build and deploy apps on my shebang tubs instance at ${url}.`,
    'Sign in with its command line tool first:',
    `  ${cli} login ${url} --no-wait`,
    'It prints a link and a code. Send me the link, then run the same command without --no-wait:',
    'it finishes once I approve, and the tool keeps the key for this instance on your machine.',
    'Never ask me for a key or print one.',
    'Then read the guide. It explains how a tub is built and every command:',
    `  ${cli} guide`,
  ].join('\n');
}

export function tubs(url: string, ownerKeyPath: string): Target {
  return {
    id: 'tubs',
    url,
    // Filled in by prepare: the card names the tool by the version the instance serves.
    preamble: '',
    prepare: async () => ({ note: tubsCard(url, await tubsCliVersion(url)), stop: () => undefined }),
    env: () => ({}),
    // Done once, when testtub was set up: the same one-time setup Coolify's owner gets.
    before: ['went through onboarding and connected a domain through a Cloudflare tunnel'],
    // The owner approves each agent sign-in the moment it appears, as a person watching the dashboard would.
    owner: (log) => {
      const key = tubsOwnerKey(ownerKeyPath);
      const seen = new Set<string>();
      const tick = async () => {
        try {
          const res = await fetch(`${url}/v1/agent-login/pending`, { headers: { authorization: `Bearer ${key}` } });
          if (!res.ok) return;
          const pending = (await res.json()) as { userCode: string; name?: string }[];
          for (const p of pending) {
            if (seen.has(p.userCode)) continue;
            seen.add(p.userCode);
            const r = await fetch(`${url}/v1/agent-login/approve`, {
              method: 'POST',
              headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'x-tubd-csrf': '1' },
              body: JSON.stringify({ code: p.userCode, name: `bench ${p.name ?? 'agent'}` }),
            });
            log(r.ok ? `approved the agent's sign-in (${p.name ?? 'agent'})` : `approving failed: HTTP ${r.status}`);
          }
        } catch {
          // the next tick tries again
        }
      };
      const t = setInterval(() => void tick(), 3000);
      return () => clearInterval(t);
    },
  };
}

export function coolify(url: string, tokenFile: string, proxy = 'http://127.0.0.1:18080'): Target {
  return {
    id: 'coolify',
    url,
    preamble: [
      `You can build and deploy apps on my Coolify instance at ${url}.`,
      'I made you an API token in its dashboard: it is in the COOLIFY_TOKEN environment variable.',
      'Never print it.',
    ].join('\n'),
    env: () => ({ COOLIFY_TOKEN: execFileSync('sudo', ['-n', 'cat', tokenFile], { encoding: 'utf8' }).trim() }),
    before: [
      'went through onboarding: this machine as the server, a first project',
      'turned on API access in Settings, Advanced',
      'made an API token (Root) and gave it to the agent',
      "connected a domain through a Cloudflare tunnel to the server's proxy",
    ],
    // A Cloudflare quick tunnel stands in for the owner's own: no account or DNS of ours is touched.
    // It forwards one random hostname to the sandbox's proxy, so each run gets a fresh one.
    prepare: async () => {
      const name = `bench-cf-${Date.now()}`;
      execFileSync('docker', ['run', '-d', '--rm', '--name', name, '--network', 'host', 'cloudflare/cloudflared:2026.11.0', 'tunnel', '--no-autoupdate', '--url', proxy]);
      const stop = () => { try { execFileSync('docker', ['kill', name], { stdio: 'ignore' }); } catch { /* gone already */ } };
      let host = '';
      for (let i = 0; i < 60 && !host; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        const r = spawnSync('docker', ['logs', name], { encoding: 'utf8' });
        const logs = `${r.stdout}${r.stderr}`; // cloudflared writes its address to stderr
        host = (logs.match(/https:\/\/([a-z0-9-]+\.trycloudflare\.com)/) ?? [])[1] ?? '';
      }
      if (!host) { stop(); throw new Error('the quick tunnel gave no address'); }
      // Wait until the name resolves and the tunnel answers (any response from the proxy will do).
      for (let i = 0; i < 60; i++) {
        const ok = await fetch(`https://${host}/`, { redirect: 'manual' }).then((r) => r.status !== 530 && r.status !== 1033).catch(() => false);
        if (ok) break;
        await new Promise((r) => setTimeout(r, 2000));
      }
      return {
        note: [
          `Apps reach the internet through a Cloudflare tunnel I set up: https://${host} forwards to the server's proxy on port 80.`,
          `Cloudflare handles HTTPS, so in Coolify give your app the domain http://${host}. That address is free for the app you build.`,
        ].join('\n'),
        stop,
      };
    },
  };
}

/** The same closing words for every target: how the agent says it is done, or stuck. */
export const PROTOCOL = [
  'When the app is online and working, end your last message with a line:',
  'PUBLIC_URL: <the address anyone can open>',
  'If you cannot finish without me doing something, end with a line:',
  'BLOCKED: <what you need from me>',
].join('\n');
