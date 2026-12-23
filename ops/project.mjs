// Agent entry point. Needs only write access to its own policy file.
import { writeFile } from 'node:fs/promises';
import { channelLabel } from './releases.mjs';
const [file,project,heal,channel='stable'] = process.argv.slice(2);
if (!file || !/^[a-z][a-z0-9-]{0,31}$/.test(project ?? '') || !['on','off'].includes(heal))
  throw Error('usage: node ops/project.mjs FILE PROJECT on|off [stable|nightly]');
const label = channelLabel(channel);
await writeFile(file,JSON.stringify({project,defaults:{heal:heal==='on',channel,scale:true,balance:true,
  cooldownMinutes:10,window:[2,4],alertPercent:90},services:{},
  backup:{enabled:true,everyHours:24,keep:7,drillDays:7}},null,2)+'\n',{flag:'wx',mode:0o640});
console.log(project+' · '+label+' · self-healing '+heal);
