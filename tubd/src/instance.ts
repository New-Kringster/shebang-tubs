// The instance's own settings, chosen by the owner: its name (which is also
// the dashboard's public address, <name>.<main domain>) and whether the
// dashboard itself can be opened from the internet. The address stays
// reserved, and keeps serving GitHub's webhook and the agent API, either way.
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Updates } from './updates.ts';
import { suggestName } from './names.ts';
import type { AccessMode } from './access.ts';
import { DEFAULT_RULES, type SavedRules } from './house-rules.ts';

/**
 * Which head the instance's tubs join (0.40). Absent: shebang's, as before
 * (its hub with TUBD_MESH=hub, else the tubs mesh). own: this instance is its
 * own head. join: another head, with a join code that has several uses.
 */
export type MeshHeadChoice =
  | { kind: 'shebang'; via?: 'hub' }
  | { kind: 'own'; maxDevices?: number; paused?: boolean; host: string; port: number; publicUrl: string; followDashboard?: boolean }
  | { kind: 'join'; server: string; code: string; headName?: string };

type InstanceIcon = { icon: string; color?: string } | { type: string; base64: string; revision: string };

export type FleetRole = 'leader' | 'node';


/** A dashboard-relative URL would resolve against the wrong instance on a peer. */
export function peerProfile(profile?: InstanceIcon) {
  return profile && 'base64' in profile ? { iconUrl: 'data:' + profile.type + ';base64,' + profile.base64 } : profile;
}

interface Saved {
  role?: FleetRole;
  profile?: InstanceIcon;
  name?: string;
  dashboardPublic?: boolean;
  /** Before 0.30: the dashboard at <name>.tubs.dev too. Read once as mobileConnect. */
  relayDashboard?: boolean;
  /** Mobile connect: the dashboard through the owner's shebang account, at m-<uuid>.tubs.dev. */
  mobileConnect?: boolean;
  /** The instance's own id, made once: Mobile connect's address is named by it. */
  uuid?: string;
  /** A disk of its own for each new tub (false: plain folders, as before). */
  disks?: boolean;
  /** Allow opted-in tubs to join the mesh. */
  mesh?: boolean;
  meshHead?: MeshHeadChoice;
  /** The dashboard address the owner last used, for approval links. */
  ownerOrigin?: string;
  /** The name offered until the owner picks one, kept so it stays the same. */
  suggested?: string;
  terminalLimits?: { concurrent: number; idleMinutes: number };
  /** Above this share of the disk used, old images are removed; 0: never. Set with the alerts (alerts.set), and kept here for when they are off. */
  cleanAbove?: number;
  /** What agents may do (src/access.ts); unset before 0.36: scoped, with the default grant. */
  access?: AccessMode;
  /** The owner's house rules (src/house-rules.ts); unset: the common ones that start checked. */
  rules?: SavedRules;
}

export class InstanceSettings {
  readonly updates: Updates;
  private readonly file: string;
  private saved: Saved = {};
  /** TUBD_DASHBOARD_LABEL, when set: the name before the owner picks one. */
  private readonly fixedDefault?: string;

  constructor(stateDir: string, defaultName?: string) {
    this.updates = new Updates(stateDir);
    this.file = path.join(stateDir, 'instance.json');
    this.fixedDefault = defaultName;
  }

  async init(): Promise<void> {
    try {
      this.saved = JSON.parse(await readFile(this.file, 'utf8')) as Saved;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    let changed = false;
    if (!this.saved.uuid) {
      this.saved.uuid = randomUUID();
      changed = true;
    }
    // The second dashboard address (0.24) became Mobile connect (0.30): whoever had it on keeps a second way in.
    if (this.saved.mobileConnect === undefined && this.saved.relayDashboard !== undefined) {
      this.saved.mobileConnect = this.saved.relayDashboard;
      delete this.saved.relayDashboard;
      changed = true;
    }
    if (changed) await this.save();
    // Not named and no fixed default: a suggestion such as sunny-tubs, the same one every start.
    if (this.saved.name === undefined && !this.fixedDefault && !this.saved.suggested) {
      this.saved.suggested = suggestName();
      await this.save();
    }
  }

  /** The name before the owner picks one: TUBD_DASHBOARD_LABEL, else the suggestion. */
  get defaultName(): string {
    return this.fixedDefault ?? this.saved.suggested ?? 'tub';
  }

  private async save(): Promise<void> {
    const tmp = `${this.file}.${process.pid}.tmp`;
    // The owner's only: it can hold a join code to another mesh head.
    await writeFile(tmp, JSON.stringify(this.saved, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, this.file);
  }

  get name(): string {
    return this.saved.name ?? this.defaultName;
  }
  /** Whether the owner has chosen a name (onboarding asks until then). */
  get named(): boolean {
    return this.saved.name !== undefined;
  }
  get dashboardPublic(): boolean {
    return this.saved.dashboardPublic ?? true;
  }
  get mobileConnect(): boolean {
    return this.saved.mobileConnect ?? false;
  }
  get uuid(): string {
    return this.saved.uuid ?? '00000000-0000-0000-0000-000000000000';
  }
  get disks(): boolean {
    return this.saved.disks ?? true;
  }
  // Legacy installs have no implicit election or permission to share data.
  get role(): FleetRole | undefined { return this.saved.role; }
  async setRole(role: FleetRole) {
    if (role !== 'leader' && role !== 'node') throw Error('Choose a Tub leader or node.');
    this.saved.role = role;
    await this.save();
  }
  get mesh(): boolean {
    return this.saved.mesh ?? false;
  }
  /** Whether the owner has ever set the mesh switch (an older instance had tubs put on one by one). */
  get meshChosen(): boolean {
    return this.saved.mesh !== undefined;
  }
  /** Which head the tubs join; undefined is shebang's, as before. */
  get meshHead(): MeshHeadChoice | undefined {
    return this.saved.meshHead;
  }
  async setMeshHead(c: MeshHeadChoice, enabled?: boolean): Promise<void> {
    if (enabled !== undefined) this.saved.mesh = enabled;
    this.saved.meshHead = c;
    await this.save();
  }
  get terminalLimits() {
    return this.saved.terminalLimits ?? { concurrent: 0, idleMinutes: 0 };
  }
  async setTerminalLimits(limits: { concurrent: number; idleMinutes: number }) {
    this.saved.terminalLimits = limits;
    await this.save();
    return limits;
  }
  /** What agents may do: full or scoped (src/access.ts). */
  get access(): AccessMode {
    return this.saved.access ?? 'scoped';
  }
  /** Whether the owner has chosen (onboarding asks until then). */
  get accessChosen(): boolean {
    return this.saved.access !== undefined;
  }
  async setAccess(mode: AccessMode): Promise<void> {
    this.saved.access = mode;
    await this.save();
  }
  get rules(): SavedRules {
    return this.saved.rules ?? DEFAULT_RULES;
  }
  /** Whether the owner has chosen (onboarding asks until then). */
  get rulesChosen(): boolean {
    return this.saved.rules !== undefined;
  }
  async setRules(r: SavedRules): Promise<void> {
    this.saved.rules = r;
    await this.save();
  }
  // Keep the bounded upload in the same atomic settings file. Only its versioned
  // URL is included in instance metadata, never the image bytes.
  get profile(): InstanceIcon | undefined {
    return this.saved.profile;
  }
  async setProfile(profile: InstanceIcon | undefined): Promise<void> {
    if (profile) this.saved.profile = profile;
    else delete this.saved.profile;
    await this.save();
  }
  get ownerOrigin(): string | undefined {
    return this.saved.ownerOrigin;
  }

  async set(s: { name?: string; dashboardPublic?: boolean; mobileConnect?: boolean; mesh?: boolean; disks?: boolean }): Promise<void> {
    if (s.mobileConnect !== undefined) this.saved.mobileConnect = s.mobileConnect;
    if (s.disks !== undefined) this.saved.disks = s.disks;
    if (s.mesh !== undefined) this.saved.mesh = s.mesh;
    if (s.name !== undefined) this.saved.name = s.name;
    if (s.dashboardPublic !== undefined) this.saved.dashboardPublic = s.dashboardPublic;
    await this.save();
  }

  /** Undefined until it was set once: then nothing is removed. */
  get cleaningAbove(): number | undefined {
    return this.saved.cleanAbove;
  }
  async cleanAbove(percent: number): Promise<void> {
    if (percent === this.saved.cleanAbove) return;
    this.saved.cleanAbove = percent;
    await this.save();
  }

  /** Remembers where the owner opens the dashboard; written only when it changes. */
  async sawOwnerAt(origin: string): Promise<void> {
    if (origin === this.saved.ownerOrigin) return;
    this.saved.ownerOrigin = origin;
    await this.save().catch(() => undefined);
  }
}
