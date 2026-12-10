// A small animated GIF (GIF89a) encoder for the page's saved GIFs, written for them:
// - one palette for the whole GIF, made by median cut from sample frames, so
//   colours don't flicker from frame to frame;
// - each frame after the first stores only the box that changed since the one before, with
//   the pixels that didn't change left transparent, so a still background costs nothing;
// - LZW compression, as every GIF has it.
// GIF frame delays are in hundredths of a second, and browsers slow anything under 2 to 10, so
// 50 fps is as fast as a GIF plays.

// Colours are binned at 5 bits a channel (32768 bins) for the palette and for mapping pixels.
const bin = (r, g, b) => (r >> 3) << 10 | (g >> 3) << 5 | b >> 3;

// The palette for `colours` colours (one is kept back for transparency) from RGBA samples.
// With `alpha: true`, pixels below half opacity are skipped so transparent backgrounds don't
// steal palette entries. Returns { rgb: Uint8Array of 3 * size, size (a power of two),
// transparent, map } where map takes a bin to its nearest colour's index.
const ALPHA_CUTOFF = 128;
export function paletteSampler({ alpha = false } = {}) {
  const count = new Float64Array(32768), sums = new Float64Array(32768 * 3);
  return {
    add(px) {
      for (let i = 0; i < px.length; i += 4) {
        if (alpha && px[i + 3] < ALPHA_CUTOFF) continue;
        const k = bin(px[i], px[i + 1], px[i + 2]);
        count[k]++;
        sums[k * 3] += px[i];
        sums[k * 3 + 1] += px[i + 1];
        sums[k * 3 + 2] += px[i + 2];
      }
    },
    finish: colours => cutPalette(count, sums, colours),
  };
}
function cutPalette(count, sums, colours) {
  const used = [];
  for (let k = 0; k < 32768; k++) if (count[k]) used.push(k);

  // Median cut: keep splitting the box that's most worth it (population x widest side) across
  // its widest channel, at the median pixel, until there are enough boxes.
  const channel = (k, c) => c === 0 ? k >> 10 : c === 1 ? k >> 5 & 31 : k & 31;
  const makeBox = bins => {
    const lo = [31, 31, 31], hi = [0, 0, 0];
    let n = 0;
    for (const k of bins) {
      n += count[k];
      for (let c = 0; c < 3; c++) { const v = channel(k, c); if (v < lo[c]) lo[c] = v; if (v > hi[c]) hi[c] = v; }
    }
    const spans = hi.map((h, c) => h - lo[c]), widest = spans.indexOf(Math.max(...spans));
    return { bins, n, widest, worth: bins.length > 1 ? n * (spans[widest] + 1) : 0 };
  };
  const boxes = used.length ? [makeBox(used)] : [];
  const wanted = colours - 1; // one index is transparent
  while (boxes.length < wanted) {
    let best = -1;
    for (let i = 0; i < boxes.length; i++) if (boxes[i].worth > 0 && (best < 0 || boxes[i].worth > boxes[best].worth)) best = i;
    if (best < 0) break;
    const box = boxes[best], c = box.widest;
    box.bins.sort((a, b) => channel(a, c) - channel(b, c));
    let acc = 0, cut = 1;
    for (let i = 0; i < box.bins.length - 1; i++) {
      acc += count[box.bins[i]];
      if (acc >= box.n / 2) { cut = i + 1; break; }
      cut = i + 1;
    }
    boxes.splice(best, 1, makeBox(box.bins.slice(0, cut)), makeBox(box.bins.slice(cut)));
  }

  let size = 2;
  while (size < Math.max(1, boxes.length) + 1) size *= 2;
  const rgb = new Uint8Array(size * 3);
  boxes.forEach((box, i) => {
    let r = 0, g = 0, b = 0;
    for (const k of box.bins) { r += sums[k * 3]; g += sums[k * 3 + 1]; b += sums[k * 3 + 2]; }
    rgb.set([Math.round(r / box.n), Math.round(g / box.n), Math.round(b / box.n)], i * 3);
  });
  const transparent = Math.max(1, boxes.length); // the slot after the colours (at least 1 so index 0 stays opaque)

  // Every bin's nearest colour (bins no sample had may still turn up in other frames).
  const map = new Uint8Array(32768);
  for (let k = 0; k < 32768; k++) {
    const r = (k >> 10) * 8 + 4, g = (k >> 5 & 31) * 8 + 4, b = (k & 31) * 8 + 4;
    let best = 0, bestD = Infinity;
    for (let i = 0; i < boxes.length; i++) {
      const dr = r - rgb[i * 3], dg = g - rgb[i * 3 + 1], db = b - rgb[i * 3 + 2];
      const d = 2 * dr * dr + 4 * dg * dg + 3 * db * db; // roughly how the eye weighs them
      if (d < bestD) { bestD = d; best = i; }
    }
    map[k] = best;
  }
  return { rgb, size, transparent, map };
}

// Bytes, grown in 1 MB pages.
class Bytes {
  constructor() { this.pages = []; this.page = new Uint8Array(1 << 20); this.at = 0; }
  byte(b) {
    if (this.at === this.page.length) { this.pages.push(this.page); this.page = new Uint8Array(1 << 20); this.at = 0; }
    this.page[this.at++] = b;
  }
  word(w) { this.byte(w & 255); this.byte(w >> 8 & 255); }
  bytes(list) { for (const b of list) this.byte(b); }
  blob(type) { return new Blob([...this.pages, this.page.subarray(0, this.at)], { type }); }
}

export class GifWriter {
  // A palette from paletteSampler. Loops forever. With `alpha: true`, transparent pixels in each
  // frame stay transparent and each frame clears to transparent before the next (disposal 2).
  constructor(width, height, palette, { alpha = false } = {}) {
    Object.assign(this, { width, height, palette, alpha, prev: null, out: new Bytes() });
    const o = this.out, bits = Math.log2(palette.size);
    o.bytes([..."GIF89a"].map(c => c.charCodeAt(0)));
    o.word(width);
    o.word(height);
    o.byte(0x80 | (bits - 1) << 4 | (bits - 1)); // a global colour table of 2^bits
    o.byte(palette.transparent);
    o.byte(0);
    o.bytes(palette.rgb);
    o.bytes([0x21, 0xff, 11, ..."NETSCAPE2.0"].map(c => typeof c === "string" ? c.charCodeAt(0) : c));
    o.bytes([3, 1, 0, 0, 0]); // loop count 0: forever
  }

  // A frame from RGBA pixels (width x height), shown for `delay` hundredths of a second.
  addFrame(rgba, delay) {
    const { width, height, palette, alpha } = this, n = width * height, idx = new Uint8Array(n), map = palette.map;
    if (alpha) {
      for (let i = 0, p = 0; i < n; i++, p += 4)
        idx[i] = rgba[p + 3] < ALPHA_CUTOFF ? palette.transparent : map[bin(rgba[p], rgba[p + 1], rgba[p + 2])];
      // Tight bounding box of opaque pixels; disposal 2 clears this box back to transparent before the next frame.
      let x0 = width, y0 = height, x1 = -1, y1 = -1;
      for (let y = 0; y < height; y++) {
        const row = y * width;
        for (let x = 0; x < width; x++)
          if (idx[row + x] !== palette.transparent) {
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            y1 = y;
          }
      }
      if (x1 < 0) x0 = x1 = y0 = y1 = 0;
      const w = x1 - x0 + 1, h = y1 - y0 + 1, part = new Uint8Array(w * h);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) part[y * w + x] = idx[(y + y0) * width + x + x0];
      const o = this.out;
      o.bytes([0x21, 0xf9, 4, 2 << 2 | 1]); // restore to transparent background before the next frame
      o.word(delay);
      o.byte(palette.transparent);
      o.byte(0);
      o.byte(0x2c);
      o.word(x0);
      o.word(y0);
      o.word(w);
      o.word(h);
      o.byte(0);
      lzw(part, Math.max(2, Math.log2(palette.size)), o);
      return;
    }
    for (let i = 0, p = 0; i < n; i++, p += 4) idx[i] = map[bin(rgba[p], rgba[p + 1], rgba[p + 2])];

    // The box that changed since the last frame (the whole picture for the first).
    let x0 = 0, y0 = 0, x1 = width - 1, y1 = height - 1;
    const prev = this.prev;
    if (prev) {
      x0 = width; y0 = height; x1 = -1; y1 = -1;
      for (let y = 0; y < height; y++) {
        const row = y * width;
        for (let x = 0; x < width; x++)
          if (idx[row + x] !== prev[row + x]) {
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            y1 = y;
          }
      }
      if (x1 < 0) x0 = x1 = y0 = y1 = 0; // nothing moved: one transparent pixel
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1, part = new Uint8Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y + y0) * width + x + x0;
        part[y * w + x] = prev && idx[i] === prev[i] ? palette.transparent : idx[i];
      }
    this.prev = idx;

    const o = this.out;
    o.bytes([0x21, 0xf9, 4, 1 << 2 | 1]); // keep this frame under the next, with transparency
    o.word(delay);
    o.byte(palette.transparent);
    o.byte(0);
    o.byte(0x2c);
    o.word(x0);
    o.word(y0);
    o.word(w);
    o.word(h);
    o.byte(0);
    lzw(part, Math.max(2, Math.log2(palette.size)), o);
  }

  finish() {
    this.out.byte(0x3b);
    return this.out.blob("image/gif");
  }
}

// GIF's LZW, with the usual hashed string table (after the classic `compress`), written out in
// sub-blocks of up to 255 bytes.
const BITS = 12, HSIZE = 5003, htab = new Int32Array(HSIZE), codetab = new Int32Array(HSIZE);
function lzw(pixels, minCodeSize, o) {
  o.byte(minCodeSize);
  const block = new Uint8Array(255);
  let blockLen = 0;
  const flushBlock = () => { if (blockLen) { o.byte(blockLen); o.bytes(block.subarray(0, blockLen)); blockLen = 0; } };
  const charOut = c => { block[blockLen++] = c; if (blockLen === 255) flushBlock(); };

  const initBits = minCodeSize + 1, clearCode = 1 << minCodeSize, eofCode = clearCode + 1;
  let nBits = initBits, maxCode = (1 << nBits) - 1, freeEnt = clearCode + 2, clearFlag = false;
  let curAccum = 0, curBits = 0;
  const output = code => {
    curAccum &= (1 << curBits) - 1;
    curAccum = curBits > 0 ? curAccum | code << curBits : code;
    curBits += nBits;
    while (curBits >= 8) { charOut(curAccum & 255); curAccum >>>= 8; curBits -= 8; }
    if (freeEnt > maxCode || clearFlag) {
      if (clearFlag) { nBits = initBits; maxCode = (1 << nBits) - 1; clearFlag = false; }
      else { nBits++; maxCode = nBits === BITS ? 1 << BITS : (1 << nBits) - 1; }
    }
    if (code === eofCode) {
      while (curBits > 0) { charOut(curAccum & 255); curAccum >>>= 8; curBits -= 8; }
      flushBlock();
    }
  };

  let hshift = 0;
  for (let f = HSIZE; f < 65536; f *= 2) hshift++;
  hshift = 8 - hshift;
  htab.fill(-1);
  output(clearCode);
  let ent = pixels[0];
  outer: for (let p = 1; p < pixels.length; p++) {
    const c = pixels[p], fcode = (c << BITS) + ent;
    let i = (c << hshift) ^ ent;
    if (htab[i] === fcode) { ent = codetab[i]; continue; }
    if (htab[i] >= 0) {
      const disp = i === 0 ? 1 : HSIZE - i;
      do {
        if ((i -= disp) < 0) i += HSIZE;
        if (htab[i] === fcode) { ent = codetab[i]; continue outer; }
      } while (htab[i] >= 0);
    }
    output(ent);
    ent = c;
    if (freeEnt < 1 << BITS) {
      codetab[i] = freeEnt++;
      htab[i] = fcode;
    } else { // table full: start again
      htab.fill(-1);
      freeEnt = clearCode + 2;
      clearFlag = true;
      output(clearCode);
    }
  }
  output(ent);
  output(eofCode);
  o.byte(0); // end of the image's data
}
