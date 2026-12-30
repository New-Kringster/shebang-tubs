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

/**
 * What a command gets of tubd's own environment: where things are, how to
 * reach Docker and the internet, and the language. Each by name: the rest is
 * tubd's alone, and commands hand on what they get, to apps and init scripts.
 */
const PASSED_ON = new Set([
  'PATH', 'HOME', 'TMPDIR', 'XDG_CONFIG_HOME',
  // Docker's command line, with Compose and buildx. Not DOCKER_AUTH_CONFIG, which holds passwords: registry logins are in Docker's config (src/modules/registries/).
  'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_CERT_PATH', 'DOCKER_TLS', 'DOCKER_TLS_VERIFY', 'DOCKER_API_VERSION',
  'DOCKER_BUILDKIT', 'DOCKER_DEFAULT_PLATFORM', 'DOCKER_CONTENT_TRUST', 'DOCKER_CONTENT_TRUST_SERVER',
  'BUILDX_BUILDER', 'BUILDX_CONFIG', 'BUILDKIT_PROGRESS', 'COMPOSE_BAKE', 'COMPOSE_PARALLEL_LIMIT',
  // Where a login kept in the desktop's keychain is asked for (docker-credential-*).
  'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS',
  'HTTP_PROXY', 'HTTPS_PROXY', 'FTP_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'ftp_proxy', 'all_proxy', 'no_proxy',
  // Certificate authorities of the owner's own.
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'CURL_CA_BUNDLE', 'GIT_SSL_CAINFO', 'NODE_EXTRA_CA_CERTS',
]);
/** The time zone and language: a tub may want others than tubd's. */
export const LOCALE = /^(TZ|LANG|LANGUAGE|LC_[A-Z]+)$/;

/** tubd's environment as the commands it runs get it. */
export function passedOn(): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => PASSED_ON.has(key) || LOCALE.test(key)));
}

export interface RunOptions {
  cwd?: string;
  /** Beside what every command gets (passedOn). */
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
      env: { ...passedOn(), ...opts.env },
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
