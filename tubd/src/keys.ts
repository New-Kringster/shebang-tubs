// Shared keys: values the owner keeps once on the instance (an OpenAI key, a
// Stripe key, an SMTP password) for every tub that needs them. A tub asks by
// naming the key in tub.yaml `needs`; at deploy tubd writes the value into
// that tub's .env when the tub has none of its own, so exports stay complete
// and the app reads it like any other variable. Replacing a key here replaces
// it in every tub that took it from here. Values never leave tubd through the
// API: a read shows names, what they are for and how long the values are.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ENV_KEY } from './env.ts';
import { TubError } from './errors.ts';

export interface SharedKey {
  value: string;
  about?: string;
  setAt: string;
  setBy?: string;
}

export interface SharedKeyView {
  key: string;
  about?: string;
  length: number;
  setAt: string;
  setBy?: string;
}

const MAX_KEYS = 200;
const MAX_VALUE = 8192;

export class SharedKeys {
  private keys?: Record<string, SharedKey>;
  private readonly file: string;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(stateDir: string) {
    this.file = path.join(stateDir, 'keys.json');
  }

  private async load(): Promise<Record<string, SharedKey>> {
    this.keys ??= (JSON.parse(await readFile(this.file, 'utf8').catch(() => '{}')) as { keys?: Record<string, SharedKey> }).keys ?? {};
    return this.keys;
  }

  private async save(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify({ keys: this.keys }, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, this.file);
  }

  /** One change at a time, so two saves never interleave. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** Every key without its value, by name. */
  async list(): Promise<SharedKeyView[]> {
    const keys = await this.load();
    return Object.keys(keys)
      .sort()
      .map((key) => view(key, keys[key]!));
  }

  /** The values by name, for tubd itself: never sent through the API. */
  async values(): Promise<Map<string, string>> {
    const keys = await this.load();
    return new Map(Object.entries(keys).map(([k, v]) => [k, v.value]));
  }

  async set(key: string, value: string, o: { about?: string | null; by?: string; create?: boolean } = {}): Promise<SharedKeyView & { replaced: boolean }> {
    if (!ENV_KEY.test(key)) throw new TubError(400, `${key} is not a variable name: letters, digits and _, not starting with a digit`);
    if (typeof value !== 'string' || value === '') throw new TubError(400, 'value is the key itself, not empty');
    if (/[\r\n\0]/.test(value)) throw new TubError(400, 'the value has a line break; .env holds one line per value');
    if (value.length > MAX_VALUE) throw new TubError(400, `the value is longer than ${MAX_VALUE} characters`);
    if (o.about && o.about.length > 200) throw new TubError(400, 'about is at most 200 characters');
    return this.serial(async () => {
      const keys = await this.load();
      const had = keys[key];
      if (had && o.create) throw new TubError(409, `Shared keys has ${key} already, so it was left as it is`);
      if (!had && Object.keys(keys).length >= MAX_KEYS) throw new TubError(409, `the instance keeps at most ${MAX_KEYS} shared keys`);
      const about = o.about === null ? undefined : (o.about ?? had?.about);
      keys[key] = { value, ...(about ? { about } : {}), setAt: new Date().toISOString(), ...(o.by ? { setBy: o.by } : {}) };
      await this.save();
      return { ...view(key, keys[key]!), replaced: !!had };
    });
  }

  async remove(key: string): Promise<{ removed: string }> {
    return this.serial(async () => {
      const keys = await this.load();
      if (!keys[key]) throw new TubError(404, `no shared key named ${key}`);
      delete keys[key];
      await this.save();
      return { removed: key };
    });
  }
}

function view(key: string, k: SharedKey): SharedKeyView {
  return { key, ...(k.about ? { about: k.about } : {}), length: k.value.length, setAt: k.setAt, ...(k.setBy ? { setBy: k.setBy } : {}) };
}
