// Alerts: which go out, how often, and what each channel receives.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { Alerts, render, verifySignature, type Alert } from '../src/modules/alerts/alerts.ts';
import { TubError } from '../src/errors.ts';

const dirs: string[] = [];
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));
async function setup() {
  const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-alerts-'));
  dirs.push(d);
  const got: { url: string; body: string; headers: Record<string, string> }[] = [];
  let status = 200;
  const fetchFn = (async (url: string, init: RequestInit) => {
    got.push({ url: String(url), body: String(init.body), headers: init.headers as Record<string, string> });
    return new Response('', { status });
  }) as typeof fetch;
  return { alerts: new Alerts(d, { fetch: fetchFn }), got, dir: d, fail: (s: number) => (status = s) };
}
const alert: Alert = { id: 'a1', event: 'deploy.failed', level: 'error', title: 'notes would not deploy', detail: 'the build failed', tub: 'notes', at: '2026-12-07T00:00:00Z', sent: [] };

describe('alerts', () => {
  it('go to the feed and each channel, signed', async () => {
    const { alerts, got } = await setup();
    const ch = await alerts.addChannel({ url: 'https://hooks.example.com/tubs' });
    assert.ok(ch.secret.length >= 32);
    const a = await alerts.emit('deploy.failed', { tub: 'notes', title: 'notes would not deploy', detail: 'boom' });
    assert.deepEqual(a?.sent, ['phone', ch.id]);
    assert.equal(got.length, 1);
    assert.equal(got[0]!.headers['x-tubs-event'], 'deploy.failed');
    assert.ok(verifySignature(ch.secret, got[0]!.body, got[0]!.headers['x-tubs-signature']!), 'the signature checks out');
    assert.ok(!verifySignature('other', got[0]!.body, got[0]!.headers['x-tubs-signature']!));
    assert.ok(!verifySignature(ch.secret, got[0]!.body.replace('notes', 'other'), got[0]!.headers['x-tubs-signature']!), 'a changed body fails');
    const view = await alerts.get();
    assert.equal(view.recent[0]!.title, 'notes would not deploy');
    assert.equal(view.settings.channels[0]!.secret, '', 'secrets stay out of reads');
    assert.equal(view.settings.channels[0]!.last?.ok, true);
  });

  it('send a problem once until the quiet period passes or it recovers', async () => {
    const { alerts, got } = await setup();
    await alerts.addChannel({ url: 'https://hooks.example.com/a' });
    const key = 'tub.unhealthy:notes:web';
    assert.ok(await alerts.emit('tub.unhealthy', { tub: 'notes', title: 'web is unhealthy', key }));
    assert.equal(await alerts.emit('tub.unhealthy', { tub: 'notes', title: 'web is unhealthy', key }), undefined);
    assert.ok(alerts.isOpen(key));
    const back = await alerts.resolve(key, { tub: 'notes', title: 'web is running again' });
    assert.equal(back?.event, 'tub.recovered');
    assert.ok(await alerts.emit('tub.unhealthy', { tub: 'notes', title: 'web is unhealthy', key }), 'after recovering, it alerts again');
    assert.equal(got.length, 3);
    assert.equal(await alerts.resolve('never-open'), undefined);
  });

  it('follow the settings: events off, channels limited to events', async () => {
    const { alerts, got } = await setup();
    await alerts.addChannel({ url: 'https://hooks.example.com/deploys', events: ['deploy.failed'] });
    assert.equal(await alerts.emit('deploy.done', { tub: 'x', title: 'done' }), undefined, 'deploy.done is off by default');
    await alerts.set({ events: { 'deploy.done': true } });
    const a = await alerts.emit('deploy.done', { tub: 'x', title: 'done' });
    assert.deepEqual(a?.sent, ['phone'], 'only the feed: the channel wants deploy.failed only');
    assert.equal(got.length, 0);
    await assert.rejects(alerts.set({ events: { nope: true } }), TubError);
    await assert.rejects(alerts.set({ diskPercent: 20 }), TubError);
    await assert.rejects(alerts.addChannel({ url: 'ftp://x' }), TubError);
    await assert.rejects(alerts.addChannel({ url: 'https://x', events: ['nope'] }), TubError);
  });

  it('retry a server error, record a failure, and survive a restart', async () => {
    const { alerts, got, dir, fail } = await setup();
    const ch = await alerts.addChannel({ url: 'https://hooks.example.com/down' });
    fail(503);
    const last = await alerts.test(ch.id);
    assert.equal(last?.ok, false);
    assert.equal(last?.status, 503);
    assert.equal(got.length, 3, 'tried three times');
    const again = new Alerts(dir);
    assert.equal((await again.get()).settings.channels[0]!.last?.status, 503);
    await again.removeChannel(ch.id);
    await assert.rejects(again.removeChannel(ch.id), /no channel/);
  });

  it('speak ntfy and Slack', () => {
    const n = render({ format: 'ntfy', secret: '' }, alert);
    assert.equal(n.body, 'the build failed');
    assert.equal(n.headers.title, 'notes would not deploy');
    assert.equal(n.headers.priority, 'high');
    const sl = render({ format: 'slack', secret: '' }, alert);
    assert.deepEqual(JSON.parse(sl.body), { text: '*notes would not deploy*\nthe build failed' });
  });

  it('refuse an old signature', () => {
    const r = render({ format: 'json', secret: 's3' }, alert);
    const sig = r.headers['x-tubs-signature']!;
    assert.ok(verifySignature('s3', r.body, sig));
    assert.ok(!verifySignature('s3', r.body, sig, Date.now() + 3600_000), 'an hour later it is refused');
  });
});

it('delivers native alerts without disclosing tokens on reads or updates', async () => {
  const { alerts, got } = await setup();
  for (const channel of [
    { format: 'discord', url: 'https://discord.com/api/webhooks/private' },
    { format: 'telegram', token: '123:private', target: 'chat' },
    { format: 'pushover', token: 'private', target: 'user' },
    { format: 'email', token: 'private', target: 'recipient@example.org', from: 'sender@example.org' },
  ] as const) {
    const added = await alerts.addChannel(channel);
    assert.doesNotMatch(JSON.stringify(added), /private/);
    await alerts.test(added.id);
  }
  assert.deepEqual(JSON.parse(got[0]!.body).allowed_mentions.parse, []);
  assert.equal(got[1]!.url, 'https://api.telegram.org/bot123:private/sendMessage');
  assert.equal(JSON.parse(got[1]!.body).chat_id, 'chat');
  assert.equal(JSON.parse(got[2]!.body).token, 'private');
  assert.equal(got[3]!.headers.authorization, 'Bearer private');
  assert.deepEqual(JSON.parse(got[3]!.body).to, ['recipient@example.org']);
  assert.doesNotMatch(JSON.stringify([await alerts.get(), await alerts.set({})]), /private/);
});
