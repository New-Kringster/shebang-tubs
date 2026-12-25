// Whether the owner agreed to use Shebang services: Sherlock sign-in for tubs,
// MQTT and TURN. Without it tubd offers none of them. Signing in to the
// dashboard itself with a shebang account is not a Shebang service; it is
// part of how the dashboard works, and needs no agreement.
//
// An instance set up before this existed agreed when its owner was created
// (the setup page asked then), so it counts as agreed until changed.
//
// The answer keeps the version of the terms the owner was shown. When the
// terms change, `outdated` has the dashboard ask again. Services keep running
// meanwhile: an update must not take the owner's apps down.
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { termsVersion } from '../web/services-terms.js';

export class ServicesConsent {
  private off: string[] = [];
  get disabled(): string[] { return [...this.off]; }
  allows(id: string): boolean { return this.agreed && !this.off.includes(id); }
  private readonly file: string;
  private value: boolean | undefined;
  private at: string | undefined;
  private version: string | undefined;

  constructor(stateDir: string) {
    this.file = path.join(stateDir, 'services-consent.json');
  }

  /** `setUpBefore`: the instance finished its first run before consent was asked separately. */
  async init(setUpBefore: boolean): Promise<void> {
    const text = await readFile(this.file, 'utf8').catch(() => '');
    if (text) {
      const saved = JSON.parse(text) as { agreed: boolean; at?: string; disabled?: string[]; terms?: string };
      this.off = saved.disabled ?? [];
      this.value = saved.agreed;
      this.at = saved.at;
      this.version = saved.terms;
    } else if (setUpBefore) {
      this.value = true;
    }
  }

  /** true or false once the owner chose; undefined until then (treated as not agreed). */
  get choice(): boolean | undefined {
    return this.value;
  }
  get agreed(): boolean {
    return this.value === true;
  }
  get when(): string | undefined {
    return this.at;
  }

  /** The version of the terms agreed to; undefined when it was never recorded. */
  get terms(): string | undefined {
    return this.version;
  }
  /** Agreed, but to older terms than today's: the owner has to be asked again. */
  get outdated(): boolean {
    return this.agreed && (this.version ?? '') < termsVersion;
  }

  /** `terms`: the version the owner was shown. Without it, an agreement keeps the version it had. */
  async set(agreed: boolean, disabled = this.off, at = new Date().toISOString(), terms = this.version): Promise<void> {
    // A newer Desktop can show newer terms than this tubd has; ask again once tubd has them.
    if (!agreed) terms = undefined;
    else if (terms && terms > termsVersion) terms = termsVersion;
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify({ agreed, at, disabled, terms }) + '\n');
    await rename(tmp, this.file);
    this.off = [...disabled];
    this.value = agreed;
    this.at = at;
    this.version = terms;
  }
}
