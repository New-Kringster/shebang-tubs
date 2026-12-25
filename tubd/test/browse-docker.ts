// tub.browse against a real headless Chrome: pages with known faults, served from this machine,
// opened by the browser container over Docker's bridge. Run: node test/browse-docker.ts
// (needs Docker; pulls chromedp/headless-shell, about 600 MB, the first time).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { CHECK_LABEL, Checks } from '../src/check.ts';
import { run } from '../src/run.ts';

const PAGES: Record<string, string> = {
  '/': `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width"><title>Home</title></head>
<body style="background:#fff;color:#111;font:16px sans-serif">
  <p>Hello. <a href="/wide">Wide page</a> <a href="/fine">Fine page</a> <a href="/logout">Sign out</a> <a href="/items/1/delete">Delete</a></p>
  <a href="/export" download="contacts.csv">Download CSV</a>
  <p style="color:#bbb">Pale text</p>
  <button style="padding:2px 4px">Go</button>
  <label>Mode <select style="height:28px"><option>dark</option><option>light</option></select></label>
  <input placeholder="Your name">
  <img src="/missing.png" width="10" height="10">
  <script>console.error('boom on purpose'); fetch('/api/broken');</script>
</body></html>`,
  '/wide': `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width"><title>Wide</title></head>
<body style="margin:0"><div class="table" style="width:900px;height:20px;background:#eee"></div><p>Text</p></body></html>`,
  '/fine': `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width"><title>Fine</title></head>
<body style="background:#fff;color:#111;font:16px sans-serif"><h1>All good</h1><label>Name <input style="min-height:44px"></label>
<button style="min-height:44px;min-width:44px">Save</button><img src="/ok.svg" alt="A dot" width="10" height="10"></body></html>`,
  '/logout': 'signed out!',
  '/me/more': `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width"><title>More</title></head><body><p>More of yours</p></body></html>`,
  '/items/1/delete': 'deleted!',
};
const seen: string[] = [];
const server = createServer((req, res) => {
  const p = (req.url ?? '/').split('?')[0]!;
  seen.push(p);
  if (p === '/health') return void res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end('{"up":true}');
  if (p === '/unknown') return void res.writeHead(404, { 'content-type': 'application/problem+json' }).end('{"title":"Unknown"}');
  if (p === '/orders') return void res.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="orders.csv"' }).end('order,total\n');
  // A sign-in like an app's: the link sets a session, /login sends a signed-in visitor on to /me.
  const signedIn = /(^|; )s=1/.test(req.headers.cookie ?? '');
  if (p === '/ticket') return void res.writeHead(303, { location: '/login', 'set-cookie': 's=1; Path=/' }).end();
  if (p === '/login') return void res.writeHead(302, { location: signedIn ? '/me' : '/' }).end();
  if (p.startsWith('/me')) {
    if (!signedIn) return void res.writeHead(302, { location: '/login' }).end();
    if (p === '/me') {
      return void res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width"><title>Mine</title></head><body>
<p><a href="/me/more">More</a> <a href="/login">Sign in again</a> <a href="/logout">Sign out</a></p></body></html>`);
    }
  }
  if (p === '/ok.svg') return void res.writeHead(200, { 'content-type': 'image/svg+xml' }).end('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
  const page = PAGES[p];
  if (page === undefined) return void res.writeHead(404, { 'content-type': 'text/plain' }).end('not here');
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page);
});
await new Promise<void>((r) => server.listen(0, '0.0.0.0', r));
const port = (server.address() as { port: number }).port;
const gateway = (await run('docker', ['network', 'inspect', '-f', '{{(index .IPAM.Config 0).Gateway}}', 'bridge'])).trim();
const base = `http://${gateway}:${port}`;
const step = (s: string) => console.log(`- ${s}`);

const instance = `browse-test-${process.pid}`;
const checks = new Checks({
  instance,
  docker: (args) => run('docker', args),
  target: async () => ({ base, network: 'bridge' }),
  testLogin: async () => ({ url: `${base}/ticket`, user: { id: 'u1', email: 'test-1@test-users.shebang.invalid' }, start: `${base}/login` }),
});

try {
  const r = await checks.run('demo', { shots: true });
  const byPath = Object.fromEntries(r.pages.map((p) => [p.path, p]));
  step(`opened ${r.pages.map((p) => p.path).join(', ')} in ${r.ms} ms`);
  assert.deepEqual(Object.keys(byPath).sort(), ['/', '/fine', '/wide'], 'followed the links, not sign-out or delete');
  assert.ok(!seen.includes('/logout') && !seen.includes('/items/1/delete'), 'never opened a sign-out or delete link');
  assert.ok(!seen.includes('/export'), 'never navigated to a file download');

  const home = byPath['/']!;
  assert.equal(home.status, 200);
  assert.equal(home.title, 'Home');
  assert.ok(home.errors.some((e) => e.includes('boom on purpose')), `console error: ${JSON.stringify(home.errors)}`);
  assert.ok(home.failed.some((f) => f.url.endsWith('/missing.png') && f.status === 404), 'the missing image');
  assert.ok(home.failed.some((f) => f.url.endsWith('/api/broken') && f.status === 404), 'the failed fetch');
  const said = home.issues.join('\n');
  for (const re of [/console error: boom on purpose/, /2 requests failed/, /tap targets under 40 px at 390 px: button "Go" \d+×\d+; select "Mode" \d+×28/, /1 piece of text below the contrast it needs: p "Pale text" 1\.\d+:1 \(needs 4\.5\)/, /1 image without alt text: missing\.png/, /1 field without a label: input \(placeholder "Your name" is not a label\)/]) {
    assert.match(said, re);
  }
  assert.ok(home.phone.shot && home.desktop.shot, 'screenshots at both widths');
  assert.equal(Buffer.from(home.phone.shot!, 'base64').subarray(0, 2).toString('hex'), 'ffd8', 'a JPEG');
  step('the home page: console error, two failed requests, a small button, pale text, an image without alt, a field without a label');

  const wide = byPath['/wide']!;
  assert.equal(wide.phone.sideways?.element, 'div.table');
  assert.equal(wide.phone.sideways?.by, 900 - 390);
  assert.equal(wide.desktop.sideways, undefined, 'fits at 1280 px');
  assert.match(wide.issues.join('\n'), /scrolls sideways at 390 px, by 510 px \(div\.table\)/);
  step('the wide page scrolls sideways at 390 px only, and names the element');

  assert.deepEqual(byPath['/fine']!.issues, [], `the fine page: ${byPath['/fine']!.issues.join('; ')}`);
  assert.ok(r.problems.every((p) => /^\/(wide)?: /.test(p)), 'problems name their page');
  step('the fine page has nothing to fix');

  const one = await checks.run('demo', { paths: ['/fine', '/nope'] });
  assert.deepEqual(one.pages.map((p) => p.path), ['/fine', '/nope'], 'given paths, it opens just those');
  assert.match(one.pages[1]!.issues.join('\n'), /answers HTTP 404/);
  step('given paths, only those, and a 404 says so');

  const data = await checks.run('demo', { paths: ['/health', '/unknown', '/orders'] });
  assert.deepEqual(data.pages.map((p) => [p.kind, p.status, p.issues]), [
    ['json', 200, []], ['json', 404, ['answers HTTP 404']], ['download', 200, []],
  ]);
  step('JSON and file responses keep their HTTP checks without page layout warnings');

  seen.length = 0;
  const mine = await checks.run('demo', { signedIn: true });
  assert.equal(mine.user?.email, 'test-1@test-users.shebang.invalid');
  assert.deepEqual(mine.pages.map((p) => [p.path, p.title]), [['/me', 'Mine'], ['/me/more', 'More']], 'starts where sign-in landed, follows signed-in links');
  assert.equal(seen.filter((p) => p === '/login').length, 1, 'the page that starts sign-in opens once, for the sign-in');
  assert.ok(!seen.includes('/logout'), 'never signs itself out');
  step('signed in: starts where sign-in landed, carries the session, never reopens sign-in or signs out');

  const left = (await run('docker', ['ps', '-aq', '--filter', `label=${CHECK_LABEL}.instance=${instance}`])).trim();
  assert.equal(left, '', 'no browser left running');
  step('no browser left behind');
  console.log('browse-docker: ok');
} finally {
  server.close();
}
