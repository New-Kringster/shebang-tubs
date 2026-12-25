import { stripTypeScriptTypes } from 'node:module';
import { localUI } from '../../tubd/src/remote-ui.ts';
import { stageServer } from './server-context.mjs';
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';

await stageServer('.runtime/server');
const dir = 'ui/assets/';
await mkdir(dir, { recursive: true });
for (const path of [
  '../brand/tubbie.png',
  '../brand/connect.svg',
  '../tubd/web/services-terms.js',
  '../tubd/web/desktop-tools.js',
  '../tubd/web/tide.js',
  '../tubd/web/pressure.js',
  '../tubd/web/brands/instance-hat.svg',
  '../tubd/web/fonts/Archivo-latin.woff2',
  '../tubd/web/fonts/OFL.txt',
  '../tubd/web/ocean/kelp.svg',
  '../tubd/web/ocean/coral-fan.svg',
  '../tubd/web/ocean/bubbles.svg',
]) {
  await copyFile(path, dir + path.split('/').pop());
}
await copyFile('node_modules/lucide-static/LICENSE', dir + 'lucide-LICENSE');
const names =
  'terminal house server server-plus server-cog code-xml settings-2 cloud cloud-check copy check plus arrow-left arrow-right arrow-up-right arrow-down chevron-down chevron-right refresh-cw folder-open folder-plus play upload key-round wifi radio trash-2 log-out user circle-check shield-check monitor laptop plug unplug boxes container ellipsis lock-keyhole shield-question clock-3 cloud-off circle-dashed layout-grid table-2 file-code-2 key power folder-down list-checks globe x circle-alert panels-top-left hard-drive circuit-board network list compass settings search chevron-up chevron-left history rocket gamepad-2 coffee download crown cable link-2 copy-check palette milestone hard-drive-download circle-help info external-link cpu memory-stick layers bell scroll-text square'.split(
    ' ',
  );
for (const name of names) {
  await copyFile('node_modules/lucide-static/icons/' + name + '.svg', dir + name + '.svg');
}
// Keep Tubbie's uniform matrix and hat aligned with the dashboard.
const source = await readFile('../tubd/web/index.html', 'utf8');
const body = (id) => source.match(new RegExp('<svg id="' + id + '"[^>]+>([\\s\\S]*?)</svg>'))[1];
await writeFile(
  dir + 'sailor.svg',
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 106 100">
<style>.worried,.brow,.drop{display:none}</style>${body('tubbie')}${body('cap')}</svg>`,
);
// The live scene of the overview: Tubbie, the cap and room for the water.
const swimmers = source.match(/<div class="tide-sea">[\s\S]*?<svg id="water"[^>]*><\/svg>\s*<\/div>/)[0].replace(/<!--[\s\S]*?-->/g, '').replace(/>\s+</g, '><');
await writeFile(dir + 'scene.js', 'export const sea = ' + JSON.stringify(swimmers) + ';\n');
// Every drawing an app can choose, so apps look the same here as on the machine.
const drawings = {};
for (const file of (await readdir('node_modules/lucide-static/icons')).filter(f => f.endsWith('.svg')).sort())
  drawings[file.slice(0, -4)] = (await readFile('node_modules/lucide-static/icons/' + file, 'utf8'))
    .replace(/^[\s\S]*?<svg[^>]*>|<\/svg>\s*$/g, '').replace(/>\s+</g, '><').trim();
await writeFile(dir + 'drawings.js', 'export const drawings = ' + JSON.stringify(drawings) + ';\n');

// Ship the same frame, type, navigation, buttons and hat as the dashboard.
// The complete dashboard already ships in the staged server. Use its asset
// loader in Electron too, including the mesh module paths and security headers.
await writeFile(dir + 'web.mjs', stripTypeScriptTypes(await readFile('../tubd/src/web.ts', 'utf8')));
// Manual approval normally comes from a server template. Package the same
// template and its static artwork so only the connection status is needed.
await writeFile(dir + 'remote-ui.js', 'export const localUI = () => (' + JSON.stringify(localUI()) + ');\n');
const approval = stripTypeScriptTypes(await readFile('../tubd/src/remote-page.ts', 'utf8'));
await writeFile(dir + 'remote-page.mjs', approval.replace('./remote-ui.ts', './remote-ui.js'));
const style = await readFile('../tubd/web/style.css', 'utf8');
const tide = await readFile('../tubd/web/tide.css', 'utf8');
function section(css, start, stop) {
  const from = css.indexOf(start);
  const to = css.indexOf(stop, from);
  if (from < 0 || to < 0) throw Error('Check the dashboard CSS around ' + start);
  return css.slice(from, to);
}
await copyFile('../tubd/web/brands/sailor-hat.svg', dir + 'sailor-hat.svg');
// The grain of the panels, as a file. The window's policy has no data: images.
const grain = tide.match(/url\("data:image\/svg\+xml,([^"]+)"\)/);
await writeFile(dir + 'grain.svg', decodeURIComponent(grain[1]));
await writeFile(
  dir + 'tubs.css',
  [
    section(style, '@font-face', '.icon-loader').replace('/fonts/', ''),
    section(style, '.btn {', '.btn[aria-busy='),
    section(tide, '.workspace {', '\n.overview {'),
    section(tide, '  .wordmark {', '  .round,').replace('/brands/', ''),
    // The overview itself, with its sea, reading, resource cards and services.
    (section(tide, '@scope (.tide) {', '\n}\n') + '\n}\n').replace(grain[0], 'url(grain.svg)').replaceAll('/brands/', ''),
    section(tide, '.service-total {', '.tide-summary {'),
    section(tide, '/* ==== Light', '/* ---- Settings: a menu'),
  ].join('\n'),
);

// Share Tubs' CSP-compatible web terminal and its license.
const terminal = dir + 'vendor/xterm/';
await mkdir(terminal, { recursive: true });
for (const file of ['xterm.mjs', 'xterm.css', 'addon-fit.mjs', 'LICENSE'])
  await copyFile('../tubd/web/vendor/xterm/' + file, terminal + file);
const xterm = await readFile('../tubd/web/xterm-csp.js', 'utf8');
await writeFile(dir + 'xterm-csp.js', xterm.replace("'/vendor/xterm/xterm.css'", "'assets/vendor/xterm/xterm.css'"));
