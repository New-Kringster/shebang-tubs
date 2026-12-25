"""Sorts the app logos by the tile they need and writes web/logos.js.

Run from tubd/ after adding or changing a logo: python3 scripts/logo-backing.py
Needs Pillow. A logo that covers its square is a tile of its own; one that is
mostly near-white gets a dark tile; every other sits on white.
"""
import glob
import os
import re

from PIL import Image


def light(p):
    r, g, b = (v / 255 / 12.92 if v <= 10 else ((v / 255 + 0.055) / 1.055) ** 2.4 for v in p[:3])
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.72


full, pale = [], []
for f in sorted(glob.glob('web/template-icons/*.png')):
    img = Image.open(f).convert('RGBA')
    w, h = img.size
    pixels = list(img.getdata())
    seen = [p for p in pixels if p[3] > 128]
    edges = all(img.getpixel(q)[3] > 200 for q in [(w // 2, 1), (w // 2, h - 2), (1, h // 2), (w - 2, h // 2)])
    if edges and len(seen) / len(pixels) > 0.88:
        full.append(os.path.basename(f)[:-4])
    elif sum(map(light, seen)) / max(1, len(seen)) > 0.55:
        pale.append(os.path.basename(f)[:-4])


def lines(names):
    out, line = '', ' '
    for n in names:
        if len(line) + len(n) + 4 > 140:
            out, line = out + line + '\n', ' '
        line += f" '{n}',"
    return out + line + '\n'


js = open('web/logos.js').read()
for name, names in (('FULL', full), ('LIGHT', pale)):
    js = re.sub(rf'({name} = new Set\(\[\n).*?(\]\);)', lambda m: m[1] + lines(names) + m[2], js, flags=re.S)
open('web/logos.js', 'w').write(js)
print(f'{len(full)} fill their tile, {len(pale)} need a dark one')
