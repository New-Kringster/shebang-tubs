// Whether the owner agreed to use Shebang services: Sherlock sign-in for tubs,
// MQTT and TURN. Without it tubd offers none of them. Signing in to the
// dashboard itself with a shebang account is not a Shebang service; it is
// part of how the dashboard works, and needs no agreement.
//
// An instance set up before this existed agreed when its owner was created
// (the setup page asked then), so it counts as agreed until changed.
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export class ServicesConsent {
  private readonly file: string;
  private value: boolean | undefined;
  private at: string | undefined;

  constructor(stateDir: string) {
    this.file = path.join(stateDir, 'services-consent.json');
  }

  /** `setUpBefore`: the instance finished its first run before consent was asked separately. */
  async init(setUpBefore: boolean): Promise<void> {
    const text = await readFile(this.file, 'utf8').catch(() => '');
    if (text) {
      const saved = JSON.parse(text) as { agreed: boolean; at?: string };
      this.value = saved.agreed;
      this.at = saved.at;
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

  async set(agreed: boolean): Promise<void> {
    const at = new Date().toISOString();
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify({ agreed, at }) + '\n');
    await rename(tmp, this.file);
    this.value = agreed;
    this.at = at;
  }
}
