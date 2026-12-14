// A BuildKit builder for builds Docker's own builder can't run. Railpack's
// frontend needs BuildKit's merge operations, which the Docker engine only
// offers with the containerd image store. Without it, tubd builds those
// services with a buildx builder in its own container (moby/buildkit), which
// compose loads the result from. Created the first time it is needed.
import { TubError } from './errors.ts';
import { run } from './run.ts';

export const BUILDKIT_IMAGE = 'moby/buildkit:v0.26.2';

export class Builders {
  private ready?: Promise<string | undefined>;
  private readonly name: string;
  private readonly exec: (cmd: string, args: string[]) => Promise<string>;

  /** `name`: the buildx builder's name, one per tubd (the project prefix keeps two instances apart). */
  constructor(name: string, exec: (cmd: string, args: string[]) => Promise<string> = (c, a) => run(c, a)) {
    this.name = name;
    this.exec = exec;
  }

  /**
   * The builder to pass to `docker compose build --builder`, or undefined when
   * the engine builds these itself. Throws when neither works.
   */
  forFrontends(): Promise<string | undefined> {
    this.ready ??= this.prepare().catch((err: unknown) => {
      this.ready = undefined; // try again next time
      throw err;
    });
    return this.ready;
  }

  private async prepare(): Promise<string | undefined> {
    const status = await this.exec('docker', ['info', '--format', '{{json .DriverStatus}}']).catch(() => '');
    if (status.includes('io.containerd.snapshotter')) return undefined;
    try {
      await this.exec('docker', ['buildx', 'version']);
    } catch {
      throw new TubError(422, 'Docker here can\'t build this: it needs the containerd image store, or the buildx plugin so tubd can run a BuildKit builder');
    }
    const ok = await this.exec('docker', ['buildx', 'inspect', '--bootstrap', this.name]).then(() => true, () => false);
    if (ok) return this.name;
    // A builder whose record went with an old tubd container leaves its BuildKit container behind.
    await this.exec('docker', ['rm', '-f', `buildx_buildkit_${this.name}0`]).catch(() => undefined);
    try {
      await this.exec('docker', ['buildx', 'create', '--name', this.name, '--driver', 'docker-container', '--driver-opt', `image=${BUILDKIT_IMAGE}`, '--bootstrap']);
    } catch (err) {
      throw new TubError(422, `could not start a BuildKit builder: ${(err as Error).message.trim().split('\n').slice(-1)[0]}`);
    }
    return this.name;
  }
}
