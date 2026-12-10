"""Draws site/share-card-bg.png, the backdrop of the small picture a share link's embed shows
(Discord, X and the like): the og-image's pink wash and outlined notes, with room in the middle
for the uma. share.php puts her outfit's thumbnail on it for each link (see SHARE_CARD there),
so run this again only to change the look, and then bump CARD_VERSION in share.php.

    python tools/share_card.py [outfit thumbnail]   # with a thumbnail, also writes a preview
"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageFont

SITE = Path(__file__).resolve().parent.parent / "site"
SIZE = 400
TOP, BOTTOM = (255, 246, 249), (255, 227, 239)  # the og-image's wash
PINK, FILL = (232, 92, 154), (255, 236, 244)
# The uma's box, as share.php places her: the 300x400 thumbnail scaled to this height, centred.
UMA_HEIGHT, UMA_BOTTOM = 372, 396
NOTES = [("♫", 64, 34, 70, -8), ("♩", 72, 300, 26, 6), ("♪", 40, 44, 236, -10), ("♪", 34, 330, 250, 8), ("♩", 26, 70, 330, 0)]


def backdrop():
    img = Image.new("RGB", (SIZE, SIZE))
    px = img.load()
    for y in range(SIZE):
        t = y / (SIZE - 1)
        row = tuple(round(a + (b - a) * t) for a, b in zip(TOP, BOTTOM))
        for x in range(SIZE):
            px[x, y] = row
    img = img.convert("RGBA")
    font = "C:/Windows/Fonts/seguisym.ttf"
    for glyph, size, x, y, angle in NOTES:
        layer = Image.new("RGBA", (size * 2, size * 2))
        ImageDraw.Draw(layer).text((size // 2, size // 4), glyph, font=ImageFont.truetype(font, size),
                                   fill=FILL, stroke_width=max(2, size // 22), stroke_fill=PINK)
        layer = layer.rotate(angle, resample=Image.BICUBIC)
        img.alpha_composite(layer, (x - size // 2, y - size // 4))
    # A soft shadow where she stands.
    shadow = Image.new("RGBA", (SIZE, SIZE))
    ImageDraw.Draw(shadow).ellipse((SIZE / 2 - 70, UMA_BOTTOM - 16, SIZE / 2 + 70, UMA_BOTTOM + 2), fill=(200, 120, 160, 70))
    img.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(6)))
    return img


bg = backdrop()
bg.convert("RGB").save(SITE / "share-card-bg.png", optimize=True)
print("wrote", SITE / "share-card-bg.png")
if len(sys.argv) > 1:
    uma = Image.open(sys.argv[1]).convert("RGBA")
    w = round(uma.width * UMA_HEIGHT / uma.height)
    uma = uma.resize((w, UMA_HEIGHT), Image.LANCZOS)
    bg.alpha_composite(uma, ((SIZE - w) // 2, UMA_BOTTOM - UMA_HEIGHT))
    out = Path(sys.argv[2] if len(sys.argv) > 2 else "share-card-preview.png")
    bg.convert("RGB").save(out)
    bg.convert("RGB").resize((80, 80), Image.LANCZOS).save(out.with_name(out.stem + "-80.png"))
    print("wrote", out)
