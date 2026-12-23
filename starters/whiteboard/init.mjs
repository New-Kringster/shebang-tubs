import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
writeFileSync('.env', 'BOARD_OWNER=' + randomBytes(32).toString('hex') + '\n', { mode: 0o600, flag: 'wx' });
