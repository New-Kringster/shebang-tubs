// Runs an external command (docker, 7z, init scripts) and collects its output.
import { spawn } from 'node:child_process';

export class RunError extends Error {
  readonly code: number | null;
  readonly stderr: string;
  constructor(cmd: string, code: number | null, stderr: string) {
    super(`${cmd} exited ${code}: ${stderr.trim().split('\n').slice(-5).join('\n')}`);
    this.code = code;
    this.stderr = stderr;
  }
}

export interface RunOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  /** Written to stdin, then stdin is closed. Used for passphrases, never argv. */
  input?: string;
  /** Collect stderr into the output too, in the order it arrives (docker logs prints a container's stderr there). */
  mergeStderr?: boolean;
  /** stdout and stderr as they arrive, for a log someone watches. */
  onOutput?: (chunk: string) => void;
}

export function run(cmd: string, args: string[], opts: RunOptions = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: Buffer) => {
      out += d;
      opts.onOutput?.(d.toString());
    });
    child.stderr.on('data', (d: Buffer) => {
      err += d;
      if (opts.mergeStderr) out += d;
      opts.onOutput?.(d.toString());
    });
    child.on('error', reject);
    // A command that exits without reading stdin closes the pipe: EPIPE, not a failure of its own.
    child.stdin.on('error', () => undefined);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new RunError(`${cmd} ${args[0] ?? ''}`, code, err || out))));
    child.stdin.end(opts.input ?? '');
  });
}

/** For a docker inspect: '' when Docker says there is no such thing. Any other failure doesn't mean it is gone, so it is thrown. */
export function unlessMissing(err: Error): string {
  if (!/no such (object|container)/i.test(err.message)) throw err;
  return '';
}
