# {{name}}

A small web app with Postgres, wired the way tubs expects: secrets made by
`init.mjs`, the database under `data/`, and export and restore through a
dump in `restore/` (read `shebang-tubs guide data`). Replace
`services/app/server.mjs` with your app and `db/schema.sql` with your schema.

```
node init.mjs && docker compose up -d --build   # try it locally: http://localhost:8080
shebang-tubs deploy . --wait                    # tubs runs init.mjs itself for a new tub
```

A schema change after the first deploy needs a migration: `db/schema.sql`
only runs on a fresh tub.
