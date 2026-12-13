// The shebang-tubs command line tool, packed into the image beside tubd
// (/opt/tubd/cli/shebang-tubs-<version>.tgz) and served openly at
// /cli/<version>.tgz, so an agent runs the copy that matches this instance with
// `npx -y <instance>/cli/<version>.tgz <command>`: nothing to install, no
// registry to reach but the instance itself. The address carries the version, so
// npx never keeps running an older copy after the instance updates.
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export type CliPackage = { version: string; file: string };

let found: CliPackage | null | undefined;

/** The packed tool in TUBD_CLI_DIR or the image's /opt/tubd/cli, if this build has one. */
export function cliPackage(dir = process.env.TUBD_CLI_DIR ?? path.join(here, '..', 'cli')): CliPackage | undefined {
  if (found !== undefined && !process.env.TUBD_CLI_DIR) return found ?? undefined;
  let pkg: CliPackage | null = null;
  if (existsSync(dir)) {
    for (const f of readdirSync(dir)) {
      const m = /^shebang-tubs-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\.tgz$/.exec(f);
      if (m) pkg = { version: m[1]!, file: path.join(dir, f) };
    }
  }
  found = pkg;
  return pkg ?? undefined;
}

/** How an agent runs the tool against the instance at base: its own copy, or the npm package when the build has none. */
export function cliCommand(base: string, pkg = cliPackage()): string {
  return pkg ? `npx -y ${base.replace(/\/+$/, '')}/cli/${pkg.version}.tgz` : 'npx -y shebang-tubs@latest';
}
