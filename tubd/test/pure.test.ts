import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { parse } from 'yaml';
import { fixedHostPorts, lintTub, type ComposeConfig } from '../src/lint.ts';
import { groupName, MetaError, parseMeta, tagList } from '../src/meta.ts';
import { containerPort, fixedContainerNames, guessPublics, namedVolumes, plainMeta } from '../src/compose-import.ts';
import { buildOverride, MESH_ENTRY_LOCAL, MESH_DOCKERFILE, MESH_DOCKERFILE_LOCAL, MESH_ENTRY, meshImage } from '../src/override.ts';
import { allocatePort, takenPorts, type InstanceState } from '../src/state.ts';
import { dockerBytes, mergeEnv } from '../src/store.ts';
import { decodeFrames, encodeFrame } from '../src/terminal.ts';
import { CgroupControl, parseLimits, parseSize, sliceName, slicePath, systemdProperties } from '../src/limits.ts';

const meta = parseMeta(`
name: notes
public: { service: app, port: 3000 }
export: { quiesce: [app], exclude: [data/db/] }
init: [node, init.mjs]
`);

describe('parseMeta', () => {
  it('reads every field and normalizes exclude paths', () => {
    assert.deepEqual(meta, {
      name: 'notes',
      public: { service: 'app', port: 3000 },
      publics: [{ service: 'app', port: 3000 }],
      export: { quiesce: ['app'], exclude: ['data/db'] },
      init: ['node', 'init.mjs'],
    });
  });
  it('rejects bad names, ports and escaping excludes', () => {
    assert.throws(() => parseMeta('name: Notes'), MetaError);
    assert.throws(() => parseMeta('name: notes\npublic: { service: app, port: 70000 }'), /public: \{ service: app, port: 3000 \}/);
    assert.throws(() => parseMeta('name: notes\nexport: { exclude: [../x] }'), MetaError);
    assert.throws(() => parseMeta('name: notes\npublic: [{ service: a, port: 80 }, { service: a, port: 81 }]'), /twice/);
  });
  it('reads several public services, the first being the main one', () => {
    const m = parseMeta('name: duo\npublic:\n  - { service: web, port: 8080 }\n  - { service: api, port: 3000 }\n');
    assert.deepEqual(m.publics, [{ service: 'web', port: 8080 }, { service: 'api', port: 3000 }]);
    assert.deepEqual(m.public, { service: 'web', port: 8080 });
    assert.deepEqual(parseMeta('name: none\n').publics, []);
  });
});

describe('lintTub', () => {
  const dir = '/srv/tubs/notes';
  const config = (services: ComposeConfig['services']): ComposeConfig => ({ services });

  it('passes a tub that keeps its state in its own folder', () => {
    const issues = lintTub({
      tubDir: dir,
      meta,
      takenPorts: new Map(),
      config: config({
        app: { ports: [{ published: '8080', target: 3000 }], volumes: [{ type: 'bind', source: `${dir}/data/files`, target: '/data' }] },
      }),
    });
    assert.deepEqual(issues, []);
  });

  it('blocks volumes that would not travel and binds outside the tub', () => {
    const issues = lintTub({
      tubDir: dir,
      meta,
      takenPorts: new Map(),
      config: config({
        app: {},
        db: {
          volumes: [
            { type: 'volume', source: 'pg', target: '/var/lib/postgresql/data' },
            { type: 'bind', source: '/etc/passwd', target: '/x' },
            { type: 'bind', source: '/srv/tubs/notes-other/data', target: '/y' },
            { type: 'bind', source: '/var/run/docker.sock', target: '/var/run/docker.sock' },
          ],
        },
      }),
    });
    assert.equal(issues.filter((i) => i.level === 'error').length, 4);
    assert.match(issues.find((i) => i.message.includes('docker.sock'))!.message, /control of every tub/);
  });

  it('lets named volumes tubd keeps in the tub through, warns on anonymous ones, and ignores the host clock', () => {
    const issues = lintTub({
      tubDir: dir,
      meta,
      takenPorts: new Map(),
      keptVolumes: new Set(['pg']),
      config: config({
        app: { volumes: [{ type: 'volume', target: '/app/node_modules' }, { type: 'bind', source: '/etc/localtime', target: '/etc/localtime' }] },
        db: { volumes: [{ type: 'volume', source: 'pg', target: '/var/lib/postgresql/data' }] },
      }),
    });
    assert.deepEqual(issues, [{ level: 'warning', service: 'app', message: 'anonymous volume at /app/node_modules is not kept with the tub; name it if its data matters' }]);
  });

  it('blocks other files outside the tub that Compose or a build would read', () => {
    const lint = (service: ComposeConfig['services'][string], rest: Partial<ComposeConfig> = {}) =>
      lintTub({ tubDir: dir, meta, takenPorts: new Map(), config: { services: { app: service }, ...rest } }).map((i) => (i.service ? `${i.service}: ` : '') + i.message);
    const outside = 'is outside the tub folder, so it would not travel with the tub';
    // Inside, or not on this machine.
    assert.deepEqual(lint({ volumes: [{ type: 'bind', source: `${dir}/..data`, target: '/data' }] }), []);
    assert.deepEqual(lint({ volumes: [{ type: 'bind', source: '/srv/tubs', target: '/data' }] }), [`app: bind mount /srv/tubs ${outside}`]);
    assert.deepEqual(lint({ build: { context: dir, dockerfile: 'docker/Dockerfile' } }), []);
    assert.deepEqual(lint({
      security_opt: ['no-new-privileges:true', 'seccomp=unconfined', 'seccomp:./chrome.json'],
      build: {
        context: `${dir}/app`, dockerfile: '../docker/Dockerfile', ssh: ['default', `key=${dir}/key`], cache_from: ['me/app:cache', 'type=registry,ref=me/app', 'type=local,src=cache'], cache_to: ['type=local,dest=./cache'],
        additional_contexts: { a: `${dir}/a`, b: 'docker-image://alpine', c: 'https://example.com/c.git', d: 'service:base', e: 'oci-layout://images/e:1' },
      },
    }, { secrets: { s: { file: `${dir}/s` }, t: { environment: 'T' } }, configs: { c: { content: 'x' } } }), []);
    assert.deepEqual(lint({ build: { context: 'https://example.com/a.git#main', dockerfile: '../Dockerfile' } }), []);
    // Outside.
    assert.deepEqual(lint({}, { secrets: { s: { file: '/srv/s' } }, configs: { c: { file: '/srv/tubs/notes-other/c' } } }), [`secret s from /srv/s ${outside}`, `config c from /srv/tubs/notes-other/c ${outside}`]);
    assert.deepEqual(lint({ build: { context: '/srv/tubs' } }), [`app: build context /srv/tubs ${outside}`]);
    assert.deepEqual(lint({ build: { context: `${dir}/app`, dockerfile: '../../Dockerfile' } }), [`app: dockerfile /srv/tubs/Dockerfile ${outside}`]);
    assert.deepEqual(lint({ build: { context: 'https://example.com/a.git', dockerfile: '/srv/Dockerfile' } }), [`app: dockerfile /srv/Dockerfile ${outside}`]);
    assert.deepEqual(lint({ build: { context: dir, additional_contexts: { a: '/srv/a', b: 'oci-layout://../b' } } }), [`app: build context /srv/a ${outside}`, `app: build context ../b ${outside}`]);
    assert.deepEqual(lint({ build: { context: dir, ssh: [`key=${dir}/key,../key`] } }), [`app: build ssh key ../key ${outside}`]);
    assert.deepEqual(lint({ build: { context: dir, cache_from: ['type=local,src=../a'], cache_to: ['type=local,"DEST=b,c/../../../d"'] } }), [`app: build cache ../a ${outside}`, `app: build cache b,c/../../../d ${outside}`]);
    assert.deepEqual(lint({ security_opt: ['seccomp:../chrome.json'] }), [`app: seccomp profile ../chrome.json ${outside}`]);
    assert.deepEqual(lint({ use_api_socket: true }), ['app: mounts the Docker socket (use_api_socket), which would give the tub control of every tub on this machine']);
  });

  it('follows links in every path, and keeps those that stay in the tub', () => {
    const tubDir = mkdtempSync(path.join(os.tmpdir(), 'tubd-links-'));
    try {
      const outside = 'is a link out of the tub folder, so it would not travel with the tub. Replace the link with the file or folder itself, or mount the other disk at that folder';
      mkdirSync(path.join(tubDir, 'data', 'volumes'), { recursive: true });
      symlinkSync('data', path.join(tubDir, 'in'));
      symlinkSync('../other', path.join(tubDir, 'out'));
      symlinkSync('/srv/pg', path.join(tubDir, 'data/volumes/pg'));
      const said = (at: string) => lintTub({
        tubDir, takenPorts: new Map(), keptVolumes: new Set([at === 'in' ? 'files' : 'pg']),
        meta: parseMeta(`name: notes\nicon: ${at}/icon.svg\n`),
        config: {
          services: {
            app: {
              volumes: [{ type: 'bind', source: `${tubDir}/${at}/x`, target: '/x' }, { type: 'volume', source: at === 'in' ? 'files' : 'pg', target: '/y' }],
              security_opt: [`seccomp:./${at}/s.json`],
              build: { context: tubDir, dockerfile: `${at}/Dockerfile`, additional_contexts: { a: `${tubDir}/${at}` }, ssh: [`k=${tubDir}/${at}/key`], cache_from: [`type=local,src=${at}/cache`] },
            },
            two: { build: { context: `${tubDir}/${at}`, dockerfile: 'Dockerfile' } },
          },
          secrets: { s: { file: `${tubDir}/${at}/s` } },
          configs: { c: { file: `${tubDir}/${at}/c` } },
        },
      }).map((i) => (i.service ? `${i.service}: ` : '') + i.message);
      assert.deepEqual(said('in'), []);
      assert.deepEqual(said('out'), [
        `tub.yaml icon out/icon.svg ${outside}`,
        `secret s from out/s ${outside}`, `config c from out/c ${outside}`, `volume pg at data/volumes/pg ${outside}`,
        `app: seccomp profile out/s.json ${outside}`, `app: dockerfile out/Dockerfile ${outside}`, `app: build context out ${outside}`, `app: build ssh key out/key ${outside}`, `app: build cache out/cache ${outside}`,
        `app: bind mount out/x ${outside}`,
        `two: build context out ${outside}`,
      ]);
      // What a build leaves out counts when something is built there.
      mkdirSync(path.join(tubDir, 'app'));
      symlinkSync('../../other', path.join(tubDir, 'app', '.dockerignore'));
      const one = (app: ComposeConfig['services'][string]) => lintTub({ tubDir, takenPorts: new Map(), meta: parseMeta('name: notes\n'), config: { services: { app } } }).map((i) => i.message);
      assert.deepEqual(one({ image: 'a' }), []);
      assert.deepEqual(one({ build: { context: `${tubDir}/app` } }), [`ignore file app/.dockerignore ${outside}`]);
    } finally {
      rmSync(tubDir, { recursive: true });
    }
  });

  it('checks what the services tubd runs for an export may reach, and nothing else of them', () => {
    const outside = 'is outside the tub folder, so it would not travel with the tub';
    const socket = 'which would give the tub control of every tub on this machine';
    const said = (service: ComposeConfig['services'][string], rest: Partial<ComposeConfig> = {}, name = 'export') => lintTub({
      tubDir: dir, meta, takenPorts: new Map([[5432, 'other']]), keptVolumes: new Set(['kept']),
      config: { services: { app: {} }, secrets: { both: { file: '/srv/both' } } },
      exporting: { services: { app: { privileged: true, provider: {} }, [name]: service }, ...rest },
    }).map((i) => `${i.level} ${i.service ? `${i.service}: ` : ''}${i.message}`).slice(1);
    assert.deepEqual(said({ volumes: [{ type: 'bind', source: `${dir}/restore`, target: '/restore' }, { type: 'volume', source: 'kept', target: '/k' }, { type: 'bind', source: '/etc/localtime', target: '/etc/localtime' }] }), []);
    // It publishes no port, and advice is for the services that stay up.
    assert.deepEqual(said({ ports: [{ published: 5432, target: 5432 }], privileged: true, network_mode: 'host', volumes: [{ type: 'volume', target: '/tmp' }] }), []);
    for (const name of ['export', 'constructor']) assert.deepEqual(said({ volumes: [{ type: 'bind', source: '/srv/x', target: '/x' }] }, {}, name), [`error ${name}: bind mount /srv/x ${outside}`]);
    assert.deepEqual(said({ volumes: [{ type: 'bind', source: '/run/docker.sock', target: '/s' }], use_api_socket: true, provider: { type: 'x' }, build: { context: '/srv' } }), [
      'error export: uses provider, which starts a program on this machine instead of a container',
      `error export: mounts the Docker socket (use_api_socket), ${socket}`,
      `error export: build context /srv ${outside}`,
      `error export: mounts the Docker socket (/run/docker.sock), ${socket}`,
    ]);
    assert.match(said({ volumes: [{ type: 'volume', source: 'far', target: '/x' }] }).join(), /^error export: volume far at \/x is external/);
    // One both have is told once.
    assert.deepEqual(said({}, { secrets: { both: { file: '/srv/both' }, s: { file: '/srv/s' } }, configs: { c: { file: '/srv/c' } } }), [`error secret s from /srv/s ${outside}`, `error config c from /srv/c ${outside}`]);
  });

  it('blocks a service that starts a program instead of a container', () => {
    const issues = lintTub({ tubDir: dir, meta, takenPorts: new Map(), config: config({ app: {}, db: { provider: { type: 'x' } } }) });
    assert.deepEqual(issues, [{ level: 'error', service: 'db', message: 'uses provider, which starts a program on this machine instead of a container' }]);
  });

  it("blocks another tub's host port but ignores the public service's own ports", () => {
    const issues = lintTub({
      tubDir: dir,
      meta,
      takenPorts: new Map([[1883, 'tub mqtt'], [8080, 'tub other']]),
      config: config({
        app: { ports: [{ published: '8080', target: 3000 }] },
        broker: { ports: [{ published: '1883', target: 1883 }] },
      }),
    });
    assert.deepEqual(issues, [{ level: 'error', service: 'broker', message: 'host port 1883 is already used by tub mqtt' }]);
  });

  it('reports a missing public service and unknown quiesce services', () => {
    const issues = lintTub({ tubDir: dir, meta, takenPorts: new Map(), config: config({ web: {} }) });
    assert.equal(issues.length, 2);
  });

  it('lists fixed host ports of non-public services', () => {
    assert.deepEqual(
      fixedHostPorts(config({ app: { ports: [{ published: '8080', target: 3000 }] }, broker: { ports: [{ published: 1883, target: 1883 }] } }), meta),
      [1883],
    );
  });
});

describe('buildOverride', () => {
  it('renames built images per tub and replaces the public ports', () => {
    const text = buildOverride('notes', new Map([['app', { hostPort: 20001, port: 3000 }]]), ['app']);
    assert.match(text, /ports: !override/);
    // The yaml library keeps unknown tags as plain values, enough to check the shape.
    const doc = parse(text, { customTags: [{ tag: '!override', resolve: (v: string) => v }] as never }) as {
      services: Record<string, { image?: string; ports?: string[] }>;
    };
    assert.equal(doc.services.app.image, 'tub-notes-app');
    assert.deepEqual(doc.services.app.ports, ['20001:3000']);
  });
  it('is empty when there is nothing to override', () => {
    assert.equal(buildOverride('x', new Map(), []), 'services: {}\n');
  });
  it('on the mesh: the main service runs in the sidecar\'s network, which takes its networks, port and edge alias', () => {
    const edge = { network: 'tubd-abc123-edge', services: new Map([['app', { aliases: ['tub-notes'], keepDefault: false }]]) };
    const text = buildOverride('notes', new Map([['app', { hostPort: 20001, port: 3000 }]]), [], edge, undefined, {
      service: 'app', hostname: 'notes-sunny', loginServer: 'https://mesh.shebang.pro', stateDir: '/srv/tubs/.tubd/mesh/notes', networks: ['front', 'back'],
    });
    assert.doesNotMatch(text, /tskey|authkey-/i, 'no key is ever written');
    const tags = ['!override', '!reset'].map((tag) => ({ tag, resolve: (v: string) => v, collection: undefined }));
    const doc = parse(text.replace(/!reset \{\}/g, '"reset-map"').replace(/!reset \[\]/g, '"reset-list"'), { customTags: tags as never }) as {
      services: Record<string, Record<string, unknown>>;
    };
    assert.deepEqual(doc.services.app, { network_mode: 'service:tubd-mesh', networks: 'reset-map', ports: 'reset-list', expose: 'reset-list' });
    const side = doc.services['tubd-mesh']!;
    assert.deepEqual(side.ports, ['20001:3000']);
    assert.deepEqual(side.networks, { front: { aliases: ['app'] }, back: { aliases: ['app'] }, 'tubd-edge': { aliases: ['tub-notes'] } });
    const env = side.environment as Record<string, string>;
    assert.equal(env.TS_AUTHKEY, '${TUBD_MESH_AUTHKEY:-}', 'the key comes from tubd\'s environment when it joins');
    assert.equal(env.TS_HOSTNAME, 'notes-sunny');
    assert.equal(env.TS_EXTRA_ARGS, '--login-server=https://mesh.shebang.pro');
    assert.equal(env.TS_ACCEPT_DNS, 'true');
    assert.deepEqual(side.volumes, ['/srv/tubs/.tubd/mesh/notes:/var/lib/tailscale']);
    assert.deepEqual(side.devices, ['/dev/net/tun:/dev/net/tun']);
    // A service with no networks of its own is on `default`, where the sidecar answers to its name.
    const plain = parse(buildOverride('n', new Map(), [], undefined, undefined, { service: 'web', hostname: 'n-x', loginServer: 'https://m', stateDir: '/s', networks: [] }).replace(/!reset \{\}/g, '1').replace(/!reset \[\]/g, '1')) as { services: Record<string, { networks?: unknown }> };
    assert.deepEqual(plain.services['tubd-mesh']!.networks, { default: { aliases: ['web'] } });
  });
  it('on the mesh hub: shebang-mesh in tubd\'s own image, enrolled before the container starts, named by its hostname', () => {
    const text = buildOverride('notes', new Map([['app', { hostPort: 20001, port: 3000 }]]), [], undefined, undefined, {
      service: 'app', hostname: 'notes-sunny', loginServer: 'https://services.shebang.pro', stateDir: '/srv/tubs/.tubd/mesh/notes', networks: [],
      hub: { image: meshImage('ab12cd34ef56' + '0'.repeat(52)) },
    });
    const doc = parse(text.replace(/!reset \{\}/g, '1').replace(/!reset \[\]/g, '1').replace(/!override /g, '')) as { services: Record<string, Record<string, unknown>> };
    assert.equal(doc.services.app!.network_mode, 'service:tubd-mesh');
    assert.match(text, /    ports: !reset \[\]\n    expose: !reset \[\]/, 'nothing exposed in the sidecar\'s namespace (Docker refuses it)');
    const side = doc.services['tubd-mesh']!;
    assert.match(side.image as string, /^shebang-tubs\/mesh:ab12cd34ef56-[0-9a-f]{6}$/, 'named by the client and the recipe');
    assert.equal(side.hostname, undefined, 'Docker must not publish the mesh name on shared networks');
    assert.doesNotMatch(text, /SHEBANG_MESH_CODE|TUBD_MESH_CODE/, 'the enrollment code stays out of Compose');
    assert.deepEqual(side.environment, { SHEBANG_MESH_SERVER: 'https://services.shebang.pro' });
    assert.deepEqual(side.volumes, ['/srv/tubs/.tubd/mesh/notes:/var/lib/shebang-mesh']);
    assert.deepEqual(side.cap_add, ['NET_ADMIN', 'NET_RAW']);
    assert.deepEqual(side.ports, ['20001:3000']);
    assert.deepEqual(side.networks, { default: { aliases: ['app'] } });
    assert.doesNotMatch(text, /TS_|tailscale/i);
    // The image checks the client it downloads, and runs it in the foreground.
    assert.match(MESH_DOCKERFILE, /sha256sum -c/);
    assert.match(MESH_DOCKERFILE, /nftables/);
    assert.match(MESH_DOCKERFILE, /ENTRYPOINT \["tubd-mesh-entry"\]/);
    assert.match(MESH_DOCKERFILE, new RegExp(Buffer.from(MESH_ENTRY).toString('base64')));
    assert.match(MESH_ENTRY, /exec shebang-mesh up --state \/var\/lib\/shebang-mesh\n$/);
    assert.doesNotMatch(text, /tubd-mesh:\n\s+name|TUBD_MESH_LAN/, 'no shared network unless tubd has one');
  });
  it('on the mesh hub with tubd-mesh: the sidecar joins the host\'s shared network, which it closes to all but WireGuard', () => {
    const text = buildOverride('notes', new Map(), [], { network: 'tubd-edge-x', services: new Map([['app', { aliases: ['notes'], keepDefault: true }]]) }, undefined, {
      service: 'app', hostname: 'notes-sunny', loginServer: 'https://services.shebang.pro', stateDir: '/s', networks: [],
      hub: { image: 'shebang-tubs/mesh:x', lan: { network: 'tubd-mesh', subnet: '192.168.144.0/20' } },
    });
    const doc = parse(text.replace(/!reset \{\}/g, '1').replace(/!reset \[\]/g, '1')) as { services: Record<string, Record<string, any>>; networks: Record<string, unknown> };
    const side = doc.services['tubd-mesh']!;
    assert.equal(side.environment.TUBD_MESH_LAN, '192.168.144.0/20');
    assert.deepEqual(side.networks, { default: { aliases: ['app'] }, 'tubd-edge': { aliases: ['notes'] }, 'tubd-mesh': { gw_priority: -1 } }, 'no aliases there (the tubs\' names stay on their own networks), and never the way out');
    assert.deepEqual(doc.networks, { 'tubd-edge': { name: 'tubd-edge-x', external: true }, 'tubd-mesh': { name: 'tubd-mesh', external: true } });
    // Only WireGuard's four message types get in on it; everything else from there is dropped, forwarded or not.
    assert.match(MESH_ENTRY, /iifname "\$dev" meta l4proto udp @th,64,32 \{ 0x01000000, 0x02000000, 0x03000000, 0x04000000 \} accept\n\t\tiifname "\$dev" drop/);
    assert.match(MESH_ENTRY, /hook forward priority -300; policy accept;\n\t\tiifname "\$dev" drop/);
  });
  it('on the instance\'s own head: the sidecar joins the head\'s network and sends WireGuard to the agent there, never round the router', () => {
    const head = { network: 'tubd-abc123-head', endpoint: 'tubd-abc123-hub:51820', subnet: '10.0.0.0/26' };
    const text = buildOverride('notes', new Map(), [], undefined, undefined, {
      service: 'app', hostname: 'notes-sunny', loginServer: 'http://tubd-head-control:7070', stateDir: '/s', networks: [],
      hub: { image: meshImage('c'.repeat(64), true), lan: { network: 'tubd-mesh', subnet: '192.168.144.0/20' }, head },
    });
    const doc = parse(text.replace(/!reset \{\}/g, '1').replace(/!reset \[\]/g, '1')) as { services: Record<string, Record<string, any>>; networks: Record<string, unknown> };
    const side = doc.services['tubd-mesh']!;
    assert.equal(side.environment.SHEBANG_MESH_SERVER, 'http://tubd-head-control:7070');
    assert.equal(side.environment.SHEBANG_MESH_HUB_ENDPOINT, 'tubd-abc123-hub:51820');
    assert.equal(side.environment.TUBD_MESH_HEAD, head.subnet);
    assert.equal(side.hostname, undefined);
    assert.match(MESH_ENTRY_LOCAL, /ct direction reply ct state established,related accept/);
    assert.match(MESH_ENTRY_LOCAL, /hook forward priority -150; policy accept;\n    iifname "\$dev" drop/);
    assert.ok(MESH_DOCKERFILE_LOCAL.includes(Buffer.from(MESH_ENTRY_LOCAL).toString('base64')));
    assert.deepEqual(side.networks['tubd-abc123-head'], { gw_priority: -1 }, 'never the way out');
    assert.deepEqual(doc.networks['tubd-abc123-head'], { name: 'tubd-abc123-head', external: true });
    // Built from the client in tubd's own image, checked the same way, under a tag of its own.
    assert.notEqual(meshImage('c'.repeat(64), true), meshImage('c'.repeat(64)));
    assert.match(MESH_DOCKERFILE_LOCAL, /COPY \$\{FILE\} \/usr\/local\/bin\/shebang-mesh\nRUN echo "\$SUM  \/usr\/local\/bin\/shebang-mesh" \| sha256sum -c -/);
    // On shebang's hub nothing of this is there.
    const plain = buildOverride('notes', new Map(), [], undefined, undefined, { service: 'app', hostname: 'n', loginServer: 'https://services.shebang.pro', stateDir: '/s', networks: [], hub: { image: 'x' } });
    assert.doesNotMatch(plain, /SHEBANG_MESH_HUB_ENDPOINT|-head/);
  });
});

describe('plain compose projects', () => {
  const compose = parse(`
services:
  db:
    image: postgres:16
    ports: ["5432:5432"]
    volumes: [pgdata:/var/lib/postgresql/data]
  web:
    image: ghcr.io/example/app
    container_name: app
    ports: ["127.0.0.1:8080:3000/tcp", "9229:9229/udp"]
  admin:
    image: adminer
    ports: [{ target: 8080, published: 8081 }]
  worker:
    image: worker
volumes:
  pgdata:
  cache: {}
  nfs: { driver_opts: { type: nfs } }
  shared: { external: true }
`);

  it('finds the web apps from their ports, skipping databases and UDP', () => {
    assert.deepEqual(guessPublics(compose), [{ service: 'web', port: 3000 }, { service: 'admin', port: 8080 }]);
    assert.deepEqual([containerPort('80'), containerPort(3000), containerPort('8000-8010:8000-8010'), containerPort('${P}:80'), containerPort('${P:-1}'), containerPort('53:53/udp')], [80, 3000, undefined, 80, undefined, undefined]);
  });

  it('keeps plain named volumes in the tub, not ones with a driver or external', () => {
    assert.deepEqual(namedVolumes(compose), ['pgdata', 'cache']);
    assert.deepEqual(fixedContainerNames(compose), [{ service: 'web', name: 'app' }]);
  });

  it('writes a tub.yaml that parses, private when nothing looks like a web app', () => {
    assert.deepEqual(parseMeta(plainMeta('shop', [{ service: 'web', port: 3000 }])).publics, [{ service: 'web', port: 3000 }]);
    assert.equal(parseMeta(plainMeta('shop', [{ service: 'web', port: 3000 }, { service: 'admin', port: 8080 }])).public?.service, 'web');
    const priv = plainMeta('shop', []);
    assert.equal(parseMeta(priv).public, undefined);
    assert.match(priv, /# public: \{ service/);
  });

  it('keeps named volumes in the tub folder through the override', () => {
    const out = parse(buildOverride('shop', new Map(), [], undefined, undefined, undefined, [{ name: 'pgdata', device: '/srv/tubs/shop/data/volumes/pgdata' }])) as { services: unknown; volumes: Record<string, unknown> };
    assert.deepEqual(out.volumes.pgdata, { driver: 'local', driver_opts: { type: 'none', o: 'bind', device: '/srv/tubs/shop/data/volumes/pgdata' } });
    assert.deepEqual(out.services, {});
  });
});

describe('limits', () => {
  it('reads sizes and checks what was asked for', () => {
    assert.deepEqual([parseSize('512M', 'm'), parseSize('1.5g', 'm'), parseSize('256MiB', 'm'), parseSize(1024, 'm'), parseSize('', 'm')], [536870912, 1610612736, 268435456, 1024, undefined]);
    assert.throws(() => parseSize('lots', 'memory'), /a size/);
    assert.deepEqual(parseLimits({ mode: 'off', cpus: 2 }, 8), { mode: 'off' });
    assert.deepEqual(parseLimits({ mode: 'fair' }, 8), { mode: 'fair', priority: 'normal' });
    assert.deepEqual(parseLimits({ mode: 'capped', cpus: '1.5', memory: '1G', memoryHigh: '768M', memoryLow: '256M', pids: 200 }, 8), { mode: 'capped', cpus: 1.5, memory: 1073741824, memoryHigh: 805306368, memoryLow: 268435456, pids: 200 });
    assert.throws(() => parseLimits({ mode: 'capped' }, 8), /at least one cap/);
    assert.throws(() => parseLimits({ mode: 'capped', cpus: 9 }, 8), /this machine has 8/);
    assert.throws(() => parseLimits({ mode: 'capped', memory: '16M' }, 8), /at least 32M/);
    assert.throws(() => parseLimits({ mode: 'capped', memory: '512M', memoryHigh: '1G' }, 8), /must not be above/);
    assert.throws(() => parseLimits({ mode: 'fair', priority: 'urgent' }, 8), /low, normal or high/);
    assert.throws(() => parseLimits({ mode: 'max' }, 8), /off, fair, capped or container/);
  });

  it('names each tub\'s slice under its instance, escaping systemd\'s nesting dash', () => {
    const s = sliceName('testtub-', 'chiambucket-archive');
    assert.equal(s, 'tubs-testtub-chiambucket\\x2darchive.slice');
    assert.equal(slicePath(s), 'tubs.slice/tubs-testtub.slice/tubs-testtub-chiambucket\\x2darchive.slice');
    assert.equal(sliceName('tub-', 'notes'), 'tubs-tub-notes.slice');
  });

  it('sets every property each time, so switching modes leaves no old cap behind', () => {
    assert.deepEqual(systemdProperties({ mode: 'off' }), ['CPUWeight=', 'IOWeight=', 'CPUQuota=', 'MemoryMax=infinity', 'MemoryHigh=infinity', 'MemoryLow=0', 'TasksMax=infinity']);
    assert.deepEqual(systemdProperties({ mode: 'fair', priority: 'high' }).slice(0, 3), ['CPUWeight=200', 'IOWeight=200', 'CPUQuota=']);
    assert.deepEqual(systemdProperties({ mode: 'capped', cpus: 1.5, memory: 536870912, pids: 100 }), ['CPUWeight=', 'IOWeight=', 'CPUQuota=150%', 'MemoryMax=536870912', 'MemoryHigh=infinity', 'MemoryLow=0', 'TasksMax=100']);
  });

  it('is available only with the systemd cgroup driver on cgroup v2', async () => {
    const ask = (answer: string) => new CgroupControl({ runner: async () => answer }).supported();
    assert.deepEqual(await ask('systemd 2\n'), { ok: true });
    assert.match((await ask('cgroupfs 2\n')).reason ?? '', /systemd cgroup driver/);
    assert.match((await ask('systemd 1\n')).reason ?? '', /cgroup v2/);
  });

  it('puts every service and the mesh sidecar in the tub\'s slice', () => {
    const out = parse(buildOverride('notes', new Map(), [], undefined, undefined, undefined, [], { slice: 'tubs-tub-notes.slice', services: ['web', 'db'] })) as { services: Record<string, { cgroup_parent: string }> };
    assert.deepEqual(Object.fromEntries(Object.entries(out.services).map(([k, v]) => [k, v.cgroup_parent])), { web: 'tubs-tub-notes.slice', db: 'tubs-tub-notes.slice' });
  });
});

describe('docker sizes', () => {
  it('reads docker stats and system df sizes', () => {
    assert.deepEqual(['12.5MiB / 7.6GiB', '1.2GB', '512kB', '0B', '3.4GiB', 'garbage'].map(dockerBytes), [13107200, 1.2e9, 512000, 0, 3650722202, 0]);
  });
});

describe('WebSocket frames', () => {
  it('round-trips short, 16-bit and 64-bit lengths, masked or not, and waits for a frame that has not all arrived', () => {
    for (const n of [0, 5, 125, 126, 300, 70_000]) {
      const body = Buffer.alloc(n, 7);
      for (const mask of [false, true]) {
        const f = encodeFrame(0x2, body, mask);
        const part = f.subarray(0, Math.min(3, f.length - 1));
        const { frames, rest } = decodeFrames(Buffer.concat([f, part]));
        assert.equal(frames.length, 1);
        assert.deepEqual([frames[0]!.opcode, frames[0]!.fin, frames[0]!.payload.equals(body)], [2, true, true]);
        assert.equal(rest.length, part.length);
      }
    }
  });
  it('refuses a frame over a megabyte', () => {
    const big = Buffer.alloc(10);
    big[0] = 0x82;
    big[1] = 127;
    big.writeBigUInt64BE(BigInt(2 * 1024 * 1024), 2);
    assert.throws(() => decodeFrames(big), /too large/);
  });
});

describe('tags and groups', () => {
  it('normalizes tags and group names, and keeps tubs core for core tubs', () => {
    assert.deepEqual(tagList(['Core', 'media', 'core']), ['core', 'media']);
    assert.throws(() => tagList(['has space']), MetaError);
    assert.equal(groupName('  Media   stack '), 'Media stack');
    assert.equal(groupName(''), undefined);
    assert.throws(() => groupName('Tubs core'), /tag the tub core/);
    assert.deepEqual(parseMeta('name: shop\ntags: [core]\ngroup: infra\n').tags, ['core']);
  });
});

describe('ports', () => {
  const state: InstanceState = {
    tubs: {
      a: { port: 20000, fixedPorts: [1883], createdAt: '' },
      b: { port: 20002, fixedPorts: [], createdAt: '' },
    },
  };
  it('allocates the lowest free port', () => {
    assert.equal(allocatePort(state, [20000, 20005]), 20001);
    assert.equal(allocatePort(state, [20000, 20005], new Set([20001])), 20003);
  });
  it('fails when the range is full', () => {
    assert.throws(() => allocatePort(state, [20000, 20000]));
  });
  it('lists taken ports except the named tub', () => {
    assert.deepEqual([...takenPorts(state, 'a').keys()], [20002]);
  });
});

describe('mergeEnv', () => {
  it('keeps live values and adds only new keys', () => {
    assert.equal(mergeEnv('A=1\nB=2\n', 'A=9\nC=3\n'), 'A=1\nB=2\nC=3\n');
    assert.equal(mergeEnv('A=1', 'A=2'), 'A=1\n');
    assert.equal(mergeEnv('', 'X=1\n'), 'X=1\n');
  });
});

describe('state from before per-service addresses', () => {
  it('reads aliases as more addresses of the main service', async () => {
    const { mkdtemp, writeFile } = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const { StateFile, addressesOf } = await import('../src/state.ts');
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-state-'));
    await writeFile(path.join(dir, 'state.json'), JSON.stringify({ tubs: { a: { port: 20000, fixedPorts: [], createdAt: '', domain: 'a.example.com', aliases: ['b.example.com'] } } }));
    const rec = (await new StateFile(dir).read()).tubs.a!;
    assert.equal(rec.aliases, undefined);
    assert.deepEqual(addressesOf(rec, 'web'), [
      { host: 'a.example.com', service: 'web' },
      { host: 'b.example.com', service: 'web' },
    ]);
  });
});

describe('project prefix', () => {
  it('names a tub\'s images with the prefix, and refuses a bad one', async () => {
    const { builtImageName, setProjectPrefix } = await import('../src/override.ts');
    assert.equal(builtImageName('notes', 'app'), 'tub-notes-app');
    setProjectPrefix('testtub-');
    assert.equal(builtImageName('notes', 'app'), 'testtub-notes-app');
    assert.throws(() => setProjectPrefix('Test'), /TUBD_PROJECT_PREFIX/);
    setProjectPrefix('tub-');
  });
});

describe('Shebang services agreement', () => {
  it('a new instance has not answered; one set up before the question counts as agreed; an answer is kept', async () => {
    const { mkdtemp, rm } = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const { ServicesConsent } = await import('../src/consent.ts');
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-consent-'));
    const fresh = new ServicesConsent(dir);
    await fresh.init(false);
    assert.deepEqual([fresh.choice, fresh.agreed], [undefined, false]);
    const old = new ServicesConsent(dir);
    await old.init(true);
    assert.equal(old.agreed, true);
    await old.set(false);
    const again = new ServicesConsent(dir);
    await again.init(true);
    assert.deepEqual([again.choice, again.agreed], [false, false], 'a saved answer wins over the default for older instances');
    await rm(dir, { recursive: true, force: true });
  });

  it('an agreement to older terms, or to unknown ones, is asked for again and stays in force meanwhile', async () => {
    const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const { ServicesConsent } = await import('../src/consent.ts');
    const { termsVersion } = await import('../web/services-terms.js');
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-terms-'));
    const file = path.join(dir, 'services-consent.json');
    const load = async (setUpBefore = true) => {
      const c = new ServicesConsent(dir);
      await c.init(setUpBefore);
      return c;
    };
    const state = (c: InstanceType<typeof ServicesConsent>) => [c.choice, c.terms, c.outdated];
    assert.deepEqual(state(await load(false)), [undefined, undefined, false], 'not asked yet is not outdated');
    assert.deepEqual(state(await load()), [true, undefined, true], 'an agreement from the old setup page');
    await writeFile(file, '{"agreed":true,"at":"2026-11-26T03:20:01.858Z"}');
    const old = await load();
    assert.deepEqual(state(old), [true, undefined, true], 'an answer from before versions were kept');
    assert.equal(old.allows('mqtt'), true, 'services keep running');
    await old.set(true, ['turn'], old.when);
    assert.deepEqual(state(await load()), [true, undefined, true], 'changing a service is not agreeing again');
    await writeFile(file, '{"agreed":true,"at":"2026-01-01T00:00:00.000Z","terms":"2026-01-01"}');
    assert.deepEqual(state(await load()), [true, '2026-01-01', true]);
    const now = await load();
    await now.set(true, undefined, undefined, termsVersion);
    await now.set(true, ['turn'], now.when);
    assert.deepEqual(state(await load()), [true, termsVersion, false]);
    await now.set(true, undefined, undefined, '9999-01-01');
    assert.equal(now.terms, termsVersion, 'a newer Desktop is asked again once tubd has those terms');
    await now.set(false);
    assert.deepEqual(state(await load()), [false, undefined, false], 'declined is never asked again');
    await now.set(true);
    assert.equal(now.outdated, true, 'an agreement that does not say which terms were shown');
    await rm(dir, { recursive: true, force: true });
  });

  it('the terms do not change without deciding whether owners must agree again', async () => {
    const { createHash } = await import('node:crypto');
    const { serviceTerms, termsUpdates, termsVersion } = await import('../web/services-terms.js');
    const versions = termsUpdates.map((u) => u.version);
    assert.ok(versions.every((v) => /^\d{4}-\d\d-\d\d$/.test(v)));
    assert.deepEqual(versions, [...new Set(versions)].sort().reverse(), 'newest first');
    assert.ok(termsUpdates.every((u) => u.changes.length), 'every version says what changed');
    assert.deepEqual([termsVersion, createHash('sha256').update(JSON.stringify(serviceTerms)).digest('hex').slice(0, 16)], ['2026-12-25', '245ca2f9f41a9f19'],
      'The terms changed. If the change matters to owners, add it to termsUpdates in web/services-terms.js so they are asked to agree again. Then update this line.');
  });
});
