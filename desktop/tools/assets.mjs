import { stripTypeScriptTypes } from 'node:module';
import { localUI } from '../../tubd/src/remote-ui.ts';
import { fleetUI } from '../../tubd/scripts/fleet-ui.ts';
import { stageServer } from './server-context.mjs';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

await stageServer('.runtime/server');
const dir = 'ui/assets/';
await rm(dir, { recursive: true, force: true });
// Fleet's pages with the dashboard's own type, frame, buttons and water.
for (const [name, content] of fleetUI('node_modules/lucide-static')) {
  await mkdir(dirname(dir + name), { recursive: true });
  await writeFile(dir + name, content);
}
for (const path of [
  '../brand/tubbie.png',
  '../brand/connect.svg',
  '../tubd/web/services-terms.js',
  '../tubd/web/desktop-tools.js',
  '../tubd/web/brands/instance-hat.svg',
  '../tubd/web/brands/sailor.png',
  '../tubd/web/ocean/kelp.svg',
  '../tubd/web/ocean/coral-fan.svg',
  '../tubd/web/ocean/bubbles.svg',
]) {
  await copyFile(path, dir + path.split('/').pop());
}
// The icons of Desktop's own pages.
const names =
  'terminal house server server-plus server-cog code-xml settings-2 ship cloud cloud-check copy check plus arrow-left arrow-right arrow-up-right arrow-down chevron-down chevron-right refresh-cw folder-open folder-plus play upload key-round wifi radio trash-2 log-out user circle-check shield-check monitor laptop plug unplug boxes container ellipsis lock-keyhole shield-question clock-3 cloud-off circle-dashed layout-grid table-2 file-code-2 key power folder-down list-checks globe x circle-alert panels-top-left hard-drive circuit-board network list compass settings search chevron-up chevron-left history rocket gamepad-2 coffee download crown cable link-2 copy-check palette milestone hard-drive-download circle-help info external-link cpu memory-stick layers bell scroll-text square'.split(
    ' ',
  );
for (const name of names) {
  await copyFile('node_modules/lucide-static/icons/' + name + '.svg', dir + name + '.svg');
}

// The complete dashboard already ships in the staged server. Use its asset
// loader in Electron too, including the mesh module paths and security headers.
await writeFile(dir + 'web.mjs', stripTypeScriptTypes(await readFile('../tubd/src/web.ts', 'utf8')));
// Manual approval normally comes from a server template. Package the same
// template and its static artwork so only the connection status is needed.
await writeFile(dir + 'remote-ui.js', 'export const localUI = () => (' + JSON.stringify(localUI()) + ');\n');
const approval = stripTypeScriptTypes(await readFile('../tubd/src/remote-page.ts', 'utf8'));
await writeFile(dir + 'remote-page.mjs', approval.replace('./remote-ui.ts', './remote-ui.js'));

// Share Tubs' CSP-compatible web terminal and its license.
const terminal = dir + 'vendor/xterm/';
await mkdir(terminal, { recursive: true });
for (const file of ['xterm.mjs', 'xterm.css', 'addon-fit.mjs', 'LICENSE'])
  await copyFile('../tubd/web/vendor/xterm/' + file, terminal + file);
const xterm = await readFile('../tubd/web/xterm-csp.js', 'utf8');
await writeFile(dir + 'xterm-csp.js', xterm.replace("'/vendor/xterm/xterm.css'", "'assets/vendor/xterm/xterm.css'"));
