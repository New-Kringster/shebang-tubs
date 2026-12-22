// The console: a terminal in the dashboard on any service of a tub. The page
// talks to tubd over a WebSocket; tubd runs `docker exec` through the Docker
// Engine API on its socket (with a TTY, so shells, vim and top behave), and
// copies bytes both ways. No native modules: the WebSocket is the small part
// of RFC 6455 the console needs, and the TTY is Docker's.
import { createHash } from 'node:crypto';
import http, { type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { TubError } from './errors.ts';

/** Where the Docker daemon listens: DOCKER_HOST when it is a unix socket, else the usual place. */
export const DOCKER_SOCKET = process.env.DOCKER_HOST?.startsWith('unix://') ? process.env.DOCKER_HOST.slice('unix://'.length) : '/var/run/docker.sock';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
/** The most one message may hold: a paste, not a file. */
const MAX_MESSAGE = 1024 * 1024;

// ---- WebSocket ------------------------------------------------------------------

export interface Frame {
  fin: boolean;
  opcode: number;
  payload: Buffer;
}

/** One frame, masked when it is the client's (clients must mask; servers must not). */
export function encodeFrame(opcode: number, payload: Buffer, mask = false): Buffer {
  const len = payload.length;
  const head = len < 126 ? 2 : len < 65536 ? 4 : 10;
  const out = Buffer.alloc(head + (mask ? 4 : 0) + len);
  out[0] = 0x80 | opcode;
  if (len < 126) out[1] = len;
  else if (len < 65536) {
    out[1] = 126;
    out.writeUInt16BE(len, 2);
  } else {
    out[1] = 127;
    out.writeBigUInt64BE(BigInt(len), 2);
  }
  if (mask) {
    out[1] |= 0x80;
    const key = Buffer.from([Math.random() * 256, Math.random() * 256, Math.random() * 256, Math.random() * 256].map(Math.floor));
    key.copy(out, head);
    for (let i = 0; i < len; i++) out[head + 4 + i] = payload[i]! ^ key[i % 4]!;
  } else {
    payload.copy(out, head);
  }
  return out;
}

/**
 * Takes frames off the front of `buf`. Returns the frames and what is left
 * (a frame not fully arrived yet). Throws on a frame larger than allowed.
 */
export function decodeFrames(buf: Buffer): { frames: Frame[]; rest: Buffer } {
  const frames: Frame[] = [];
  let off = 0;
  while (buf.length - off >= 2) {
    const b0 = buf[off]!;
    const b1 = buf[off + 1]!;
    let len = b1 & 0x7f;
    let p = off + 2;
    if (len === 126) {
      if (buf.length - p < 2) break;
      len = buf.readUInt16BE(p);
      p += 2;
    } else if (len === 127) {
      if (buf.length - p < 8) break;
      const big = buf.readBigUInt64BE(p);
      if (big > BigInt(MAX_MESSAGE)) throw new Error('message too large');
      len = Number(big);
      p += 8;
    }
    if (len > MAX_MESSAGE) throw new Error('message too large');
    const masked = (b1 & 0x80) !== 0;
    const key = masked ? buf.subarray(p, p + 4) : undefined;
    if (masked) p += 4;
    if (buf.length - p < len) break;
    const payload = Buffer.from(buf.subarray(p, p + len));
    if (key) for (let i = 0; i < len; i++) payload[i] = payload[i]! ^ key[i % 4]!;
    frames.push({ fin: (b0 & 0x80) !== 0, opcode: b0 & 0x0f, payload });
    off = p + len;
  }
  return { frames, rest: buf.subarray(off) };
}

/** The server's end of a WebSocket: messages in, bytes or text out, pings to keep proxies from closing it. */
export class WebSocketConn {
  private buf: Buffer = Buffer.alloc(0);
  private readonly socket: Duplex;
  private parts: Buffer[] = [];
  private partOp = 0;
  private closed = false;
  private readonly ping: NodeJS.Timeout;
  onMessage: (data: Buffer, text: boolean) => void = () => undefined;
  onClose: () => void = () => undefined;
  /** The page has caught up after `behind`. */
  onDrain: () => void = () => undefined;

  constructor(socket: Duplex) {
    this.socket = socket;
    socket.on('drain', () => this.onDrain());
    socket.on('data', (d: Buffer) => this.read(d));
    socket.on('close', () => this.ended());
    socket.on('error', () => this.ended());
    // Cloudflare closes a quiet connection after 100 s.
    this.ping = setInterval(() => this.write(0x9, Buffer.alloc(0)), 25_000);
    this.ping.unref();
  }

  send(data: Buffer | string): void {
    this.write(typeof data === 'string' ? 0x1 : 0x2, typeof data === 'string' ? Buffer.from(data) : data);
  }

  /** More is waiting to go out than the connection takes. */
  get behind(): boolean { return !this.closed && this.socket.writableNeedDrain; }
  /** True stops reading from the page, false goes on. */
  hold(on: boolean): void { if (on) this.socket.pause(); else this.socket.resume(); }

  close(code = 1000, reason = ''): void {
    if (this.closed) return;
    const body = Buffer.alloc(2 + Buffer.byteLength(reason));
    body.writeUInt16BE(code, 0);
    body.write(reason, 2);
    this.write(0x8, body);
    this.socket.end();
    this.ended();
  }

  private write(opcode: number, payload: Buffer): void {
    if (!this.closed && this.socket.writable) this.socket.write(encodeFrame(opcode, payload));
  }

  private read(d: Buffer): void {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    let frames: Frame[];
    try {
      ({ frames, rest: this.buf } = decodeFrames(this.buf));
    } catch {
      return this.close(1009, 'message too large');
    }
    for (const f of frames) {
      if (f.opcode === 0x8) return this.close();
      if (f.opcode === 0x9) this.write(0xa, f.payload);
      if (f.opcode >= 0x8) continue;
      if (f.opcode !== 0) {
        this.partOp = f.opcode;
        this.parts = [];
      }
      this.parts.push(f.payload);
      if (f.fin) {
        const all = Buffer.concat(this.parts);
        this.parts = [];
        this.onMessage(all, this.partOp === 0x1);
      }
    }
  }

  private ended(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.ping);
    this.socket.destroy();
    this.onClose();
  }
}

/** Finishes the WebSocket handshake on an upgrade request, or answers it with an error and returns undefined. */
export function acceptWebSocket(req: IncomingMessage, socket: Duplex, head: Buffer): WebSocketConn | undefined {
  const key = req.headers['sec-websocket-key'];
  if (typeof key !== 'string' || (req.headers.upgrade ?? '').toLowerCase() !== 'websocket') {
    refuseUpgrade(socket, 400, 'expected a WebSocket');
    return undefined;
  }
  const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const ws = new WebSocketConn(socket);
  if (head.length) socket.unshift(head);
  return ws;
}

/** Answers an upgrade request with a plain HTTP error and closes it. */
export function refuseUpgrade(socket: Duplex, status: number, message: string): void {
  const body = JSON.stringify({ error: message });
  socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status] ?? 'Error'}\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`);
}

// ---- docker exec ------------------------------------------------------------------

/** A running `docker exec` with a TTY: its bytes, a way to resize it, and its exit code once it ends. */
export interface ExecSession {
  stream: Duplex;
  resize(cols: number, rows: number): Promise<void>;
  exitCode(): Promise<number | null>;
}

function dockerApi<T>(method: string, p: string, body: unknown, socketPath: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({ socketPath, method, path: p, headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {} }, (res) => {
      let text = '';
      res.on('data', (c: Buffer) => (text += c));
      res.on('end', () => {
        if ((res.statusCode ?? 500) >= 300) return reject(new TubError(res.statusCode === 404 ? 404 : 502, dockerMessage(text)));
        resolve((text ? JSON.parse(text) : undefined) as T);
      });
    });
    req.on('error', (e) => reject(new TubError(502, `the Docker daemon did not answer: ${e.message}`)));
    req.end(data);
  });
}

function dockerMessage(text: string): string {
  try {
    return (JSON.parse(text) as { message?: string }).message ?? text;
  } catch {
    return text.trim() || 'Docker refused';
  }
}

/** The shell the console opens: bash if the image has it, else sh. */
export const SHELL = ['/bin/sh', '-c', 'if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi'];

/**
 * Runs `cmd` in a container with a TTY and attaches to it. The stream carries
 * the terminal's bytes both ways (with a TTY, stdout and stderr are one).
 */
export async function dockerExec(container: string, cmd: string[], o: { cols: number; rows: number }, socketPath = DOCKER_SOCKET): Promise<ExecSession> {
  const size = [clampSize(o.rows, 24), clampSize(o.cols, 80)];
  const created = await dockerApi<{ Id: string }>(
    'POST',
    `/containers/${encodeURIComponent(container)}/exec`,
    { AttachStdin: true, AttachStdout: true, AttachStderr: true, Tty: true, Cmd: cmd, Env: ['TERM=xterm-256color', 'COLORTERM=truecolor'], ConsoleSize: size },
    socketPath,
  ).catch((e: TubError) => {
    throw new TubError(e.status === 404 ? 409 : e.status, /is not running/.test(e.message) ? 'that service is not running: start the tub first' : e.message);
  });
  const id = created.Id;
  const stream = await new Promise<Duplex>((resolve, reject) => {
    const body = JSON.stringify({ Detach: false, Tty: true, ConsoleSize: size });
    const req = http.request({
      socketPath,
      method: 'POST',
      path: `/exec/${id}/start`,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), connection: 'Upgrade', upgrade: 'tcp' },
    });
    req.on('upgrade', (_res, socket, head) => {
      if (head.length) socket.unshift(head);
      resolve(socket);
    });
    req.on('response', (res) => {
      let text = '';
      res.on('data', (c: Buffer) => (text += c));
      res.on('end', () => {
        const msg = dockerMessage(text);
        reject(new TubError(409, /no such file|not found|executable file/i.test(msg) ? "this service's image has no shell (/bin/sh), so it can't open a terminal" : msg));
      });
    });
    req.on('error', (e) => reject(new TubError(502, `the Docker daemon did not answer: ${e.message}`)));
    req.end(body);
  });
  return {
    stream,
    resize: (cols, rows) => dockerApi<void>('POST', `/exec/${id}/resize?h=${clampSize(rows, 24)}&w=${clampSize(cols, 80)}`, undefined, socketPath).catch(() => undefined),
    exitCode: async () => (await dockerApi<{ ExitCode: number | null }>('GET', `/exec/${id}/json`, undefined, socketPath).catch(() => ({ ExitCode: null }))).ExitCode,
  };
}

/** What a command run without a terminal printed, and how it ended. */
export interface ExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** Output past `maxOutput` was dropped (the end is kept). */
  truncated?: true;
  /** It ran past the timeout: tubd stopped listening; the process may still be running. */
  timedOut?: true;
  ms: number;
}

export interface ExecOptions {
  stdin?: string;
  env?: string[];
  user?: string;
  workdir?: string;
  timeoutMs?: number;
  /** The most of each of stdout and stderr kept, in bytes (default 1 MiB). */
  maxOutput?: number;
}

/**
 * Runs one command in a container without a TTY and waits for it: stdout and
 * stderr apart, the exit code, nothing interactive. For agents and scripts;
 * the dashboard's console is dockerExec.
 */
export async function dockerRun(container: string, cmd: string[], o: ExecOptions = {}, socketPath = DOCKER_SOCKET): Promise<ExecResult> {
  const began = Date.now();
  const created = await dockerApi<{ Id: string }>(
    'POST',
    `/containers/${encodeURIComponent(container)}/exec`,
    { AttachStdin: o.stdin !== undefined, AttachStdout: true, AttachStderr: true, Tty: false, Cmd: cmd, ...(o.env?.length ? { Env: o.env } : {}), ...(o.user ? { User: o.user } : {}), ...(o.workdir ? { WorkingDir: o.workdir } : {}) },
    socketPath,
  ).catch((e: TubError) => {
    throw new TubError(e.status === 404 ? 409 : e.status, /is not running/.test(e.message) ? 'that service is not running: start the tub first' : e.message);
  });
  const id = created.Id;
  const stream = await new Promise<Duplex>((resolve, reject) => {
    const body = JSON.stringify({ Detach: false, Tty: false });
    const req = http.request({
      socketPath,
      method: 'POST',
      path: `/exec/${id}/start`,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), connection: 'Upgrade', upgrade: 'tcp' },
    });
    req.on('upgrade', (_res, socket, head) => {
      if (head.length) socket.unshift(head);
      resolve(socket);
    });
    req.on('response', (res) => {
      let text = '';
      res.on('data', (c: Buffer) => (text += c));
      res.on('end', () => reject(new TubError(409, dockerMessage(text))));
    });
    req.on('error', (e) => reject(new TubError(502, `the Docker daemon did not answer: ${e.message}`)));
    req.end(body);
  });
  const out = new Demux(o.maxOutput ?? 1024 * 1024);
  const timedOut = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      stream.destroy();
      resolve(true);
    }, o.timeoutMs ?? 60_000);
    stream.on('data', (d: Buffer) => out.push(d));
    const done = () => {
      clearTimeout(timer);
      resolve(false);
    };
    stream.on('end', done);
    stream.on('close', done);
    stream.on('error', done);
    if (o.stdin !== undefined) stream.write(o.stdin, () => (stream as Duplex & { end(): void }).end());
  });
  const exitCode = timedOut ? null : (await dockerApi<{ ExitCode: number | null }>('GET', `/exec/${id}/json`, undefined, socketPath).catch(() => ({ ExitCode: null }))).ExitCode;
  const r = out.result();
  if (timedOut) stream.destroy();
  return { exitCode, stdout: r.stdout, stderr: r.stderr, ...(r.truncated ? { truncated: true as const } : {}), ...(timedOut ? { timedOut: true as const } : {}), ms: Date.now() - began };
}

/**
 * Docker's stream without a TTY: frames of [kind (1 stdout, 2 stderr), 0, 0, 0,
 * length (uint32 BE)] then the bytes. Keeps the last `max` bytes of each.
 */
export class Demux {
  private pending: Buffer = Buffer.alloc(0);
  private readonly parts: { 1: Buffer[]; 2: Buffer[] } = { 1: [], 2: [] };
  private readonly size = { 1: 0, 2: 0 };
  private cut = false;
  private readonly max: number;
  constructor(max: number) {
    this.max = max;
  }

  push(chunk: Buffer): void {
    this.pending = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    while (this.pending.length >= 8) {
      const kind = this.pending[0] === 2 ? 2 : 1;
      const len = this.pending.readUInt32BE(4);
      if (this.pending.length < 8 + len) break;
      this.keep(kind, this.pending.subarray(8, 8 + len));
      this.pending = this.pending.subarray(8 + len);
    }
  }

  private keep(kind: 1 | 2, b: Buffer): void {
    this.parts[kind].push(Buffer.from(b));
    this.size[kind] += b.length;
    while (this.size[kind] > this.max && this.parts[kind].length) {
      const first = this.parts[kind][0]!;
      const over = this.size[kind] - this.max;
      this.cut = true;
      if (first.length <= over) {
        this.parts[kind].shift();
        this.size[kind] -= first.length;
      } else {
        this.parts[kind][0] = first.subarray(over);
        this.size[kind] -= over;
      }
    }
  }

  result(): { stdout: string; stderr: string; truncated: boolean } {
    return { stdout: Buffer.concat(this.parts[1]).toString('utf8'), stderr: Buffer.concat(this.parts[2]).toString('utf8'), truncated: this.cut };
  }
}

function clampSize(n: number, fallback: number): number {
  return Number.isInteger(n) && n > 0 && n <= 1000 ? n : fallback;
}

/**
 * Joins a WebSocket to a terminal. Binary messages are keystrokes; text
 * messages are JSON: {type: 'resize', cols, rows}. Out go the terminal's
 * bytes, and at the end a text message {type: 'exit', code}.
 */
export function bridge(ws: WebSocketConn, exec: ExecSession, onEnd?: (code: number | null) => void, idleMs = 0): void {
  const startIdle = () => idleMs ? setTimeout(() => ws.close(1008, 'idle timeout'), idleMs).unref() : undefined;
  let idle = startIdle();
  let done = false;
  const finish = async () => {
    if (done) return;
    done = true;
    clearTimeout(idle);
    const code = await exec.exitCode();
    ws.send(JSON.stringify({ type: 'exit', code }));
    ws.close();
    onEnd?.(code);
  };
  // A slow connection slows the command down, as a real terminal would.
  exec.stream.on('data', (d: Buffer) => {
    ws.send(d);
    if (ws.behind) exec.stream.pause();
  });
  ws.onDrain = () => exec.stream.resume();
  exec.stream.on('drain', () => ws.hold(false));
  exec.stream.on('end', () => void finish());
  exec.stream.on('close', () => void finish());
  exec.stream.on('error', () => void finish());
  ws.onMessage = (data, text) => {
    if (!text) {
      if (data.length && !done && idle) {
        clearTimeout(idle);
        idle = startIdle();
      }
      if (!exec.stream.write(data)) ws.hold(true);
      return;
    }
    try {
      const m = JSON.parse(data.toString()) as { type?: string; cols?: number; rows?: number };
      if (m.type === 'resize') void exec.resize(Number(m.cols), Number(m.rows));
    } catch {
      // not a control message: ignore
    }
  };
  // The page went away: end the shell as a closed terminal would (end of input), then let go.
  ws.onClose = () => {
    clearTimeout(idle);
    exec.stream.resume();
    if (exec.stream.writable) exec.stream.end('\x04');
    setTimeout(() => exec.stream.destroy(), 1000).unref();
  };
}
