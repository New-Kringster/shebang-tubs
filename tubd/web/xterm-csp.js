// @ts-check
// xterm.js under tubd's Content-Security-Policy. The policy refuses inline
// <style> elements and style attributes (as it should), and xterm makes both:
// a few <style> elements for its theme and cell sizes, and style attributes on
// some cells. Rather than loosen the policy, this sends each of xterm's
// <style> elements into a constructed stylesheet (document.adoptedStyleSheets,
// which the policy allows) and each style attribute through the CSSOM
// (element.style, also allowed). Loaded only when a terminal opens.

/** The constructed sheet behind each of xterm's <style> elements, so a closed terminal's sheets can go. */
const sheets = new Map();

let patched = false;
function patch() {
  if (patched) return;
  patched = true;
  const make = Document.prototype.createElement;
  /** @this {Document} @param {string} tag @param {ElementCreationOptions} [opts] */
  Document.prototype.createElement = function (tag, opts) {
    if (String(tag).toLowerCase() !== 'style') return make.call(this, tag, opts);
    const el = make.call(this, 'tubd-style');
    el.hidden = true;
    const sheet = new CSSStyleSheet();
    let text = '';
    Object.defineProperty(el, 'textContent', {
      get: () => text,
      set: (v) => {
        text = String(v ?? '');
        sheet.replaceSync(text);
      },
    });
    sheets.set(el, sheet);
    this.adoptedStyleSheets = [...this.adoptedStyleSheets, sheet];
    return el;
  };
  const setAttr = Element.prototype.setAttribute;
  /** @this {Element} @param {string} name @param {string} value */
  Element.prototype.setAttribute = function (name, value) {
    if (name.toLowerCase() === 'style' && this instanceof HTMLElement) {
      this.style.cssText = String(value);
      return;
    }
    setAttr.call(this, name, value);
  };
}

/** Drops the sheets of <style> elements that have left the page (a closed terminal's). */
export function pruneSheets() {
  for (const [el, sheet] of sheets) {
    if (el.isConnected) continue;
    sheets.delete(el);
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
  }
}

/** @type {Promise<{ Terminal: typeof import('./vendor/xterm/xterm.mjs').Terminal, FitAddon: typeof import('./vendor/xterm/addon-fit.mjs').FitAddon }> | undefined} */
let loading;

/** xterm.js and its fit addon, with its stylesheet linked, loaded once. */
export function loadXterm() {
  loading ??= (async () => {
    patch();
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = '/vendor/xterm/xterm.css';
    const linked = new Promise((resolve, reject) => {
      link.onload = resolve;
      link.onerror = () => reject(Error('No stylesheet for the terminal'));
    });
    document.head.append(link);
    try {
      const [x, f] = await Promise.all([import('./vendor/xterm/xterm.mjs'), import('./vendor/xterm/addon-fit.mjs'), linked]);
      return { Terminal: x.Terminal, FitAddon: f.FitAddon };
    } catch (err) {
      // The next terminal asks again.
      loading = undefined;
      link.remove();
      throw err;
    }
  })();
  return loading;
}
