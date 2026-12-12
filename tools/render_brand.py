#!/usr/bin/env python3
"""Render the Watcher brand PNGs (Home Assistant's eight, plus the four sizes in `assets/`) from the source icon.

Home Assistant serves `custom_components/watcher/brand/*.png` for a custom integration
(see skill notes: core's `brands` component, `_serve_from_custom_integration`).

- icon: the Watcher tile itself (an eye whose iris is a camera lens), cut to a crisp rounded square
  (the source is a full-bleed tile with black corners; they are cut off) with transparent corners.
- assets/watcher-icon-{128,256,512,1024}.png: the same tile at full size, no padding.
- logo: the tile + the "Watcher" wordmark in Inter SemiBold (tools/fonts, SIL OFL).
  `logo*` uses dark ink for HA's light theme, `dark_logo*` light ink for the dark theme.
  The tile is dark purple with light shapes, so it reads on both themes; the dark variants add a thin
  lavender rim so the tile keeps its edge on a dark header.

    python tools/render_brand.py
"""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "assets" / "watcher-icon-source.png"
FONT = ROOT / "tools" / "fonts" / "Inter-SemiBold.ttf"
OUTPUT = ROOT / "custom_components" / "watcher" / "brand"

INK_LIGHT_THEME = (23, 19, 31, 255)   # Rosé Pine role "ink" (light)
INK_DARK_THEME = (242, 239, 246, 255)  # Rosé Pine role "ink" (dark)
RIM = (167, 155, 245, 255)  # Lucent accent (lavender), the rim of the dark-theme variants
CORNER = 0.22  # corner radius as a share of the tile width (measured on the artwork: 225 px of 1024)


def tile() -> Image.Image:
    """The solid tile, cropped to its edges, with a clean rounded-square alpha mask."""
    src = Image.open(SOURCE).convert("RGBA")
    solid = src.getchannel("A").point(lambda a: 255 if a > 235 else 0)
    box = solid.getbbox()
    if box is None:
        raise SystemExit(f"{SOURCE} has no opaque tile")
    left, top, right, bottom = box
    side = max(right - left, bottom - top)
    cx, cy = (left + right) // 2, (top + bottom) // 2
    crop = src.crop((cx - side // 2, cy - side // 2, cx - side // 2 + side, cy - side // 2 + side))
    scale = 4  # supersample the mask so the corners are smooth
    mask = Image.new("L", (side * scale, side * scale), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, side * scale - 1, side * scale - 1),
                                           radius=int(side * scale * CORNER), fill=255)
    mask = mask.resize((side, side), Image.LANCZOS)
    crop.putalpha(ImageChops.multiply(crop.getchannel("A"), mask))
    return crop


def icon(base: Image.Image, size: int, rim: bool = False) -> Image.Image:
    """The tile on a transparent square. `rim` adds a thin lavender outline so the dark tile keeps its edge on a dark header."""
    pad = round(size * 0.04)
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    inner = size - 2 * pad
    canvas.alpha_composite(base.resize((inner, inner), Image.LANCZOS), (pad, pad))
    if rim:
        scale = 4
        ring = Image.new("L", (inner * scale, inner * scale), 0)
        width = max(1, round(inner * scale * 0.012))
        ImageDraw.Draw(ring).rounded_rectangle((0, 0, inner * scale - 1, inner * scale - 1), radius=int(inner * scale * CORNER), outline=255, width=width)
        ring = ring.resize((inner, inner), Image.LANCZOS).point(lambda v: v * 170 // 255)
        layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        layer.paste(Image.new("RGBA", (inner, inner), RIM), (pad, pad), ring)
        canvas.alpha_composite(layer)
    return canvas


def logo(base: Image.Image, height: int, ink: tuple[int, int, int, int], rim: bool = False) -> Image.Image:
    font = ImageFont.truetype(str(FONT), round(height * 0.50))
    word = "Watcher"
    l, t, r, b = font.getbbox(word)
    gap = round(height * 0.22)
    width = height + gap + (r - l) + round(height * 0.06)
    canvas = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    canvas.alpha_composite(icon(base, height, rim), (0, 0))
    draw = ImageDraw.Draw(canvas)
    # Optical centre: the word has no descenders, so centre its ink (top of the "h" to the baseline), not the full glyph box.
    ink_top, ink_bottom = t, b
    y = (height - (ink_bottom - ink_top)) // 2 - ink_top
    draw.text((height + gap - l, y), word, font=font, fill=ink)
    return canvas


def main() -> None:
    OUTPUT.mkdir(parents=True, exist_ok=True)
    base = tile()
    for suffix, scale in (("", 1), ("@2x", 2)):
        mark = icon(base, 256 * scale)
        mark.save(OUTPUT / f"icon{suffix}.png", optimize=True)
        icon(base, 256 * scale, rim=True).save(OUTPUT / f"dark_icon{suffix}.png", optimize=True)
        logo(base, 128 * scale, INK_LIGHT_THEME).save(OUTPUT / f"logo{suffix}.png", optimize=True)
        logo(base, 128 * scale, INK_DARK_THEME, rim=True).save(OUTPUT / f"dark_logo{suffix}.png", optimize=True)
    for size in (128, 256, 512, 1024):
        base.resize((size, size), Image.LANCZOS).save(ROOT / "assets" / f"watcher-icon-{size}.png", optimize=True)
    print(f"wrote 8 brand images to {OUTPUT.relative_to(ROOT)} and 4 icons to assets/")


if __name__ == "__main__":
    main()
