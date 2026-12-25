// Disposable, loopback-only daemon. Run with old and new local image tags.
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { run, upgrade, atomic, read, release } from './releases.mjs';

const [oldTag,newTag,feed,publicKey] = process.argv.slice(2);
const dir = await mkdtemp('/tmp/updater-lab-');
const project = 'updaterlab'+process.pid;
const file = dir+'/compose.json';
const env = dir+'/empty.env';
await writeFile(env,'');
await atomic(file,{services:{tubd:{image:oldTag,stop_grace_period:'1s',volumes:['/var/run/docker.sock:/var/run/docker.sock',dir+':'+dir],
  environment:{TUBD_DIR:dir+'/data',TUBD_PROJECT_PREFIX:project+'-',TUBD_SERVICES_URL:'off',TUBD_LIMITS:'off',TUBD_DISKS:'off',TUBD_DASHBOARD_LABEL:'off'},
  ports:['127.0.0.1::7070']}}});
const docker = (...args) => run('docker','--context','default',...args);
const compose = (...args) => docker('compose','-p',project,'-f',file,...args);
const exec = code => compose('exec','-T','tubd','node','-p',code);
const version = () => exec("require('./package.json').version");
const image = await docker('image','inspect','--format','{{.Id}}',newTag);
const policy = {feed,publicKey,enabled:true,window:[0,24]};
let id;
try {
  await compose('up','-d','--pull','never');
  for(let i=0;i<45;i++) {
    try {
      id = await exec("JSON.parse(require('fs').readFileSync(process.env.TUBD_DIR+'/.tubd/instance.json')).uuid");
      if (id) break;
    } catch {}
    await wait(1000);
  }
  assert.ok(id);
  const host = {id,project,env,files:[file],context:'default'};
  const patch = version => {
    const channel = version.includes('-nightly.') ? 'nightly' : 'stable';
    return upgrade(host,{...policy,channel},{image,version,channel},dir,async () => true);
  };
  const old = await version();
  const next = await docker('run','--rm','--entrypoint','node',image,'-p',"require('./package.json').version");
  await assert.rejects(patch('0.999.0'),/previous daemon restored/);
  assert.equal(await version(),old);
  console.log('PASS restored',old);
  if (feed) {
    const signed = await release(policy,'tubd');
    assert.equal(signed.version,next);
    assert.equal(signed.image,image);
    assert.ok(signed.archiveSha256);
    assert.equal(await upgrade(host,policy,signed,dir,async()=>true),true);
  } else assert.equal(await patch(next),true);
  assert.equal(await version(),next);
  assert.equal(await patch(next),false);
  console.log('PASS upgraded once',next);
  const rollback=await read(dir+'/rollback.json');
  assert.equal(await upgrade(host,{...policy,rollback},{version:old},dir,async()=>true),true);
  assert.equal(await version(),old);
  console.log('PASS manual rollback',old);
} finally {
  await compose('down');
  if (id) {
    const tags = await docker('image','ls','--format','{{.Repository}}:{{.Tag}}');
    for(const tag of tags.split('\n')) if (['tubs-rollback/','tubs-staged/','tubs-recovery/'].some(p=>tag.startsWith(p+id+':'))) await docker('image','rm',tag);
  }
  await docker('run','--rm','-v',dir+':/cleanup','--entrypoint','sh',image,'-c','rm -rf /cleanup/data');
  await rm(dir,{recursive:true,force:true});
}
