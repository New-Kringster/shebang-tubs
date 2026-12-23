// Build from a clean committed revision, without editing the working tree or publishing.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { channelLabel, releaseChannel, run, read } from './releases.mjs';

const [channel,base,out] = process.argv.slice(2);
if (!out || !/^\d+\.\d+\.\d+$/.test(base)) throw Error('usage: node ops/build-release.mjs stable|nightly X.Y.Z OUTPUT.json');
const label = channelLabel(channel);
const stamp = new Date().toISOString().replace(/\D/g,'').slice(0,14);
const version = channel === 'nightly' ? base+'-nightly.'+stamp : base;
releaseChannel({version,channel});
const revision = await run('git','rev-parse','HEAD');
const image = 'shebang-tubs/release:'+version+'-'+revision.slice(0,10);
const dir = await mkdtemp(tmpdir()+'/tubs-build-');
try {
  await run('git','archive','--output='+dir+'/src.tar',revision);
  await run('tar','-xf',dir+'/src.tar','-C',dir);
  for (const name of ['package.json','package-lock.json']) {
    const file = dir+'/tubd/'+name;
    const pkg = await read(file);
    pkg.version=version;
    if (pkg.packages) pkg.packages[''].version=version;
    await writeFile(file,JSON.stringify(pkg,null,2)+'\n');
  }
  const labels = {'org.opencontainers.image.version':version,'org.opencontainers.image.revision':revision,
    'pro.shebang.tubs.channel':channel,'pro.shebang.tubs.label':label};
  await writeFile(dir+'/release.json',JSON.stringify({services:{tubd:{image,build:{labels}}}}));
  await writeFile(dir+'/build.env','TUBD_DIR='+dir+'/unused\n');
  await run('docker','compose','--env-file',dir+'/build.env','-p','tubsrelease','-f',dir+'/compose.yaml','-f',dir+'/release.json','build','tubd');
  const id = await run('docker','image','inspect','--format','{{.Id}}',image);
  const actual = await run('docker','run','--rm','--network','none','--entrypoint','node',id,'-p',"require('./package.json').version");
  if (actual!==version) throw Error('image version mismatch');
  const expires = new Date(Date.now()+(channel==='nightly'?3:30)*86400000).toISOString();
  await writeFile(resolve(out),JSON.stringify({target:'tubd',channel,label,version,revision,image:id,expires},null,2)+'\n',{flag:'wx'});
  console.log(label,version,image);
} finally { await rm(dir,{recursive:true,force:true}); }
