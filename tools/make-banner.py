#!/usr/bin/env python3
"""Make a map banner in the same style as public/img/maps/*.png.

535x157, slanted left/right edges with transparent corners, dark bar along the
bottom and the map name right-aligned. The original banners use Horyzen
(LyonsType, CC BY-NC-SA 4.0): put Horyzen.ttf in tools/fonts/ and it is used
automatically; otherwise Exo 2 Light (SIL OFL, bundled) is the stand-in.

Usage:
  python3 tools/make-banner.py SCREENSHOT "Map Name" [--focus 0.5] [--font FILE.ttf] [-o OUT.png]

--focus picks which part of the screenshot is kept when cropping vertically
(0 = top, 0.5 = middle, 1 = bottom). Requires Pillow (pip install pillow).
"""
import argparse
import os
import re

from PIL import Image, ImageDraw, ImageFont

W, H = 535, 157
SLANT = 42            # horizontal offset of the slanted edges (top-left starts at x=42)
BAR_TOP = 113         # dark name bar from here to the bottom
BAR_ALPHA = 120       # 0-255 darkness of the bar
TEXT_RIGHT = 445      # right edge of the map name
CAP_HEIGHT = 28       # pixel height of capital letters
TEXT_BASELINE = 148

HERE = os.path.dirname(os.path.abspath(__file__))
FONTS = os.path.join(HERE, 'fonts')
FONT = next((os.path.join(FONTS, f) for f in sorted(os.listdir(FONTS))
             if f.lower().startswith('horyzen') and f.lower().endswith(('.ttf', '.otf'))
             and 'bold' not in f.lower() and 'mono' not in f.lower()),
            os.path.join(FONTS, 'Exo2-Light.ttf'))


def cover(img, focus):
    """Scale and crop to exactly W x H, keeping the area around `focus` vertically."""
    scale = max(W / img.width, H / img.height)
    img = img.resize((round(img.width * scale), round(img.height * scale)), Image.LANCZOS)
    x = (img.width - W) // 2
    y = round((img.height - H) * focus)
    return img.crop((x, y, x + W, y + H))


def slanted_mask():
    ss = 4  # supersample for smooth edges
    m = Image.new('L', (W * ss, H * ss), 0)
    ImageDraw.Draw(m).polygon(
        [(SLANT * ss, 0), (W * ss, 0), ((W - SLANT) * ss, H * ss), (0, H * ss)], fill=255)
    return m.resize((W, H), Image.LANCZOS)


def font_for_cap_height(px, path):
    size = px
    while True:
        f = ImageFont.truetype(path, size)
        top, bottom = f.getbbox('H')[1], f.getbbox('H')[3]
        if bottom - top >= px:
            return f
        size += 1


def make(src, name, focus, font=FONT):
    img = cover(Image.open(src).convert('RGB'), focus).convert('RGBA')
    bar = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(bar).rectangle([0, BAR_TOP, W, H], fill=(0, 0, 0, BAR_ALPHA))
    img.alpha_composite(bar)
    f = font_for_cap_height(CAP_HEIGHT, font)
    d = ImageDraw.Draw(img)
    d.text((TEXT_RIGHT, TEXT_BASELINE), name, font=f, fill=(255, 255, 255, 255), anchor='rs')
    img.putalpha(slanted_mask())
    return img


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('screenshot')
    ap.add_argument('name')
    ap.add_argument('--focus', type=float, default=0.5)
    ap.add_argument('--font', default=FONT, help='font file (default: %(default)s)')
    ap.add_argument('-o', '--out')
    a = ap.parse_args()
    slug = re.sub(r'[^a-z0-9]+', '-', a.name.lower()).strip('-')
    out = a.out or os.path.join(HERE, '..', 'public', 'img', 'maps', f'{slug}.png')
    make(a.screenshot, a.name, a.focus, a.font).save(out)
    print(f'wrote {os.path.normpath(out)} (font: {os.path.basename(a.font)})')


if __name__ == '__main__':
    main()
