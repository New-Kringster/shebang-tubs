-- The starting schema, applied once on a fresh tub (db/restore.sh).
create table items (
  id bigint generated always as identity primary key,
  text text not null check (length(text) between 1 and 500),
  created_at timestamptz not null default now()
);
