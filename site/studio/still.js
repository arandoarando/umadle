// Pictures out of pixels, for the export: PNG (as the browser makes it, packed tighter, or down to a few colours),
// JPG and WebP by the browser, and AVIF, which no browser's canvas makes: its AV1 encoder does the picture and the
// file round it is put together here.
import { paletteSampler } from "../gif.js?v=3fcf1e55";
import { clamp } from "./util.js?v=aacc31de";

export const STILLS = [["png", "PNG"], ["jpg", "JPG"], ["webp", "WebP"], ["avif", "AVIF"]];
const TYPE = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", avif: "image/avif" };

// source: a canvas. o: { type, quality (1 to 100), colours (0: all), tight, clear }.
export async function encodeStill(source, { type = "png", quality = 90, colours = 0, tight = false, clear = false } = {}) {
  const { width: w, height: h } = source;
  if (type === "avif") return avif(pixels(source), w, h, quality, clear);
  if (type === "png" && (tight || colours)) return png(pixels(source), w, h, { colours, clear });
  let from = source;
  if (type === "jpg" && clear) { from = new OffscreenCanvas(w, h); const g = from.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); g.drawImage(source, 0, 0); }
  const opts = { type: TYPE[type], quality: type === "png" ? undefined : clamp(quality, 1, 100) / 100 }, blob = from.convertToBlob ? await from.convertToBlob(opts) : await new Promise(r => from.toBlob(r, opts.type, opts.quality));
  if (!blob || blob.type !== opts.type) throw new Error(`This browser can't make ${type.toUpperCase()} pictures. Choose PNG.`);
  return blob;
}
function pixels(source) {
  let c = source;
  if (!source.getContext("2d")) { c = new OffscreenCanvas(source.width, source.height); c.getContext("2d", { willReadFrequently: true }).drawImage(source, 0, 0); }
  return c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
}

// --- PNG --------------------------------------------------------------------------------------------------
const CRC = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ c >>> 1 : c >>> 1; t[i] = c >>> 0; } return t; })();
export const crc32 = (...parts) => { let c = 0xffffffff; for (const d of parts) for (let i = 0; i < d.length; i++) c = CRC[(c ^ d[i]) & 255] ^ c >>> 8; return (c ^ 0xffffffff) >>> 0; };
const letters = s => Uint8Array.from(s, c => c.charCodeAt(0)), u32 = n => new Uint8Array([n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255]);
async function png(px, w, h, { colours, clear }) {
  const chunk = (name, data) => { const n = letters(name); return [u32(data.length), n, data, u32(crc32(n, data))]; };
  let raw, type, extra = [];
  if (colours) { // a palette, its colours mixed by a fixed pattern so soft shades don't band
    const pal = paletteSampler({ alpha: clear });
    pal.add(px);
    const { rgb, size, transparent, map } = pal.finish(colours);
    type = 3;
    raw = new Uint8Array((w + 1) * h);
    const k = 40 / Math.cbrt(colours);
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) {
      const d = (BAYER[(y & 3) << 2 | x & 3] - 0.5) * k, q = n => Math.min(255, Math.max(0, n + d)) >> 3;
      raw[y * (w + 1) + 1 + x] = clear && px[i + 3] < 128 ? transparent : map[q(px[i]) << 10 | q(px[i + 1]) << 5 | q(px[i + 2])];
    }
    extra = [...chunk("PLTE", rgb.slice(0, size * 3)), ...(clear ? chunk("tRNS", Uint8Array.from({ length: transparent + 1 }, (_, i) => i === transparent ? 0 : 255)) : [])];
  } else {
    // Each line is stored as differences, by whichever way comes out smallest.
    const n = clear ? 4 : 3, line = w * n, rows = new Uint8Array(line * (h + 1)), trial = [0, 1, 2, 3, 4].map(() => new Uint8Array(line));
    type = clear ? 6 : 2;
    for (let i = 0, o = line; i < px.length; i += 4) { rows[o++] = px[i]; rows[o++] = px[i + 1]; rows[o++] = px[i + 2]; if (n === 4) rows[o++] = px[i + 3]; }
    raw = new Uint8Array((line + 1) * h);
    for (let y = 0; y < h; y++) {
      const at = (y + 1) * line, up = y * line;
      let best = 0, least = Infinity;
      for (let f = 0; f < 5; f++) {
        const t = trial[f];
        let sum = 0;
        for (let i = 0; i < line; i++) {
          const x = rows[at + i], a = i >= n ? rows[at + i - n] : 0, b = rows[up + i], c = i >= n ? rows[up + i - n] : 0;
          let v = x;
          if (f === 1) v = x - a; else if (f === 2) v = x - b; else if (f === 3) v = x - ((a + b) >> 1); else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v = x - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
          v &= 255; t[i] = v; sum += v < 128 ? v : 256 - v;
        }
        if (sum < least) { least = sum; best = f; }
      }
      raw[y * (line + 1)] = best;
      raw.set(trial[best], y * (line + 1) + 1);
    }
  }
  const data = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  return new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), ...chunk("IHDR", new Uint8Array([...u32(w), ...u32(h), 8, type, 0, 0, 0])), ...chunk("sRGB", new Uint8Array([0])), ...extra, ...chunk("IDAT", data), ...chunk("IEND", new Uint8Array(0))], { type: "image/png" });
}
export const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(n => (n + 0.5) / 16);

// --- AVIF -------------------------------------------------------------------------------------------------
let avifOk = null;
export const canAvif = () => avifOk ??= (async () => { try { const c = new OffscreenCanvas(64, 64); c.getContext("2d").fillRect(0, 0, 64, 64); const b = await avif(pixels(c), 64, 64, 80, false); (await createImageBitmap(b)).close(); return true; } catch (e) { console.info("No AVIF here:", e?.message); return false; } })();
// Full-range YCbCr, every pixel's colour kept (4:4:4) where the encoder takes it, else one for each 2 x 2 (4:2:0).
function planes(px, w, h, full) {
  const n = w * h, cw = full ? w : w + 1 >> 1, ch = full ? h : h + 1 >> 1, out = new Uint8Array(n + cw * ch * 2), U = n, V = n + cw * ch;
  for (let i = 0, p = 0; i < n; i++, p += 4) out[i] = 0.299 * px[p] + 0.587 * px[p + 1] + 0.114 * px[p + 2] + 0.5;
  for (let y = 0, k = 0; y < ch; y++) for (let x = 0; x < cw; x++, k++) {
    let r, g, b;
    if (full) { const p = k * 4; r = px[p]; g = px[p + 1]; b = px[p + 2]; }
    else { const x0 = x * 2, y0 = y * 2, x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), a = (y0 * w + x0) * 4, c = (y0 * w + x1) * 4, d = (y1 * w + x0) * 4, e = (y1 * w + x1) * 4; r = (px[a] + px[c] + px[d] + px[e]) / 4; g = (px[a + 1] + px[c + 1] + px[d + 1] + px[e + 1]) / 4; b = (px[a + 2] + px[c + 2] + px[d + 2] + px[e + 2]) / 4; }
    out[U + k] = clamp(128.5 - 0.168736 * r - 0.331264 * g + 0.5 * b, 0, 255);
    out[V + k] = clamp(128.5 + 0.5 * r - 0.418688 * g - 0.081312 * b, 0, 255);
  }
  return out;
}
async function av1(data, w, h, full, q) { // one AV1 picture: its bytes, without the wrapper a video has
  const n = w * h, level = n <= 2228224 ? "08" : n <= 8912896 ? "13" : "19", codec = `av01.${full ? 1 : 0}.${level}${full ? "H" : "M"}.08`;
  const config = { codec, width: w, height: h, bitrateMode: "quantizer", latencyMode: "quality", hardwareAcceleration: "prefer-software" };
  if (!(await VideoEncoder.isConfigSupported(config)).supported) throw new Error("no AV1 encoder");
  let bytes = null, failed = null;
  const enc = new VideoEncoder({ output: chunk => { bytes ??= new Uint8Array(chunk.byteLength); if (bytes.length === chunk.byteLength) chunk.copyTo(bytes); }, error: e => { failed = e; } });
  enc.configure(config);
  const frame = new VideoFrame(data, { format: full ? "I444" : "I420", codedWidth: w, codedHeight: h, timestamp: 0, colorSpace: { primaries: "bt709", transfer: "iec61966-2-1", matrix: "smpte170m", fullRange: true } });
  enc.encode(frame, { keyFrame: true, av1: { quantizer: q } });
  frame.close();
  await enc.flush().catch(e => { failed ??= e; });
  if (enc.state !== "closed") enc.close();
  if (failed || !bytes) throw failed ?? new Error("the AV1 encoder gave nothing");
  // OBUs: the delimiter goes, and the sequence header says what the file's av1C box has to.
  const keep = [];
  let seq = null;
  for (let i = 0; i < bytes.length;) {
    const type = bytes[i] >> 3 & 15, ext = bytes[i] >> 2 & 1, sized = bytes[i] >> 1 & 1;
    let at = i + 1 + ext, size = 0;
    if (sized) for (let s = 0; ; s += 7) { const b = bytes[at++]; size |= (b & 127) << s; if (!(b & 128)) break; } else size = bytes.length - at;
    if (type === 1) seq = bytes.subarray(at, at + size);
    if (type !== 2) keep.push(bytes.subarray(i, at + size));
    i = at + size;
  }
  let bit = 0;
  const read = k => { let v = 0; while (k--) { v = v << 1 | seq[bit >> 3] >> 7 - (bit & 7) & 1; bit++; } return v; };
  const profile = read(3), still = read(1), reduced = read(1);
  let idx = 0, tier = 0;
  if (reduced) idx = read(5); else if (!read(1)) { read(1); read(5); read(12); idx = read(5); if (idx > 7) tier = read(1); } else idx = 16;
  return { keep, still, config: new Uint8Array([0x81, profile << 5 | idx, tier << 7 | (full ? 0 : 0x0c), 0]) };
}
async function avif(px, w, h, quality, clear) {
  if (!globalThis.VideoEncoder) throw new Error("This browser can't make AVIF pictures. Choose WebP or PNG.");
  const q = clamp(Math.round((100 - quality) * 0.63), 0, 63);
  let main, full = true;
  try { main = await av1(planes(px, w, h, true), w, h, true, q); }
  catch { full = false; try { main = await av1(planes(px, w, h, false), w, h, false, q); } catch { throw new Error("This browser can't make AVIF pictures. Choose WebP or PNG."); } }
  let alpha = null;
  if (clear) { const a = new Uint8Array(w * h + (w + 1 >> 1) * (h + 1 >> 1) * 2).fill(128); for (let i = 0, p = 3; i < w * h; i++, p += 4) a[i] = px[p]; alpha = await av1(a, w, h, false, Math.min(q, 12)); }
  const be16 = n => [n >> 8 & 255, n & 255], join = list => { const out = new Uint8Array(list.reduce((s, x) => s + x.length, 0)); let i = 0; for (const x of list) { out.set(x, i); i += x.length; } return out; };
  const box = (name, ...body) => { const d = join(body.map(b => b instanceof Uint8Array ? b : Uint8Array.from(b))); return join([u32(d.length + 8), letters(name), d]); }, fullBox = (name, v, ...body) => box(name, [v, 0, 0, 0], ...body);
  const size = x => x.keep.reduce((s, k) => s + k.length, 0), items = [main, alpha].filter(Boolean), ipma = [[1, [1, 2, 0x80 | 3, 4]], ...(alpha ? [[2, [1, 5, 0x80 | 6, 7]]] : [])];
  const props = [fullBox("ispe", 0, u32(w), u32(h)), fullBox("pixi", 0, [3, 8, 8, 8]), box("av1C", main.config), box("colr", letters("nclx"), be16(1), be16(13), be16(6), [0x80]), ...(alpha ? [fullBox("pixi", 0, [1, 8]), box("av1C", alpha.config), fullBox("auxC", 0, letters("urn:mpeg:mpegB:cicp:systems:auxiliary:alpha\0"))] : [])];
  const meta = offsets => fullBox("meta", 0,
    fullBox("hdlr", 0, u32(0), letters("pict"), new Uint8Array(12), [0]), fullBox("pitm", 0, be16(1)),
    fullBox("iloc", 0, [0x44, 0], be16(items.length), ...items.flatMap((x, i) => [be16(i + 1), be16(0), be16(1), u32(offsets[i]), u32(size(x))])),
    fullBox("iinf", 0, be16(items.length), ...items.map((_, i) => fullBox("infe", 2, be16(i + 1), be16(0), letters("av01"), letters(i ? "Alpha\0" : "Color\0")))),
    ...(alpha ? [fullBox("iref", 0, box("auxl", be16(2), be16(1), be16(1)))] : []),
    box("iprp", box("ipco", ...props), fullBox("ipma", 0, u32(ipma.length), ...ipma.map(([id, list]) => [...be16(id), list.length, ...list]))));
  const ftyp = box("ftyp", letters("avif"), u32(0), letters(`avifmif1miaf${full ? "MA1A" : "MA1B"}`)), at = ftyp.length + meta([0, 0]).length + 8;
  return new Blob([ftyp, meta([at, at + size(main)]), u32(8 + items.reduce((s, x) => s + size(x), 0)), letters("mdat"), ...items.flatMap(x => x.keep)], { type: "image/avif" });
}
