#!/usr/bin/env node
// Writes .env with a fresh database password. tubd runs it when the tub
// arrives without a .env; run it yourself before `docker compose up`.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';

if (existsSync('.env')) throw new Error('.env exists; not overwriting');
writeFileSync('.env', `POSTGRES_PASSWORD=${randomBytes(24).toString('hex')}\n`, { mode: 0o600 });
mkdirSync('restore', { recursive: true });
console.log('wrote .env');
