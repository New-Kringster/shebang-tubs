// Traffic analytics: Caddy's access log, read as it grows, counted by tub
// and hour, and merged with the tag's figures in a tub's report.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { TubAnalytics } from '../src/modules/analytics/analytics.ts';
import { botName, LogTail, parseAccessLine, percentile, TrafficStore, type Hit } from '../src/modules/analytics/traffic.ts';

// A real line from caddy:2.10, in front of a tub, through a tunnel (CF-Connecting-IP and CF-IPCountry set).
const REAL = "{\"level\":\"info\",\"ts\":1796655432.9456725,\"logger\":\"http.log.access.front\",\"msg\":\"handled request\",\"request\":{\"remote_ip\":\"192.168.176.4\",\"remote_port\":\"58982\",\"client_ip\":\"203.0.113.9\",\"proto\":\"HTTP/1.1\",\"method\":\"GET\",\"host\":\"notes.example.com\",\"uri\":\"/?x=1\",\"headers\":{\"Cookie\":[\"REDACTED\"],\"User-Agent\":[\"Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15\"],\"Accept\":[\"*/*\"],\"Cf-Connecting-Ip\":[\"203.0.113.9\"],\"Cf-Ipcountry\":[\"SG\"],\"X-Forwarded-Proto\":[\"https\"],\"Referer\":[\"https://news.ycombinator.com/\"]}},\"bytes_read\":0,\"user_id\":\"\",\"duration\":0.001727247,\"size\":896,\"status\":200,\"resp_headers\":{\"Server\":[\"nginx/1.31.5\"],\"Date\":[\"Mon, 07 Dec 2026 14:57:12 GMT\"],\"Content-Type\":[\"text/html\"],\"Via\":[\"1.1 Caddy\"],\"Content-Length\":[\"896\"],\"Last-Modified\":[\"Wed, 02 Sep 2026 17:23:39 GMT\"],\"Etag\":[\"\\\"6a985b9b-380\\\"\"],\"Accept-Ranges\":[\"bytes\"]}}";

const T0 = Date.UTC(2026, 11, 7, 12, 30);
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const hit = (h: Partial<Hit>): Hit => ({ t: T0, host: 'notes.example.com', method: 'GET', path: '/', status: 200, bytesIn: 0, bytesOut: 1000, ms: 20, ip: '203.0.113.9', userAgent: SAFARI, referrer: null, country: null, html: true, ...h });
const line = (h: Partial<Hit> & { headers?: Record<string, string> }) => {
  const x = hit(h);
  return JSON.stringify({
    level: 'info', ts: x.t / 1000, logger: 'http.log.access.front', msg: 'handled request',
    request: { client_ip: x.ip, method: x.method, host: x.host, uri: x.path, headers: { 'User-Agent': [x.userAgent], ...Object.fromEntries(Object.entries(h.headers ?? {}).map(([k, v]) => [k, [v]])) } },
    bytes_read: x.bytesIn, duration: x.ms / 1000, size: x.bytesOut, status: x.status, resp_headers: { 'Content-Type': [x.html ? 'text/html; charset=utf-8' : 'application/json'] },
  });
};

test('a line of Caddy\'s log: the visitor from the connector, the page without its query, the country from Cloudflare', () => {
  const h = parseAccessLine(REAL)!;
  assert.equal(h.host, 'notes.example.com');
  assert.equal(h.path, '/');
  assert.equal(h.ip, '203.0.113.9', 'client_ip, not the connector\'s address');
  assert.equal(h.country, 'SG');
  assert.equal(h.referrer, 'news.ycombinator.com');
  assert.equal(h.status, 200);
  assert.equal(h.bytesOut, 896);
  assert.equal(h.html, true);
  assert.ok(h.ms > 1 && h.ms < 2);
  assert.equal(parseAccessLine('{"level":"warn","msg":"tls"}'), undefined, 'Caddy\'s own messages are not requests');
  assert.equal(parseAccessLine('not json'), undefined);
  const self = parseAccessLine(line({ headers: { Referer: 'https://notes.example.com/a', 'Cf-Ipcountry': 'XX' } }))!;
  assert.equal(self.referrer, null, 'a link within the tub is not a referrer');
  assert.equal(self.country, null, 'XX is Cloudflare\'s unknown');
});

test('bots and AI agents by name', () => {
  assert.equal(botName('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)'), 'GPTBot (OpenAI)');
  assert.equal(botName('Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)'), 'ClaudeBot (Anthropic)');
  assert.equal(botName('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'), 'Googlebot');
  assert.equal(botName('curl/8.5.0'), 'Scripts');
  assert.equal(botName(''), 'No user agent');
});

test('percentiles from bucket counts', () => {
  assert.equal(percentile([], 0.5), null);
  // 10 under 5 ms, 10 between 50 and 100.
  const c = [10, 0, 0, 0, 10, 0, 0, 0, 0, 0, 0, 0];
  assert.equal(percentile(c, 0.5), 5);
  assert.equal(percentile(c, 0.95), 95);
  assert.equal(percentile([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4], 0.99), 10_000, 'past the last edge: where it starts');
});

test('requests, pages, visitors, errors and response times, by hour and over a range', () => {
  const s = new TrafficStore(new DatabaseSync(':memory:'));
  const add = (...hs: Partial<Hit>[]) => s.add(hs.map((h) => ({ tub: 'notes', hit: hit(h) })));
  add(
    { path: '/', referrer: 'news.ycombinator.com', country: 'SG' },
    { path: '/app.js', html: false, ms: 3 },
    { path: '/', ip: '198.51.100.7', userAgent: IPHONE, country: 'MY', ms: 80 },
    { path: '/api/save', method: 'POST', html: false, status: 500, bytesIn: 300, ms: 900 },
    { path: '/missing', status: 404 },
    { path: '/', userAgent: 'Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)', ip: '192.0.2.1' },
  );
  assert.deepEqual(s.liveNow('notes', T0 + 60_000), { requests: 6, visitors: 2 }, 'live: the last five minutes, people only for visitors');
  // An hour later the same visitor comes back; the next day counts again.
  add({ t: T0 + 3600_000, path: '/about' });
  const now = T0 + 2 * 3600_000;
  const r = s.report('notes', '24h', { now });
  assert.equal(r.totals.requests, 7);
  assert.equal(r.totals.views, 3, 'HTML pages to people: not the script, the API, the 404 or the bot');
  assert.equal(r.totals.visitors, 2, 'the bot is not a visitor, and one visitor twice is one');
  assert.equal(r.totals.bots, 1);
  assert.equal(r.totals.s5xx, 1);
  assert.equal(r.totals.s4xx, 1);
  assert.equal(r.totals.errorRate, 14.3, 'server errors, in percent');
  assert.equal(r.totals.bytesIn, 300);
  assert.ok(r.totals.p50! > 10 && r.totals.p50! <= 25, `${r.totals.p50}`);
  assert.ok(r.totals.p99! >= 500 && r.totals.p99! <= 1000, `${r.totals.p99}`);
  assert.equal(r.series.length, 24);
  const at = (t: number) => r.series.find((p) => p.t === new Date(Math.floor(t / 3600_000) * 3600_000).toISOString())!;
  assert.deepEqual([at(T0).requests, at(T0).visitors, at(T0).errors], [6, 2, 1]);
  assert.deepEqual([at(T0 + 3600_000).requests, at(T0 + 3600_000).visitors], [1, 1]);
  assert.deepEqual(r.pages, [{ path: '/', pageviews: 2 }, { path: '/about', pageviews: 1 }]);
  assert.deepEqual(r.paths[0], { path: '/', requests: 3, views: 2, errors: 0, bytesOut: 3000, avgMs: 40 });
  assert.deepEqual(r.statuses.map((x) => x.status), ['200', '404', '500']);
  assert.deepEqual(r.bots, [{ name: 'GPTBot (OpenAI)', requests: 1, ai: true }]);
  assert.deepEqual(r.referrers, [{ source: 'Direct', visitors: 1 }, { source: 'news.ycombinator.com', visitors: 1 }]);
  assert.deepEqual(r.countries.map((c) => c.country).sort(), ['MY', 'SG']);
  assert.deepEqual(r.devices.map((d) => d.name).sort(), ['desktop', 'mobile']);
  assert.deepEqual(r.systems.map((d) => d.name).sort(), ['iOS', 'macOS']);
  assert.deepEqual(r.live, { requests: 0, visitors: 0 }, 'nothing in the last five minutes');

  // A week, by day; the day before is the previous period of a 24h range.
  const week = s.report('notes', '7d', { now });
  assert.equal(week.series.length, 7);
  assert.equal(week.series.at(-1)!.requests, 7);
  assert.equal(week.series.at(-1)!.visitors, 2);
  const tomorrow = s.report('notes', '24h', { now: now + 24 * 3600_000 });
  assert.deepEqual(tomorrow.previous, { requests: 7, views: 3, visitors: 2 });
  assert.equal(tomorrow.totals.requests, 0);

  assert.deepEqual(s.glance(now).map((g) => [g.tub, g.requests, g.visitors, g.s5xx, g.bots]), [['notes', 7, 2, 1, 1]]);
  assert.equal(s.fleetSeries(now).reduce((a, p) => a + p.requests, 0), 7);
  s.forget('notes');
  assert.equal(s.report('notes', '24h', { now }).totals.requests, 0);
  assert.deepEqual(s.tubs(), []);
});

test('many different paths in an hour: the first hundred, then (other)', () => {
  const s = new TrafficStore(new DatabaseSync(':memory:'));
  s.add(Array.from({ length: 150 }, (_, i) => ({ tub: 'api', hit: hit({ path: `/item/${i}`, html: false }) })));
  const r = s.report('api', '24h', { now: T0 });
  assert.equal(r.totals.requests, 150);
  assert.equal(r.paths[0]!.path, '(other)');
  assert.equal(r.paths[0]!.requests, 50);
});

test('the old hours go, and so do the salts that made the visitors', () => {
  const s = new TrafficStore(new DatabaseSync(':memory:'));
  s.add([{ tub: 'notes', hit: hit({}) }]);
  s.sweep(90, T0 + 91 * 86_400_000);
  assert.equal(s.report('notes', '90d', { now: T0 + 91 * 86_400_000 }).totals.requests, 0);
  assert.deepEqual(s.tubs(), []);
});

test('the log is read from where it stopped, whole lines only, and a rolled file is finished first', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-tail-'));
  try {
    const file = path.join(dir, 'access.log');
    const tail = new LogTail(file);
    assert.equal(await tail.read(undefined), undefined, 'no log yet');
    await writeFile(file, 'a\nb\nhalf');
    const one = (await tail.read(undefined))!;
    assert.deepEqual(one.lines, ['a', 'b']);
    await appendFile(file, ' a line\nc\n');
    const two = (await tail.read(one.pos))!;
    assert.deepEqual(two.lines, ['half a line', 'c']);
    assert.deepEqual((await tail.read(two.pos))!.lines, []);
    // Caddy rolls: the old file gets a new name, more was written to it first; a new file starts.
    await appendFile(file, 'd\n');
    await rename(file, path.join(dir, 'access-2026-12-07T12-00-00.000.log'));
    await writeFile(file, 'e\n');
    const three = (await tail.read(two.pos))!;
    assert.deepEqual(three.lines, ['d', 'e']);
    assert.notEqual(three.pos.ino, two.pos.ino);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a tub\'s report: the tag where its pages carry it, the requests where they don\'t; off tubs and traffic off count nothing', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-traffic-'));
  try {
    const log = path.join(dir, 'access.log');
    let synced = 0;
    const a = new TubAnalytics({
      path: (n) => path.join(dir, n),
      memory: true,
      tubs: async () => [{ name: 'notes', hostnames: ['notes.example.com'] }, { name: 'api', hostnames: ['api.example.com'] }],
      clientAddress: async () => '203.0.113.9',
      trafficLog: log,
      onTraffic: async () => void synced++,
    });
    await a.init();
    const now = Date.now();
    await writeFile(log, [line({ t: now }), line({ t: now, host: 'api.example.com', path: '/v1/items', html: false }), line({ t: now, host: 'nobody.example.com' })].join('\n') + '\n');
    assert.equal(await a.ingest(), 2, 'an address no tub has is skipped');
    assert.equal(await a.ingest(), 0, 'and nothing is counted twice');

    const notes = await a.report('notes', new URLSearchParams({ range: '24h' }));
    assert.equal(notes.source, 'local');
    assert.equal(notes.basis, 'traffic', 'no pageviews from the tag: the visitors come from the requests');
    assert.equal((notes.traffic as { totals: { requests: number } }).totals.requests, 1);

    // The tag's beacon arrives: notes carries it, so its visitors come from the tag.
    const { Readable } = await import('node:stream');
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ k: 'pageview', u: '/', h: 'notes.example.com' }))]), { headers: { host: 'notes.example.com', 'user-agent': SAFARI }, socket: {} });
    const res = { status: 0, writeHead(s: number) { this.status = s; return this; }, end() {} };
    await a.route(req as never, res as never, '/_shebang/analytics/e', 'POST');
    assert.equal(res.status, 202);
    const tagged = await a.report('notes', new URLSearchParams({ range: '24h' }));
    assert.equal(tagged.basis, 'tag');
    assert.ok(tagged.traffic, 'the requests are still there, for what the tag can\'t see');

    // A tub turned off counts nothing new; so does every tub with traffic analytics off.
    await a.setTubOff('api', true);
    await appendFile(log, line({ t: now, host: 'api.example.com' }) + '\n');
    assert.equal(await a.ingest(), 0);
    assert.equal((await a.report('api', new URLSearchParams({ range: '24h' }))).traffic, null);
    await a.setTubOff('api', false);
    const settings = await a.setTraffic(false);
    assert.equal(settings.traffic, false);
    assert.equal(synced, 1, 'the addresses change course');
    await appendFile(log, line({ t: now }) + '\n');
    assert.equal(await a.ingest(), 0);
    assert.equal((await a.report('notes', new URLSearchParams({ range: '24h' }))).traffic, null);
    await a.setTraffic(false);
    assert.equal(synced, 1, 'no change, no new course');
    await a.setTraffic(true);
    assert.deepEqual((await a.settings()).tubs.map((t) => [t.name, t.requests24h]), [['notes', 1], ['api', 1]]);
    const fleet = await a.fleetTraffic();
    assert.equal(fleet.traffic, true);
    assert.equal(fleet.series.reduce((n, p) => n + p.requests, 0), 2);
    await assert.rejects(a.setTraffic('yes'), /true or false/);
    a.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('turning one tub on where nothing is counted starts no other, and tubs Shebang was to count are counted here', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-traffic-'));
  try {
    let synced = 0;
    const make = async () => {
      const a = new TubAnalytics({
        path: (n) => path.join(dir, n), memory: true, clientAddress: async () => '203.0.113.9', trafficLog: path.join(dir, 'access.log'), onTraffic: async () => void synced++,
        tubs: async () => ['notes', 'api', 'wiki'].map((name) => ({ name, hostnames: [`${name}.example.com`] })),
      });
      await a.init();
      return a;
    };
    const off = async (a: TubAnalytics) => (await a.settings()).tubs.filter((t) => t.off).map((t) => t.name);
    // As 0.67 saved it.
    await writeFile(path.join(dir, 'analytics.json'), JSON.stringify({ mode: 'shebang', tubs: { api: 'shebang' }, off: ['wiki'], traffic: true }));
    let a = await make();
    assert.equal(a.mode, 'local');
    assert.equal((await a.report('api', new URLSearchParams())).source, 'local');
    assert.deepEqual(await off(a), ['wiki']);
    await assert.rejects(a.setMode('shebang'), /local or off/);
    await a.setMode('off');
    await a.setTraffic(false);
    a.close();
    a = await make();
    assert.equal(a.mode, 'off');
    const before = synced;
    await a.setTubOff('api', false);
    assert.deepEqual([a.mode, a.traffic, await off(a)], ['local', true, ['notes', 'wiki']]);
    assert.equal(synced, before + 1);
    a.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('totals since counting began outlive the 90 days of detail and the tubs they came from', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-totals-'));
  try {
    const log = path.join(dir, 'access.log');
    const DAY = 86_400_000;
    let names = ['notes', 'api'];
    const make = async () => {
      const a = new TubAnalytics({
        path: (n) => path.join(dir, n), clientAddress: async () => '203.0.113.9', trafficLog: log,
        tubs: async () => names.map((name) => ({ name, hostnames: [`${name}.example.com`] })),
      });
      await a.init();
      return a;
    };
    let a = await make();
    assert.deepEqual(await a.totals(T0), { since: null, bytesOut: 0, visitors: 0, days: [] }, 'counting, with nothing yet');

    // Two people one day, one of them again the next: a visitor counts once a day.
    await writeFile(log, [line({}), line({}), line({ ip: '203.0.113.10' }), line({ host: 'api.example.com', html: false }), line({ t: T0 + DAY })].join('\n') + '\n');
    assert.equal(await a.ingest(), 5);
    const first = { since: '2026-12-07', bytesOut: 5000, visitors: 4, days: [{ day: '2026-12-07', bytesOut: 4000, visitors: 3 }, { day: '2026-12-08', bytesOut: 1000, visitors: 1 }] };
    assert.deepEqual(await a.totals(T0 + DAY), first);

    // Finished days are added up once, however often this runs.
    await a.tidy(T0 + 5 * DAY);
    await a.tidy(T0 + 5 * DAY);
    assert.deepEqual(await a.totals(T0 + 5 * DAY), first);

    // A deleted tub leaves its figures, even those from today.
    await appendFile(log, line({ t: T0 + 5 * DAY, host: 'api.example.com' }) + '\n');
    await a.ingest();
    names = ['notes'];
    await a.tidy(T0 + 5 * DAY);
    await a.tidy(T0 + 5 * DAY);
    const later = await a.totals(T0 + 5 * DAY);
    assert.deepEqual([later.bytesOut, later.visitors, later.days.at(-1)], [6000, 5, { day: '2026-12-12', bytesOut: 1000, visitors: 1 }]);

    // And so do days whose detail is gone. Only the last 30 are listed.
    await a.tidy(T0 + 200 * DAY);
    a.close();
    a = await make();
    assert.deepEqual(await a.totals(T0 + 200 * DAY), { since: '2026-12-07', bytesOut: 6000, visitors: 5, days: [] });
    a.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('totals take a day\'s visitors from the tag where the tub carries it, and say so when nothing is counted', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-totals-'));
  try {
    const log = path.join(dir, 'access.log');
    const a = new TubAnalytics({
      path: (n) => path.join(dir, n), memory: true, clientAddress: async () => '203.0.113.9', trafficLog: log,
      tubs: async () => [{ name: 'notes', hostnames: ['notes.example.com'] }],
    });
    await a.init();
    await a.setTraffic(false);
    assert.equal((await a.totals()).bytesOut, null, 'not counted is not zero');
    assert.equal((await a.totals()).visitors, 0, 'the tag still counts');
    await a.setMode('off');
    assert.equal((await a.totals()).visitors, null);
    await a.setMode('local');
    await a.setTraffic(true);

    const now = Date.now();
    await writeFile(log, [line({ t: now }), line({ t: now, ip: '203.0.113.10' }), line({ t: now, ip: '203.0.113.11' })].join('\n') + '\n');
    await a.ingest();
    assert.equal((await a.totals()).visitors, 3);
    const { Readable } = await import('node:stream');
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ k: 'pageview', u: '/', h: 'notes.example.com' }))]), { headers: { host: 'notes.example.com', 'user-agent': SAFARI }, socket: {} });
    const res = { writeHead() { return this; }, end() {} };
    await a.route(req as never, res as never, '/_shebang/analytics/e', 'POST');
    assert.deepEqual([(await a.totals()).visitors, (await a.totals()).bytesOut], [1, 3000], 'as the tub\'s own page counts them');
    a.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
