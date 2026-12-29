// The compose files a tub is made of, looked up the way Compose finds them:
// from compose.yaml through include and extends, file by file.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { lintFiles } from '../src/compose-files.ts';

let root: string;
let n = 0;
before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'tubd-compose-files-'));
});
after(() => rm(root, { recursive: true, force: true }));

/** What is said of a tub with these files. `vars` stands for its .env; Compose fills those in. */
async function check(files: Record<string, string | Buffer>, vars: Record<string, string> = {}): Promise<string[]> {
  const dir = path.join(root, `t${++n}`);
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await writeFile(path.join(dir, name), text);
  }
  const fill = async <T>(values: T): Promise<T> => JSON.parse(JSON.stringify(values).replace(/\$\{(\w+)\}/g, (_, k: string) => vars[k] ?? '')) as T;
  return (await lintFiles(dir, fill)).map((i) => `${i.service ? `${i.service}: ` : ''}${i.message}`).sort();
}
const OUTSIDE = 'is outside the tub folder, so it would not travel with the tub';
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
    const main = `web ${PROVIDER}`;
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

  it('must be there to check', async () => {
    const unreadable = 'include a.yaml can\'t be checked: it is no compose file tubd can read';
    assert.deepEqual(await check({ 'compose.yaml': 'include: [a.yaml]', 'a.yaml': 'services: [' }), [unreadable]);
    assert.deepEqual(await check({ 'compose.yaml': 'include: [a.yaml]', 'a.yaml': 'text' }), [unreadable]);
    // Compose reads this one too.
    assert.deepEqual(await check({ 'compose.yaml': 'include: [a.yaml]', 'a.yaml': Buffer.from('\ufeffservices: {}', 'utf16le') }), [unreadable]);
    assert.deepEqual(await check({ 'compose.yaml': 'include: [a]', 'a/x': '' }), ['include a can\'t be checked: it is no compose file tubd can read']);
    // An included file has variables of its own.
    assert.deepEqual(await check({ 'compose.yaml': 'include: [a.yaml]', 'a.yaml': 'include: ["${X}/b.yaml"]' }), ['include ${X}/b.yaml can\'t be checked: it has a variable in it, in a file that is included itself']);
  });

  it('may include each other in a circle, which Compose refuses', async () => {
    assert.deepEqual(await check({ 'compose.yaml': 'include: [a.yaml]\nservices: { x: { extends: { file: a.yaml, service: y } } }', 'a.yaml': 'include: [compose.yaml]\nservices: { y: { extends: { file: compose.yaml, service: x } } }' }), []);
  });
});
