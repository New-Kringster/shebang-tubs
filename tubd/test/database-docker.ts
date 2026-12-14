// node test/database-docker.ts. Uses only disposable services with no published ports.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { databaseTransfer } from '../src/database.ts';
import { run } from '../src/run.ts';

const cases = [
  ['postgres', 'postgres:17-bookworm', ['POSTGRES_PASSWORD=testing'], ['psql', '-U', 'postgres', '-c']],
  ['mysql', 'mysql:8.4', ['MYSQL_ROOT_PASSWORD=testing', 'MYSQL_DATABASE=sample'], ['mysql', '-uroot', '-ptesting', 'sample', '-e']],
  ['mariadb', 'mariadb:11', ['MARIADB_ROOT_PASSWORD=testing', 'MARIADB_DATABASE=sample'], ['mariadb', '-uroot', '-ptesting', 'sample', '-e']],
  ['mongo', 'mongo:7', ['MONGO_INITDB_ROOT_USERNAME=sample', "MONGO_INITDB_ROOT_PASSWORD=test'ing"], ['mongosh', '--quiet', '-u', 'sample', '-p', "test'ing", '--authenticationDatabase', 'admin', '--eval']],
] as const;
for (const [engine, image, env, cmd] of cases) {
  const dir = await mkdtemp(path.join(tmpdir(), 'dbtest-'));
  const file = path.join(dir, 'sample');
  const id = (await run('docker', ['run', '-d', '--network=none', ...env.flatMap(v => ['-e', v]), image])).trim();
  try {
    const query = (q: string) => run('docker', ['exec', id, ...cmd, q]);
    const mongo = engine === 'mongo';
    for (let i = 0; i < 90; i++) {
      try {
        await query(mongo ? 'db.version()' : 'select 1');
        // MySQL images start a temporary bootstrap daemon before exec.
        if (/^(postgres|mysqld|mariadbd|mongod)/.test(await run('docker', ['exec', id, 'cat', '/proc/1/comm']))) break;
      } catch { /* still initializing */ }
      await wait(1000);
    }
    await query(mongo ? 'db.demo.insertOne({v:12345})' : 'create table demo(v integer); insert into demo values (12345);');
    await databaseTransfer(id, engine, file, false);
    await query(mongo ? 'db.demo.drop()' : 'drop table demo');
    await databaseTransfer(id, engine, file, true);
    assert.match(await query(mongo ? 'db.demo.findOne()' : 'select * from demo'), /12345/);
    console.log(engine, 'PASS');
  } finally {
    await run('docker', ['rm', '-fv', id]);
    await rm(dir, { recursive: true });
  }
}
