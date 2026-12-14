// Pull-request previews: names, addresses, .env.preview and which pull requests get one.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkPreviewSettings, overlayEnv, previewLabel, previewName, wanted } from '../src/previews.ts';
import { TubError } from '../src/errors.ts';

describe('previews', () => {
  it('are named <tub>-pr<N>, shortened to fit', () => {
    assert.equal(previewName('notes', 12), 'notes-pr12');
    const long = previewName('a-very-long-tub-name-that-fills-it', 1234);
    assert.equal(long.length, 32);
    assert.match(long, /-pr1234$/);
    assert.doesNotMatch(long, /--/);
  });

  it('get an address beside the tub\'s', () => {
    assert.deepEqual(previewLabel('notes.example.com', 3), { label: 'notes-pr3', domain: 'example.com' });
    assert.deepEqual(previewLabel('notes', 3), { label: 'notes-pr3', domain: '' });
  });

  it('lay .env.preview over .env', () => {
    const env = 'A=1\n# keep\nB=2\n';
    assert.equal(overlayEnv(env, 'B=fake\nexport C=3\n'), 'A=1\n# keep\nB=fake\nC=3\n');
    assert.equal(overlayEnv('', 'X=1'), 'X=1\n');
    assert.equal(overlayEnv('A=1\n', ''), 'A=1\n');
  });

  it('cover the newest pull requests, without forks unless asked', () => {
    const pulls = [1, 5, 3, 4, 2].map((number) => ({ number, fork: number === 4, draft: number === 3 }));
    assert.deepEqual(wanted(pulls, { on: true, max: 2 }).map((p) => p.number), [5, 3]);
    assert.deepEqual(wanted(pulls, { on: true, drafts: false, max: 2 }).map((p) => p.number), [5, 2]);
    assert.deepEqual(wanted(pulls, { on: true, forks: true, max: 2 }).map((p) => p.number), [5, 4]);
  });

  it('keep settings left out, and drop the seed on null', () => {
    const prev = checkPreviewSettings({ on: true, max: 3, seed: { service: 'db', command: 'seed' } });
    assert.deepEqual(checkPreviewSettings({ on: false }, prev), { on: false, max: 3, seed: { service: 'db', command: 'seed' } });
    assert.deepEqual(checkPreviewSettings({ on: true, seed: null }, prev), { on: true, max: 3 });
    assert.throws(() => checkPreviewSettings({ on: true, max: 50 }), TubError);
    assert.throws(() => checkPreviewSettings({ on: true, seed: { service: '', command: 'x' } }), TubError);
  });
});
