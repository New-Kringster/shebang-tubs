import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { designCss, designMarkdown, readDesign } from '../src/design.ts';
import { InstanceSettings } from '../src/instance.ts';
import { agentGuide } from '../src/agent-guide.ts';

const colors = { background: '#FFFFFF', surface: '#f2f3f5', text: '#1d2026', muted: '#6a707c', accent: '#2c5fd4', accentText: '#ffffff', danger: '#c2352b' };
const dark = { background: '#14161a', surface: '#1e2127', text: '#e9ebef', muted: '#9298a3', accent: '#7ea2ff', accentText: '#0d1320', danger: '#ff6b5e' };
const now = new Date('2026-12-11T10:00:00.000Z');

describe('design system', () => {
  it('reads what the owner or an agent sends, and tidies it', () => {
    const d = readDesign({ name: ' Studio ', colors, fonts: { heading: ' Fraunces ', body: 'Archivo' }, notes: 'calm\r\nroomy ' }, now);
    assert.deepEqual(d, {
      name: 'Studio',
      mode: 'light',
      colors: { ...colors, background: '#ffffff' },
      fonts: { heading: 'Fraunces', body: 'Archivo' },
      radius: 8,
      notes: 'calm\nroomy',
      updatedAt: now.toISOString(),
    });
    const both = readDesign({ mode: 'both', colors, dark, fonts: { heading: 'Archivo', body: 'Archivo', mono: 'JetBrains Mono' }, fontUrl: 'https://fonts.googleapis.com/css2?family=Archivo', radius: 0 }, now);
    assert.equal(both.dark?.background, '#14161a');
    assert.equal(both.fonts.mono, 'JetBrains Mono');
    assert.equal(both.radius, 0);
  });

  it('turns away what would break a page or its CSS, saying what it wants', () => {
    const ok = { colors, fonts: { heading: 'Archivo', body: 'Archivo' } };
    const bad: [unknown, RegExp][] = [
      [null, /is an object/],
      [{ ...ok, mode: 'sepia' }, /mode is one of light, dark, both/],
      [{ ...ok, colors: { ...colors, accent: 'blue' } }, /colors\.accent \(buttons, links and focus\) is a colour/],
      [{ ...ok, colors: { ...colors, link: '#000000' } }, /has no colour link/],
      [{ ...ok, mode: 'both' }, /dark is an object/],
      [{ ...ok, dark }, /dark colours go with mode both/],
      [{ ...ok, fonts: { body: 'Archivo' } }, /fonts\.heading is a font family name/],
      [{ ...ok, fonts: { heading: 'Archivo"; } body { color: red', body: 'Archivo' } }, /fonts\.heading is a font family name/],
      [{ ...ok, fontUrl: 'http://fonts.example.com/a.css' }, /https address/],
      [{ ...ok, fontUrl: 'https://x.example/a.css");x{' }, /no quotes, brackets or spaces/],
      [{ ...ok, radius: 40 }, /radius is a whole number/],
      [{ ...ok, radius: 4.5 }, /radius is a whole number/],
      [{ ...ok, notes: 'x'.repeat(4001) }, /notes is at most 4000/],
      [{ ...ok, name: 'x'.repeat(61) }, /name is at most 60/],
    ];
    for (const [v, re] of bad) assert.throws(() => readDesign(v, now), re, JSON.stringify(v));
  });

  it('gives it as CSS variables, with a dark block for both', () => {
    const light = designCss(readDesign({ name: 'Studio', colors, fonts: { heading: 'Fraunces', body: 'Archivo' }, fontUrl: 'https://fonts.googleapis.com/css2?family=Fraunces', radius: 12 }, now));
    assert.match(light, /^\/\* Studio: the owner's design system/);
    assert.match(light, /@import url\("https:\/\/fonts\.googleapis\.com\/css2\?family=Fraunces"\);/);
    assert.match(light, /--ds-accent-text: #ffffff;/);
    assert.match(light, /--ds-font-heading: "Fraunces", system-ui, sans-serif;/);
    assert.match(light, /--ds-font-mono: ui-monospace, monospace;/);
    assert.match(light, /--ds-radius: 12px;/);
    assert.match(light, /color-scheme: light;/);
    assert.ok(!light.includes('@media'));
    const both = designCss(readDesign({ mode: 'both', colors, dark, fonts: { heading: 'Archivo', body: 'Archivo' } }, now));
    assert.match(both, /color-scheme: light dark;/);
    assert.match(both, /@media \(prefers-color-scheme: dark\) \{\n {2}:root \{\n {4}--ds-background: #14161a;/);
  });

  it('puts it in the guide\'s ui topic, or says there is none', () => {
    assert.match(designMarkdown(undefined), /None set: give each tub a look of its own/);
    const md = designMarkdown(readDesign({ mode: 'both', name: 'Studio', colors, dark, fonts: { heading: 'Fraunces', body: 'Archivo' }, notes: 'Calm.\nNo gradients.' }, now), 'npx -y x');
    assert.match(md, /The owner chose "Studio"/);
    assert.match(md, /`npx -y x design --css > public\/design\.css`/);
    assert.match(md, /\| `--ds-accent` \| #2c5fd4 \| buttons, links and focus \|/);
    assert.match(md, /\| Variable \| Dark \| For \|/);
    assert.match(md, /> Calm\.\n> No gradients\./);
    assert.match(md, /says what they like or don't .* without waiting to be asked: save `npx -y x design --json`/, 'agents change it to what the owner likes');
    assert.match(designMarkdown(undefined, 'npx -y x'), /When the owner says how they like their apps to look, set one up .*`npx -y x help design`/);
    const ui = agentGuide({ url: 'https://tubs.example.com', version: '0.46.0', design: readDesign({ colors, fonts: { heading: 'Archivo', body: 'Archivo' } }, now) }, 'ui');
    assert.ok(ui.includes("## The owner's design system"), 'the ui topic carries it');
    assert.ok(!ui.includes('{{'), 'every placeholder is filled');
    assert.match(agentGuide({ url: 'https://tubs.example.com', version: '0.46.0' }, 'ui'), /None set: give each tub a look of its own/);
  });

  it('keeps it in the instance settings across a restart, and forgets it when removed', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-design-'));
    const s = new InstanceSettings(dir);
    await s.init();
    assert.equal(s.design, undefined);
    await s.setDesign(readDesign({ colors, fonts: { heading: 'Archivo', body: 'Archivo' } }, now));
    const again = new InstanceSettings(dir);
    await again.init();
    assert.equal(again.design?.colors.accent, '#2c5fd4');
    await again.setDesign(undefined);
    const third = new InstanceSettings(dir);
    await third.init();
    assert.equal(third.design, undefined);
  });
});
