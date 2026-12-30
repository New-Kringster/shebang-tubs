// The compose files a tub is made of, looked up the way Compose finds them:
// from compose.yaml through include and extends, file by file.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { TubError } from '../src/errors.ts';
import { checkOwnFiles, lintFiles } from '../src/compose-files.ts';

let root: string;
let n = 0;
before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'tubd-compose-files-'));
});
after(() => rm(root, { recursive: true, force: true }));

type Files = Record<string, string | Buffer | { link: string }>;
async function tub(files: Files): Promise<string> {
  const dir = path.join(root, `t${++n}`);
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await (typeof text === 'object' && 'link' in text ? symlink(text.link, path.join(dir, name)) : writeFile(path.join(dir, name), text));
  }
  return dir;
}

/** What is said of a tub with these files. `vars` stands for its .env; Compose fills those in. */
async function check(files: Files, vars: Record<string, string> = {}): Promise<string[]> {
  const dir = await tub(files);
  const fill = async <T>(values: T): Promise<T> => JSON.parse(JSON.stringify(values).replace(/\$\{(\w+)\}/g, (_, k: string) => vars[k] ?? '')) as T;
  const { always, whileOn } = await lintFiles(dir, fill);
  return [...always.map((i) => [i, ''] as const), ...whileOn.map((i) => [i, 'while on, '] as const)].map(([i, when]) => `${when}${i.service ? `${i.service}: ` : ''}${i.message}`).sort();
}
const OUTSIDE = 'is outside the tub folder, so it would not travel with the tub';
const LINKED = 'is a link out of the tub folder, so it would not travel with the tub. Replace the link with the file or folder itself, or mount the other disk at that folder';
/** The same of what is known to be one or the other. */
const FILE = LINKED.replace('file or folder itself, or mount the other disk at that folder', 'file itself');
const FOLDER = LINKED.replace('file or folder', 'folder');
const PROVIDER = 'uses provider, which starts a program on this machine instead of a container';

describe('a tub\'s compose files', () => {
  it('pass when they are all in its folder', async () => {
    assert.deepEqual(await check({ 'compose.yaml': 'services: { web: { image: a } }' }), []);
    assert.deepEqual(await check({
      'compose.yaml': 'include:\n  - db/compose.yaml\n  - { path: [mail/a.yaml, mail/b.yaml], project_directory: mail }\nservices:\n  web: { extends: { file: "${WHERE}/base.yaml", service: base } }\n  worker: { extends: web }\n',
      'compose.override.yaml': 'services: { web: { image: b } }',
      'db/compose.yaml': 'include: [../common/log.yaml]\nservices: { db: { image: a } }',
      'common/log.yaml': 'services: { log: { image: a } }',
      'common/base.yaml': 'services: { base: { extends: { file: ../db/compose.yaml, service: db } } }',
      'mail/a.yaml': 'services: { mail: { image: a } }',
      'mail/b.yaml': 'services: { mail: { image: b } }',
    }, { WHERE: 'common' }), []);
  });

  it('leave a missing file, or one that makes no sense, for Compose to tell of', async () => {
    assert.deepEqual(await check({ 'compose.yaml': 'include: [gone.yaml]\nservices: { web: { extends: { file: gone.yaml, service: x } }, odd: 3, none: }' }), []);
  });

  it('may not start a program, wherever that is said', async () => {
    const provider = 'provider: { type: helper }';
    const main = `web: ${PROVIDER}`;
    assert.deepEqual(await check({ 'compose.yaml': `services: { web: { ${provider} } }` }), [main]);
    // Also while its profile is off: that is a setting in .env.
    assert.deepEqual(await check({ 'compose.yaml': `services: { web: { profiles: [x], ${provider} } }` }), [main]);
    assert.deepEqual(await check({ 'compose.yaml': 'services: {}', 'compose.override.yaml': `services: { web: { ${provider} } }` }), [main]);
    assert.deepEqual(await check({ 'compose.yaml': 'include: [a/b.yaml]', 'a/b.yaml': `services: { web: { ${provider} } }` }), [main]);
    assert.deepEqual(await check({ 'compose.yaml': 'services: { web: { extends: { file: a/b.yaml, service: x } } }', 'a/b.yaml': `services: { x: { extends: y }, y: { ${provider} }, z: { ${provider} } }` }), [main]);
    // As YAML can put it.
    assert.deepEqual(await check({ 'compose.yaml': `x-base: &base { ${provider} }\nservices: { web: { <<: *base } }` }), [main]);
    assert.deepEqual(await check({ 'compose.yaml': `services: { a: { image: a } }\n---\nservices: { web: { ${provider} } }` }), [main]);
    assert.deepEqual(await check({ 'compose.yaml': `services: { web: { !!binary ${Buffer.from('provider').toString('base64')}: { type: helper } } }` }), [main]);
  });

  it('may not come from outside its folder', async () => {
    const said = async (value: string, vars?: Record<string, string>) => [
      ...(await check({ 'compose.yaml': `include: ["${value}"]` }, vars)),
      ...(await check({ 'compose.yaml': `services: { web: { extends: { file: "${value}", service: x } } }` }, vars)),
    ];
    for (const value of ['../other/compose.yaml', 'a/../../x.yaml', '/etc/x.yaml', 'https://example.com/x.git', 'git@example.com:a/b', 'github.com/a/b', 'oci://example.com/x']) {
      assert.deepEqual(await said(value), [`include ${value} ${OUTSIDE}`, `web: extends ${value} ${OUTSIDE}`]);
    }
    assert.deepEqual(await said('${UP}/x.yaml', { UP: '..' }), [`include ../x.yaml ${OUTSIDE}`, `web: extends ../x.yaml ${OUTSIDE}`]);
    // A file of that name in the folder doesn't count: Compose fetches the other.
    assert.deepEqual(await check({ 'compose.yaml': 'include: [github.com/a/b]', 'github.com/a/b': 'services: {}' }), [`include github.com/a/b ${OUTSIDE}`]);
    // Paths are read from where the file is, or from the folder include gives.
    assert.deepEqual(await check({ 'compose.yaml': 'include: [a/b.yaml]', 'a/b.yaml': 'include: [../../x.yaml, ../c.yaml]', 'c.yaml': '' }), [`include ../../x.yaml ${OUTSIDE}`]);
    assert.deepEqual(await check({ 'compose.yaml': 'include: [{ path: a/b.yaml, project_directory: . }]', 'a/b.yaml': 'include: [../x.yaml]' }), [`include ../x.yaml ${OUTSIDE}`]);
    assert.deepEqual(await check({ 'compose.yaml': 'include: [{ path: a/b.yaml, project_directory: .. }]', 'a/b.yaml': '' }), [`include project_directory .. ${OUTSIDE}`]);
  });

  it('may only name env and label files in it', async () => {
    const web = (keys: string) => ({ 'compose.yaml': `services: { web: { ${keys} } }` });
    assert.deepEqual(await check(web('env_file: .env, label_file: [labels, ./more/labels]')), []);
    assert.deepEqual(await check(web('env_file: [a.env, { path: b/c.env, required: false }]')), []);
    assert.deepEqual(await check(web('env_file: ../x.env, label_file: /etc/labels')), [`web: env_file ../x.env ${OUTSIDE}`, `web: label_file /etc/labels ${OUTSIDE}`]);
    assert.deepEqual(await check(web('env_file: [a.env, { path: ../x.env, required: false }], label_file: [a, ../b]')), [`web: env_file ../x.env ${OUTSIDE}`, `web: label_file ../b ${OUTSIDE}`]);
    // Compose knows ~ here, though not in include and extends.
    assert.deepEqual(await check(web('env_file: ~/x.env')), [`web: env_file ~/x.env ${OUTSIDE}`]);
    assert.deepEqual(await check(web('env_file: "${UP}/x.env"'), { UP: '..' }), [`web: env_file ../x.env ${OUTSIDE}`]);
    assert.deepEqual(await check(web(`env_file: !!binary ${Buffer.from('../x.env').toString('base64')}`)), [`web: env_file ../x.env ${OUTSIDE}`]);
    // A name in .env need not be text. What Compose opens then is not what it says.
    assert.deepEqual(await check(web('env_file: "${UP}/x.env"'), { UP: 'caf\ufffd' }), ['web: env_file caf\ufffd/x.env can\'t be checked: the path contains bytes that aren\'t valid UTF-8, so Tubs can\'t tell which file Docker would open']);
    // A name may begin with dots.
    assert.deepEqual(await check(web('env_file: ./..conf/a.env, label_file: ..labels')), []);
    assert.deepEqual(await check(web('env_file: ..')), [`web: env_file .. ${OUTSIDE}`]);
    // In the files it takes in, too, from where those are.
    const parts = { 'a/b.yaml': 'services: { x: { image: a, env_file: [../c.env, ../../d.env] } }' };
    assert.deepEqual(await check({ ...parts, ...web('extends: { file: a/b.yaml, service: x }') }), [`web: env_file ../../d.env ${OUTSIDE}`]);
    assert.deepEqual(await check({ ...parts, 'compose.yaml': 'include: [a/b.yaml]' }), [`x: env_file ../../d.env ${OUTSIDE}`]);
    assert.deepEqual(await check({ ...parts, 'compose.yaml': 'include: [{ path: a/b.yaml, project_directory: . }]' }), [`x: env_file ../../d.env ${OUTSIDE}`, `x: env_file ../c.env ${OUTSIDE}`]);
    assert.deepEqual(await check({ 'compose.yaml': 'include: [{ path: a.yaml, env_file: [/dev/null, a.env, ../b.env] }]', 'a.yaml': '' }), [`include env_file ../b.env ${OUTSIDE}`]);
  });

  it('are read for a service that can be off only while it is on', async () => {
    const off = (rest: string) => ({ 'compose.yaml': `services: { x: { profiles: [p], env_file: ../a }, ${rest} }`, 'b.yaml': 'services: { y: { profiles: [p], label_file: ../b } }' });
    assert.deepEqual(await check(off('web: { image: a }')), [`while on, x: env_file ../a ${OUTSIDE}`]);
    // Said in another file, or taken from another service.
    assert.deepEqual(await check({ 'compose.yaml': 'services: { x: { env_file: ../a } }', 'compose.override.yaml': 'services: { x: { profiles: [p] } }' }), [`while on, x: env_file ../a ${OUTSIDE}`]);
    assert.deepEqual(await check(off('web: { extends: { file: b.yaml, service: y } }')), [`while on, web: label_file ../b ${OUTSIDE}`, `while on, x: env_file ../a ${OUTSIDE}`]);
    assert.deepEqual(await check(off('web: { extends: { service: x } }')), [`while on, web: env_file ../a ${OUTSIDE}`, `while on, x: env_file ../a ${OUTSIDE}`]);
    // One from an included file can be on in another service while it is off itself.
    assert.deepEqual(await check({ 'compose.yaml': 'include: [a.yaml]\nservices: { web: { profiles: [q], extends: x } }', 'a.yaml': 'services: { x: { profiles: [p], env_file: ../a } }' }), [`x: env_file ../a ${OUTSIDE}`]);
    // Compose reads what a service extends either way.
    assert.deepEqual(await check({ 'compose.yaml': 'services: { x: { profiles: [p], extends: { file: ../a.yaml, service: y } } }' }), [`x: extends ../a.yaml ${OUTSIDE}`]);
  });

  it('may be links that stay in its folder', async () => {
    const files = (link: string, rest: Files = {}) => ({ 'compose.yaml': 'services: { web: { env_file: conf/a.env } }', 'conf/a.env': { link }, ...rest });
    assert.deepEqual(await check(files('../shared/a.env', { 'shared/a.env': 'A=1' })), []);
    // Made by the app later, say.
    assert.deepEqual(await check(files('../data/a.env')), []);
    assert.deepEqual(await check(files('./b.env', { 'conf/b.env': { link: '../shared/x/../a.env' }, 'shared/x/y': '' })), []);
    for (const link of ['../../other/a.env', '/srv/a.env', '../../a.env', '..//./../gone']) assert.deepEqual(await check(files(link)), [`web: env_file conf/a.env ${LINKED}`], link);
    // Through a second one, or a folder. Where a link leads counts, not how it is written.
    assert.deepEqual(await check(files('b.env', { 'conf/b.env': { link: '../../a.env' } })), [`web: env_file conf/a.env ${LINKED}`]);
    assert.deepEqual(await check({ 'compose.yaml': 'services: { web: { env_file: conf/a.env } }', conf: { link: '../conf' } }), [`web: env_file conf/a.env ${LINKED}`]);
    assert.deepEqual(await check(files('../deep/up/../a.env', { 'deep/up': { link: '..' } })), [`web: env_file conf/a.env ${LINKED}`]);
    // The tub's own folder has another name while it is checked.
    assert.deepEqual(await check(files(`../../t${n + 1}/shared/a.env`)), [`web: env_file conf/a.env ${LINKED}`]);
    assert.deepEqual(await check(files('a.env')), [`web: env_file conf/a.env ${LINKED}`], 'one that leads nowhere');
    // A name need not be text.
    const dir = await tub(files('caf\u00e9'));
    await rm(path.join(dir, 'conf/a.env'));
    await symlink(Buffer.from('caf\u00e9', 'latin1'), path.join(dir, 'conf/a.env'));
    await symlink('../../a.env', Buffer.concat([Buffer.from(`${dir}/conf/`), Buffer.from('caf\u00e9', 'latin1')]));
    assert.equal((await lintFiles(dir, async (v) => v)).always.length, 1);
  });

  it('may be links to other compose files, on the same terms', async () => {
    const files = (link: string) => ({ 'compose.yaml': 'include: [db.yaml]\nservices: { web: { extends: { file: db.yaml, service: db } } }', 'db.yaml': { link }, 'parts/db.yaml': 'services: { db: { env_file: ../x.env } }' });
    // Paths in it start from where the link is, as Compose has it.
    assert.deepEqual(await check(files('parts/db.yaml')), [`db: env_file ../x.env ${OUTSIDE}`, `web: env_file ../x.env ${OUTSIDE}`]);
    assert.deepEqual(await check(files('../db.yaml')), [`include db.yaml ${LINKED}`, `web: extends db.yaml ${LINKED}`]);
    // Compose reads the .env beside an included file by itself.
    assert.deepEqual(await check({ 'compose.yaml': 'include: [parts/db.yaml]', 'parts/db.yaml': '', 'parts/.env': { link: '../../.env' } }), [`include env_file parts/.env ${LINKED}`]);
  });

  it('and the others tubd reads by itself may not be links out of its folder', async () => {
    const own = async (files: Files) => {
      const dir = await tub(files);
      try {
        checkOwnFiles(dir);
        return [];
      } catch (err) {
        return (err as TubError).issues!.map((i) => i.message);
      }
    };
    assert.deepEqual(await own({ 'compose.yaml': '', 'tub.yaml': { link: 'conf/tub.yaml' }, '.env': { link: 'data/env' }, 'notes.md': { link: '../notes.md' } }), []);
    for (const name of ['tub.yaml', 'compose.yaml', 'compose.override.yaml', '.env', 'deployment.yaml', 'data', 'restore']) assert.deepEqual(await own({ [name]: { link: '../../x' } }), [`${name} ${['data', 'restore'].includes(name) ? FOLDER : FILE}`]);
    // Under another name, the compose file counts when it is the one tubd takes.
    await writeFile(path.join(root, 'other.yml'), '');
    const linked = { 'docker-compose.yml': { link: '../other.yml' } };
    assert.deepEqual(await own(linked), [`docker-compose.yml ${FILE}`]);
    assert.deepEqual(await own({ 'compose.yaml': '', ...linked }), []);
    // What is for a build, a site or a preview is checked by what uses it.
    for (const name of ['Dockerfile', '.dockerignore', 'railpack-plan.json', 'wrangler.json', '.assetsignore', '.env.preview', 'images/logo.png']) assert.deepEqual(await own({ 'compose.yaml': '', [name]: { link: '../../x' } }), [], name);
  });

  it('may not take the name of the service tubd adds, which is not the tub\'s to define', async () => {
    const said = ['tubd-mesh: has the name of a service shebang tubs adds itself; give it another'];
    assert.deepEqual(await check({ 'compose.yaml': 'services: { tubd-mesh: { image: a } }' }), said);
    assert.deepEqual(await check({ 'compose.yaml': 'include: [a.yaml]', 'a.yaml': 'services: { tubd-mesh: { image: a, profiles: [p] } }' }), said);
  });

  it('must be there to check', async () => {
    const unreadable = 'include a.yaml can\'t be checked: it is no compose file tubd can read';
    assert.deepEqual(await check({ 'compose.yaml': 'include: [a.yaml]', 'a.yaml': 'services: [' }), [unreadable]);
    assert.deepEqual(await check({ 'compose.yaml': 'include: [a.yaml]', 'a.yaml': 'text' }), [unreadable]);
    // Compose reads this one too.
    assert.deepEqual(await check({ 'compose.yaml': 'include: [a.yaml]', 'a.yaml': Buffer.from('\ufeffservices: {}', 'utf16le') }), [unreadable]);
    assert.deepEqual(await check({ 'compose.yaml': 'include: [a]', 'a/x': '' }), ['include a can\'t be checked: it is no compose file tubd can read']);
  });

  it('have the variables of the tub, also when included, unless an env file of their own adds to them', async () => {
    const files = (include: string, rest: Files = {}) => ({ 'compose.yaml': `include: [${include}]`, 'parts/a.yaml': 'services: { web: { env_file: "${X}/a.env" } }', ...rest });
    const outside = [`web: env_file ../../a.env ${OUTSIDE}`];
    const unknown = ['web: env_file ${X}/a.env can\'t be checked: it has a variable in it, and the include it is in has an env file of its own'];
    assert.deepEqual(await check(files('parts/a.yaml'), { X: 'conf' }), []);
    assert.deepEqual(await check(files('parts/a.yaml'), { X: '../..' }), outside);
    // The tub's own env file, or none, adds nothing.
    for (const none of ['.env', '/dev/null', '[.env, /dev/null]', './parts/../.env']) {
      const include = `{ path: parts/a.yaml, env_file: ${none} }`;
      assert.deepEqual(await check(files(include, { '.env': '' }), { X: 'conf' }), [], none);
      assert.deepEqual(await check(files(include, { '.env': '' }), { X: '../..' }), outside, none);
    }
    assert.deepEqual(await check(files('{ path: parts/a.yaml, env_file: /dev/null }', { 'parts/.env': 'X=b' }), { X: 'conf' }), []);
    // One of its own: named, or the .env in its folder. It counts for what is included from there, too.
    assert.deepEqual(await check(files('{ path: parts/a.yaml, env_file: [.env, b.env] }', { 'b.env': 'X=b' }), { X: 'conf' }), unknown);
    assert.deepEqual(await check(files('parts/a.yaml', { 'parts/.env': 'X=b' }), { X: 'conf' }), unknown);
    assert.deepEqual(await check(files('{ path: parts/a.yaml, env_file: [] }', { 'parts/.env': 'X=b' }), { X: 'conf' }), unknown);
    assert.deepEqual(await check(files('{ path: parts/a.yaml, project_directory: other }', { 'other/.env': 'X=b' }), { X: 'conf' }), unknown);
    assert.deepEqual(await check(files('{ path: b.yaml, env_file: b.env }', { 'b.env': 'X=b', 'b.yaml': 'include: [parts/a.yaml]' }), { X: 'conf' }), unknown);
    // Included twice, with and without one.
    assert.deepEqual(await check(files('parts/a.yaml, { path: parts/a.yaml, env_file: b.env }', { 'b.env': 'X=b' }), { X: 'conf' }), unknown);
    // Without a variable there is nothing to fill in.
    assert.deepEqual(await check({ 'compose.yaml': 'include: [parts/a.yaml]', 'parts/.env': 'X=b', 'parts/a.yaml': 'services: { web: { env_file: a.env } }' }), []);
  });

  it('may include each other in a circle, which Compose refuses', async () => {
    assert.deepEqual(await check({ 'compose.yaml': 'include: [a.yaml]\nservices: { x: { extends: { file: a.yaml, service: y } } }', 'a.yaml': 'include: [compose.yaml]\nservices: { y: { extends: { file: compose.yaml, service: x } } }' }), []);
  });
});
