// tub.browse without a browser: what it refuses before it starts one. The browser itself:
// test/browse-docker.ts.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Checks, AUDIT } from '../src/check.ts';
import { TubError } from '../src/errors.ts';

function checks(base = 'https://notes.example.com') {
  const calls: string[] = [];
  const c = new Checks({
    instance: 'test',
    docker: async (args) => {
      calls.push(`docker ${args[0]}`);
      throw new Error('no docker here');
    },
    target: async () => {
      calls.push('target');
      return { base, network: 'tub-notes_default' };
    },
    testLogin: async () => {
      calls.push('testLogin');
      return { url: 'https://auth.example.com/x', user: { id: 'u1' }, start: `${base}/` };
    },
  });
  return { c, calls };
}

const refused = (status: number, re: RegExp) => (e: unknown) => e instanceof TubError && e.status === status && re.test(e.message);

describe('browse', () => {
  it('only removes browser containers left by the same instance', async () => {
    const calls: string[][] = [];
    const checks = new Checks({
      instance: 'instance-a',
      docker: async (args) => { calls.push(args); return 'abc123\n'; },
      target: async () => assert.fail(),
      testLogin: async () => assert.fail(),
    });
    await checks.sweep();
    assert.deepEqual(calls, [['ps', '-aq', '--filter', 'label=tubs.check.instance=instance-a'], ['rm', '-f', 'abc123']]);
  });

  it('takes only paths on the tub, and no more than twenty', async () => {
    const { c, calls } = checks();
    await assert.rejects(c.run('notes', { paths: ['https://elsewhere.example.com/'] }), refused(400, /is not a path on the tub/));
    await assert.rejects(c.run('notes', { paths: ['//elsewhere.example.com/'] }), refused(400, /is not a path on the tub/));
    await assert.rejects(c.run('notes', { paths: Array.from({ length: 21 }, (_, i) => `/p${i}`) }), refused(400, /at most 20 paths/));
    assert.deepEqual(calls, [], 'nothing starts for a check it refuses');
  });

  it('says why a tub cannot have test users before it starts a browser', async () => {
    const calls: string[] = [];
    const c = new Checks({
      instance: 'test',
      docker: async (args) => {
        calls.push(`docker ${args[0]}`);
        return '';
      },
      target: async () => ({ base: 'http://10.1.2.3:3000', network: 'tub-notes_default' }),
      testLogin: async () => {
        calls.push('testLogin');
        throw new TubError(409, 'notes has no https address yet, and the shebang account only signs in there: shebang-tubs domain notes');
      },
    });
    await assert.rejects(c.run('notes', { signedIn: true }), refused(409, /no https address yet/));
    assert.deepEqual(calls, ['testLogin']);
  });

  it('gets the test sign-in link before it starts a browser', async () => {
    const { c, calls } = checks();
    await assert.rejects(c.run('notes', { signedIn: true }), refused(502, /could not get the browser/));
    assert.deepEqual(calls.slice(0, 3), ['target', 'testLogin', 'docker image']);
  });

  it('runs one check at a time, and a failed one does not stop the next', async () => {
    const { c } = checks();
    const a = c.run('notes', { paths: ['nope'] });
    const b = c.run('notes', { paths: ['/'] });
    await assert.rejects(a, refused(400, /is not a path/));
    await assert.rejects(b, refused(502, /could not get the browser/));
  });

  it('keeps the page script free of template syntax, so it runs as written', () => {
    assert.ok(!AUDIT.includes('${'), 'every ${} was filled in');
    assert.doesNotThrow(() => new Function(`return (${AUDIT})`), 'the page script parses');
  });
});
