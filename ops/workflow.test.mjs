// The rules .github/workflows/update.yml names at its top. Whoever gets around one of them can install anything on every
// instance, so change a rule here only together with the reason it gives.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const text = readFileSync(new URL('../.github/workflows/update.yml', import.meta.url), 'utf8');
// The one tubd has: `npm ci` in tubd/ first.
const flow = createRequire(new URL('../tubd/package.json', import.meta.url))('yaml').parse(text);
const jobs = Object.entries(flow.jobs), steps = jobs.flatMap(([job, { steps }]) => steps.map((step) => ({ job, ...step })));
const PUBLISH = ['nightly', 'draft'];

test('only the clock and a person start it, one run at a time for each channel', () => {
  assert.deepEqual(Object.keys(flow.on).sort(), ['schedule', 'workflow_dispatch']);
  assert.deepEqual(flow.concurrency, { group: "update-${{ inputs.channel || 'nightly' }}", 'cancel-in-progress': false });
  assert.equal(flow.jobs.plan.if, "github.repository == 'New-Kringster/shebang-tubs'");
  for (const [name, job] of jobs) {
    assert.ok(name === 'plan' || [job.needs].flat().includes('plan'), `${name} waits for the plan, which refuses other branches`);
    assert.ok(job['timeout-minutes'] <= 75 && !job.uses, name);
  }
});

test('only the two jobs that publish can write, after everything else passed, and only on main', () => {
  assert.deepEqual(flow.permissions, {});
  for (const [name, job] of jobs) assert.deepEqual(job.permissions, { contents: PUBLISH.includes(name) ? 'write' : 'read' }, name);
  for (const [name, channel] of [['nightly', 'nightly'], ['draft', 'stable']]) {
    assert.deepEqual(flow.jobs[name].needs, ['plan', 'checks', 'lab', 'join']);
    // Without a status function such as always(), which would let it run after a failure.
    assert.equal(flow.jobs[name].if, `github.ref == 'refs/heads/main' && needs.plan.outputs.channel == '${channel}'`);
    // Nothing from npm, no build, and nothing but this repository's own commands.
    for (const { run } of flow.jobs[name].steps) if (run) assert.doesNotMatch(run, /\b(npm|npx|docker|curl|wget|gh)\b/);
  }
});

test('one step can read the signing key, and it is gone before anything is published', () => {
  assert.deepEqual(jobs.filter(([, job]) => job.environment).map(([name, job]) => [name, job.environment]), [['nightly', 'nightly']]);
  assert.deepEqual(steps.filter((s) => /secrets/.test(JSON.stringify(s))).map((s) => [s.job, s.name]), [['nightly', 'Sign it']]);
  assert.equal(text.match(/\bsecrets\b/g).length, 1);
  const own = flow.jobs.nightly.steps, at = own.findIndex((s) => s.name === 'Sign it');
  assert.deepEqual(own[at].env, { NIGHTLY_KEY: '${{ secrets.NIGHTLY_KEY }}' });
  assert.match(own[at].run, /umask 077\nprintf '%s\\n' "\$NIGHTLY_KEY" >"\$RUNNER_TEMP\/nightly\.key"\nunset NIGHTLY_KEY\nnode ops\/sign-update\.mjs /);
  assert.deepEqual([own[at + 1].if, own[at + 1].run], ['always()', 'rm -f "$RUNNER_TEMP/nightly.key"']);
  assert.ok(own.slice(0, at + 2).every((s) => !s.env?.GH_TOKEN) && own[at + 2].env.GH_TOKEN);
});

test('no value becomes part of a script', () => {
  for (const { job, name, run } of steps) assert.ok(!run?.includes('${{'), `${job}: ${name}`);
  assert.equal(flow.defaults.run.shell, 'bash');
});

test('actions are few, named by commit, and get no more than they need', () => {
  const used = [...text.matchAll(/uses: (.*)$/gm)].map((m) => m[1]);
  assert.equal(used.length, steps.filter((s) => s.uses).length);
  for (const use of used) assert.match(use, /^actions\/(checkout|upload-artifact|download-artifact)@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  assert.equal(new Set(used).size, 3);
  for (const { job, uses, with: given } of steps) {
    if (uses?.includes('/checkout@')) assert.deepEqual([given['persist-credentials'], given.ref, given.repository], [false, undefined, undefined], job);
    // A job that runs code from npm could put another artifact in place of one with the same name.
    if (uses?.includes('/download-artifact@')) assert.deepEqual(Object.keys(given).sort(), ['artifact-ids', 'path'], job);
  }
});
