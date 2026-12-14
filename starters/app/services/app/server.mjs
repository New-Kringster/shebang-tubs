// The web app: a list you add to, kept in Postgres. Replace it with yours.
import { createServer } from 'node:http';
import postgres from 'postgres';

const sql = postgres(process.env.DATABASE_URL);
const port = Number(process.env.PORT ?? 3000);

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const page = (items) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{{name}}</title>
  <style>
    :root { color-scheme: light dark; font-family: system-ui, sans-serif; line-height: 1.5; }
    main { max-width: 40rem; margin: 0 auto; padding: 3rem 1.25rem; }
    form { display: flex; gap: 0.5rem; margin-bottom: 1.5rem; }
    input { flex: 1; font: inherit; padding: 0.6rem 0.7rem; border: 1px solid #8888; border-radius: 6px; background: transparent; color: inherit; }
    button { font: inherit; font-weight: 600; padding: 0.6rem 1.2rem; border: 0; border-radius: 6px; background: #2563eb; color: #fff; }
    li { padding: 0.4rem 0; border-bottom: 1px solid #8884; }
    time { color: #888; font-size: 0.875rem; margin-left: 0.5rem; }
  </style>
</head>
<body>
  <main>
    <h1>{{name}}</h1>
    <form method="post" action="/items">
      <label for="text" hidden>New item</label>
      <input id="text" name="text" maxlength="500" required placeholder="Add an item">
      <button type="submit">Add</button>
    </form>
    ${items.length ? `<ul>${items.map((i) => `<li>${esc(i.text)}<time datetime="${i.created_at.toISOString()}">${i.created_at.toISOString().slice(0, 10)}</time></li>`).join('')}</ul>` : '<p>Nothing yet: add the first item.</p>'}
  </main>
</body>
</html>`;

createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/healthz') {
      await sql`select 1`;
      return res.writeHead(200).end('ok');
    }
    if (req.method === 'GET' && req.url === '/') {
      const items = await sql`select text, created_at from items order by id desc limit 100`;
      return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page(items));
    }
    if (req.method === 'POST' && req.url === '/items') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const text = new URLSearchParams(body).get('text')?.trim() ?? '';
      if (!text || text.length > 500) return res.writeHead(400).end('An item is 1 to 500 characters.');
      await sql`insert into items (text) values (${text})`;
      return res.writeHead(303, { location: '/' }).end();
    }
    res.writeHead(404).end('Not found');
  } catch (err) {
    console.error(err);
    res.writeHead(500).end('Something went wrong: see the logs.');
  }
}).listen(port, () => console.log(`listening on ${port}`));
