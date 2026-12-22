import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { it, type TestContext } from 'node:test';
import { agentHost } from './ui/agent-host.ts';

function fixture(t: TestContext, machine = 'office', agent = 'sam@laptop') {
  let clock = Date.UTC(2026, 0, 1);
  const host = agentHost(machine, agent, () => clock);
  t.after(() => host.close());
  const change = (body: Record<string, unknown>) => host.change(host.ownerSession, body);
  const review = (sudo = false) => {
    const result = change({ op: 'review', fingerprint: host.view().fingerprint, ssh: true, sudo });
    assert.ok('review' in result);
    return result.review;
  };
  const approve = (id: string) => change({ op: 'approve', id }).grant!;
  const fullReview = () => {
    const first = review(true);
    const result = change({ op: 'approve', id: first.id });
    assert.ok('review' in result && result.review.step === 'full');
    return result.review;
  };
  const confirm = (id: string) => change({ op: 'confirm-full', id, acceptRootRisk: true }).grant!;
  const account = join(host.dir, 'simulated-account.json');
  const audit = () => readFileSync(join(host.dir, 'audit.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return { ...host, changeAs: host.change, account, audit, review, approve, fullReview, confirm, change, advance: (ms: number) => { clock += ms; } };
}

it('skipping, cancelling and letting a review lapse provision nothing', t => {
  const f = fixture(t);
  assert.equal(f.view().grant, undefined);
  assert.deepEqual(readdirSync(f.dir), []);
  const first = f.review(true);
  f.change({ op: 'cancel', id: first.id });
  assert.throws(() => f.approve(first.id));
  const second = f.review();
  f.advance(120_000);
  assert.throws(() => f.approve(second.id));
  assert.deepEqual(readdirSync(f.dir), []);
});

it('requires the owner, the particular machine and agent key, and a single fresh unmodified review', t => {
  const f = fixture(t);
  const request = { op: 'review', fingerprint: f.view().fingerprint, ssh: true, sudo: true };
  assert.match(request.fingerprint, /^SHA256:[A-Za-z0-9+/]{43}$/);
  assert.throws(() => f.change({ ...request, ssh: false }));
  assert.throws(() => f.change({ ...request, sudo: 'yes' }));
  assert.throws(() => f.change({ ...request, command: 'anything' }));
  assert.throws(() => f.change({ ...request, expiresAt: Infinity }));
  assert.throws(() => f.change({ ...request, owner: true }));
  assert.throws(() => f.change({ ...request, fingerprint: 'other' }));
  assert.throws(() => f.change({ op: 'approve' }));
  assert.throws(() => f.changeAs(f.agentSession, request), /owner/);
  const stale = f.review(true);
  const pending = f.review();
  assert.throws(() => f.approve(stale.id));
  const approve = { op: 'approve', id: pending.id };
  assert.throws(() => f.change({ ...approve, sudo: true }));
  assert.throws(() => f.change({ ...approve, expiresAt: Infinity }));
  for (const other of [fixture(t, 'home'), fixture(t, 'office', 'other')]) {
    assert.throws(() => other.change(request));
    assert.throws(() => other.change(approve));
    assert.throws(() => f.changeAs(other.ownerSession, approve), /owner/);
    assert.throws(() => f.changeAs(f.agentSession, approve), /owner/);
    assert.throws(() => f.approve(other.review().id));
  }
  assert.throws(() => f.use(f.agentSession, pending.id, 'login'));
  const grant = f.approve(pending.id);
  assert.equal(grant.sudo, false);
  assert.equal(grant.expiresAt, pending.expiresAt);
  assert.throws(() => f.approve(pending.id));
  assert.throws(() => f.review(true));
});

it('SSH is an ordinary dedicated non-admin login without indirect privileged access', t => {
  const f = fixture(t);
  const { id } = f.approve(f.review().id);
  const account = JSON.parse(readFileSync(f.account, 'utf8'));
  assert.equal(account.simulation, true);
  assert.equal(account.account, 'tubs-agent');
  assert.equal(account.login, 'unprivileged');
  assert.deepEqual(account.supplementaryGroups, []);
  assert.deepEqual(account.privilegedSockets, []);
  assert.deepEqual(account.credentials, []);
  assert.equal(account.passwordlessSudo, 'none');
  assert.equal(account.fingerprint, f.view().fingerprint);
  assert.equal(f.use(f.agentSession, id, 'login'), 'unprivileged');
  assert.throws(() => f.use(f.agentSession, id, 'root'));
  assert.throws(() => f.use(f.ownerSession, id, 'login'));
  assert.throws(() => f.use(fixture(t, 'office', 'other').agentSession, id, 'login'));
});

it('a separate owner confirmation is mandatory for unrestricted passwordless root', t => {
  const f = fixture(t);
  const first = f.review(true);
  assert.throws(() => f.confirm(first.id));
  const next = f.change({ op: 'approve', id: first.id });
  assert.ok('review' in next && next.review.step === 'full');
  const { id } = next.review;
  assert.notEqual(first.id, id);
  assert.throws(() => f.confirm(first.id));
  assert.throws(() => f.approve(id));
  assert.throws(() => f.change({ op: 'confirm-full', id }));
  assert.throws(() => f.change({ op: 'confirm-full', id, acceptRootRisk: false }));
  assert.throws(() => f.change({ op: 'confirm-full', id, acceptRootRisk: 'true' }));
  assert.throws(() => f.changeAs(f.agentSession, { op: 'confirm-full', id, acceptRootRisk: true }), /owner/);
  assert.throws(() => fixture(t, 'home').confirm(id));
  assert.equal(f.view().grant, undefined);
  assert.deepEqual(readdirSync(f.dir), []);
  f.change({ op: 'cancel', id });
  assert.throws(() => f.confirm(id));
  const late = f.fullReview();
  f.advance(120_000);
  assert.throws(() => f.confirm(late.id));
  assert.deepEqual(readdirSync(f.dir), []);
});

it('Full Access grants unrestricted root until expiry and never carries into a fresh SSH grant', t => {
  const f = fixture(t);
  const plan = f.fullReview();
  f.advance(60_000);
  const { id } = f.confirm(plan.id);
  assert.throws(() => f.confirm(plan.id));
  assert.equal(JSON.parse(readFileSync(f.account, 'utf8')).passwordlessSudo, 'unrestricted root');
  f.advance(840_000 - 1);
  assert.equal(f.use(f.agentSession, id, 'login'), 'unprivileged');
  assert.equal(f.use(f.agentSession, id, 'root'), 'unrestricted root');
  f.advance(1);
  assert.throws(() => f.use(f.agentSession, id, 'root'));
  assert.throws(() => f.use(f.agentSession, id, 'login'));
  assert.equal(f.view().ended, 'expired');
  assert.equal(f.view().hadRoot, true);
  assert.ok(!existsSync(f.account));
  assert.deepEqual(f.audit().map(e => [e.event, e.level]), [
    ['approved', undefined], ['used', 'login'], ['used', 'root'], ['expired', undefined],
  ]);
  for (const row of f.audit()) {
    assert.equal(row.fingerprint, f.view().fingerprint);
    assert.equal(row.machine, 'office');
    assert.equal(row.agent, 'sam@laptop');
    assert.equal(row.id, id);
  }
  const next = f.approve(f.review().id);
  assert.throws(() => f.use(f.agentSession, id, 'login'));
  assert.throws(() => f.change({ op: 'revoke', id }));
  assert.throws(() => f.use(f.agentSession, next.id, 'root'));
  f.use(f.agentSession, next.id, 'login');
});

it('downgrading preserves only SSH, keeps the deadline and invalidates prior Full Access', t => {
  const f = fixture(t);
  const full = f.confirm(f.fullReview().id);
  f.advance(30_000);
  const ssh = f.change({ op: 'downgrade', id: full.id }).grant!;
  assert.equal(ssh.expiresAt, full.expiresAt);
  assert.equal(f.view().hadRoot, true);
  assert.equal(JSON.parse(readFileSync(f.account, 'utf8')).passwordlessSudo, 'none');
  assert.throws(() => f.use(f.agentSession, full.id, 'root'));
  assert.throws(() => f.use(f.agentSession, ssh.id, 'root'));
  assert.equal(f.use(f.agentSession, ssh.id, 'login'), 'unprivileged');
  const upgrade = f.change({ op: 'upgrade', id: ssh.id });
  assert.ok('review' in upgrade && upgrade.review.step === 'full');
  assert.throws(() => f.use(f.agentSession, ssh.id, 'root'));
  assert.throws(() => f.approve(upgrade.review.id));
  const again = f.confirm(upgrade.review.id);
  assert.equal(again.expiresAt, full.expiresAt);
  assert.equal(f.use(f.agentSession, again.id, 'root'), 'unrestricted root');
  assert.deepEqual(f.audit().map(e => e.event), ['approved', 'downgraded', 'used', 'upgraded', 'used']);
});

it('ending SSH invalidates a pending upgrade and leaves no root permission', t => {
  for (const end of ['revoke', 'expire']) {
    const f = fixture(t);
    const ssh = f.approve(f.review().id);
    f.advance(899_999);
    const upgrade = f.change({ op: 'upgrade', id: ssh.id });
    assert.ok('review' in upgrade);
    assert.equal(upgrade.review.approveBy, ssh.expiresAt);
    if (end === 'revoke') f.change({ op: 'revoke', id: ssh.id });
    else f.advance(1);
    assert.throws(() => f.confirm(upgrade.review.id));
    assert.equal(f.view().grant, undefined);
    assert.equal(f.view().hadRoot, false);
    assert.ok(!existsSync(f.account));
  }
});

it('revoking SSH retires the managed key and both simulated levels, retaining the root warning', t => {
  const f = fixture(t);
  const old = f.confirm(f.fullReview().id);
  assert.throws(() => f.changeAs(f.agentSession, { op: 'revoke', id: old.id }), /owner/);
  f.use(f.agentSession, old.id, 'root');
  f.change({ op: 'revoke', id: old.id });
  assert.equal(f.view().ended, 'revoked');
  assert.equal(f.view().hadRoot, true);
  assert.ok(!existsSync(f.account));
  assert.throws(() => f.use(f.agentSession, old.id, 'login'));
  assert.throws(() => f.use(f.agentSession, old.id, 'root'));
  assert.throws(() => f.review());
  assert.deepEqual(f.audit().map(e => [e.event, e.actor]), [
    ['approved', 'owner'], ['used', 'agent'], ['revoked', 'owner'],
  ]);
});
