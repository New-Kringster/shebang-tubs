import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { workspace } from './collab.mjs';

mkdirSync('data', { recursive: true });
const db = new DatabaseSync('data/board.sqlite');
db.exec('CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT, x INTEGER, y INTEGER, author TEXT, revision INTEGER DEFAULT 1)');
const read = () => db.prepare('SELECT * FROM notes ORDER BY id').all();
function apply(action, actor) {
  const { type, text, id, x, y, revision } = action ?? {};
  const position = [x, y].every(v => Number.isInteger(v) && v >= 0 && v <= 100);
  if (type === 'add' && position && typeof text === 'string' && text.trim() && text.length <= 160) {
    if (db.prepare('SELECT count(*) AS n FROM notes').get().n >= 200) return [409, { error: 'Board full' }];
    return [201, db.prepare('INSERT INTO notes(text,x,y,author) VALUES(?,?,?,?) RETURNING *').get(text.trim(), x, y, actor)];
  }
  if (Number.isSafeInteger(id) && Number.isSafeInteger(revision)) {
    if (type === 'move' && position) {
      const note = db.prepare('UPDATE notes SET x=?, y=?, revision=revision+1 WHERE id=? AND revision=? RETURNING *').get(x, y, id, revision);
      return note ? [200, note] : [409, { error: 'Note changed. Refresh and retry.' }];
    }
    if (type === 'remove' && actor === 'owner') {
      const r = db.prepare('DELETE FROM notes WHERE id=? AND revision=?').run(id, revision);
      return r.changes ? [200, { removed: id }] : [409, { error: 'Note changed' }];
    }
  }
  return [400, { error: 'Invalid action' }];
}
workspace({ owner: process.env.BOARD_OWNER, files: { '/': ['index.html', 'text/html; charset=utf-8'], '/board.js': ['board.js', 'text/javascript'] }, read, apply })
  .listen(Number(process.env.PORT ?? 3000), function () { console.log('Listening on', this.address().port); });
