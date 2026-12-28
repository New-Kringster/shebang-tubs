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

/** A part that is still being downloaded. */
export class NotHere extends TubError {
  constructor(part: WantedPart, failed: boolean) {
    super(503, failed ? 'The download failed. Tubs will try again automatically every five minutes.'
      : `Tubs is still setting up ${part === 'sites' ? 'sites' : 'the mesh'}. Try again shortly.`);
  }
}

/** The wanted image or, until that is here, the one `container` runs: what runs is kept, and works on. */
export async function orRunning(wanted: Promise<string>, container: string, docker: (args: string[]) => Promise<string>): Promise<string> {
  try {
    return await wanted;
  } catch (err) {
    if (!(err instanceof NotHere)) throw err;
    const [running, image] = (await docker(['inspect', '-f', '{{.State.Running}} {{.Config.Image}}', container]).catch(unlessMissing)).trim().split(' ');
    if (running !== 'true' || !image) throw err;
    return image;
  }
}
