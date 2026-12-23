import { randomUUID } from 'node:crypto';
import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from './errors.ts';

type Policy = { channel: 'stable' | 'nightly'; automatic: boolean; start: number; end: number };
type Command = 'check' | 'update' | 'rollback';
type State = {
  policy?: Policy;
  overrides?: Record<string,string>;
  pending?: { id: string; command: Command; at: number; version?: string };
  report?: { at: number; available?: string; previous?: string; channel?: string; [key:string]:unknown };
};

// Host credentials, download locations and signing keys never enter this mailbox.
export class Updates {
  private file: string;
  private tail = Promise.resolve();
  constructor(dir: string) { this.file = path.join(dir,'updates.json'); }
  private async read(): Promise<State> {
    try { return JSON.parse(await readFile(this.file,'utf8')); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw e; }
  }
  private view(s: State) {
    const online = !!s.report && Date.now()-s.report.at < 15*60000;
    return { ...s, online };
  }
  async get() { return this.view(await this.read()); }
  private change(fn: (s: State)=>void) {
    const task = this.tail.then(async () => {
      const s = await this.read();
      fn(s);
      const tmp = this.file+'.'+randomUUID();
      await writeFile(tmp,JSON.stringify(s),{mode:0o600,flag:'wx'});
      await rename(tmp,this.file);
      return this.view(s);
    });
    this.tail = task.then(()=>{},()=>{});
    return task;
  }
  save(p: Policy, overrides: Record<string,unknown>) {
    return this.change(s=>{
      if (s.pending) throw new TubError(409,'cancel the queued request before editing settings');
      if (p.start===p.end) throw new TubError(400,'choose different start and end hours');
      if (Object.keys(overrides).length>256 || Object.entries(overrides).some(([k,v])=>
        !/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/.test(k) || !['manual','stable','nightly'].includes(String(v)) || typeof v!=='string'))
        throw new TubError(400,'invalid project override');
      s.policy=p;
      s.overrides=overrides as Record<string,string>;
    });
  }
  request(command: Command | 'cancel') {
    return this.change(s=>{
      if (command==='cancel') { delete s.pending; return; }
      if (s.pending || !this.view(s).online) throw new TubError(409,'updater unavailable or busy');
      const version = command==='update' ? s.report?.available : command==='rollback' ? s.report?.previous : undefined;
      if (command!=='check' && (!version || (command==='update' && s.policy && s.report?.channel!==s.policy.channel)))
        throw new TubError(409,'check for updates first');
      if (command==='rollback') {
        const policy = s.policy ?? s.report?.policy as Policy | undefined;
        if (policy) s.policy={...policy,automatic:false};
      }
      s.pending={id:randomUUID(),at:Date.now(),command,version};
    });
  }
  report(data: Record<string,unknown>, completed?: string) {
    return this.change(s=>{
      if (JSON.stringify(data).length>65536) throw new TubError(400,'report too large');
      if (completed && s.pending?.id===completed) delete s.pending;
      s.report={...data,at:Date.now()};
    });
  }
}
