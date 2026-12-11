// Runs benchmark prompts against a target and scores each run.
//
//   node bench/run.ts --target tubs [--prompt guestbook] [--model sonnet] [--budget 5] [--minutes 40]
//
// Each run: a fresh folder, Claude Code headless in a container (bench/agent),
// told only what an owner would paste plus the request. The container has no
// Docker socket and sees nothing of this machine but its own folder. The
// owner's side (approving tubs' sign-in) is played by this script and counted.
// When the agent stops, its public address is opened in a real browser and the
// prompt's check decides whether the app is usable.
//
// Needs: the agent image (docker build -t tubs-bench-agent bench/agent), and the
// agent signed in to Claude: either once into the tubs-bench-claude volume
// (docker run -it --rm -v tubs-bench-claude:/home/node/.claude tubs-bench-agent
// claude auth login), or a token from claude setup-token in a root-only file named
// by BENCH_CLAUDE_TOKEN_FILE.
// Writes bench/.runs/<run>/ (transcript, screenshot; not committed) and
// bench/results/<run>.json (committed).

import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, createWriteStream, readFileSync, rmSync, chmodSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { Resolver } from 'node:dns/promises';
import { PROMPTS } from './prompts.ts';
import { tubs, coolify, PROTOCOL, type Target } from './targets.ts';
import { readTranscript } from './transcript.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const arg = (name: string, fallback?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};

const targetId = arg('target', 'tubs');
const target: Target =
  targetId === 'coolify'
    ? coolify(arg('url', process.env.BENCH_COOLIFY_URL ?? '') ?? '', process.env.BENCH_COOLIFY_TOKEN_FILE ?? '')
    : tubs(arg('url', 'https://testtub.ocrelo.com') ?? '', process.env.BENCH_TUBS_OWNER_KEY_FILE ?? '/home/braven-agents/testtub/.tubd/api-key');
const only = arg('prompt');
const model = arg('model', 'sonnet') ?? 'sonnet';
const budget = arg('budget', '5') ?? '5';
const minutes = Number(arg('minutes', '40'));
const tokenFile = process.env.BENCH_CLAUDE_TOKEN_FILE;
const loginVolume = process.env.BENCH_CLAUDE_VOLUME ?? 'tubs-bench-claude';

/**
 * The check stands in for anyone on the internet, so it looks the app's name up in public DNS: a resolver on
 * this network can still hold "no such name" for a name that was deleted and made again within its negative TTL.
 */
async function publicDns(url: string): Promise<string[]> {
  const host = new URL(url).hostname;
  const r = new Resolver();
  r.setServers(['1.1.1.1', '8.8.8.8']);
  const ips = await r.resolve4(host).catch(() => [] as string[]);
  return ips.length ? [`--host-resolver-rules=MAP ${host} ${ips[0]}`] : [];
}

const prompts = only ? PROMPTS.filter((p) => p.id === only) : PROMPTS;
if (!prompts.length) throw new Error(`no prompt ${only}; there are ${PROMPTS.map((p) => p.id).join(', ')}`);

for (const p of prompts) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const runId = `${stamp}-${target.id}-${p.id}`;
  const dir = path.join(here, '.runs', runId);
  const work = path.join(dir, 'work');
  mkdirSync(work, { recursive: true });
  chmodSync(work, 0o777); // the container's node user writes here
  const events: { at: number; who: 'owner' | 'harness'; what: string }[] = target.before.map((what) => ({ at: 0, who: 'owner', what }));
  const started = Date.now();
  const log = (what: string) => {
    events.push({ at: Date.now() - started, who: 'owner', what });
    console.log(`  [${Math.round((Date.now() - started) / 1000)}s] owner: ${what}`);
  };
  const prep = await target.prepare?.();
  const message = `${[target.preamble, prep?.note].filter(Boolean).join('\n')}\n\n${p.prompt}\n\n${PROTOCOL}`;
  writeFileSync(path.join(dir, 'message.txt'), message);

  // Secrets reach the container through an env file only root and Docker read, removed after.
  const envFile = path.join(dir, 'agent.env');
  const secretEnv = { ...(tokenFile ? { CLAUDE_CODE_OAUTH_TOKEN: execFileSync('sudo', ['-n', 'cat', tokenFile], { encoding: 'utf8' }).trim() } : {}), ...target.env() };
  writeFileSync(envFile, Object.entries(secretEnv).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o600 });

  console.log(`${runId}: running (${model}, up to ${minutes} min, $${budget})`);
  const stopOwner = target.owner?.(log) ?? (() => undefined);
  const transcriptPath = path.join(dir, 'transcript.jsonl');
  const out = createWriteStream(transcriptPath);
  const name = `tubs-bench-${randomBytes(4).toString('hex')}`;
  const child = spawn('docker', [
    'run', '--rm', '--name', name, '--env-file', envFile, '-v', `${work}:/work/${runId}`, ...(tokenFile ? [] : ['-v', `${loginVolume}:/home/node/.claude`]), '-w', `/work/${runId}`, 'tubs-bench-agent',
    'claude', '-p', message, '--output-format', 'stream-json', '--verbose', '--dangerously-skip-permissions', '--model', model, '--max-budget-usd', budget,
  ]);
  child.stdout.pipe(out);
  let stderr = '';
  child.stderr.on('data', (b) => (stderr += String(b)));
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      execFileSync('docker', ['kill', name]);
    } catch {
      // already gone
    }
  }, minutes * 60_000);
  const code: number = await new Promise((resolve) => child.on('close', (c) => resolve(c ?? -1)));
  clearTimeout(timer);
  stopOwner();
  rmSync(envFile, { force: true });
  await new Promise((r) => out.end(r));
  const seconds = Math.round((Date.now() - started) / 1000);

  const t = readTranscript(readFileSync(transcriptPath, 'utf8'));
  /** @type {{ ok: boolean, error?: string }} */
  let check: { ok: boolean; error?: string; screenshot?: string } = { ok: false, error: 'no public address reported' };
  if (t.publicUrl) {
    const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }), args: await publicDns(t.publicUrl) });
    const page = await (await browser.newContext()).newPage();
    const token = randomBytes(6).toString('hex');
    try {
      await p.check({ page, browser, url: t.publicUrl, token });
      check = { ok: true };
    } catch (err) {
      check = { ok: false, error: err instanceof Error ? err.message.split('\n')[0] : String(err) };
    }
    const shot = path.join(dir, 'check.png');
    await page.screenshot({ path: shot, fullPage: true }).catch(() => undefined);
    check.screenshot = path.relative(here, shot);
    await browser.close();
  }
  prep?.stop();

  const result = {
    run: runId,
    target: target.id,
    prompt: p.id,
    model,
    passed: check.ok,
    check,
    publicUrl: t.publicUrl,
    blocked: t.blocked,
    timedOut,
    exitCode: code,
    seconds,
    costUsd: t.costUsd,
    turns: t.turns,
    /** Things a person had to do: before the run, and while it ran. */
    touches: events,
    /** Commands that failed against the target, which the agent had to get around. */
    frictions: t.frictions,
    stderrTail: stderr.split('\n').filter(Boolean).slice(-5),
  };
  mkdirSync(path.join(here, 'results'), { recursive: true });
  writeFileSync(path.join(here, 'results', `${runId}.json`), JSON.stringify(result, null, 2) + '\n');
  console.log(`${runId}: ${check.ok ? 'PASSED' : `failed: ${t.blocked ? `blocked: ${t.blocked}` : check.error}`} in ${seconds}s, ${events.length} touch(es), ${t.frictions.length} friction(s), $${t.costUsd ?? '?'}`);
}
