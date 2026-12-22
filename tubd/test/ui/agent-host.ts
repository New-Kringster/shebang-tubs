// Test double for a trusted host helper. The only provisioning target is a new
// private temp directory. No OS accounts, key files, command runner or sudoers.
// Symbols stand in for identities already verified by the owner and SSH layers.
// Neither identity nor a caller-supplied path is accepted over HTTP.
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const minute = 60_000;
type Grant = { id: string; sudo: boolean; expiresAt: number };
type Review = Grant & { approveBy: number; step: 'ssh' | 'full' };

// Standard SHA256 fingerprint of a disposable Ed25519 SSH public key blob.
// The fixture never saves the key pair.
function testFingerprint() {
  const { publicKey } = generateKeyPairSync('ed25519');
  const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url');
  const blob = Buffer.concat([Buffer.from('0000000b', 'hex'), Buffer.from('ssh-ed25519'), Buffer.from('00000020', 'hex'), raw]);
  return 'SHA256:' + createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
}

export function agentHost(machine: string, agent: string, now = Date.now) {
  const dir = mkdtempSync(join(tmpdir(), 'tubd-agent-preview-'));
  const file = join(dir, 'simulated-account.json');
  const ownerSession = Symbol('mock owner');
  const agentSession = Symbol('mock SSH identity');
  const identity = { machine, agent, fingerprint: testFingerprint() };
  let review: Review | undefined;
  let grant: Grant | undefined;
  let ended: 'expired' | 'revoked' | undefined;

  // Keep this warning even after a downgrade, expiry or a new SSH review.
  let hadRoot = false;
  function record(event: 'approved' | 'upgraded' | 'downgraded' | 'used' | 'expired' | 'revoked', active: Grant, level?: 'login' | 'root') {
    appendFileSync(join(dir, 'audit.jsonl'), JSON.stringify({
      at: now(), event, actor: event === 'used' ? 'agent' : event === 'expired' ? 'timer' : 'owner',
      ...identity, ...active, level,
    }) + '\n');
  }
  function end(reason: 'expired' | 'revoked') {
    const old = grant!;
    grant = review = undefined;
    ended = reason;
    rmSync(file, { force: true });
    record(reason, old);
  }
  function expire() {
    if (grant && now() >= grant.expiresAt) end('expired');
    if (review && now() >= review.approveBy) review = undefined;
  }
  function view() {
    expire();
    return { simulation: true as const, ...identity, grant: grant && { ...grant }, ended, hadRoot };
  }

  // Model a permission level only. No command, executable, path, credentials
  // or installable policy enter or leave this fixture.
  function provision(sudo: boolean, expiresAt: number) {
    const active = { id: randomUUID(), sudo, expiresAt };
    const account = {
      simulation: true, account: 'tubs-agent', ...identity, ...active,
      login: 'unprivileged', supplementaryGroups: [], privilegedSockets: [], credentials: [],
      passwordlessSudo: sudo ? 'unrestricted root' : 'none',
    };
    writeFileSync(file, JSON.stringify(account), { flag: grant ? 'w' : 'wx' });
    record(!grant ? 'approved' : sudo ? 'upgraded' : 'downgraded', active);
    hadRoot ||= sudo;
    grant = active;
    review = ended = undefined;
    return view();
  }

  // Each confirmation is single use. Full Access needs a separate owner
  // decision bound to a new token, even when requested alongside SSH.
  function change(session: symbol, input: Record<string, unknown>) {
    if (session !== ownerSession) throw Error('Only the owner can change host access.');
    expire();
    const only = (...keys: string[]) => Object.keys(input).length === keys.length && keys.every(k => Object.hasOwn(input, k));
    const op = input.op;
    const at = now();
    if (op === 'review' && only('op', 'fingerprint', 'ssh', 'sudo') && input.fingerprint === identity.fingerprint &&
        input.ssh === true && typeof input.sudo === 'boolean' && !grant && ended !== 'revoked') {
      review = { step: 'ssh', id: randomUUID(), sudo: input.sudo, approveBy: at + 2 * minute, expiresAt: at + 15 * minute };
      return { ...view(), review: { ...review } };
    }
    if (grant && input.id === grant.id && only('op', 'id')) {
      if (op === 'revoke') {
        end('revoked');
        return view();
      }
      if (op === 'downgrade' && grant.sudo) return provision(false, grant.expiresAt);
      if (op === 'upgrade' && !grant.sudo) {
        review = { step: 'full', id: randomUUID(), sudo: true, approveBy: Math.min(at + 2 * minute, grant.expiresAt), expiresAt: grant.expiresAt };
        return { ...view(), review: { ...review } };
      }
    }
    if (!review || input.id !== review.id) throw Error('This request is no longer current. Review access again.');
    if (op === 'cancel' && only('op', 'id')) {
      review = undefined;
      return view();
    }
    if (review.step === 'ssh' && op === 'approve' && only('op', 'id')) {
      if (!review.sudo) return provision(false, review.expiresAt);
      review = { ...review, step: 'full', id: randomUUID() };
      return { ...view(), review: { ...review } };
    }
    if (review.step === 'full' && op === 'confirm-full' && only('op', 'id', 'acceptRootRisk') && input.acceptRootRisk === true) {
      return provision(true, review.expiresAt);
    }
    throw Error('Invalid host access confirmation.');
  }

  // No HTTP route. This checks a simulated identity and privilege level,
  // never accepts commands or starts a session.
  function use(session: symbol, id: string, level: 'login' | 'root') {
    expire();
    if (session !== agentSession || !grant || grant.id !== id) throw Error('No active grant.');
    if (level !== 'login' && !(level === 'root' && grant.sudo)) throw Error('Access denied.');
    const account = JSON.parse(readFileSync(file, 'utf8'));
    if (account.id !== id || account.fingerprint !== identity.fingerprint ||
        (level === 'root' && account.passwordlessSudo !== 'unrestricted root')) throw Error('Access denied.');
    record('used', grant, level);
    return level === 'login' ? 'unprivileged' : 'unrestricted root';
  }

  return { dir, ownerSession, agentSession, view, change, use, close: () => rmSync(dir, { recursive: true, force: true }) };
}
