"""Shrinks the site's models (site/models/*.glb) by storing their textures as lossless WebP
(EXT_texture_webp) instead of PNG: about half the texture bytes, with exactly the same pixels.

    tools/.venv/Scripts/python tools/webp_models.py [model.glb ...]
        (no models: every one in site/models, site/tall and site/props/lib that still has a PNG texture)

build.mjs runs it, so a model that convert.py or mini.py has just written (with PNGs) is
converted at the next build or deploy. Models already converted are skipped after a quick look at
their header. Each texture is checked by decoding the WebP back and comparing every RGBA byte with
the PNG's; one that doesn't match (none have) stays a PNG. A model is replaced only once it's all
done, through a temporary file, so a stopped run leaves every model whole.

three.js's GLTFLoader reads EXT_texture_webp (every browser the site supports decodes WebP).
"""
import io
import json
import os
import struct
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from PIL import Image

SITE = Path(__file__).resolve().parent.parent / "site"
MODELS = SITE / "models"
EXT = "EXT_texture_webp"


def read_glb(path):
    b = path.read_bytes()
    magic, version, _ = struct.unpack("<4sII", b[:12])
    if magic != b"glTF" or version != 2:
        raise ValueError(f"{path.name}: not a glTF 2 binary")
    json_len, json_type = struct.unpack("<II", b[12:20])
    doc = json.loads(b[20:20 + json_len])
    rest = 20 + json_len
    binary = b""
    if rest < len(b):
        bin_len, bin_type = struct.unpack("<II", b[rest:rest + 8])
        binary = b[rest + 8:rest + 8 + bin_len]
    return doc, binary


def has_png(path):
    with open(path, "rb") as f:
        head = f.read(20)
        json_len = struct.unpack("<I", head[12:16])[0]
        doc = json.loads(f.read(json_len))
    return any(im.get("mimeType") == "image/png" for im in doc.get("images", []))


def write_glb(path, doc, binary):
    js = json.dumps(doc, separators=(",", ":"), ensure_ascii=False).encode()
    js += b" " * (-len(js) % 4)
    binary += b"\0" * (-len(binary) % 4)
    total = 12 + 8 + len(js) + (8 + len(binary) if binary else 0)
    tmp = path.with_suffix(".glb.tmp")
    with open(tmp, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, total))
        f.write(struct.pack("<II", len(js), 0x4E4F534A) + js)
        if binary:
            f.write(struct.pack("<II", len(binary), 0x004E4942) + binary)
    os.replace(tmp, path)


def to_webp(png):
    """Lossless WebP of a PNG, or None if it doesn't decode back to exactly the same RGBA."""
    img = Image.open(io.BytesIO(png))
    img.load()
    rgba = img.convert("RGBA")
    out = io.BytesIO()
    # exact: keep the colour under fully transparent pixels (texture filtering samples it)
    rgba.save(out, "WEBP", lossless=True, quality=100, method=6, exact=True)
    back = Image.open(io.BytesIO(out.getvalue())).convert("RGBA")
    if back.size != rgba.size or back.tobytes() != rgba.tobytes():
        return None
    return out.getvalue()


def convert(path):
    path = Path(path)
    doc, binary = read_glb(path)
    views = doc.get("bufferViews", [])
    images = doc.get("images", [])
    new_data = {}  # bufferView index -> its new bytes
    webp = set()   # image indices now WebP
    kept = 0
    for i, im in enumerate(images):
        if im.get("mimeType") != "image/png" or "bufferView" not in im:
            continue
        v = views[im["bufferView"]]
        start = v.get("byteOffset", 0)
        data = to_webp(binary[start:start + v["byteLength"]])
        if data is None:
            kept += 1
            continue
        new_data[im["bufferView"]] = data
        im["mimeType"] = "image/webp"
        webp.add(i)
    if not webp:
        return path.name, 0, 0, kept
    # The binary chunk again, every view in its old order, each 4-byte aligned.
    out = bytearray()
    for k, v in enumerate(views):
        start = v.get("byteOffset", 0)
        data = new_data.get(k, binary[start:start + v["byteLength"]])
        out += b"\0" * (-len(out) % 4)
        v["byteOffset"] = len(out)
        v["byteLength"] = len(data)
        out += data
    doc["buffers"][0]["byteLength"] = len(out)
    for t in doc.get("textures", []):
        if t.get("source") in webp:
            t.setdefault("extensions", {})[EXT] = {"source": t.pop("source")}
    for key in ("extensionsUsed", "extensionsRequired"):
        doc[key] = sorted(set(doc.get(key, [])) | {EXT})
    before = path.stat().st_size
    write_glb(path, doc, bytes(out))
    return path.name, before, path.stat().st_size, kept


def main():
    paths = [Path(p) for p in sys.argv[1:]] or sorted(p for d in (MODELS, SITE / "tall", SITE / "props" / "lib") for p in d.glob("*.glb") if has_png(p))
    if not paths:
        print("models: every texture is WebP already")
        return
    before = after = kept = 0
    with ProcessPoolExecutor() as pool:
        for i, (name, b, a, k) in enumerate(pool.map(convert, paths, chunksize=1), 1):
            before += b
            after += a
            kept += k
            print(f"[{i}/{len(paths)}] {name}: {b / 1e6:.2f} -> {a / 1e6:.2f} MB" + (f" ({k} kept as PNG)" if k else ""), flush=True)
    print(f"models: {len(paths)} converted, {before / 1e6:.0f} -> {after / 1e6:.0f} MB" + (f", {kept} textures kept as PNG" if kept else ""))


if __name__ == "__main__":
    main()
