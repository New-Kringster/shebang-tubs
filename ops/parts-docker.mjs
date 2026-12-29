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
// One lab runs at a time, and only where there is room for it. It fails when any other container of the machine changed
// meanwhile, whoever did that.
//
// The container lives as long as this script: it ends when its input does, also after kill -9, and Docker then removes
// it with its volumes. The next run removes what is left all the same, such as after Docker itself was killed.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readlinkSync } from 'node:fs';
import { readdir, readFile, rename, rm, statfs } from 'node:fs/promises';
import { cpus, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { docker, lines, seconds, sh, until } from './parts-docker/run.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const IMAGE = 'docker:28.5.2-dind', LABEL = 'pro.shebang.tubs.parts-lab';
const TOOLS = ['nodejs', 'git', 'openssl', '7zip', 'tar'];
const LAB_FILES = ['ops/parts-docker', 'ops/parts-docker.mjs'];
/** Docker gives a name once, so this one keeps a second lab from starting, also in the same moment. */
const NAME = 'parts-lab';
/**
 * What the lab may need. root has a number of inotify instances for the whole machine, in all of its Dockers, and every
 * container that runs takes one: without any left, others can't start or stop working. The lab was measured to take 19
 * of them, and 6.4 GB.
 */
const INSTANCES = 19 + 9, DISK = 10e9;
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

/**
 * How many inotify instances root has, by looking at every process, which uses none. One that a process has from its
 * parent, with the same number and the same watches, is the parent's.
 */
const COUNT = String.raw`cd /proc; n=0
for p in [0-9]*; do
  set -- $(awk '/^PPid/ {p = $2} /^Uid/ {print p, $2}' $p/status 2>/dev/null)
  [ "$2" = 0 ] || continue
  for fd in $(ls -l $p/fd 2>/dev/null | awk '$NF == "anon_inode:inotify" {print $(NF - 2)}'); do
    grep -q ^inotify $p/fdinfo/$fd 2>/dev/null && cmp -s $p/fdinfo/$fd $1/fdinfo/$fd 2>/dev/null || n=$((n + 1))
  done
done
echo $n`;

process.env.DOCKER_CONTEXT = 'default';
const { values: options } = parseArgs({ options: { builds: { type: 'string' } } });
const builds = options.builds && path.resolve(options.builds), made = builds && path.join(builds, 'made.json');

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
const partial = builds && `${builds}.partial-${owner}`;

/** Whether the run that made something has ended. Undefined when that can't be seen from here. */
function hasEnded(of) {
  const [machine, boot, space, pid, start] = of.split('.');
  if (machine !== here.machine || !start) return undefined;
  if (boot !== here.boot) return true;
  return space === here.space ? startOf(pid) !== start : undefined;
}

/** The containers and the volumes of all runs of the lab, by id, each with its owner. */
const labelled = async (field, ...list) =>
  lines(await docker(...list, '--filter', `label=${LABEL}`, '--format', `{{.${field}}} {{.Label "${LABEL}"}}`)).map((l) => l.split(' '));
const containers = () => labelled('ID', 'ps', '-a', '--no-trunc');
const volumes = () => labelled('Name', 'volume', 'ls');

/** Removes what runs that have ended left, and throws when one still runs, or may. */
async function removeDead() {
  for (const [what, list, remove] of [['container', containers, ['rm', '-f', '-v']], ['volume', volumes, ['volume', 'rm']]]) {
    for (const [id, of = ''] of await list()) {
      const ended = hasEnded(of);
      if (ended === undefined) {
        throw Error(`the ${what} ${id} belongs to another lab. This lab can't check the location where the other lab started ` +
          `to see if it's still running. If no lab is running, remove it with docker ${remove.join(' ')} ${id}`);
      }
      if (!ended) throw Error(`another lab is running on this machine in the ${what} ${id}. Only one lab can run at a time`);
      const gone = async () => !(await list()).some(([other]) => other === id);
      // It ends by itself, and another run may be removing it too.
      if (await until(`${id} is gone`, 15, gone, 1000).catch(() => false)) continue;
      const error = await docker(...remove, id).then(() => undefined, (err) => err);
      if (error && !(await gone())) throw error;
      console.log(`Removed what a run that was killed left: ${id}`);
    }
  }
  if (!builds) return;
  const folder = path.dirname(builds), prefix = `${path.basename(builds)}.partial-`;
  for (const copy of (await readdir(folder)).filter((file) => file.startsWith(prefix))) {
    if (!hasEnded(copy.slice(prefix.length))) continue;
    await rm(path.join(folder, copy), { recursive: true });
    console.log(`Removed what a run that was killed left: ${path.join(folder, copy)}`);
  }
}

// --- the rest of the machine ---------------------------------------------------

/** Every container that is not the lab's, by id: its name, how it is and when it started. */
async function others() {
  const text = '{{.Id}} {{slice .Name 1}} ({{slice .Id 0 12}}), {{.State.Status}}, started {{.State.StartedAt}}';
  const format = `{{if not (index .Config.Labels "${LABEL}")}}${text}{{end}}`;
  // One can go between the two commands, and then both are done again.
  const all = await until("the machine's containers are listed", 30, async () => {
    const ids = lines(await docker('ps', '-aq', '--no-trunc'));
    return ids.length ? lines(await docker('inspect', '--type', 'container', '--format', format, ...ids)) : [];
  });
  return new Map(all.map((line) => [line.slice(0, 64), line.slice(65)]));
}

function compare(before, after) {
  const changed = [];
  for (const [id, was] of before) if (after.get(id) !== was) changed.push(`${was}; now ${after.get(id) ?? 'gone'}`);
  for (const [id, is] of after) if (!before.has(id)) changed.push(`${is}; new`);
  if (!changed.length) return;
  throw Error("containers that aren't the lab's changed while it ran. " +
    `Something else on this machine may have done that:\n  ${changed.join('\n  ')}`);
}

/** Throws when the lab could take what others on this machine need. */
async function needRoom() {
  const { bavail, bsize } = await statfs(await docker('info', '--format', '{{.DockerRootDir}}'));
  const gb = (bytes) => (bytes / 1e9).toFixed(1);
  if (bavail * bsize < DISK) throw Error(`Docker's disk has ${gb(bavail * bsize)} GB free, and the lab may need ${gb(DISK)}`);
  const limit = Number(readFileSync('/proc/sys/fs/inotify/max_user_instances', 'utf8'));
  const count = ['run', '--rm', '--privileged', '--pid', 'host', '--network', 'none', '--label', `${LABEL}=${owner}`];
  // The container that counts has one too, as the lab's own will.
  const used = Number(await docker(...count, IMAGE, 'sh', '-c', COUNT)) - 1;
  if (!(used > 0)) throw Error("can't tell how many inotify instances root has");
  if (limit - used < INSTANCES) {
    throw Error(`root has ${used} of its ${limit} inotify instances (fs.inotify.max_user_instances), and the lab may need ${INSTANCES}: ` +
      'stop some containers, or raise the limit');
  }
  console.log(`Room for the lab: ${used} of ${limit} inotify instances are used, and ${gb(bavail * bsize)} GB are free`);
}

// --- this run's container ------------------------------------------------------

/** What this run has of Docker, noted when it is made and looked for when it is over. */
const mine = { container: undefined, volumes: [] };
const inTmp = new Set(await readdir(tmpdir()));
let child;

function start() {
  const all = cpus().length;
  const volume = (target) => ['--mount', `type=volume,dst=${target},volume-label=${LABEL}=${owner}`];
  child = spawn('docker', ['run', '-i', '--rm', '--init', '--privileged', '--name', NAME, '--label', `${LABEL}=${owner}`,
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

const inside = (...args) => ['exec', '-i', mine.container, ...args];

/** What a command prints, `git archive` or tar, unpacked in the container. */
function send(to, ...command) {
  const pipe = 'id="$1" to="$2"; shift 2; "$@" | docker exec -i "$id" tar x -C "$to"';
  return sh('bash', ['-o', 'pipefail', '-c', pipe, 'bash', mine.container, to, ...command], { cwd: REPO });
}

/** What the builds are made of: everything committed but documents and the lab, and how the lab changes it. */
async function recipeOf() {
  const files = lines(await sh('git', ['ls-tree', '-r', 'HEAD'], { cwd: REPO })).filter((l) => !/\t(docs\/|ops\/parts-docker)/.test(l));
  const changes = await readFile(path.join(REPO, 'ops/parts-docker/updates.mjs'));
  return createHash('sha256').update(files.join('\n')).update(changes).digest('hex');
}

/** Copies the builds out, all or nothing. */
async function keepBuilds() {
  await docker('cp', '-q', `${mine.container}:/lab/builds`, partial);
  await rename(partial, builds);
  console.log(`Kept the builds in ${builds}`);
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
  await needRoom();
  const ended = start();
  const early = ended.then((said) => {
    if (/name "?\/parts-lab"? is already in use/.test(said)) throw Error('another lab was started at the same time, and has the machine');
    throw Error(`the container ended: ${said.slice(-2000)}`);
  });
  early.catch(() => {});
  const work = async () => {
    const running = ['ps', '-q', '--no-trunc', '--filter', `name=^/${NAME}$`, '--filter', `label=${LABEL}=${owner}`];
    await until('the container is there', 300, async () => (mine.container = await docker(...running)));
    const mounts = '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Name}}{{end}}{{end}}';
    mine.volumes = lines(await docker('inspect', '--format', mounts, mine.container));
    await until('Docker runs in the container', 60, () => docker(...inside('docker', 'version')));
    await docker(...inside('sh', '-c', `apk add -q --no-cache ${TOOLS.join(' ')} && mkdir -p /lab/source /lab/builds`));
    await send('/lab/source', 'git', 'archive', 'HEAD');
    // The lab itself as it is in the checkout.
    await send('/lab/source', 'tar', 'c', ...LAB_FILES);
    const [code, signal] = await new Promise((resolve, reject) => {
      const command = inside('node', '/lab/source/ops/parts-docker/lab.mjs', recipe);
      spawn('docker', command, { stdio: ['ignore', 'inherit', 'inherit'], detached: true }).on('error', reject)
        .on('close', (...how) => resolve(how));
    });
    if (code === null) throw Error(`what ran the lab in the container was ended by ${signal}`);
    const sizes = lines(await docker(...inside('du', '-shx', '/var/lib/docker', '/lab'))).map((l) => l.split('\t')[0]);
    console.log(`Its volumes held ${sizes.join(' and ')}`);
    if (builds && !existsSync(made) && (await docker(...inside('ls', '/lab/builds'))).includes('made.json')) await keepBuilds();
    if (code !== 0) throw Error('the lab failed');
  };
  await Promise.race([work(), early]);
}

const own = async (list) => (await list()).filter(([, of]) => of === owner).map(([id]) => id);

/**
 * Until Docker has had nothing of this run for a while: a container may still be appearing when this comes early, and
 * its volumes, of some GB, go after it. What is still there after a minute is for clean() to name.
 */
async function removeContainers() {
  child?.kill('SIGKILL');
  let calm = 0;
  await until("this run's container and volumes are gone", 60, async () => {
    const ids = await own(containers);
    calm = ids.length || (await own(volumes)).length ? 0 : calm + 1;
    if (ids.length) await docker('rm', '-f', '-v', ...ids);
    return calm === 4;
  }, 300).catch(() => {});
}

/** Removes the container, then looks for anything of this run without trusting that. */
async function clean() {
  await removeContainers();
  if (partial) await rm(partial, { recursive: true, force: true });
  const left = [...await own(containers), ...await own(volumes)];
  if (mine.container && (await docker('ps', '-aq', '--no-trunc')).includes(mine.container)) left.push(mine.container);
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
/** Runs one part of it, and says so when that fails. */
const attempt = (part) => part().then(() => true, (err) => {
  process.exitCode = 1;
  console.error(`FAIL ${err.message}`);
});
let before;
await attempt(() => Promise.race([others().then((all) => (before = all)).then(lab), interrupted]));
if (await attempt(clean)) console.log(`PASS this run's container and volumes are gone, after ${seconds()} s`);
if (before && await attempt(async () => compare(before, await others()))) {
  console.log(`PASS the ${before.size} other containers of this machine are as they were`);
}
// What was interrupted may still be waiting for something.
process.exit();
