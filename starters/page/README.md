# {{name}}

A one-page site: everything in `public/` is served as it is (pages, images,
pages for iframes). Edit `public/index.html`, add files beside it, and link
to pages without `.html` (`/about` for `about.html`).

```
shebang-tubs dev .              # http://127.0.0.1:8787, reloads on every change
shebang-tubs deploy . --wait
```

Needs a small server-side job (a form that saves, an API key)? Start from
the `form` starter, or read `shebang-tubs guide sites`.
