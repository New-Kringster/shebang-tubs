// The dashboard's files: a beta build serves the beta marks under the usual names.
import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isBeta, WebAssets } from '../src/web.ts';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');

/** What serve() wrote, without a server. */
function body(web: WebAssets, p: string): string {
  let out = '';
  const res = { writeHead: () => res, end: (b: Buffer) => void (out = b.toString('utf8')) } as unknown as ServerResponse;
  assert.ok(web.serve(p, res), `${p} is served`);
  return out;
}

it('loads the network center styles and relative module imports from one versioned directory', async () => {
  const web = await WebAssets.load(WEB);
  const html = body(web, '/mesh/index.html');
  const prefix = html.match(/src="(\/mesh\/[a-f0-9]{16}\/)mesh\.js"/)?.[1];
  assert.ok(prefix);
  for (const file of ['mesh.css', 'tide.css']) assert.ok(html.includes('href="' + prefix + file + '"'));
  for (const file of ['mesh.js', 'ui.js', 'map.js', 'mesh.css', 'tide.css']) {
    assert.equal(body(web, prefix + file), body(web, '/mesh/' + file));
  }
});

describe('beta builds', () => {
  it('tells a prerelease version from a release', () => {
    assert.equal(isBeta('0.25.0-beta.1'), true);
    assert.equal(isBeta('1.0.0-rc.2'), true);
    assert.equal(isBeta('0.24.1'), false);
  });

  it('serve the blue marks under the usual names and tag the page; releases do not', async () => {
    const release = await WebAssets.load(WEB);
    const beta = await WebAssets.load(WEB, { beta: true });
    assert.equal(body(beta, '/favicon.svg'), body(release, '/favicon-beta.svg'));
    assert.equal(body(beta, '/brands/sailor-hat.svg'), body(release, '/brands/sailor-hat-beta.svg'));
    assert.equal(body(beta, '/brands/instance-hat.svg'), body(release, '/brands/instance-hat-beta.svg'));
    for (const build of [release, beta]) assert.doesNotMatch(body(build, '/brands/instance-hat.svg'), /#1f1b1a/);
    assert.notEqual(body(release, '/favicon.svg'), body(release, '/favicon-beta.svg'));
    assert.match(body(beta, '/'), /<html lang="en" data-channel="beta">/);
    assert.doesNotMatch(body(release, '/'), /data-channel/);
  });
});

describe('the dashboard\'s policy', () => {
  it('frames only itself and sherlock\'s embedded sign-in', async () => {
    let headers: Record<string, string> = {};
    const res = { writeHead: (_: number, h: Record<string, string>) => ((headers = h), res), end: () => undefined } as unknown as ServerResponse;
    (await WebAssets.load(WEB, { frameSrc: ['https://dash.shebang.pro/embed/signin'] })).serve('/', res);
    assert.match(headers['content-security-policy'] ?? '', /frame-src 'self' https:\/\/dash\.shebang\.pro$/);
    (await WebAssets.load(WEB)).serve('/', res);
    assert.doesNotMatch(headers['content-security-policy'] ?? '', /frame-src/);
    assert.equal(headers['x-frame-options'], 'DENY');
    assert.match(headers['content-security-policy'], /frame-ancestors 'none'/);
    // Where shebang accounts keep pictures now, and where they come from once apps get their own IDs.
    for (const at of ['storage/v1/object/public/avatars', 'oauth/avatar']) assert.ok(headers['content-security-policy'].includes(` https://auth.shebang.pro/${at}/ `), at);
    (await WebAssets.load(WEB)).serve('/mesh/index.html', res);
    assert.equal(headers['x-frame-options'], 'SAMEORIGIN');
    assert.match(headers['content-security-policy'], /frame-ancestors 'self'/);
  });
});
