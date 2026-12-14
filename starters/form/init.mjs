#!/usr/bin/env node
// Writes .env with a fresh ADMIN_TOKEN, the key that reads the entries.
// tubd runs it when the tub arrives without a .env; run it yourself to try the site locally.
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';

if (existsSync('.env')) throw new Error('.env exists; not overwriting');
writeFileSync('.env', `ADMIN_TOKEN=${randomBytes(24).toString('hex')}\n`, { mode: 0o600 });
console.log('wrote .env');
