// The menu at the side, or at the bottom of a phone. First what every
// machine's dashboard has, then the tools of the app around it.
const sections = [
  ['overview', 'Overview', 'compass'],
  ['tubs', 'Tubs', 'layout-grid'],
  ['cdn', 'CDN', 'globe', 'CDN & Functions'],
  ['mesh', 'Fleet', 'ship'],
  ['settings', 'Settings', 'settings'],
];
// These always have a place on a phone. The rest is behind More.
const first = ['overview', 'tubs', 'fleet', 'settings'];
// Pages of a machine's own dashboard, which not every machine has.
const some = ['cdn', 'mesh'];
export const isSection = key => sections.some(([own]) => own === key);

/** @typedef {{ key: string, label: string, icon: string, foot?: boolean, on?: boolean }} Tool */
// `has` names the sections only some machines have. A tool with `foot` stands
// at the end, and `on` marks it as signed in.
/** @param {{ icon: (name: string) => string, tools: Tool[], current?: string, has?: string[], expanded?: boolean, narrow?: boolean }} o */
export function rail({ icon, tools, current, has = [], expanded = false, narrow = false }) {
  const extra = key => !first.includes(key);
  /** @param {string[]} entry */
  const item = ([key, title, img, label = title], on = false) =>
    `<button type="button" class="nav-item${on ? ' signed-in' : ''}${extra(key) ? ' secondary' : ''}"
      data-key="${isSection(key) ? 'go-' + key : key}" data-id="" data-nav="${key}" aria-label="${label}" title="${label}"
      ${key === current ? 'aria-current="page"' : ''}>${icon(img)}<span>${title}</span></button>`;
  const tool = t => item([t.key, t.label, t.icon], t.on);
  const own = sections.filter(([key]) => !some.includes(key) || has.includes(key));
  const all = [...own, ...tools.map(t => [t.key, t.label, t.icon])];
  const chosen = all.find(([key]) => key === current && extra(key));
  const more = !all.some(([key]) => extra(key)) ? '' : `<button type="button" class="nav-item more-tools" data-key="more-tools" aria-label="${expanded ? 'Show fewer tools' : chosen ? chosen[1] + ' · More tools' : 'More tools'}" aria-expanded="${expanded}"
      ${chosen && narrow && !expanded ? 'aria-current="page"' : ''}>
      ${icon(expanded ? 'chevron-down' : chosen?.[2] || 'ellipsis')}<span>${expanded ? 'Less' : chosen?.[1] || 'More'}</span>
      ${chosen && !expanded ? icon('chevron-up') : ''}</button>`;
  return `<div class="rail combined${expanded ? ' expanded' : ''}">
      ${own.map(s => item(s)).join('')}<span class="rail-break"></span>
      ${tools.filter(t => !t.foot).map(tool).join('')}
      <span class="nav-spacer"></span>${tools.filter(t => t.foot).map(tool).join('')}${more}
    </div>`;
}
