"""The installed app's icons, from site/icon.html's renders.

site/icon.html (open it from serve.py) renders an uma mid-dance next to the jukebox on the stage's
pink wash and saves site/thumbs/_icon-art.webp (framed for a plain icon) and, with
?half=1.05&out=_icon-art-maskable, a wider one that keeps everything inside an adaptive icon's
safe zone. This adds a few music notes over the jukebox, from the page's own note sprites
(site/props/jukebox_notes_outline.png), and writes:

  site/icons/app-192.png, app-512.png   rounded square ("any", app.webmanifest)
  site/icons/app-maskable-512.png       full bleed, for Android's masks ("maskable")
  site/icons/app-180.png                full bleed, iOS's home screen (apple-touch-icon; iOS rounds it)

then deletes the two renders, so they never ship in thumbs/.
Run: tools/.venv/Scripts/python tools/app_icon.py
"""
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
OUTLINE = "#ff5fa8"  # the page's pink note colour (NOTE_COLORS in index.html)

# Each note: sheet frame (0-2), centre (as a share of the side, in the plain icon's framing), size, tilt.
NOTES = [(0, (0.16, 0.20), 0.20, -12), (1, (0.36, 0.11), 0.15, 8), (2, (0.30, 0.31), 0.11, -6)]


def frame(sheet: Image.Image, i: int) -> Image.Image:
    half = sheet.width // 2
    x, y = (i % 2) * half, (0 if i < 2 else 1) * half
    return sheet.crop((x, y, x + half, y + half))


def tinted(alpha: Image.Image, colour: str) -> Image.Image:
    out = Image.new("RGBA", alpha.size, colour)
    out.putalpha(alpha)
    return out


def add_notes(art: Image.Image, zoom: float) -> Image.Image:
    """Notes over the jukebox. zoom < 1 for a wider framing: the scene is smaller, about the middle."""
    # The outline sheet is each note's whole silhouette: solid pink, which reads better at icon size
    # than the page's pale fill inside it.
    outline = Image.open(SITE / "props/jukebox_notes_outline.png").convert("RGBA")
    out = art.convert("RGBA")
    side = out.width
    for i, (cx, cy), size, tilt in NOTES:
        px = round(side * size * zoom)
        note = tinted(frame(outline, i).getchannel("A").resize((px, px), Image.LANCZOS), OUTLINE)
        note = note.rotate(tilt, Image.BICUBIC, expand=True)
        # A soft white glow behind it, so it lifts off the wash as on the page.
        glow = note.getchannel("A").filter(ImageFilter.MaxFilter(9)).filter(ImageFilter.GaussianBlur(px * 0.04))
        glow = tinted(glow.point(lambda v: v * 0.7), "#ffffff")
        x = round(side * (0.5 + (cx - 0.5) * zoom) - note.width / 2)
        y = round(side * (0.5 + (cy - 0.5) * zoom) - note.height / 2)
        out.alpha_composite(glow, (x, y))
        out.alpha_composite(note, (x, y))
    return out


def rounded(img: Image.Image, radius: float = 0.2) -> Image.Image:
    """Rounded corners, drawn 4x over and scaled down so the edge is smooth."""
    big = img.width * 4
    mask = Image.new("L", (big, big))
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, big - 1, big - 1), round(big * radius), fill=255)
    out = img.copy()
    out.putalpha(ImageChops.multiply(img.getchannel("A"), mask.resize(img.size, Image.LANCZOS)))
    return out


def main() -> None:
    plain_src, mask_src = SITE / "thumbs/_icon-art.webp", SITE / "thumbs/_icon-art-maskable.webp"
    plain = add_notes(Image.open(plain_src), 1)
    maskable = add_notes(Image.open(mask_src), 0.8 / 1.05)  # the same notes, where the wider framing puts the jukebox
    icons = SITE / "icons"
    for px in (192, 512):
        rounded(plain.resize((px, px), Image.LANCZOS)).save(icons / f"app-{px}.png", optimize=True)
    maskable.resize((512, 512), Image.LANCZOS).convert("RGB").save(icons / "app-maskable-512.png", optimize=True)
    plain.resize((180, 180), Image.LANCZOS).convert("RGB").save(icons / "app-180.png", optimize=True)
    for f in (plain_src, mask_src):
        f.unlink()
    print("icons/app-192.png, app-512.png, app-maskable-512.png, app-180.png")


if __name__ == "__main__":
    main()
