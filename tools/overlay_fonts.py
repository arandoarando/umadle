"""Cuts the fonts video.js draws its overlays' names and song titles with, so they read the same on
any machine: the home renderer's Chrome has no Japanese or emoji fonts, and drew them as boxes.

From tools/fonts/NotoSansJP.ttf and NotoColorEmoji.ttf (both SIL OFL, from github.com/google/fonts)
it keeps only the characters manifest.json's umas and songs use beyond plain Latin, and writes
site/fonts/overlay-jp.woff2 and overlay-emoji.woff2. build.mjs runs it after writing the manifest
and stamps the result's hash into video.js. Prints that hash (of both files together).
"""
import hashlib
import json
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

root = Path(__file__).resolve().parent.parent
src = root / "tools" / "fonts"
out = root / "site" / "fonts"
out.mkdir(exist_ok=True)

manifest = json.loads((root / "site" / "manifest.json").read_text(encoding="utf8"))
text = json.dumps(manifest, ensure_ascii=False) + "♪·–—…"
chars = sorted({ord(c) for c in text if ord(c) > 0xFF})


def cut(font_file, name, codepoints):
    cmap = TTFont(src / font_file, lazy=True).getBestCmap()
    keep = [c for c in codepoints if c in cmap]
    opts = subset.Options()
    opts.flavor = "woff2"
    opts.layout_features = ["*"]
    opts.name_IDs = ["*"]
    opts.notdef_outline = False
    font = subset.load_font(str(src / font_file), opts)
    if "SVG " in font:
        del font["SVG "]  # Chrome draws the colour emoji from COLR, not SVG
    sub = subset.Subsetter(opts)
    sub.populate(unicodes=keep)
    sub.subset(font)
    path = out / name
    subset.save_font(font, str(path), opts)
    return keep, path


emoji_keep, emoji = cut("NotoColorEmoji.ttf", "overlay-emoji.woff2", chars)
jp_keep, jp = cut("NotoSansJP.ttf", "overlay-jp.woff2", [c for c in chars if c not in emoji_keep])
missing = [chr(c) for c in chars if c >= 0x2000 and c not in jp_keep and c not in emoji_keep]  # (not Latin: the system has those)
if missing:
    print("No glyph for: " + "".join(missing), file=sys.stderr)
digest = hashlib.sha256(jp.read_bytes() + emoji.read_bytes()).hexdigest()[:8]
print(f"{len(jp_keep)} Japanese, {len(emoji_keep)} emoji glyphs "
      f"({jp.stat().st_size // 1024} + {emoji.stat().st_size // 1024} KB) -> site/fonts {digest}")
