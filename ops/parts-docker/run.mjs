// What both sides of the lab use to run commands, wait and say how it goes.
import { execFile } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';

const began = Date.now();

export { wait };
export const lines = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean);
export const seconds = () => Math.round((Date.now() - began) / 1000);
export const say = (text) => console.log(`${String(seconds()).padStart(5)}s ${text}`);
export const pass = (text) => console.log(`PASS ${text}`);

/** The tests that failed in what `node --test` wrote, each with its error. Not the ones that only hold one that failed. */
function failedTests(out) {
  const all = out.split('\n');
  return all.flatMap((line, i) => {
    const [, indent, name] = /^( *)not ok \d+ - (.*)$/.exec(line) ?? [];
    if (!name) return [];
    const end = all.indexOf(`${indent}  ...`, i), report = all.slice(i + 1, end < 0 ? undefined : end);
    if (report.includes(`${indent}  failureType: 'subtestsFailed'`)) return [];
    const at = report.findIndex((l) => l.startsWith(`${indent}  error: `));
    const rest = report.slice(at + 1), stop = rest.findIndex((l) => l.trim() && !l.startsWith(`${indent}    `));
    const error = at < 0 ? [] : [report[at].replace(/^ *error: (\|-?)?/, ''), ...rest.slice(0, stop < 0 ? undefined : stop)];
    return [`${name}: ${error.map((l) => l.trim()).filter(Boolean).join('\n    ').slice(0, 1000)}`];
  });
}

export function sh(cmd, args, { cwd } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, maxBuffer: 64 << 20 }, (err, out, errors) => {
      if (!err) return resolve(out.trim());
      const failed = failedTests(out).slice(0, 20).map((test) => `\n  FAILED ${test}`).join('');
      reject(Error(`${cmd} ${args.slice(0, 4).join(' ')}: ${(errors || out || err.message).trim().slice(-2000)}${failed}`));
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
