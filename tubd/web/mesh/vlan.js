// Keep the dashboard and the network editor on the same router palette.
const colors = ['#71bcff', '#c49aff', '#f4b65c', '#63d6b4', '#ed899b', '#8fcf74'];
export const vlanColors = { Blue: colors[0], Purple: colors[1], Amber: colors[2], Teal: colors[3],
  Rose: colors[4], Green: colors[5], Coral: '#ff9873', Pink: '#f598df' };

/** @param {unknown} color */
export const validColor = color => typeof color === 'string' && /^#[a-f0-9]{6}$/i.test(color);

/** @param {{name: string, color?: string, subnet?: string, address?: string}} network */
export function rackColor(network) {
  if (network.color && validColor(network.color)) return network.color;
  const octet = Number((network.subnet || network.address)?.split('.')[2]);
  if (Number.isInteger(octet) && octet >= 0) return colors[octet % colors.length];
  // Joined heads can omit the subnet and only report a VLAN name.
  let hash = 0;
  for (const ch of network.name) hash = (Math.imul(hash, 31) + ch.charCodeAt(0)) >>> 0;
  return colors[hash % colors.length];
}

/** Keep dark custom colors legible on charcoal backgrounds.
 * @param {string} color */
export function vlanInk(color) {
  const rgb = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  const light = rgb[0] * .213 + rgb[1] * .715 + rgb[2] * .072;
  if (light >= 155) return color;
  const mix = (155 - light) / (255 - light);
  return 'rgb(' + rgb.map(c => Math.round(c + (255 - c) * mix)).join(', ') + ')';
}


/**
 * Shared searchable picker for the network center and per-tub VLAN settings.
 * A move only updates the selection after confirmation and a fresh hub read.
 * @param {{label:string, initial?:string, choices:string[], vlanOnly:boolean,
 *   glyph:(name:string,size:number)=>Node, identity:(value:string)=>Node[],
 *   text:(value:string)=>string, keywords:(value:string)=>string,
 *   requestMove?:(value:string)=>void, changed?:()=>void}} options
 */
export function endpointPicker({ label, initial, choices, vlanOnly, glyph, identity, text, keywords, requestMove, changed }) {
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'endpoint-trigger';
  trigger.value = initial || '';
  trigger.setAttribute('aria-expanded', 'false');
  const search = document.createElement('input');
  search.type = 'search';
  search.className = 'endpoint-search';
  search.placeholder = vlanOnly ? 'Search by VLAN or subnet' : 'Search by name, type, VLAN or IP';
  search.setAttribute('aria-label', 'Search ' + label);
  const list = document.createElement('div');
  list.className = 'endpoint-list';
  const panel = document.createElement('div');
  panel.className = 'endpoint-menu';
  panel.popover = 'auto';
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', label);
  panel.append(search, list);
  const fieldEl = document.createElement('div');
  fieldEl.className = 'endpoint';
  fieldEl.append(trigger, panel);

  function paint() {
    trigger.setAttribute('aria-label', label + ' · ' + (trigger.value ? text(trigger.value) : 'Choose'));
    trigger.replaceChildren(...(trigger.value ? identity(trigger.value) : [glyph('search', 16), 'Choose']), glyph('chevron', 14));
  }
  function filter() {
    const query = search.value.trim().toLowerCase();
    const results = choices.filter(v => keywords(v).toLowerCase().includes(query));
    list.replaceChildren(...results.map(v => {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('aria-pressed', String(v === trigger.value));
      button.append(...identity(v));
      if (v === trigger.value) button.append(glyph('check', 15));
      button.onclick = () => {
        panel.hidePopover();
        trigger.focus({ preventScroll: true });
        if (requestMove) return requestMove(v);
        trigger.value = v;
        paint();
        changed?.();
        trigger.dispatchEvent(new Event('change', { bubbles: true }));
      };
      return button;
    }));
    if (!results.length) {
      const empty = document.createElement('p');
      empty.textContent = 'No matches';
      list.append(empty);
    }
    list.scrollTop = 0;
  }
  function place() {
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(innerWidth - 24, Math.max(vlanOnly ? 248 : 320, rect.width));
    const above = rect.top > innerHeight - rect.bottom && innerHeight - rect.bottom < 310;
    Object.assign(panel.style, {
      width: width + 'px', left: Math.max(12, Math.min(rect.left, innerWidth - width - 12)) + 'px',
      top: above ? 'auto' : rect.bottom + 6 + 'px', bottom: above ? innerHeight - rect.top + 6 + 'px' : 'auto',
      maxHeight: Math.min(340, (above ? rect.top : innerHeight - rect.bottom) - 18) + 'px',
    });
  }
  trigger.onclick = () => {
    search.value = '';
    filter();
    place();
    panel.showPopover();
    trigger.setAttribute('aria-expanded', 'true');
    search.focus({ preventScroll: true });
  };
  panel.ontoggle = () => {
    const open = panel.matches(':popover-open');
    trigger.setAttribute('aria-expanded', String(open));
    if (open) window.addEventListener('resize', place);
    else window.removeEventListener('resize', place);
  };
  search.oninput = filter;
  panel.onkeydown = e => {
    if (e.key === 'Escape') {
      e.preventDefault();
      panel.hidePopover();
      trigger.focus({ preventScroll: true });
    }
    if (e.key === 'Enter' && e.target === search) {
      e.preventDefault();
      list.querySelector('button')?.click();
    }
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      const target = e.target;
      if (!(target instanceof HTMLElement)) return;
      const next = target === search ? list.querySelector('button') :
        e.key === 'ArrowDown' ? target.nextElementSibling : target.previousElementSibling;
      (next instanceof HTMLElement ? next : search).focus();
    }
  };
  paint();
  return { el: fieldEl, trigger, get value() { return trigger.value; } };
}
