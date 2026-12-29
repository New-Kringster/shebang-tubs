// Decides what a run of .github/workflows/update.yml builds, before anything is built: whether there is anything to
// publish, and one version, one previous list and one Go image for both machines. What a person typed is checked here, and
// everything that comes out is safe to hand to a shell.
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KEYS, RELEASES } from '../tubd/src/parts/keys.ts';
import { older } from '../tubd/src/parts/list.ts';
import { command } from './command.mjs';
import { current, gh } from './github.mjs';
import { changedParts, goImage } from './parts.mjs';
import { LASTS, choose, versionFor } from './update-list.mjs';
import { committed } from './update-tree.mjs';
import { PREVIOUS, sh, stampOf } from './updates.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const OURS = new URL(RELEASES).pathname.split('/').slice(1, 3).join('/');
/** With less left than this, a nightly list is made anew though nothing changed. */
const RENEW = 7 * 86_400_000;

/** The version the next stable one is likely to have: a nightly comes before it. */
async function nextMinor(repo) {
  const { version } = JSON.parse(await readFile(path.join(repo, 'tubd/package.json'), 'utf8'));
  const [major, minor] = version.split('.');
  return `${major}.${Number(minor) + 1}.0`;
}

/** The Go image as it is now, by digest: its tag moves, also between two builds of one run. */
async function pinGo(docker, repo) {
  const image = goImage(repo), { digest } = JSON.parse(await docker('docker', ['buildx', 'imagetools', 'inspect', image, '--format', '{{json .Manifest}}']));
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) throw Error(`can't determine the digest of ${image}`);
  return `${image}@${digest}`;
}

/** `run` is what GitHub says of this run. Writes the list to build from into the folder `out`. What follows `run` is for tests. */
export async function planUpdate({ channel, version: typed, parts: asked, out }, { run, repo = REPO, keys = KEYS, old, ask = gh, docker = sh, now = Date.now(), say = console.log }) {
  if (run.ref !== 'refs/heads/main' || run.repository !== OURS) throw Error(`you can build updates only on main of ${OURS}. This run uses ${run.ref} of ${run.repository}`);
  const head = await committed(sh, repo);
  if (head !== run.sha) throw Error(`the checkout is at ${head}. This run uses a different commit`);
  if (!Object.hasOwn(LASTS, channel)) throw Error('expected stable or nightly, not ' + channel);
  if (!keys[channel]) throw Error(`tubd/src/parts/keys.ts has no ${channel} key yet. No instance could open this update, so nothing was built`);
  const stable = channel === 'stable', stamp = stable ? undefined : stampOf(now);
  if (!stable && typed.trim()) throw Error('leave the version blank. Nightly builds use the version in tubd/package.json');
  const base = stable ? typed.trim() : await nextMinor(repo), version = versionFor(channel, base, stamp, now);
  const chosen = asked.trim() ? asked.split(',').map((part) => part.trim()) : undefined;

  const published = await current(ask, channel, { keys, old }), list = published?.list;
  if (list && !older(list.version, version)) throw Error(`${version} is not newer than the published version ${list.version}`);
  // Nothing is kept from a list whose key leaked, and nothing it says of its commit counts.
  const previous = list && !list.leaked ? list : undefined;
  if (previous) {
    // The time of a nightly is that of its run, so an old commit that is run again would come out as the newest.
    await sh('git', ['-C', repo, 'merge-base', '--is-ancestor', previous.revision, head]).catch(() => {
      throw Error(`published version ${previous.version} came from commit ${previous.revision}, which is missing from main's history. ` +
        `If this run used an older main, start a new run on the latest main. If main was rewritten, merge ${previous.revision} back into main`);
    });
  }
  const changed = await changedParts(repo, previous), parts = choose(changed, chosen, previous);
  if (!stable && !parts.length && published.feed && Date.parse(list.expires) - now >= RENEW) {
    say(`Nothing changed since ${list.version}. Its list is valid until ${list.expires}. There's nothing to publish`);
    return { build: false };
  }
  if (previous) {
    await mkdir(out, { recursive: true });
    await writeFile(path.join(out, PREVIOUS), published.text);
  }
  say(parts.length ? `${version}: ${parts.join(', ')}` : `${version} has the same parts and a later expiry date`);
  return { build: true, channel, version, base, stamp: stamp ?? '', parts: chosen?.join(',') ?? '', previous: Boolean(previous), go: await pinGo(docker, repo) };
}

if (import.meta.main) await command(async ([out, more]) => {
  if (!out || more) throw Error('usage: node ops/plan-update.mjs FOLDER, in the workflow, with CHANNEL, VERSION and PARTS in the environment');
  const { CHANNEL = '', VERSION = '', PARTS: parts = '', GITHUB_REF: ref, GITHUB_REPOSITORY: repository, GITHUB_SHA, GITHUB_OUTPUT } = process.env;
  const plan = await planUpdate({ channel: CHANNEL, version: VERSION, parts, out }, { run: { ref, repository, sha: GITHUB_SHA } });
  const lines = Object.entries(plan).map(([key, value]) => `${key}=${value}\n`).join('');
  if (GITHUB_OUTPUT) await appendFile(GITHUB_OUTPUT, lines);
  else process.stdout.write(lines);
});
