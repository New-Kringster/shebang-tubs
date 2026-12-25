// The small owner pages use the shipped Tubs UI without loading the dashboard
// application, its credentials or its API. The portal snapshots this subset.
import { readFileSync } from 'node:fs';

const file = (name: string) => readFileSync(new URL('../web/' + name, import.meta.url));
function slice(text: string, start: string, end: string) {
  const from = text.indexOf(start), to = text.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error('Update the Tubs remote UI snapshot for ' + start);
  return text.slice(from, to);
}

export function tubsUI() {
  const styles = file('style.css').toString();
  const tide = file('tide.css').toString();
  const index = file('index.html').toString();
  const image = (name: string) => 'data:image/svg+xml;base64,' + file('brands/' + name + '.svg').toString('base64');
  const base = [
    slice(styles, '@font-face', '.mark-btn {'),
    slice(styles, '.brand {', '/* A label for icon-only controls'),
    slice(styles, '.brand-s {', '.brand-beta {'),
    slice(tide, '.workspace {', '\n.overview {'),
    slice(tide, '/* The two ends stay aligned', '/* End link preview */'),
    readFileSync(new URL('./remote-ui.css', import.meta.url), 'utf8'),
  ].join('\n').replace('/brands/sailor-hat.svg', image('sailor-hat'));
  // Same two registered SVGs as the Overview and setupRail in app.js.
  const sailor = slice(index, '<svg id="tubbie"', '</div>').trim();
  const brand = '<div class="brand"><span class="app-name app-shebang">shebang<span class="suffix">!</span></span>' +
    '<span class="brand-sub">tub<span class="brand-s">s</span></span></div>';
  const header = '<div class="setup-rail">' + brand + '<div class="setup-sea" aria-hidden="true">' + sailor + '</div></div>';
  // Remote Dashboard and the local owner page use the same consent dialog.
  // Only the owner page's name is filled on the server. Fleet uses textContent.
  const preview = `<div class="link-break" id="remote-route">
    <div class="link-end"><span><svg aria-hidden="true" viewBox="0 0 24 24" width="27" height="27" stroke="currentColor" stroke-width="2" fill="none">
      <rect x="2" y="3" width="20" height="7" rx="2"/><rect x="2" y="14" width="20" height="7" rx="2"/>
      <path d="M6 6.5h.01M6 17.5h.01" stroke-linecap="round"/></svg></span><b id="remote-name"></b></div>
    <span class="link-cut" aria-hidden="true"><i></i></span>
    <div class="link-end"><span><svg aria-hidden="true" viewBox="0 0 24 24" width="27" height="27" stroke="currentColor" stroke-width="2" fill="none">
      <path d="M17.5 19H9a7 7 0 1 1 6.7-9h1.8a4.5 4.5 0 1 1 0 9z"/></svg></span>Fleet</div>
  </div><p id="remote-effect">Remote sessions end. This machine stays visible in Fleet and your tubs keep running.</p>`;
  return { base, header, preview, hat: image('instance-hat'), shebang: image('shebang') };
}

let cached: { css: string; header: string; preview: string } | undefined;
export function localUI() {
  if (!cached) {
    const { base, header, preview } = tubsUI();
    const tide = file('tide.css').toString();
    const popups = slice(tide, '/* ---- Popups', '/* ---- Renaming') + slice(tide, '  --halo:', '}\n').replace(/^/, ':root {') + '}';
    const css = (base + popups).replace('/fonts/Archivo-latin.woff2', 'data:font/woff2;base64,' + file('fonts/Archivo-latin.woff2').toString('base64'));
    cached = { css, header, preview };
  }
  return cached;
}
