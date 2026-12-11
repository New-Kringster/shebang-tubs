// The form's server side. Requests under /api/ come here; everything else is
// a file from public/.
//
//   POST /api/entries   saves a form entry (name, message) in KV
//   GET  /api/entries   the latest entries, for whoever has ADMIN_TOKEN:
//                       curl -H "authorization: Bearer $ADMIN_TOKEN" <url>/api/entries

const MAX = { name: 100, message: 2000 };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/entries' && request.method === 'POST') return save(request, env);
    if (url.pathname === '/api/entries' && request.method === 'GET') return list(request, env);
    if (url.pathname.startsWith('/api/')) return Response.json({ error: 'not found' }, { status: 404 });
    return env.ASSETS.fetch(request);
  },
};

async function save(request, env) {
  const form = request.headers.get('content-type')?.includes('application/json') ? await request.json() : Object.fromEntries(await request.formData());
  const entry = { name: String(form.name ?? '').trim(), message: String(form.message ?? '').trim(), at: new Date().toISOString() };
  if (!entry.name || !entry.message) return Response.json({ error: 'name and message are both needed' }, { status: 400 });
  if (entry.name.length > MAX.name || entry.message.length > MAX.message) return Response.json({ error: `name is at most ${MAX.name} characters, message ${MAX.message}` }, { status: 400 });
  // Keys sort by time, newest last: entry:<ISO time>:<random>.
  await env.KV.put(`entry:${entry.at}:${crypto.randomUUID().slice(0, 8)}`, JSON.stringify(entry));
  // A plain form post goes on to the thank-you page; a script gets JSON.
  if (request.headers.get('accept')?.includes('application/json')) return Response.json({ saved: true }, { status: 201 });
  return Response.redirect(new URL('/thanks', request.url), 303);
}

async function list(request, env) {
  const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (!env.ADMIN_TOKEN || token !== env.ADMIN_TOKEN) return Response.json({ error: 'needs authorization: Bearer <ADMIN_TOKEN from .env>' }, { status: 401 });
  const { keys } = await env.KV.list({ prefix: 'entry:' });
  const latest = keys.slice(-100).reverse();
  const entries = await Promise.all(latest.map(async (k) => JSON.parse(await env.KV.get(k.name))));
  return Response.json({ entries });
}
