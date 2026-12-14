// A tub's .env, one key at a time.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { editEnv, envView, parseEnv } from '../src/env.ts';
import { TubError } from '../src/errors.ts';
import { parseMeta } from '../src/meta.ts';

describe('.env by key', () => {
  it('reads values as docker compose does', () => {
    const v = parseEnv(`# a comment\nA=1\nB='p$ss #x'\nC="say \\"hi\\""\nD=val # note\nexport E=e\nA=2\n`);
    assert.deepEqual(Object.fromEntries(v), { A: '2', B: 'p$ss #x', C: 'say "hi"', D: 'val', E: 'e' });
  });

  it('shows keys without values unless asked, and marks needed and managed ones', () => {
    const view = envView('A=secret\nEMPTY=\nTUB_AUTH_PROVIDER=x\n', { needs: [{ key: 'EMPTY', about: 'the mail server' }, { key: 'GONE' }], managed: new Set(['TUB_AUTH_PROVIDER']) });
    assert.deepEqual(view.vars[0], { key: 'A', set: true, length: 6 });
    assert.deepEqual(view.vars[1], { key: 'EMPTY', set: false, length: 0, needed: true, about: 'the mail server' });
    assert.equal(view.vars[2]!.managed, true);
    assert.deepEqual(view.vars[3], { key: 'GONE', set: false, length: 0, needed: true });
    assert.deepEqual(view.missing, ['EMPTY', 'GONE']);
    assert.equal(envView('A=secret\n', { reveal: true }).vars[0]!.value, 'secret');
  });

  it('changes keys in place, adds new ones at the end, removes with null', () => {
    const text = '# keep me\nA=1\nB=2\nA=3\n\nC=4\n';
    assert.equal(editEnv(text, { A: 'x', C: null, NEW: 'n' }), '# keep me\nA=x\nB=2\n\nNEW=n\n');
    assert.equal(editEnv('', { K: 'v' }), 'K=v\n');
    assert.equal(editEnv('K=v\n', { K: null }), '');
  });

  it('quotes values compose would read otherwise, so they read back the same', () => {
    for (const v of ['p$ss', 'a #b', ' lead', "it's $HOME", 'back\\slash "q"', 'plain-value_1']) {
      assert.equal(parseEnv(editEnv('', { K: v })).get('K'), v, v);
    }
  });

  it('refuses a bad name or a value over two lines', () => {
    assert.throws(() => editEnv('', { '1A': 'x' }), TubError);
    assert.throws(() => editEnv('', { A: 'x\nB=y' }), /line break/);
  });

  it('takes needs from tub.yaml as names or {key, about}', () => {
    const meta = parseMeta('name: notes\nneeds: [SMTP_HOST, {key: API_KEY, about: "from the provider"}, SMTP_HOST]\n');
    assert.deepEqual(meta.needs, [{ key: 'SMTP_HOST' }, { key: 'API_KEY', about: 'from the provider' }]);
    assert.throws(() => parseMeta('name: notes\nneeds: ["bad key"]\n'), /needs must list/);
  });
});
