// Update a drawn screen in place. Elements that did not change are left
// alone, so live data never moves the scroll position, the keyboard focus or
// a text selection. [data-keep] marks what another script fills in.
export function morph(target, html) {
  const next = document.createElement('template');
  next.innerHTML = html;
  children(target, next.content);
}

function children(from, to) {
  const old = [...from.childNodes].filter(n => n.id !== 'notice');
  const keyed = new Map(old.filter(n => n.dataset?.part).map(n => [n.dataset.part, n]));
  let place = 0;
  for (const node of [...to.childNodes]) {
    const part = node.dataset?.part;
    let match = part ? keyed.get(part) : old.slice(place).find(n => !n.dataset?.part);
    if (match && (match.nodeType !== node.nodeType || match.nodeName !== node.nodeName)) match = undefined;
    if (!match) {
      from.insertBefore(node, old[place] ?? null);
      continue;
    }
    const at = old.indexOf(match);
    if (at !== place) {
      from.insertBefore(match, old[place]);
      old.splice(at, 1);
      old.splice(place, 0, match);
    }
    place++;
    if (match.nodeType !== 1) {
      if (match.nodeValue !== node.nodeValue) match.nodeValue = node.nodeValue;
      continue;
    }
    if (match.hasAttribute('data-keep')) continue;
    for (const { name } of [...match.attributes]) if (!node.hasAttribute(name)) match.removeAttribute(name);
    for (const { name, value } of node.attributes) if (match.getAttribute(name) !== value) match.setAttribute(name, value);
    children(match, node);
  }
  for (const node of old.slice(place)) node.remove();
}
