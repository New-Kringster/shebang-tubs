import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pipeline } from 'node:stream/promises';
import { download } from '../tubd/src/parts/download.mjs';

export { download };

export async function loadArchive(feed, digest, docker) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('invalid archive hash');
  const dir = await mkdtemp(tmpdir()+'/tubd-image-');
  try {
    const file = dir+'/image.tar.gz';
    const response = await download(new URL('tubd.tar.gz',feed),900000);
    const hash = createHash('sha256');
    let size=0;
    await pipeline(response.body, async function* (chunks) {
      for await (const chunk of chunks) {
        size+=chunk.length;
        if (size>2**31) throw Error('archive too large');
        hash.update(chunk);
        yield chunk;
      }
    },createWriteStream(file,{mode:0o600}));
    if (hash.digest('hex')!==digest) throw Error('archive mismatch');
    await docker('image','load','--input',file);
  } finally { await rm(dir,{recursive:true,force:true}); }
}
