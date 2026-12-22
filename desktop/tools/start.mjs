import { spawn } from 'node:child_process';
import { runtime } from './runtime.mjs';

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(runtime(), ['.'], { stdio: 'inherit', env });
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
