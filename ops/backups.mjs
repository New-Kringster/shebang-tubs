import { tmpdir } from 'node:os';
import { backup, recover } from '../cli/src/recovery.js';
import { rm, mkdtemp } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';
import { run, atomic, read } from './releases.mjs';

// Exercise the same authenticated recovery path as a live restore, without starting untrusted applications.
export async function drill(dir, password, index) {
  const scratch = await mkdtemp(tmpdir() + '/drill-');
  try {
    for (const item of index.items) {
      await recover(dir, password, async (_method, _url, { body }) => {
        const path = scratch + '/payload';
        await pipeline(Readable.fromWeb(body.stream()), createWriteStream(path, { mode:0o600 }));
        if (item.kind === 'tub') await run('7z','t','-p-',path);
        await rm(path);
        return Response.json({});
      }, { index:item.index, target:'local', confirm:item.name });
    }
  } finally { await rm(scratch, { recursive:true, force:true }); }
}

export async function protect(base, policy, request, now = Date.now()) {
  const { everyHours = 24, keep = 7, remote, drillDays = 7 } = policy;
  if (![everyHours,keep,drillDays].every(n => Number.isSafeInteger(n) && n >= 1)) throw Error('invalid backup policy');
  const file = base + '/backups.json';
  const state = await read(file,{ copies:[], tested:0 });
  if (now - (state.copies.at(-1) ?? 0) < everyHours*3600000) return false;
  const password = process.env.TUBS_BACKUP_SECRET;
  // Retry a failed upload from the same encrypted copy, without repeatedly exporting live tubs.
  const stamp = state.pending ?? now;
  if (!Number.isSafeInteger(stamp) || stamp > now) throw Error('invalid pending backup');
  const dir = base + '/snapshot-' + stamp;
  if (!state.pending) {
    await backup(dir,password,request);
    state.pending = stamp;
    await atomic(file,state);
  }
  const index = await recover(dir,password);
  if (now - state.tested >= drillDays*86400000) {
    await drill(dir,password,index);
    state.tested = now;
  }
  if (remote) {
    if (!/^[\w-]+:[\w./-]*$/.test(remote) || remote.startsWith('-')) throw Error('invalid rclone remote');
    const dest = remote + '/snapshot-' + stamp;
    await run('rclone','copy',dir,dest,'--immutable');
    await run('rclone','check',dir,dest,'--download');
  }
  delete state.pending;
  state.copies.push(stamp);
  while (state.copies.length > keep) {
    const old = state.copies.shift();
    if (!Number.isSafeInteger(old) || old >= stamp) throw Error('invalid retention entry');
    await rm(base + '/snapshot-' + old,{ recursive:true, force:true });
  }
  await atomic(file,state);
  return true;
}
