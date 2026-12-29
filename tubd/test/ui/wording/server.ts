// The wording tub: the dashboard against the stand-in tubd (mock.ts), with an
// editor on top for changing its words by hand. Every screen and state in
// screens.ts can be opened from the editor's list; in edit mode a click on
// any text, button name, placeholder or hover note changes it in place. The
// changes are kept in $WORDING_DATA/edits.json (and the browser), for an
// agent to carry into web/app.js.
//
//   node test/ui/wording/server.ts      then open http://localhost:8080
//
// pack.ts makes it a tub folder; README.md there says how to deploy it.
import { cp, mkdir, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock } from '../mock.ts';
import { SCREENS, openSection } from '../screens.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(HERE, '../../../web');
const DATA = process.env.WORDING_DATA ?? path.join(HERE, '.data');
const EDITS = path.join(DATA, 'edits.json');
const PORT = Number(process.env.PORT ?? 8080);

/** The comment above each screen in screens.ts, as a line that says what it shows. */
async function screenNotes(): Promise<Map<string, string>> {
  const notes = new Map<string, string>();
  let comment: string[] = [];
  for (const line of (await readFile(path.join(HERE, '../screens.ts'), 'utf8')).split('\n')) {
    const t = line.trim();
    const said = /^\/\/ (.*)$/.exec(t);
    if (said) {
      comment.push(said[1]);
      continue;
    }
    const named = /name: '([^']+)'/.exec(t);
    if (named && comment.length) notes.set(named[1], comment.join(' '));
    // A comment belongs to the screen right under it (an entry may open on a line of its own).
    if (t !== '{') comment = [];
  }
  return notes;
}

/** screens.ts for the browser: the same list, each `then` as the code it is. */
async function screensModule(): Promise<string> {
  const notes = await screenNotes();
  const items = SCREENS.filter(s => !s.loopbackOnly).map((s) => {
    const fields = [
      `name: ${JSON.stringify(s.name)}`,
      `mode: ${JSON.stringify(s.mode ?? 'all')}`,
      `hash: ${JSON.stringify(s.hash)}`,
      `ready: ${JSON.stringify(s.ready)}`,
      notes.get(s.name) ? `note: ${JSON.stringify(notes.get(s.name))}` : '',
      s.editorThen ? `then: ${s.editorThen.toString()}` : s.then ? `then: ${s.then.toString()}` : '',
    ].filter(Boolean);
    return `  { ${fields.join(',\n    ')} }`;
  });
  return `// Made by wording/server.ts from test/ui/screens.ts.\n${openSection.toString()}\n\nexport const SCREENS = [\n${items.join(',\n')}\n];\n`;
}

/** A copy of web/ with the editor in it, and the page loading it. */
async function webWithEditor(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wording-web-'));
  await cp(WEB, dir, { recursive: true });
  await mkdir(path.join(dir, 'wording'), { recursive: true });
  for (const f of ['editor.js', 'editor.css']) await cp(path.join(HERE, f), path.join(dir, 'wording', f));
  await writeFile(path.join(dir, 'wording', 'screens.js'), await screensModule());
  for (const file of ['index.html', 'mesh/index.html']) {
    const index = path.join(dir, file);
    const html = (await readFile(index, 'utf8')).replace('<html lang="en" data-tubd>', '<html lang="en" data-tubd data-wording>');
    if (!html.includes('</body>')) throw new Error(file + ' has no </body> to put the editor before');
    await writeFile(index, html.replace('</head>', '  <link rel="stylesheet" href="/wording/editor.css">\n</head>').replace('</body>', '  <script type="module" src="/wording/editor.js"></script>\n</body>'));
  }
  return dir;
}

/** What the editor keeps: a list of changes, saved whole each time. */
async function readEdits(): Promise<unknown[]> {
  try {
    const list = JSON.parse(await readFile(EDITS, 'utf8')) as unknown;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

await mkdir(DATA, { recursive: true });
const web = await webWithEditor();
const mock = await startMock(PORT, {
  unchecked: true,
  web,
  host: '0.0.0.0',
  extra: async (req, res, url) => {
    if (url.pathname !== '/wording/edits') return false;
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET') {
      send(200, await readEdits());
      return true;
    }
    if (req.method === 'PUT') {
      let text = '';
      for await (const chunk of req) {
        text += chunk;
        if (text.length > 5_000_000) return (send(413, { error: 'too large' }), true);
      }
      let list: unknown;
      try {
        list = JSON.parse(text);
      } catch {
        list = undefined;
      }
      if (!Array.isArray(list)) {
        send(400, { error: 'expected a list of edits' });
        return true;
      }
      // Written beside and renamed over, so a crash never leaves half a file.
      await writeFile(EDITS + '.tmp', JSON.stringify(list, null, 2) + '\n');
      await rename(EDITS + '.tmp', EDITS);
      send(200, { saved: list.length });
      return true;
    }
    send(405, { error: 'GET or PUT' });
    return true;
  },
});
console.log(`wording: the dashboard with its editor at http://localhost:${PORT} (stand-in at ${mock.url}), edits in ${EDITS}`);
