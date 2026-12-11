// The owner's house rules: how agents work on this instance, chosen once in
// onboarding (common ones as checkboxes, plus the owner's own lines) and
// changeable in Settings. Every agent reads them first, at the top of the
// guide, and GET /v1/rules returns them. They are what lets an agent go ahead
// without asking: the owner said it once, here.

export interface HouseRule {
  id: string;
  text: string;
  /** Checked until the owner says otherwise. */
  on: boolean;
}

export const HOUSE_RULES: readonly HouseRule[] = [
  { id: 'online', on: true, text: 'Put an app online as soon as I ask for it to be online. That is my approval: do not ask again.' },
  { id: 'defaults', on: true, text: 'When something is left open, choose a sensible default, tell me what you chose, and carry on. Stop only for what only I have: money, outside accounts, my own content.' },
  { id: 'names', on: true, text: 'Choose names and addresses yourself.' },
  { id: 'test', on: true, text: 'Test it yourself before you tell me it is done.' },
  { id: 'redo', on: true, text: 'You may delete and rebuild apps you made.' },
  { id: 'data', on: true, text: 'Ask before deleting anything people have put into an app.' },
  { id: 'money', on: true, text: 'Never spend money or sign me up for anything.' },
];

export const MAX_OWN_RULES = 20;
export const MAX_RULE_CHARS = 300;

/** What is saved: the common rules that are checked, and the owner's own lines. */
export interface SavedRules {
  on: string[];
  own: string[];
}

export const DEFAULT_RULES: SavedRules = { on: HOUSE_RULES.filter((r) => r.on).map((r) => r.id), own: [] };

/** Checks and tidies what the owner sends: known ids only, own lines trimmed, no empties or repeats. */
export function readRules(on: unknown, own: unknown): SavedRules {
  if (!Array.isArray(on) || !on.every((x) => typeof x === 'string')) throw new RangeError('on is a list of rule ids');
  const unknown = on.filter((id) => !HOUSE_RULES.some((r) => r.id === id));
  if (unknown.length) throw new RangeError(`no house rule ${unknown.join(', ')}; the rules are ${HOUSE_RULES.map((r) => r.id).join(', ')}`);
  if (!Array.isArray(own) || !own.every((x) => typeof x === 'string')) throw new RangeError('own is a list of lines');
  const lines = [...new Set(own.map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean))];
  if (lines.length > MAX_OWN_RULES) throw new RangeError(`at most ${MAX_OWN_RULES} rules of your own`);
  const long = lines.find((l) => l.length > MAX_RULE_CHARS);
  if (long) throw new RangeError(`a rule is at most ${MAX_RULE_CHARS} characters: "${long.slice(0, 40)}..."`);
  return { on: HOUSE_RULES.filter((r) => on.includes(r.id)).map((r) => r.id), own: lines };
}

/** The rules in force, in order: the checked common ones, then the owner's own. */
export function ruleTexts(saved: SavedRules): string[] {
  return [...HOUSE_RULES.filter((r) => saved.on.includes(r.id)).map((r) => r.text), ...saved.own];
}

/** The guide's section: the rules as a list, or a line saying there are none. */
export function rulesMarkdown(saved: SavedRules): string {
  const texts = ruleTexts(saved);
  return texts.length
    ? `## The owner's house rules\n\nThe owner set these once, for every agent. Follow them; they answer what you\nwould otherwise stop to ask.\n\n${texts.map((t) => `- ${t}`).join('\n')}`
    : "## The owner's house rules\n\nNone set.";
}
