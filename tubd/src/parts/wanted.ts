// What the sites and the mesh run on when tubd's own image doesn't carry it:
// the installed parts (slim.ts), which can still be on their way.
import { TubError } from '../errors.ts';
import { unlessMissing } from '../run.ts';

export type WantedPart = 'sites' | 'gateway' | 'head';

export interface Wanted {
  /** The part's image, which Docker has. Throws NotHere while it hasn't. Ask each time: it can arrive or change. */
  image(part: WantedPart): Promise<string>;
  /** The folder with the mesh clients for every system. Throws NotHere while there is none. */
  clients(): string;
}

/** Why a part isn't here though it was tried: `old` when what can be downloaded needs a newer tubd. */
export type Failed = 'failed' | 'old';

/** A part that is still being downloaded, or can't be. */
export class NotHere extends TubError {
  readonly part: WantedPart;
  constructor(part: WantedPart, failed?: Failed) {
    super(503, failed === 'old' ? 'Tubs needs an update to download this part. Update Tubs to continue.'
      : failed ? 'The download failed. Tubs will try again automatically every five minutes.'
      : `Tubs is still setting up ${part === 'sites' ? 'sites' : 'the mesh'}. Try again shortly.`);
    this.part = part;
  }
}

/**
 * The wanted image or, while that is `missing`, the one `container` runs: what runs is kept, and works on. Nobody can
 * tell then what waits for the owner, so holds stay as they are. Not for finishing a restart, which needs the wanted one.
 */
export async function orRunning(wanted: Promise<string>, container: string, docker: (args: string[]) => Promise<string>): Promise<{ image: string; missing: boolean }> {
  try {
    return { image: await wanted, missing: false };
  } catch (err) {
    if (!(err instanceof NotHere)) throw err;
    const [running, image] = (await docker(['inspect', '-f', '{{.State.Running}} {{.Config.Image}}', container]).catch(unlessMissing)).trim().split(' ');
    if (running !== 'true' || !image) throw err;
    return { image, missing: true };
  }
}
