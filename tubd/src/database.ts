import { spawn } from 'node:child_process';
import { open, rm } from 'node:fs/promises';
import { TubError } from './errors.ts';

export const engines = ['postgres', 'mysql', 'mariadb', 'mongo'] as const;
type Engine = typeof engines[number];

// Literal scripts only. Resolve credentials inside the service, never in tubd.
export function databaseCommand(engine: Engine, restore: boolean): string {
  if (engine === 'postgres') return [
    'export PGUSER="${POSTGRES_USER:-postgres}" PGPASSWORD="${POSTGRES_PASSWORD:-}"',
    'export PGDATABASE="${POSTGRES_DB:-$PGUSER}"',
    restore ? 'exec pg_restore --clean --if-exists --single-transaction --no-owner -d "$PGDATABASE"' : 'exec pg_dump -Fc --no-owner',
  ].join('\n');
  if (engine === 'mongo') return [
    'set -- --archive --gzip',
    'if [ -n "$MONGO_INITDB_ROOT_USERNAME" ]; then',
    '  umask 077',
    '  config=$(mktemp) || exit 1',
    `  trap 'rm -f "$config"' EXIT`,
    // YAML single-quoted scalars escape apostrophes by doubling them.
    `  printf "password: '%s'\\n" "$(printf '%s' "$MONGO_INITDB_ROOT_PASSWORD" | sed "s/'/''/g")" > "$config" || exit 1`,
    '  set -- "$@" --authenticationDatabase admin -u "$MONGO_INITDB_ROOT_USERNAME" --config "$config"',
    'fi',
    restore ? 'mongorestore --drop --stopOnError "$@"' : 'mongodump "$@"',
  ].join('\n');
  const client = engine === 'mysql' ? 'mysql' : 'mariadb';
  return [
    'export MYSQL_PWD="${MARIADB_ROOT_PASSWORD:-$MYSQL_ROOT_PASSWORD}"',
    'db="${MARIADB_DATABASE:-$MYSQL_DATABASE}"',
    'test -n "$db" || exit 2',
    restore ? `exec ${client} --binary-mode -uroot -- "$db"` : `exec ${engine === 'mysql' ? 'mysqldump' : 'mariadb-dump'} --single-transaction --quick --routines --events -uroot -- "$db"`,
  ].join('\n');
}

export async function databaseTransfer(id: string, engine: Engine, file: string, restore: boolean) {
  const fd = await open(file, restore ? 'r' : 'wx', 0o600);
  try {
    if (restore && !(await fd.stat()).size) throw new TubError(400, 'empty database dump');
    const child = spawn('docker', ['exec', ...(restore ? ['-i'] : []), id, 'sh', '-c', databaseCommand(engine, restore)], {
      stdio: restore ? [fd.fd, 'ignore', 'ignore'] : ['ignore', fd.fd, 'ignore'],
    });
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    if (code !== 0 || !(await fd.stat()).size) throw new TubError(502, `${engine} ${restore ? 'restore' : 'export'} failed. Check the service, database tools and credentials.`);
  } catch (err) {
    if (!restore) await rm(file, { force: true });
    throw err;
  } finally {
    await fd.close();
  }
}
