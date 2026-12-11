#!/bin/sh
# One-shot database setup.
# - Already set up (marker table exists): do nothing.
# - ./restore holds a dump from an export: load it.
# - Otherwise a fresh tub: apply the starting schema.
set -eu

until pg_isready -q; do sleep 1; done

if [ "$(psql -tAc "select to_regclass('_tub.initialized') is not null")" = t ]; then
  echo "restore: database already set up"
  exit 0
fi

if [ -f /restore/app.dump ]; then
  echo "restore: loading export"
  # The fresh database has the public schema already: skip that entry.
  pg_restore -l /restore/app.dump | grep -v ' SCHEMA - public ' > /tmp/app.list
  pg_restore --exit-on-error -L /tmp/app.list -d "$PGDATABASE" /restore/app.dump
else
  echo "restore: fresh tub, applying schema"
  psql -v ON_ERROR_STOP=1 -f /tub/schema.sql
fi

psql -v ON_ERROR_STOP=1 -c "create schema _tub; create table _tub.initialized (at timestamptz default now()); insert into _tub.initialized default values;"
echo "restore: done"
