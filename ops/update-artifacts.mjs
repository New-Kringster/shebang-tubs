// Builds the files an update ships, from trees of committed source (update-tree.mjs), with this machine's Docker and for
// its kind of machine. What it makes in Docker is removed again, except what the build cache keeps. Without buildx,
// Docker also leaves the newer base images it pulled, under their own names.
import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { readImage } from '../tubd/src/parts/archive.ts';
import { REPOSITORIES } from '../tubd/src/parts/list.ts';
import { partFiles, sitesRecipe } from './parts.mjs';
import { fileName, sha256, SHIPS, urlOf } from './updates.mjs';

/** What Docker says of an image here, or undefined when it has none of that name. */
async function inspect(sh, image, format) {
  try {
    return (await sh('docker', ['image', 'inspect', '--format', format, image])).trim();
  } catch (e) {
    if (/no such image/i.test(e.message)) return undefined;
    throw e;
  }
}

/** The files in `dir`, or those `names` lists, as an archive that is the same for the same files. */
async function pack(sh, dir, file, names) {
  const list = file + '.names';
  await writeFile(list, names.map((n) => n + '\0').join(''));
  await sh('tar', ['--format=ustar', '--sort=name', '--owner=0', '--group=0', '--numeric-owner', '--mtime=@0', '--mode=a=rX,u+w',
    '-czf', file, '-C', dir, '--null', '--verbatim-files-from', `--files-from=${list}`]);
  await rm(list);
}

/**
 * Builds `parts` into the folder `out` and returns the artifacts of each. `core` is the tree the core is made from and
 * `head` the one for everything else; `work` is a folder for what is only needed meanwhile. `go` is the Go image with its
 * digest, or left out for the newest.
 */
export async function buildArtifacts(sh, { parts, head, core, work, out, version, channel, revision, arch, go }) {
  const docker = (...args) => sh('docker', args);
  const labels = { 'org.opencontainers.image.version': version, 'org.opencontainers.image.revision': revision, 'pro.shebang.tubs.channel': channel };
  const stage = (name) => `tubs-update-build/${name}:${randomBytes(6).toString('hex')}`;
  const tagOf = (part) => `${REPOSITORIES[part]}:${version}`;
  // Stages of tubd's Dockerfile, which takes folders from beside its own that compose.yaml names.
  const from = (tree, build) => ({ extends: { file: path.join(tree, 'compose.yaml'), service: 'tubd' }, build });
  const services = {
    core: { ...from(core, { target: 'slim', labels }), image: tagOf('core') },
    // With the image of that digest wherever the Dockerfile has its name.
    meshclient: { ...from(head, { target: 'meshclient', ...(go ? { additional_contexts: { [go.split('@')[0]]: 'docker-image://' + go } } : {}) }), image: stage('meshclient') },
    sitesbin: { ...from(head, { target: 'sitesbin' }), image: stage('sitesbin') },
  };
  // The others are built as tubd itself builds them. Compose would label them as its project's, and so every container
  // that is started from them without it.
  const others = {
    sites: [path.join(work, 'sites'), 'Dockerfile'], gateway: [path.join(head, 'mesh'), 'gateway.Dockerfile'], head: [path.join(head, 'mesh'), 'agent.Dockerfile'],
  };
  await writeFile(path.join(work, 'build.json'), JSON.stringify({ services }));
  // compose.yaml asks for it, and nothing is started.
  await writeFile(path.join(work, 'build.env'), `TUBD_DIR=${work}/unused\n`);

  const made = [];
  async function build(name) {
    const image = services[name]?.image ?? tagOf(name);
    if (await inspect(sh, image, '{{.Id}}')) throw Error(`${image} is on this machine already, and may be in use: remove it first`);
    made.push(image);
    // Base images as they are published now: this machine's copies can lack their fixes. An attestation would make an image two.
    const [context, dockerfile] = others[name] ?? [];
    await sh('docker', context
      ? ['build', '--pull', ...Object.entries(labels).flatMap(([k, v]) => ['--label', `${k}=${v}`]), '--tag', image, '--file', path.join(context, dockerfile), context]
      : ['compose', '--env-file', path.join(work, 'build.env'), '-p', 'tubs-update-build', '-f', path.join(work, 'build.json'), 'build', '--pull', name],
    { show: true, env: { BUILDX_NO_DEFAULT_ATTESTATIONS: '1' } });
    const is = await inspect(sh, image, '{{.Os}}/{{.Architecture}}');
    if (is !== 'linux/' + arch) throw Error(`${image} was built for ${is}, not for linux/${arch}`);
    return image;
  }
  /** What a stage of tubd's Dockerfile left in /out. */
  async function output(name, to) {
    const container = (await docker('create', await build(name))).trim();
    try {
      await docker('cp', `${container}:/out`, to);
    } finally {
      await docker('rm', container);
    }
  }
  async function artifact(part, file, more) {
    const name = path.basename(file);
    return { kind: 'files', url: urlOf(version, name), sha256: await sha256(file), bytes: (await stat(file)).size, ...more };
  }
  async function image(part) {
    const tag = await build(part), tar = path.join(work, part + '.tar'), file = path.join(out, fileName(part, arch));
    if (part === 'core') {
      const says = JSON.parse(await docker('run', '--rm', '--network', 'none', '--entrypoint', 'cat', tag, 'build.json'));
      if (says.version !== version || says.channel !== channel) throw Error(`the core says it is ${says.version}, not ${version}`);
    }
    await docker('image', 'save', '--output', tar, tag);
    await pipeline(createReadStream(tar), createGzip(), createWriteStream(file, { flags: 'wx' }));
    await rm(tar);
    return artifact(part, file, { kind: 'image', arch, tag, id: (await readImage(file, tag)).config });
  }
  async function files(part) {
    const file = path.join(out, fileName(part));
    if (part === 'gateway') await pack(sh, path.join(head, 'mesh/dist'), file, ['.']);
    // What the part's hash counts, and no more.
    else await pack(sh, path.join(head, 'tubd/web'), file, (await partFiles(head, part)).map((f) => path.posix.relative('tubd/web', f)));
    return artifact(part, file);
  }

  try {
    if (parts.includes('gateway')) await output('meshclient', path.join(head, 'mesh/dist'));
    if (parts.includes('sites')) {
      await output('sitesbin', path.join(work, 'sites'));
      await writeFile(path.join(work, 'sites/Dockerfile'), sitesRecipe(head));
    }
    const artifacts = {};
    for (const part of parts) {
      artifacts[part] = [];
      // The relay runs on the core of this version, which is there: PARTS has it last.
      if (part === 'relay') artifacts[part] = artifacts.core;
      else for (const kind of SHIPS[part]) artifacts[part].push(await (kind === 'image' ? image : files)(part));
    }
    return artifacts;
  } finally {
    for (const name of made) if (await inspect(sh, name, '{{.Id}}')) await docker('image', 'rm', name);
  }
}
