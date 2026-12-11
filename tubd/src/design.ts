// The owner's design system: optional, set up in Settings or by the owner's
// agent when they want one, never in onboarding. It is the look every tub's
// pages share (colours, type, corners) and a few lines of how the owner wants
// things to feel. Agents read it in the guide's ui topic and with
// `shebang-tubs design`; `--css` prints it as CSS variables to copy into a
// tub, which keeps its own files rather than linking to the instance.

export const DESIGN_MODES = ['light', 'dark', 'both'] as const;
export type DesignMode = (typeof DESIGN_MODES)[number];

/** The colours of one scheme, as #rrggbb. */
export const COLOR_KEYS = ['background', 'surface', 'text', 'muted', 'accent', 'accentText', 'danger'] as const;
export type ColorKey = (typeof COLOR_KEYS)[number];
export type Palette = Record<ColorKey, string>;

const COLOR_WORDS: Record<ColorKey, string> = {
  background: 'the page',
  surface: 'cards, panels and inputs',
  text: 'body text',
  muted: 'secondary text and borders',
  accent: 'buttons, links and focus',
  accentText: 'text on the accent',
  danger: 'errors and destructive actions',
};

export interface DesignSystem {
  /** What the owner calls it ("Studio", "Family apps"). */
  name?: string;
  mode: DesignMode;
  /** The light scheme, or the only one. */
  colors: Palette;
  /** The dark scheme, with mode both. */
  dark?: Palette;
  fonts: { heading: string; body: string; mono?: string };
  /** Where the fonts load from (an https stylesheet, such as Google Fonts'); absent: system or self-hosted fonts. */
  fontUrl?: string;
  /** Corner radius of buttons, inputs and cards, in px. */
  radius: number;
  /** How things should feel, voice, components to use or avoid: plain text. */
  notes?: string;
  updatedAt: string;
}

export const MAX_NOTES = 4000;

const HEX = /^#[0-9a-fA-F]{6}$/;
/** A font family name: letters, digits, spaces and a few marks, no quotes or CSS. */
const FONT = /^[A-Za-z0-9][A-Za-z0-9 .\-]{0,59}$/;

function palette(v: unknown, what: string): Palette {
  if (!v || typeof v !== 'object') throw new RangeError(`${what} is an object of colours: ${COLOR_KEYS.join(', ')}`);
  const o = v as Record<string, unknown>;
  const extra = Object.keys(o).filter((k) => !(COLOR_KEYS as readonly string[]).includes(k));
  if (extra.length) throw new RangeError(`${what} has no colour ${extra.join(', ')}; the colours are ${COLOR_KEYS.join(', ')}`);
  const out = {} as Palette;
  for (const k of COLOR_KEYS) {
    const c = o[k];
    if (typeof c !== 'string' || !HEX.test(c)) throw new RangeError(`${what}.${k} (${COLOR_WORDS[k]}) is a colour such as #1a1a2e`);
    out[k] = c.toLowerCase();
  }
  return out;
}

/** Checks and tidies what the owner or an agent sends. */
export function readDesign(v: unknown, now = new Date()): DesignSystem {
  if (!v || typeof v !== 'object') throw new RangeError('a design system is an object: mode, colors, fonts, radius');
  const o = v as Record<string, unknown>;
  const m = o.mode ?? 'light';
  if (!(DESIGN_MODES as readonly unknown[]).includes(m)) throw new RangeError(`mode is one of ${DESIGN_MODES.join(', ')}`);
  const mode = m as DesignMode;
  const colors = palette(o.colors, 'colors');
  let dark: Palette | undefined;
  if (mode === 'both') dark = palette(o.dark, 'dark');
  else if (o.dark !== undefined) throw new RangeError('dark colours go with mode both');
  const f = (o.fonts ?? {}) as Record<string, unknown>;
  const font = (k: string, required: boolean): string | undefined => {
    const x = f[k];
    if (x === undefined || x === '') {
      if (required) throw new RangeError(`fonts.${k} is a font family name, such as Archivo`);
      return undefined;
    }
    if (typeof x !== 'string' || !FONT.test(x.trim())) throw new RangeError(`fonts.${k} is a font family name (letters, digits and spaces), such as Archivo`);
    return x.trim();
  };
  const heading = font('heading', true)!;
  const body = font('body', true)!;
  const mono = font('mono', false);
  let fontUrl: string | undefined;
  if (o.fontUrl !== undefined && o.fontUrl !== '') {
    if (typeof o.fontUrl !== 'string') throw new RangeError('fontUrl is an https address');
    let u: URL;
    try {
      u = new URL(o.fontUrl);
    } catch {
      throw new RangeError('fontUrl is an https address, such as https://fonts.googleapis.com/css2?family=Archivo');
    }
    if (u.protocol !== 'https:' || /["'()\s;]/.test(o.fontUrl)) throw new RangeError('fontUrl is an https address with no quotes, brackets or spaces');
    fontUrl = u.href;
  }
  const radius = o.radius ?? 8;
  if (typeof radius !== 'number' || !Number.isInteger(radius) || radius < 0 || radius > 32) throw new RangeError('radius is a whole number of px from 0 to 32');
  let notes: string | undefined;
  if (o.notes !== undefined && o.notes !== '') {
    if (typeof o.notes !== 'string') throw new RangeError('notes is text');
    notes = o.notes.replace(/\r\n/g, '\n').trim();
    if (notes.length > MAX_NOTES) throw new RangeError(`notes is at most ${MAX_NOTES} characters`);
  }
  let name: string | undefined;
  if (o.name !== undefined && o.name !== '') {
    if (typeof o.name !== 'string' || o.name.trim().length > 60) throw new RangeError('name is at most 60 characters');
    name = o.name.trim();
  }
  return { ...(name ? { name } : {}), mode, colors, ...(dark ? { dark } : {}), fonts: { heading, body, ...(mono ? { mono } : {}) }, ...(fontUrl ? { fontUrl } : {}), radius, ...(notes ? { notes } : {}), updatedAt: now.toISOString() };
}

const kebab = (k: string) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const stack = (family: string, fallback: string) => `"${family}", ${fallback}`;

/** The design system as CSS custom properties, ready to copy into a tub (design.css). */
export function designCss(d: DesignSystem): string {
  const vars = (p: Palette) => COLOR_KEYS.map((k) => `  --ds-${kebab(k)}: ${p[k]};`);
  const lines = [
    `/* ${d.name ? `${d.name}: ` : ''}the owner's design system (shebang-tubs design --css). Copy it into the tub; use the variables. */`,
    ...(d.fontUrl ? [`@import url("${d.fontUrl}");`] : []),
    ':root {',
    ...vars(d.colors),
    `  --ds-font-heading: ${stack(d.fonts.heading, 'system-ui, sans-serif')};`,
    `  --ds-font-body: ${stack(d.fonts.body, 'system-ui, sans-serif')};`,
    `  --ds-font-mono: ${d.fonts.mono ? stack(d.fonts.mono, 'ui-monospace, monospace') : 'ui-monospace, monospace'};`,
    `  --ds-radius: ${d.radius}px;`,
    `  color-scheme: ${d.mode === 'both' ? 'light dark' : d.mode};`,
    '}',
  ];
  if (d.mode === 'both' && d.dark) lines.push('@media (prefers-color-scheme: dark) {', '  :root {', ...vars(d.dark).map((l) => `  ${l}`), '  }', '}');
  return lines.join('\n') + '\n';
}

/** The guide's section (ui topic): the system, or a line saying there is none. */
export function designMarkdown(d: DesignSystem | undefined, cli = 'shebang-tubs'): string {
  if (!d) {
    return `## The owner's design system\n\nNone set: give each tub a look of its own that suits it, following this topic. When the owner says how they like their apps to look, set one up from what they said (\`${cli} help design\` shows the file).`;
  }
  const rows = (p: Palette) => COLOR_KEYS.map((k) => `| \`--ds-${kebab(k)}\` | ${p[k]} | ${COLOR_WORDS[k]} |`);
  return [
    "## The owner's design system",
    '',
    `The owner chose${d.name ? ` "${d.name}"` : ' this look'} for every tub's pages. Use it unless they ask for something else for one tub: \`${cli} design --css > public/design.css\` (or wherever the app keeps its styles) gives it as CSS variables to build on.`,
    '',
    `Mode: ${d.mode === 'both' ? 'light and dark, following the system setting' : d.mode}. Fonts: ${d.fonts.heading} for headings, ${d.fonts.body} for text${d.fonts.mono ? `, ${d.fonts.mono} for code` : ''}${d.fontUrl ? ` (loaded from ${d.fontUrl})` : ''}. Corners: ${d.radius} px.`,
    '',
    `| Variable | ${d.mode === 'both' ? 'Light' : 'Colour'} | For |`,
    '|---|---|---|',
    ...rows(d.colors),
    ...(d.mode === 'both' && d.dark ? ['', '| Variable | Dark | For |', '|---|---|---|', ...rows(d.dark)] : []),
    ...(d.notes ? ['', 'In the owner\'s words:', '', ...d.notes.split('\n').map((l) => `> ${l}`)] : []),
    '',
    `When the owner says what they like or don't about how their apps look, change the system to match without waiting to be asked: save \`${cli} design --json\`, edit its \`design\` (add their words to the notes) and \`${cli} design set\` the file. Tell them what you changed; tubs pick it up when they are next built.`,
  ].join('\n');
}
