// Proves updates in parts on a Docker of its own: a slim core installs its parts from a signed list, a newer core
// leaves every tub alone, and finishing the update restarts only the tubs it named. Every tub is asked for a page every
// 100 ms throughout.
//
//   node ops/parts-docker.mjs [--builds FOLDER]
//
// It needs Docker on amd64 or arm64 Linux, tar and git. On this machine it makes one container, privileged and with two
// volumes, and the image that runs from stays. Docker runs in it, and so does everything else: the builds of the
// committed revision, tubd, the tubs and what asks them (parts-docker/lab.mjs). FOLDER keeps the builds for a later run,
// without the key that signed them.
//
// The container lives as long as this script: it ends when its input does, also after kill -9, and Docker then removes
// it with its volumes. The next run removes what is left all the same, such as after Docker itself was killed.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readlinkSync } from 'node:fs';
import { readdir, readFile, rename, rm } from 'node:fs/promises';
import { cpus, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { docker, lines, seconds, sh, until, wait } from './parts-docker/run.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const IMAGE = 'docker:28.5.2-dind', LABEL = 'pro.shebang.tubs.parts-lab';
const TOOLS = ['nodejs', 'git', 'openssl', '7zip', 'tar'];
const LAB_FILES = ['ops/parts-docker', 'ops/parts-docker.mjs'];
/**
 * Inside: Docker, then nothing but waiting for this script to be gone.
 *
 * Ubuntu confines any `wg` that Docker did not confine to files in /etc/wireguard, and Docker in Docker confines nothing.
 * The machine's own Docker has loaded the profile it uses, docker-default, so this one can use it too: it has to be told
 * that it is in no container, and to find something that loads profiles. What it finds can't, and is never needed.
 */
const INSIDE = String.raw`dind sh -c '
  if grep -q "^docker-default " /sys/kernel/security/apparmor/profiles 2>/dev/null; then
    unset container
    printf "#!/bin/sh\nexit 1\n" >/sbin/apparmor_parser && chmod +x /sbin/apparmor_parser
  fi
  exec dockerd --default-network-opt=bridge=com.docker.network.bridge.host_binding_ipv4=127.0.0.1
' >/lab/dockerd.log 2>&1 &
exec cat >/dev/null`;

process.env.DOCKER_CONTEXT = 'default';
const { values: options } = parseArgs({ options: { builds: { type: 'string' } } });
const name = 'parts-lab-' + randomBytes(4).toString('hex');
const builds = options.builds && path.resolve(options.builds), made = builds && path.join(builds, 'made.json');
const partial = builds && `${builds}.partial-${name}`;

// --- whose container it is -----------------------------------------------------

/** When a process started, or undefined when it is gone. */
function startOf(pid) {
  try {
    const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\)/s, '').trim().split(' ');
    return fields[0] === 'Z' ? undefined : fields[19];
  } catch {
    return undefined;
  }
}
const here = {
  machine: readFileSync('/etc/machine-id', 'utf8').trim().slice(0, 12),
  boot: readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').slice(0, 8),
  space: readlinkSync('/proc/self/ns/pid').replace(/\D/g, ''),
};
const owner = [here.machine, here.boot, here.space, process.pid, startOf(process.pid)].join('.');

/** Whether the run that made something has ended. Undefined when that can't be seen from here. */
function hasEnded(of) {
  const [machine, boot, space, pid, start] = of.split('.');
  if (machine !== here.machine || !start) return undefined;
  if (boot !== here.boot) return true;
  return space === here.space ? startOf(pid) !== start : undefined;
}

/** The containers and the volumes of all runs of the lab, by name, each with its owner. */
const labelled = async (field, ...list) =>
  lines(await docker(...list, '--filter', `label=${LABEL}`, '--format', `{{.${field}}} {{.Label "${LABEL}"}}`)).map((l) => l.split(' '));
const containers = () => labelled('Names', 'ps', '-a');
const volumes = () => labelled('Name', 'volume', 'ls');

/** Removes what runs that have ended left. One that still runs, or may, is left alone. */
async function removeDead() {
  for (const [list, remove] of [[containers, ['rm', '-f', '-v']], [volumes, ['volume', 'rm']]]) {
    for (const [id, of = ''] of await list()) {
      const ended = hasEnded(of);
      if (ended === undefined) console.log(`Left alone, because its run may still be going: ${id}`);
      if (!ended) continue;
      const gone = async () => !(await list()).some(([other]) => other === id);
      // It ends by itself, and another run may be removing it too.
      if (await until(`${id} is gone`, 15, gone, 1000).catch(() => false)) continue;
      const error = await docker(...remove, id).then(() => undefined, (err) => err);
      if (error && !(await gone())) throw error;
      console.log(`Removed what a run that was killed left: ${id}`);
    }
  }
  if (!builds) return;
  // Builds that are being copied out belong to a container of the same name, which is there until they are.
  const folder = path.dirname(builds), prefix = `${path.basename(builds)}.partial-`;
  const copies = (await readdir(folder)).filter((file) => file.startsWith(prefix + 'parts-lab-'));
  const there = new Set((await containers()).map(([id]) => id));
  for (const copy of copies.filter((file) => !there.has(file.slice(prefix.length)))) {
    await rm(path.join(folder, copy), { recursive: true });
    console.log(`Removed what a run that was killed left: ${path.join(folder, copy)}`);
  }
}

// --- this run's container ------------------------------------------------------

/** What this run has of Docker, noted when it is made and looked for when it is over. */
const mine = { container: undefined, volumes: [] };
const inTmp = new Set(await readdir(tmpdir()));
let child;

function start() {
  const all = cpus().length;
  const volume = (target) => ['--mount', `type=volume,dst=${target},volume-label=${LABEL}=${owner}`];
  child = spawn('docker', ['run', '-i', '--rm', '--init', '--privileged', '--name', name, '--label', `${LABEL}=${owner}`,
    // The machine's own work comes first.
    '--cpus', String(all > 4 ? Math.ceil(all / 2) : all), '--cpu-shares', '512', '--memory', '8g', '--memory-swap', '8g',
    ...volume('/var/lib/docker'), ...volume('/lab'), ...(builds && existsSync(made) ? ['-v', `${builds}:/lab/builds:ro`] : []),
    // A group of its own: Ctrl+C reaches this script alone, which then cleans up.
    IMAGE, 'sh', '-c', INSIDE], { stdio: ['pipe', 'ignore', 'pipe'], detached: true });
  let said = '';
  child.stderr.on('data', (d) => (said += d));
  child.stdin.on('error', () => {});
  const ended = new Promise((resolve, reject) => child.on('error', reject).on('close', () => resolve(said.trim())));
  ended.catch(() => {});
  return ended;
}

const inside = (...args) => ['exec', '-i', name, ...args];

/** What a command prints, `git archive` or tar, unpacked in the container. */
function send(to, ...command) {
  const pipe = 'name="$1" to="$2"; shift 2; "$@" | docker exec -i "$name" tar x -C "$to"';
  return sh('bash', ['-o', 'pipefail', '-c', pipe, 'bash', name, to, ...command], { cwd: REPO });
}

/** What the builds are made of: everything committed but documents and the lab, and how the lab changes it. */
async function recipeOf() {
  const files = lines(await sh('git', ['ls-tree', '-r', 'HEAD'], { cwd: REPO })).filter((l) => !/\t(docs\/|ops\/parts-docker)/.test(l));
  const changes = await readFile(path.join(REPO, 'ops/parts-docker/updates.mjs'));
  return createHash('sha256').update(files.join('\n')).update(changes).digest('hex');
}

/** Copies the builds out, all or nothing: another run may be filling the same folder. */
async function keepBuilds() {
  await docker('cp', '-q', `${name}:/lab/builds`, partial);
  await rename(partial, builds).then(() => console.log(`Kept the builds in ${builds}`), (err) => {
    if (!existsSync(made)) throw err;
    console.log(`Another run has filled ${builds} meanwhile, and its builds stay`);
  });
}

async function lab() {
  const recipe = await recipeOf();
  const changed = await sh('git', ['status', '--porcelain', '--', '.', ...LAB_FILES.map((f) => `:!${f}`)], { cwd: REPO });
  if (changed) throw Error('the lab builds what is committed, and the checkout has changes that are not');
  if (builds) {
    const kept = await readFile(made, 'utf8').then(JSON.parse, () => undefined);
    if (kept && kept.recipe !== recipe) throw Error(`${builds} has the builds of other source: empty it, or name another folder`);
    if (!kept && (await readdir(builds).catch(() => [])).length) throw Error(`${builds} is not empty`);
  }
  await removeDead();
  const ended = start();
  const early = ended.then((said) => { throw Error(`the container ended: ${said.slice(-2000)}`); });
  early.catch(() => {});
  const work = async () => {
    await until('the container is there', 300, async () => (mine.container = await docker('inspect', '--format', '{{.Id}}', name)));
    const mounts = '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Name}}{{end}}{{end}}';
    mine.volumes = lines(await docker('inspect', '--format', mounts, name));
    await until('Docker runs in the container', 60, () => docker(...inside('docker', 'version')));
    await docker(...inside('sh', '-c', `apk add -q --no-cache ${TOOLS.join(' ')} && mkdir -p /lab/source /lab/builds`));
    await send('/lab/source', 'git', 'archive', 'HEAD');
    // The lab itself as it is in the checkout.
    await send('/lab/source', 'tar', 'c', ...LAB_FILES);
    const code = await new Promise((resolve, reject) => {
      const command = inside('node', '/lab/source/ops/parts-docker/lab.mjs', recipe);
      spawn('docker', command, { stdio: ['ignore', 'inherit', 'inherit'], detached: true }).on('error', reject).on('close', resolve);
    });
    const sizes = lines(await docker(...inside('du', '-shx', '/var/lib/docker', '/lab'))).map((l) => l.split('\t')[0]);
    console.log(`Its volumes held ${sizes.join(' and ')}`);
    if (builds && !existsSync(made) && (await docker(...inside('ls', '/lab/builds'))).includes('made.json')) await keepBuilds();
    if (code) throw Error('the lab failed');
  };
  await Promise.race([work(), early]);
}

/** Until Docker has had no container of this name for a while: one may still be appearing when this comes early. */
async function removeContainer() {
  child.kill('SIGKILL');
  let calm = 0;
  await until(`${name} is gone`, 60, async () => {
    if (await docker('ps', '-aq', '--filter', `name=^/${name}$`)) {
      calm = 0;
      await docker('rm', '-f', '-v', name);
    } else calm++;
    return calm === 4;
  }, 300);
}

/** Removes the container, then looks for anything of this run without trusting that. */
async function clean() {
  if (child) await removeContainer();
  if (partial) await rm(partial, { recursive: true, force: true });
  const left = [];
  for (const [id, of] of [...await containers(), ...await volumes()]) if (of === owner) left.push(id);
  const everyone = lines(await docker('ps', '-a', '--no-trunc', '--format', '{{.ID}} {{.Names}}')).flatMap((l) => l.split(' '));
  if (everyone.includes(name) || everyone.includes(mine.container)) left.push(name);
  const all = new Set(lines(await docker('volume', 'ls', '-q')));
  for (const id of mine.volumes) if (all.has(id)) left.push(id);
  for (const file of await readdir(tmpdir())) if (file.startsWith('parts-lab-') && !inTmp.has(file)) left.push(path.join(tmpdir(), file));
  if (partial && existsSync(partial)) left.push(partial);
  if (left.length) throw Error(`this run left ${[...new Set(left)].join(', ')}`);
  // Then the look at the volumes above saw nothing.
  if (mine.container && mine.volumes.length !== 2) throw Error(`the container had ${mine.volumes.length} volumes of its own, not 2`);
}

// A closed terminal takes the output with it, and must not take the cleaning up.
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});
const interrupted = new Promise((_, reject) => {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT']) process.on(signal, () => reject(Error(`stopped by ${signal}`)));
});
try {
  await Promise.race([lab(), interrupted]);
} catch (err) {
  process.exitCode = 1;
  console.error(`FAIL ${err.message}`);
}
try {
  await clean();
  console.log(`PASS this run's container and volumes are gone, after ${seconds()} s`);
} catch (err) {
  process.exitCode = 1;
  console.error(`FAIL ${err.message}`);
}
// What was interrupted may still be waiting for something.
process.exit();
