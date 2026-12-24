"""Image preparation: fix phone-photo rotation and resize to the size Claude sees,
so the pixel boxes Claude returns can be mapped back to the original image."""
from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageOps

# Claude 4.7+ (Opus 5.5) high-resolution tier.
HIGH_RES = (2576, 4784)
# Older, smaller vision limits (kept for reference).
STANDARD = (1568, 1568)

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff"}


def resized_size(width: int, height: int, max_edge: int, max_tokens: int) -> tuple[int, int]:
    """The size Claude resizes an image to (from Anthropic's vision-coordinates guide)."""

    def fits(w: int, h: int) -> bool:
        return (
            math.ceil(w / 28) * 28 <= max_edge
            and math.ceil(h / 28) * 28 <= max_edge
            and math.ceil(w / 28) * math.ceil(h / 28) <= max_tokens
        )

    if fits(width, height):
        return width, height
    if height > width:
        h, w = resized_size(height, width, max_edge, max_tokens)
        return w, h
    aspect = width / height
    lo, hi = 1, width
    while lo + 1 < hi:
        mid = (lo + hi) // 2
        if fits(mid, max(round(mid / aspect), 1)):
            lo = mid
        else:
            hi = mid
    return lo, max(round(lo / aspect), 1)


def load_upright(path: Path) -> Image.Image:
    """Open an image with EXIF rotation applied, as RGB."""
    img = Image.open(path)
    img = ImageOps.exif_transpose(img)
    return img.convert("RGB")


def prepare_for_claude(path: Path, out_path: Path, tier: tuple[int, int]) -> tuple[tuple[int, int], tuple[int, int]]:
    """Write a JPEG at the size Claude will process. Returns (original_size, sent_size)."""
    img = load_upright(path)
    orig = img.size
    sent = resized_size(orig[0], orig[1], *tier)
    if sent != orig:
        img = img.resize(sent, Image.LANCZOS)
    img.save(out_path, "JPEG", quality=92)
    return orig, sent


def scale_box(box: list[float], sent: tuple[int, int], orig: tuple[int, int]) -> list[int]:
    """Map [x1, y1, x2, y2] from the sent image back to the original, clamped and ordered."""
    sw, sh = sent
    ow, oh = orig
    x1, y1, x2, y2 = box
    x1, x2 = sorted((min(max(x1, 0), sw), min(max(x2, 0), sw)))
    y1, y2 = sorted((min(max(y1, 0), sh), min(max(y2, 0), sh)))
    return [
        round(x1 * ow / sw),
        round(y1 * oh / sh),
        round(x2 * ow / sw),
        round(y2 * oh / sh),
    ]
