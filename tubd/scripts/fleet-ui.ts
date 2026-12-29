// Fleet's pages as files an app serves from its own copy: Tubs Desktop
// (desktop/tools/assets.mjs) and dash.tubs.dev (shebang-services). They are
// web/fleet as it is, and beside it the parts of the dashboard it is drawn
// with: its type, frame, buttons, overview, water and icons.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const web = new URL('../web/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, web));
const words = (name: string) => read(name).toString('utf8');

// What the frame and the pages draw. An app adds the icons of its own pages.
const ICONS = `arrow-down arrow-left arrow-right arrow-up-right boxes check chevron-down chevron-right chevron-up circle-alert cloud-off
  compass cpu ellipsis external-link globe hard-drive history info key-round layers layout-grid list lock-keyhole memory-stick plus power
  play radio refresh-cw search server settings ship square x laptop monitor house code-xml rocket gamepad-2 coffee`.split(/\s+/);

function section(css: string, start: string, stop: string) {
  const from = css.indexOf(start), to = css.indexOf(stop, from);
  if (from < 0 || to < 0) throw Error('Check the dashboard CSS around ' + start);
  return css.slice(from, to);
}

/** Every file by its path, given the folder of the Lucide icon library. */
export function fleetUI(lucide = path.join(import.meta.dirname, '../node_modules/lucide-static')) {
  const files = new Map<string, string | Buffer>();
  for (const name of readdirSync(new URL('fleet/', web)).filter(f => /\.(js|css)$/.test(f)).sort()) files.set('fleet/' + name, read('fleet/' + name));
  for (const name of ['pressure.js', 'tide.js', 'tubbie.js']) files.set(name, read(name));
  for (const name of ['brands/sailor-hat.svg', 'brands/dots-12.svg', 'brands/dots-25.svg', 'brands/dots-50.svg', 'brands/dots-75.svg',
    'fonts/Archivo-latin.woff2', 'fonts/OFL.txt']) files.set(path.basename(name), read(name));
  for (const name of ICONS) files.set(name + '.svg', readFileSync(path.join(lucide, 'icons', name + '.svg')));
  files.set('lucide-LICENSE', readFileSync(path.join(lucide, 'LICENSE')));

  // The live scene of the overview: Tubbie, the cap and room for the water.
  const scene = words('index.html').match(/<div class="tide-sea">[\s\S]*?<svg id="water"[^>]*><\/svg>\s*<\/div>/);
  if (!scene) throw Error('Check the scene in index.html');
  files.set('scene.js', 'export const sea = ' + JSON.stringify(scene[0].replace(/<!--[\s\S]*?-->/g, '').replace(/>\s+</g, '><')) + ';\n');
  // Every drawing an app can choose, so apps look the same here as on the machine.
  const drawings: Record<string, string> = {};
  for (const file of readdirSync(path.join(lucide, 'icons')).filter(f => f.endsWith('.svg')).sort())
    drawings[file.slice(0, -4)] = readFileSync(path.join(lucide, 'icons', file), 'utf8')
      .replace(/^[\s\S]*?<svg[^>]*>|<\/svg>\s*$/g, '').replace(/>\s+</g, '><').trim();
  files.set('drawings.js', 'export const drawings = ' + JSON.stringify(drawings) + ';\n');

  const style = words('style.css'), tide = words('tide.css');
  // The grain of the panels, as a file. Neither app allows data: images.
  const grain = tide.match(/url\("data:image\/svg\+xml,([^"]+)"\)/);
  if (!grain) throw Error('Check the grain in tide.css');
  files.set('grain.svg', decodeURIComponent(grain[1]!));
  files.set('tubs.css', [
    section(style, '@font-face', '.icon-loader').replace('/fonts/', ''),
    section(style, '.btn {', '.btn[aria-busy='),
    section(tide, '.workspace {', '\n.overview {'),
    section(tide, '  .wordmark {', '  .round,').replace('/brands/', ''),
    // The overview itself, with its sea, reading, resource cards and services.
    (section(tide, '@scope (.tide) {', '\n}\n') + '\n}\n').replace(grain[0], 'url(grain.svg)').replaceAll('/brands/', ''),
    section(tide, '.service-total {', '.tide-summary {').replaceAll('/brands/', ''),
    section(tide, '/* ==== Light', '/* ---- Settings: a menu'),
  ].join('\n'));
  return files;
}
