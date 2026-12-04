// Tub icons. A tub names one in tub.yaml: an icon from the public library
// (Lucide, lucide.dev/icons, ISC licence), or an image file of its own in
// the tub folder. `color` tints it.
import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ICON_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const ICON_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
export const ICON_MAX_BYTES = 512 * 1024;
/** Image files a tub can use as its icon, by extension. */
export const ICON_TYPES: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};
/** The file tubd writes when an icon image is uploaded. */
export const UPLOADED_ICON = 'tub-icon';

/** Whether tub.yaml's `icon` names a file in the tub (it has an extension) and not a library icon. */
export const isIconFile = (icon: string): boolean => path.extname(icon).toLowerCase() in ICON_TYPES;

export class IconLibrary {
  readonly name = 'lucide';
  readonly url = 'https://lucide.dev/icons';
  private readonly names: Set<string>;
  private readonly dir: string;

  private constructor(dir: string, names: string[]) {
    this.dir = dir;
    this.names = new Set(names);
  }

  /** The image carries the icons in ./icons; a checkout has them in node_modules. An empty library if neither. */
  static async load(): Promise<IconLibrary> {
    const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
    for (const dir of [path.join(root, 'icons'), path.join(root, 'node_modules', 'lucide-static', 'icons')]) {
      if (!existsSync(dir)) continue;
      const names = (await readdir(dir)).filter((f) => f.endsWith('.svg')).map((f) => f.slice(0, -4)).sort();
      return new IconLibrary(dir, names);
    }
    return new IconLibrary('', []);
  }

  has(name: string): boolean {
    return this.names.has(name);
  }

  list(): string[] {
    return [...this.names];
  }

  read(name: string): Promise<Buffer> {
    return readFile(path.join(this.dir, `${name}.svg`));
  }

  /** A few names close to one that is not in the library. */
  suggest(name: string): string[] {
    const parts = name.split('-').filter((p) => p.length > 2);
    return this.list().filter((n) => n.includes(name) || parts.some((p) => n.split('-').includes(p))).slice(0, 6);
  }
}
