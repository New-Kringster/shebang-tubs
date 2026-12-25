// What an agent reads first: GET /v1/guide (and `shebang-tubs guide`), then a
// topic before working on that area: GET /v1/guide/<topic>. The text is plain
// Markdown in the repository's guide/ folder, readable on GitHub and shipped in
// the npm package too; here it gets this instance's address and version, and
// {{cli}} becomes the command that runs this instance's own copy of the tool,
// {{rules}} the owner's house rules, and {{design}} (ui topic) their design system.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cliCommand } from './cli-package.ts';
import { DEFAULT_RULES, rulesMarkdown, type SavedRules } from './house-rules.ts';
import { designMarkdown, type DesignSystem } from './design.ts';

/** The topics besides the entry file (guide/README.md), each guide/<topic>.md. */
export const GUIDE_TOPICS = ['sites', 'accounts', 'services', 'relay', 'data', 'ui', 'commands', 'format'] as const;
export type GuideTopic = (typeof GUIDE_TOPICS)[number];
export const isGuideTopic = (t: string): t is GuideTopic => (GUIDE_TOPICS as readonly string[]).includes(t);

const here = path.dirname(fileURLToPath(import.meta.url));
/** In the image the guide sits beside src/ (/opt/tubd/guide); in the repository, beside tubd/. */
export const GUIDE_DIR = [path.join(here, '..', 'guide'), path.join(here, '..', '..', 'guide')].find((d) => existsSync(path.join(d, 'README.md'))) ?? path.join(here, '..', 'guide');

const cache = new Map<string, string>();
function read(file: string): string {
  let text = cache.get(file);
  if (text === undefined) {
    text = readFileSync(path.join(GUIDE_DIR, file), 'utf8');
    cache.set(file, text);
  }
  return text;
}

/** The entry file, or one topic, with this instance's address and version filled in. */
export function agentGuide(o: { url: string; version: string; rules?: SavedRules; design?: DesignSystem }, topic?: GuideTopic): string {
  return read(topic ? `${topic}.md` : 'README.md')
    .replaceAll('{{rules}}', rulesMarkdown(o.rules ?? DEFAULT_RULES))
    .replaceAll('{{design}}', designMarkdown(o.design, cliCommand(o.url)))
    .replaceAll('{{cli}}', cliCommand(o.url))
    .replaceAll('{{url}}', o.url)
    .replaceAll('{{version}}', o.version);
}
