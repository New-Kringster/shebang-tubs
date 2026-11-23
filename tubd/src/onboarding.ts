// Whether the owner has been through the first-run steps (public addresses,
// sign-in providers, connecting agents). The dashboard shows them until then.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export class Onboarding {
  private readonly file: string;
  private finished = false;
  constructor(stateDir: string) {
    this.file = path.join(stateDir, 'onboarded');
  }
  async init(): Promise<void> {
    this.finished = (await readFile(this.file, 'utf8').catch(() => '')) !== '';
  }
  get done(): boolean {
    return this.finished;
  }
  async finish(): Promise<void> {
    await writeFile(this.file, new Date().toISOString() + '\n');
    this.finished = true;
  }
}
