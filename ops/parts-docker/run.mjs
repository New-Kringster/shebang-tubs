// What both sides of the lab use to run commands, wait and say how it goes.
import { execFile } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';

const began = Date.now();

export { wait };
export const lines = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean);
export const seconds = () => Math.round((Date.now() - began) / 1000);
export const say = (text) => console.log(`${String(seconds()).padStart(5)}s ${text}`);
export const pass = (text) => console.log(`PASS ${text}`);

export function sh(cmd, args, { cwd } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, maxBuffer: 64 << 20 }, (err, out, errors) => {
      if (!err) return resolve(out.trim());
      reject(Error(`${cmd} ${args.slice(0, 4).join(' ')}: ${(errors || out || err.message).trim().slice(-2000)}`));
    });
  });
}
export const docker = (...args) => sh('docker', args);

/** What `look` returns once that is something. It can throw meanwhile. */
export async function until(what, limit, look, every = 250) {
  const end = Date.now() + limit * 1000;
  for (let last; ; await wait(every)) {
    try {
      const got = await look();
      if (got) return got;
    } catch (err) {
      last = err;
    }
    if (Date.now() > end) throw Error(`not within ${limit} s: ${what}${last ? `: ${last.message}` : ''}`);
  }
}
