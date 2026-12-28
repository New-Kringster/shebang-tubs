// App templates: converting Coolify's templates into tubs, and the catalogue.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { parse } from 'yaml';
import { readMeta } from '../src/meta.ts';
import { setupOf } from '../src/setup.ts';
import { convertCoolify, generateEnv, magicVar, Templates, type Template } from '../src/templates.ts';

const dirs: string[] = [];
const tmp = async () => {
  const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-templates-'));
  dirs.push(d);
  return d;
};
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));

const APP = `# documentation: https://example.com/docs
# slogan: A notes app.
# category: productivity
# tags: notes, wiki
# port: 3000

services:
  app:
    image: example/notes:1
    environment:
      - SERVICE_URL_NOTES_3000
      - BASE_URL=\${SERVICE_URL_NOTES}
      - HOST=$SERVICE_FQDN_NOTES
      - DB_PASSWORD=\${SERVICE_PASSWORD_DB}
      - SECRET=\${SERVICE_HEX_32_APP}
      - SMTP_HOST=\${SMTP_HOST}
      - LOG_LEVEL=\${LOG_LEVEL:-info}
    volumes:
      - notes-data:/data
      - type: bind
        source: ./config/app.toml
        target: /etc/app.toml
        content: |
          port = 3000
    exclude_from_hc: true
  admin:
    image: example/admin:1
    command: sh -c 'echo $$HOME'
    environment:
      SERVICE_URL_ADMIN_8080:
      API: \${SERVICE_URL_NOTES}/api
      ADMIN_URL: \${SERVICE_URL_ADMIN}
      PASS: \${SERVICE_PASSWORD_DB}
`;

describe('templates from Coolify', () => {
  it('know its generated variables', () => {
    assert.deepEqual(magicVar('SERVICE_PASSWORD_64_DB'), { command: 'PASSWORD_64', name: 'DB' });
    assert.deepEqual(magicVar('SERVICE_HEX_32_APP'), { command: 'HEX_32', name: 'APP' });
    assert.deepEqual(magicVar('SERVICE_USER_POSTGRES'), { command: 'USER', name: 'POSTGRES' });
    assert.equal(magicVar('SERVICE_URL_APP'), undefined);
    assert.equal(magicVar('POSTGRES_PASSWORD'), undefined);
  });

  it('become a tub: public services, URLs, secrets, files', () => {
    const t = convertCoolify('notes', APP, 'coolify@abc/templates/compose/notes.yaml') as Template;
    assert.ok('files' in t, JSON.stringify(t));
    assert.deepEqual(t.publics, [{ service: 'app', port: 3000 }, { service: 'admin', port: 8080 }]);
    assert.equal(t.about, 'A notes app.');
    assert.deepEqual(t.tags, ['notes', 'wiki']);
    assert.deepEqual(t.needs, ['SMTP_HOST'], 'a value with no default is asked for; ones with defaults are not');
    assert.deepEqual(Object.keys(t.secrets).sort(), ['SERVICE_HEX_32_APP', 'SERVICE_PASSWORD_DB']);
    const compose = parse(t.files['compose.yaml']!) as { services: Record<string, { environment: unknown; volumes?: unknown[]; exclude_from_hc?: unknown }> };
    assert.deepEqual(compose.services.app!.environment, [
      'BASE_URL=${TUB_PUBLIC_URL:-http://localhost:3000}',
      'HOST=${TUB_PUBLIC_HOST:-localhost:3000}',
      'DB_PASSWORD=${SERVICE_PASSWORD_DB}',
      'SECRET=${SERVICE_HEX_32_APP}',
      'SMTP_HOST=${SMTP_HOST}',
      'LOG_LEVEL=${LOG_LEVEL:-info}',
    ]);
    assert.deepEqual(compose.services.admin!.environment, {
      API: '${TUB_PUBLIC_URL:-http://localhost:3000}/api',
      ADMIN_URL: '${TUB_PUBLIC_URL_ADMIN:-http://localhost:8080}',
      PASS: '${SERVICE_PASSWORD_DB}',
    });
    assert.equal(compose.services.app!.exclude_from_hc, undefined);
    assert.deepEqual(compose.services.app!.volumes![1], { type: 'bind', source: './config/app.toml', target: '/etc/app.toml' });
    assert.equal(t.files['config/app.toml'], 'port = 3000\n');
    const meta = parse(t.files['tub.yaml']!) as Record<string, unknown>;
    assert.deepEqual(meta.public, t.publics);
    assert.deepEqual(meta.init, ['sh', 'init.sh']);
    assert.match(t.files['compose.yaml']!, /^# From Coolify's notes template \(Apache-2\.0/);
  });

  it('write an init.sh that makes the secrets with a plain shell', async () => {
    const t = convertCoolify('notes', APP, 'x') as Template;
    const d = await tmp();
    await writeFile(path.join(d, 'init.sh'), t.files['init.sh']!);
    execFileSync('sh', ['init.sh'], { cwd: d });
    const env = await readFile(path.join(d, '.env'), 'utf8');
    assert.match(env, /^SERVICE_PASSWORD_DB=[A-Za-z0-9]{32}$/m);
    assert.match(env, /^SERVICE_HEX_32_APP=[a-f0-9]{32}$/m);
    assert.match(env, /^SMTP_HOST=$/m);
    assert.equal((await stat(path.join(d, '.env'))).mode & 0o777, 0o600);
    await writeFile(path.join(d, '.env'), 'KEEP=1\n');
    execFileSync('sh', ['init.sh'], { cwd: d });
    assert.equal(await readFile(path.join(d, '.env'), 'utf8'), 'KEEP=1\n', 'an existing .env is kept');
  });

  it('skip what a tub can\'t hold', () => {
    const sock = APP.replace('- notes-data:/data', '- /var/run/docker.sock:/var/run/docker.sock');
    assert.match((convertCoolify('x', sock, 's') as { why: string }).why, /Docker socket/);
    assert.match((convertCoolify('x', APP.replace('- notes-data:/data', '- /srv/notes:/data'), 's') as { why: string }).why, /host path/);
    assert.match((convertCoolify('x', `# ignore: true\n${APP}`, 's') as { why: string }).why, /hides it/);
    assert.match((convertCoolify('x', APP.replace('${SERVICE_URL_ADMIN}', '${SERVICE_URL_NOPE}'), 's') as { why: string }).why, /SERVICE_URL_NOPE/);
    assert.match((convertCoolify('x', APP.replace('SERVICE_HEX_32_APP', 'SERVICE_SUPABASEANON_KEY'), 's') as { why: string }).why, /Supabase/);
  });

  it('fill .env with fresh secrets and the values given', () => {
    const env = generateEnv({ secrets: { SERVICE_PASSWORD_DB: 'rnd A-Za-z0-9 32', SERVICE_REALBASE64_64_K: 'b64 64' }, needs: ['SMTP_HOST', 'OTHER'] }, { SMTP_HOST: 'mail.example.com' });
    assert.match(env, /^SERVICE_PASSWORD_DB=[A-Za-z0-9]{32}$/m);
    assert.equal(Buffer.from(/^SERVICE_REALBASE64_64_K=(.*)$/m.exec(env)![1]!, 'base64').length, 64);
    assert.match(env, /^SMTP_HOST=mail\.example\.com$/m);
    assert.match(env, /^OTHER=$/m);
    assert.equal(env.match(/^SMTP_HOST=/gm)?.length, 1);
    assert.throws(() => generateEnv({ secrets: {}, needs: [] }, { X: 'a\nB=2' }), /line break/);
  });
});

describe('the template catalogue', () => {
  it('lists, filters, writes and remembers what was tested', async () => {
    const d = await tmp();
    const t = convertCoolify('notes', APP, 'x') as Template;
    await writeFile(path.join(d, 'bundle.json'), JSON.stringify({ templates: [t] }));
    const cat = new Templates(path.join(d, 'bundle.json'), path.join(d, 'state'));
    assert.equal((await cat.list('wiki')).length, 1);
    assert.equal((await cat.list('chess')).length, 0);
    assert.equal((await cat.list())[0]!.tested, undefined);
    await assert.rejects(cat.get('nope'), /no template nope/);
    const out = path.join(d, 'out');
    await cat.write('notes', out, 'my-notes', { SMTP_HOST: 'mail' });
    assert.match(await readFile(path.join(out, 'tub.yaml'), 'utf8'), /^name: my-notes$/m);
    assert.ok(existsSync(path.join(out, 'config', 'app.toml')));
    assert.match(await readFile(path.join(out, '.env'), 'utf8'), /^SMTP_HOST=mail$/m);
    await cat.markTested('notes', 'my-notes');
    assert.equal((await cat.list())[0]!.tested?.tub, 'my-notes');
  });

  it('every one that needs something from the owner asks for it when it is deployed', async () => {
    const d = await tmp();
    const cat = new Templates(path.join(import.meta.dirname, '..', 'templates', 'coolify.json'), path.join(d, 'state'));
    let asking = 0;
    for (const t of await cat.list()) {
      if (!t.needs.length) continue;
      asking++;
      await cat.write(t.slug, path.join(d, t.slug), 'some-app');
      const steps = setupOf(await readMeta(path.join(d, t.slug)));
      assert.deepEqual(steps.flatMap((s) => (s.type === 'values' ? s.fields.map((f) => f.key) : [])), t.needs, t.slug);
    }
    assert.ok(asking > 100, `${asking}`);
    const strict = setupOf(await readMeta(path.join(d, 'bulwark')));
    assert.equal(strict[0]!.required, true, 'its compose file insists on one');
  });

  it('ships converted templates, each with its files', async () => {
    const bundle = path.join(import.meta.dirname, '..', 'templates', 'coolify.json');
    const b = JSON.parse(await readFile(bundle, 'utf8')) as { commit: string; templates: Template[] };
    assert.ok(b.templates.length > 300, `${b.templates.length}`);
    for (const t of b.templates) {
      assert.ok(t.files['compose.yaml'] && t.files['tub.yaml'] && t.files['init.sh'], t.slug);
      assert.doesNotMatch(t.files['compose.yaml']!, /\$\{?SERVICE_(URL|FQDN)_/, `${t.slug} still uses Coolify's address variables`);
      for (const f of Object.keys(t.files)) assert.ok(!f.startsWith('/') && !f.includes('..'), `${t.slug}: ${f}`);
    }
  });
});
