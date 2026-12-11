# {{name}}

A page with a form whose entries are kept in the tub (Workers KV, in
`data/workerd/`, so snapshots and export carry them). `worker.js` is the
server side; everything in `public/` is served as it is.

Read the entries with the token in `.env`:

```
curl -H "authorization: Bearer $ADMIN_TOKEN" https://<address>/api/entries
```

```
node init.mjs                   # once, to try it locally: writes .env
shebang-tubs dev .              # http://127.0.0.1:8787, reloads on every change
shebang-tubs deploy . --wait    # tubs runs init.mjs itself for a new tub
```

On the instance, `shebang-tubs env <tub> --reveal` shows the tub's token.
