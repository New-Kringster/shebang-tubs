// Helper containers (connectors, Caddy, the shared sites, the mesh head and so
// on) keep the image they run when a newer tubd wants another one, because
// replacing them drops tubs' traffic. The difference waits here until the owner
// agrees to it.
//
// Only approvals are saved (.tubd/holds.json), so an approved restart that is
// cut short finishes at the next start. What waits follows from what runs, and
// is worked out again each time a container is looked at.
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export type HeldPart = 'addresses' | 'sites' | 'gateway' | 'head' | 'relay' | 'networks';

export interface Held {
  part: HeldPart;
  container: string;
  /** The image it runs. */
  from: string;
  /** The image this tubd wants it to run. */
  to: string;
}

/** An image's name without its tag or digest. A registry's port is part of the name. */
const repository = (image: string) => image.replace(/@.*$/, '').replace(/:[^:/]*$/, '');

export class Holds {
  private readonly file: string;
  private approved = new Set<HeldPart>();
  private readonly held = new Map<string, Held>();

  constructor(stateDir: string) {
    this.file = path.join(stateDir, 'holds.json');
  }

  async init(): Promise<void> {
    const text = await readFile(this.file, 'utf8').catch(() => '');
    if (text) this.approved = new Set((JSON.parse(text) as { approved: HeldPart[] }).approved);
  }

  /**
   * The image `container` should run now: the one it runs, while that is an
   * older version the owner hasn't agreed to replace, else `wanted`. Leave
   * `found` out when the container is missing, or has to be replaced for
   * another reason.
   */
  pick(part: HeldPart, container: string, found: { running: boolean; image: string } | undefined, wanted: string): string {
    // Another repository is another program, which can't stand in for the wanted one.
    if (!found?.running || found.image === wanted || repository(found.image) !== repository(wanted) || this.approved.has(part)) {
      this.held.delete(container);
      return wanted;
    }
    this.held.set(container, { part, container, from: found.image, to: wanted });
    return found.image;
  }

  /** The containers that wait for the owner. */
  list(): Held[] {
    return [...this.held.values()];
  }

  /** Lets a part's containers move to their new images. Saved before anything restarts. */
  async approve(part: HeldPart): Promise<void> {
    await this.save(new Set([...this.approved, part]));
  }

  /** The part's containers are replaced: the next new image asks again. */
  async done(part: HeldPart): Promise<void> {
    await this.save(new Set([...this.approved].filter((p) => p !== part)));
  }

  private async save(approved: Set<HeldPart>): Promise<void> {
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify({ approved: [...approved] }) + '\n', { mode: 0o600 });
    await rename(tmp, this.file);
    this.approved = approved;
  }
}
