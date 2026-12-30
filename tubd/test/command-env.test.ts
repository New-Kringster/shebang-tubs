// What the commands tubd runs get of tubd's own environment: what Docker and
// the other tools need, and never the rest.
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { applyPack } from '../src/buildpacks.ts';
import { TubCompose } from '../src/compose.ts';
import { parseEnv } from '../src/env.ts';
import { lintTub } from '../src/lint.ts';
import { parseMeta } from '../src/meta.ts';
import { run } from '../src/run.ts';
import { missingKeys } from '../src/setup.ts';
import { Templates } from '../src/templates.ts';

/** tubd's, and none of a tub's business. */
const PRIVATE = { GITHUB_TOKEN: 'a', DOCKER_PASSWORD: 'b', DOCKER_AUTH_CONFIG: 'c', COMPOSE_PROFILES: 'd', SSH_AUTH_SOCK: 'e', TUBD_DIR: 'f', NODE_VERSION: 'g', POSTGRES_PASSWORD: 'h', USER: 'i' };
/** What Docker and the other tools read. */
const NEEDED = { DOCKER_HOST: 'unix:///run/x.sock', DOCKER_CONFIG: '/x/docker', DOCKER_BUILDKIT: '1', BUILDX_CONFIG: '/x/buildx', HTTPS_PROXY: 'http://proxy:3128', no_proxy: 'localhost', SSL_CERT_FILE: '/x/ca.pem', LANG: 'C.UTF-8', LC_TIME: 'C', TZ: 'Asia/Singapore' };

/** As Compose does: a ${KEY:?} in compose.yaml needs a value, from what Compose was started with or else from .env. */
const INSISTS = `missing=$(awk '
  BEGIN { while ((getline line < ".env") > 0) { i = index(line, "="); value = substr(line, i + 1); gsub(/""|[$][{]NOT_SET[}]| #.*/, "", value); own[substr(line, 1, i - 1)] = value } }
  { while (match($0, /[$][{][A-Za-z0-9_]+:[?]/)) {
      key = substr($0, RSTART + 2, RLENGTH - 4); $0 = substr($0, RSTART + RLENGTH)
      if ((key in ENVIRON ? ENVIRON[key] : own[key]) == "") { print key; exit }
  } }' "$5")
[ -z "$missing" ] || { echo "error while interpolating services: required variable $missing is missing a value: x" >&2; exit 1; }`;

/** What Compose makes of a file on stdin that asks for the time zone and language, and of a tub's own files (`said`). A shell reads these .env files as Compose does. */
const ANSWERS = `case "$*" in
  *" -f - config --format json") set -a; . ./.env; printf '{"x-values":{"TZ":"%s","LANG":"%s"}}' "$TZ" "$LANG"; exit ;;
  *" config --format json") cat "$(dirname "$0")/said"; exit ;;
esac`;

const was = { ...process.env };
let root: string;
let dir: string;
let compose: TubCompose;

const parse = (out: string) => Object.fromEntries(out.trim().split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
/** Only what is needed came through. */
function check(env: Record<string, string>): void {
  assert.deepEqual(Object.keys(PRIVATE).filter((k) => k in env), []);
  for (const [k, v] of Object.entries(NEEDED)) assert.equal(env[k], v, k);
  assert.equal(env.HOME, was.HOME);
  assert.ok(env.PATH);
}

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'tubd-command-env-'));
  // Stand-ins that say what they were started with.
  for (const [name, first] of [['docker', `${ANSWERS}\n${INSISTS}`], ['railpack', 'echo "{}" > railpack-plan.json']] as const) {
    await writeFile(path.join(root, name), `#!/bin/sh\n${first}\nexec env\n`);
    await chmod(path.join(root, name), 0o755);
  }
  dir = path.join(root, 'tub');
  await mkdir(dir);
  await writeFile(path.join(dir, 'compose.yaml'), 'services: {}\n');
  Object.assign(process.env, PRIVATE, NEEDED, { PATH: `${root}:${was.PATH}` });
  compose = new TubCompose('t', dir, path.join(root, 'override.yaml'), { TUB_NAME: 't', TUB_PUBLIC_URL: 'https://t.example.com' });
});
beforeEach(() => rm(path.join(dir, '.env'), { force: true }));
after(async () => {
  for (const k of Object.keys({ ...PRIVATE, ...NEEDED })) if (!(k in was)) delete process.env[k];
  Object.assign(process.env, was);
  await rm(root, { recursive: true, force: true });
});

describe('tubd\'s environment', () => {
  it('stays with tubd when Compose reads a tub, beside what tubd tells the tub', async () => {
    const env = parse(await compose.pull(['web']));
    check(env);
    assert.equal(env.TUB_NAME, 't');
    assert.equal(env.TUB_PUBLIC_URL, 'https://t.example.com');
  });

  it('stays with tubd when a tub\'s log is followed', async () => {
    const child = await compose.followLogs(undefined, 10);
    let out = '';
    child.stdout!.on('data', (d: Buffer) => (out += d));
    await new Promise((done) => child.on('close', done));
    const env = parse(out);
    check(env);
    assert.equal(env.TUB_NAME, 't');
  });

  it('gives way to the tub\'s own time zone and language', async () => {
    await writeFile(path.join(dir, '.env'), 'TZ=Europe/Paris\nLANG=fr_FR.UTF-8\nDOCKER_HOST=tcp://elsewhere\n');
    const env = parse(await compose.pull(['web']));
    // Compose reads .env itself, and what it was started with comes first.
    assert.ok(!('TZ' in env) && !('LANG' in env));
    assert.equal(env.LC_TIME, 'C');
    assert.equal(env.DOCKER_HOST, NEEDED.DOCKER_HOST, 'where Docker is, is not the tub\'s to say');
  });

  it('counts when the tub leaves its time zone and language blank', async () => {
    await writeFile(path.join(dir, '.env'), 'TZ=\nLANG=""\n');
    const env = parse(await compose.pull(['web']));
    assert.equal(env.TZ, NEEDED.TZ);
    assert.equal(env.LANG, NEEDED.LANG);
  });

  it('gives way by what Compose makes of the tub\'s own, not by how it is written', async () => {
    const [ours, theirs] = [[NEEDED.TZ, NEEDED.LANG], [undefined, undefined]];
    for (const [text, expected] of [
      ['TZ="" # as the machine has it\nLANG=${NOT_SET}\n', ours],
      ['ZONE=\nTZ="$ZONE"\nLANG=${ZONE:-}\n', ours],
      ['NOTE="\nTZ=UTC\nLANG=C\n"\n', ours],
      ['ZONE=Europe/Paris\nTZ=${ZONE}\nLANG="fr_FR.UTF-8" # ours\n', theirs],
    ] as const) {
      await writeFile(path.join(dir, '.env'), text);
      const env = parse(await compose.pull(['web']));
      assert.deepEqual([env.TZ, env.LANG], expected, text);
    }
  });

  it('stays with tubd when a tub\'s init script or a build pack runs', async () => {
    // As deploys run it: tubd's own `run`, in the tub's folder.
    check(parse(await run('sh', ['-c', 'env'], { cwd: dir })));
    const app = path.join(root, 'app');
    await mkdir(app);
    await writeFile(path.join(app, 'package.json'), '{"scripts":{"start":"node s.js"}}');
    let out = '';
    await applyPack(app, 'app', {}, { onOutput: (s) => (out += s) });
    const env = parse(out);
    check(env);
    assert.equal(env.NO_COLOR, '1');
  });
});

describe('a name with a dollar sign in it', () => {
  it('is checked as the name Compose uses, wherever it is', async () => {
    const tubDir = path.join(root, 'dollar');
    await mkdir(tubDir);
    for (const [name, to] of [['a$b', '../beside'], ['c$d', 'files']]) await symlink(to!, path.join(tubDir, name!));
    // In its own output, Compose writes each of them twice.
    const uses = (name: string) => ({
      services: { web: { image: 'x', build: { context: tubDir, dockerfile: name }, volumes: [{ type: 'bind', source: `${tubDir}/${name}`, target: '/x' }] } },
      secrets: { s: { file: `${tubDir}/${name}` } },
    });
    const said = async (name: string) => {
      await writeFile(path.join(root, 'said'), JSON.stringify(uses(name)));
      const [config, exporting] = [await compose.config(), await compose.exportConfig()];
      return lintTub({ tubDir, config, exporting, meta: parseMeta('name: notes\n'), takenPorts: new Map() }).map((i) => i.message);
    };
    const leaves = 'a$b is a link out of the tub folder, so it would not travel with the tub. Replace the link with the file or folder itself, or mount the other disk at that folder';
    assert.deepEqual(await said('a$$b'), [`secret s from ${leaves}`, `dockerfile ${leaves}`, `bind mount ${leaves}`]);
    assert.deepEqual(await said('c$$d'), []);
    assert.deepEqual((await compose.images()).built, ['x']);
  });
});

describe('a time zone the owner has yet to give', () => {
  let tub: string;
  const waiting = (how: Partial<Pick<TubCompose, 'held' | 'unanswered'>>) => Object.assign(new TubCompose('t', tub, path.join(root, 'override.yaml'), {}), how);
  beforeEach(async () => {
    delete process.env.TZ;
    tub = await mkdtemp(path.join(root, 'waiting-'));
    await writeFile(path.join(tub, 'compose.yaml'), 'services:\n  web:\n    image: a\n    environment: { TZ: "${TZ:?UTC}" }\n');
  });
  after(() => {
    process.env.TZ = NEEDED.TZ;
  });

  // Blank, or made of a variable that is.
  for (const line of ['TZ=', 'TZ=""', 'TZ=${NOT_SET}']) {
    it(`gets a stand-in while the tub is only looked at (${line})`, async () => {
      await writeFile(path.join(tub, '.env'), `${line}\n`);
      assert.equal(parse(await waiting({ held: true }).pull([])).TZ, '1');
      assert.equal(parse(await waiting({ unanswered: new Set(['TZ']) }).pull([])).TZ, '1');
      await assert.rejects(waiting({}).pull([]), /required variable TZ/);
    });
  }

  it('doesn\'t stop the palworld template, which insists on one', async () => {
    const templates = new Templates(path.join(import.meta.dirname, '../templates/coolify.json'), root);
    await templates.write('palworld', tub, 'palworld');
    const env = parseEnv(await readFile(path.join(tub, '.env'), 'utf8'));
    assert.equal(env.get('TZ'), '');
    const unanswered = new Set(missingKeys(parseMeta(await readFile(path.join(tub, 'tub.yaml'), 'utf8')), env));
    assert.equal(parse(await waiting({ unanswered }).pull([])).TZ, '1');
  });
});
