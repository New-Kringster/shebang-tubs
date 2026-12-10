// Where the agent deploys, and what a person would paste into it to start.
// The words for tubs are the dashboard's own "Connect an agent" text, so the
// benchmark measures what a real owner hands their agent. Coolify gets the
// equivalent: its address and an API token the owner made in its dashboard.

import { execFileSync } from 'node:child_process';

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
};

/** testtub's owner key, read with sudo and kept in memory only. */
function tubsOwnerKey(path: string): string {
  return execFileSync('sudo', ['-n', 'cat', path], { encoding: 'utf8' }).trim();
}

export function tubs(url: string, ownerKeyPath: string): Target {
  return {
    id: 'tubs',
    url,
    preamble: [
      `You can build and deploy apps on my shebang tubs instance at ${url}.`,
      'Sign in with its command line tool first:',
      `  npx -y shebang-tubs@latest login ${url} --no-wait`,
      'It prints a link and a code. Send me the link, then run the same command without --no-wait:',
      'it finishes once I approve, and the tool keeps the key for this instance on your machine.',
      'Never ask me for a key or print one.',
      'Then read the guide. It explains how a tub is built and every command:',
      '  npx -y shebang-tubs@latest guide',
    ].join('\n'),
    env: () => ({}),
    before: [],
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

export function coolify(url: string, tokenFile: string): Target {
  return {
    id: 'coolify',
    url,
    preamble: [
      `You can build and deploy apps on my Coolify instance at ${url}.`,
      'I made you an API token in its dashboard: it is in the COOLIFY_TOKEN environment variable.',
      'Never print it.',
    ].join('\n'),
    env: () => ({ COOLIFY_TOKEN: execFileSync('sudo', ['-n', 'cat', tokenFile], { encoding: 'utf8' }).trim() }),
    before: ['made an API token in the Coolify dashboard and gave it to the agent'],
  };
}

/** The same closing words for every target: how the agent says it is done, or stuck. */
export const PROTOCOL = [
  'When the app is online and working, end your last message with a line:',
  'PUBLIC_URL: <the address anyone can open>',
  'If you cannot finish without me doing something, end with a line:',
  'BLOCKED: <what you need from me>',
].join('\n');
