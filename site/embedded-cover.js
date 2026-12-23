// The album cover inside a local audio file, read on this device (nothing is uploaded): an MP3's
// ID3v2 APIC/PIC frame, an M4A/AAC's iTunes "covr" atom, a FLAC PICTURE block, or an Ogg/Opus
// METADATA_BLOCK_PICTURE comment. Returns an image Blob, or null when the file has none.
// Prefers the front cover where the file says which picture is which.
const HEAD_BYTES = 16 * 1024 * 1024; // tags sit at the start (MP3, FLAC, Ogg); covers are rarely bigger

export async function readEmbeddedCover(file) {
  try {
    const head = new Uint8Array(await file.slice(0, Math.min(file.size, 12)).arrayBuffer());
    const tag = String.fromCharCode(...head.slice(0, 4));
    if (tag.startsWith("ID3")) return await id3Cover(file);
    if (tag === "fLaC") return flacCover(new DataView(await file.slice(0, Math.min(file.size, HEAD_BYTES)).arrayBuffer()), 4);
    if (tag === "OggS") return oggCover(new Uint8Array(await file.slice(0, Math.min(file.size, HEAD_BYTES)).arrayBuffer()));
    if (String.fromCharCode(...head.slice(4, 8)) === "ftyp") return await mp4Cover(file);
  } catch {}
  return null;
}

const blobOf = (bytes, mime) => {
  const type = /^image\//.test(mime) ? mime : sniff(bytes);
  return type && bytes.length > 32 ? new Blob([bytes], { type }) : null;
};
function sniff(b) {
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50) return "image/png";
  if (b[0] === 0x47 && b[1] === 0x49) return "image/gif";
  if (b[0] === 0x52 && b[8] === 0x57) return "image/webp";
  return null;
}
function latin1(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return text;
}

// --- MP3: ID3v2.2/2.3/2.4 ---
async function id3Cover(file) {
  const h = new Uint8Array(await file.slice(0, 10).arrayBuffer());
  const version = h[3], flags = h[5];
  if (h.length !== 10 || version < 2 || version > 4 || h.subarray(6).some(byte => byte & 0x80)) return null;
  if (version === 2 && flags & 0x40) return null; // compressed tags
  const size = syncsafe(h, 6);
  if (size > file.size - 10) return null;
  let b = new Uint8Array(await file.slice(10, 10 + Math.min(size, HEAD_BYTES)).arrayBuffer());
  if (flags & 0x80 && version < 4) b = unsync(b); // whole-tag unsynchronisation (2.2/2.3)
  let p = 0;
  if (flags & 0x40 && version >= 3) { // extended header
    const n = version === 4 ? syncsafe(b, 0) : readU32(b, 0) + 4;
    if (n < 6 || n > b.length) return null;
    p = n;
  }
  const idLen = version === 2 ? 3 : 4, headLen = version === 2 ? 6 : 10;
  let best = null;
  while (p + headLen <= b.length) {
    const id = latin1(b.subarray(p, p + idLen));
    if (!/^[A-Z0-9]+$/.test(id)) break; // padding
    const len = version === 2 ? b[p + 3] << 16 | b[p + 4] << 8 | b[p + 5] : version === 4 ? syncsafe(b, p + 4) : readU32(b, p + 4);
    if (len > b.length - p - headLen) break;
    const frameFlags = version === 2 ? 0 : b[p + 9];
    let data = b.subarray(p + headLen, p + headLen + len);
    p += headLen + len;
    if (id !== "APIC" && id !== "PIC") continue;
    if (version === 4) {
      if (frameFlags & 0x0c) continue; // compression or encryption
      if (flags & 0x80 || frameFlags & 0x02) data = unsync(data);
      if (frameFlags & 0x40) data = data.subarray(1); // group identifier
      if (frameFlags & 0x01) data = data.subarray(4); // data length indicator
    } else if (version === 3) {
      if (frameFlags & 0xc0) continue; // compression or encryption
      if (frameFlags & 0x20) data = data.subarray(1); // group identifier
    }
    const pic = parseApic(data, id === "PIC");
    if (pic && (!best || (pic.type === 3 && best.type !== 3))) best = pic;
  }
  return best && blobOf(best.bytes, best.mime);
}
function parseApic(d, v22) {
  const enc = d[0];
  if (d.length < 4 || enc > 3) return null;
  let p = 1, mime;
  if (v22) { mime = { JPG: "image/jpeg", PNG: "image/png" }[latin1(d.subarray(1, 4)).toUpperCase()] ?? ""; p = 4; }
  else {
    const end = d.indexOf(0, p);
    if (end < 0 || end - p > 127) return null;
    mime = latin1(d.subarray(p, end));
    if (mime === "-->") return null; // URL rather than embedded image data
    p = end + 1;
  }
  const type = d[p++];
  // The description ends at a 0 (one byte in Latin-1/UTF-8, two in UTF-16).
  if (enc === 1 || enc === 2) { while (p + 1 < d.length && (d[p] || d[p + 1])) p += 2; p += 2; }
  else { while (p < d.length && d[p]) p++; p++; }
  return p < d.length ? { mime: mime.toLowerCase() === "image/jpg" ? "image/jpeg" : mime, type, bytes: d.slice(p) } : null;
}
const syncsafe = (b, p) => (b[p] & 0x7f) << 21 | (b[p + 1] & 0x7f) << 14 | (b[p + 2] & 0x7f) << 7 | (b[p + 3] & 0x7f);
const readU32 = (b, p) => (b[p] << 24 | b[p + 1] << 16 | b[p + 2] << 8 | b[p + 3]) >>> 0;
function unsync(b) { // drops the 0x00 after each 0xFF
  const out = new Uint8Array(b.length);
  let n = 0;
  for (let i = 0; i < b.length; i++) { out[n++] = b[i]; if (b[i] === 0xff && b[i + 1] === 0) i++; }
  return out.subarray(0, n);
}

// --- FLAC: METADATA_BLOCK_PICTURE (also the payload of Ogg's comment) ---
function flacCover(v, p) {
  let best = null;
  for (;;) {
    if (p + 4 > v.byteLength) break;
    const head = v.getUint8(p), last = head & 0x80, type = head & 0x7f;
    const len = v.getUint8(p + 1) << 16 | v.getUint8(p + 2) << 8 | v.getUint8(p + 3);
    if (type === 6) {
      const pic = parsePictureBlock(new Uint8Array(v.buffer, v.byteOffset + p + 4, Math.min(len, v.byteLength - p - 4)));
      if (pic && (!best || (pic.type === 3 && best.type !== 3))) best = pic;
    }
    p += 4 + len;
    if (last) break;
  }
  return best && blobOf(best.bytes, best.mime);
}
function parsePictureBlock(b) {
  let p = 0;
  const type = readU32(b, p); p += 4;
  const mimeLen = readU32(b, p); p += 4;
  const mime = latin1(b.subarray(p, p + mimeLen)); p += mimeLen;
  const descLen = readU32(b, p); p += 4 + descLen;
  p += 16; // width, height, depth, colours
  const dataLen = readU32(b, p); p += 4;
  return p + dataLen <= b.length ? { type, mime, bytes: b.slice(p, p + dataLen) } : null;
}

// --- Ogg (Vorbis/Opus): the comment header's METADATA_BLOCK_PICTURE=<base64> ---
function oggCover(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 27) return null;
  const serial = view.getUint32(14, true);
  let parts = [], length = 0, packet = 0;
  for (let p = 0; p + 27 <= bytes.length && view.getUint32(p) === 0x4f676753;) {
    const segments = bytes[p + 26], start = p + 27, matching = view.getUint32(p + 14, true) === serial;
    let data = start + segments;
    if (data > bytes.length) return null;
    for (let i = start; i < start + segments; i++) {
      const size = bytes[i], end = data + size;
      if (end > bytes.length) return null;
      if (matching) {
        parts.push(bytes.subarray(data, end));
        length += size;
        if (size < 255) {
          if (++packet === 2) {
            const header = new Uint8Array(length);
            let at = 0;
            for (const part of parts) { header.set(part, at); at += part.length; }
            return oggComments(header);
          }
          parts = [];
          length = 0;
        }
      }
      data = end;
    }
    p = data;
  }
  return null;
}
function oggComments(data) {
  let p = latin1(data.subarray(0, 8)) === "OpusTags" ? 8
    : data[0] === 3 && latin1(data.subarray(1, 7)) === "vorbis" ? 7 : 0;
  if (!p || p + 4 > data.length) return null;
  const v = new DataView(data.buffer), read = () => { const n = v.getUint32(p, true); p += 4; return n; };
  p += 4 + v.getUint32(p, true); // vendor string length and contents
  if (p + 4 > data.length) return null;
  const count = read();
  const key = "METADATA_BLOCK_PICTURE=";
  let best = null;
  for (let i = 0; i < count; i++) {
    if (p + 4 > data.length) return null;
    const length = read(), end = p + length;
    if (end > data.length) return null;
    if (length > key.length && latin1(data.subarray(p, p + key.length)).toUpperCase() === key) {
      try {
        const b64 = latin1(data.subarray(p + key.length, end));
        const raw = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
        const pic = parsePictureBlock(raw), blob = pic && blobOf(pic.bytes, pic.mime);
        if (blob && pic.type === 3) return blob;
        if (blob) best ??= blob;
      } catch {} // a malformed picture doesn't prevent reading a later one
    }
    p = end;
  }
  return best;
}

// --- MP4/M4A: moov > udta > meta > ilst > covr > data ---
async function mp4Cover(file) {
  const read = async (start, len) => new DataView(await file.slice(start, start + len).arrayBuffer());
  let boxes = 0;
  // Finds a child box by type inside [start, end) of the file, returning its content range.
  async function find(start, end, type) {
    let p = start;
    while (p + 8 <= end && boxes++ < 512) {
      const h = await read(p, Math.min(16, end - p));
      let size = h.getUint32(0), head = 8;
      const t = String.fromCharCode(h.getUint8(4), h.getUint8(5), h.getUint8(6), h.getUint8(7));
      if (size === 1) {
        if (h.byteLength < 16) return null;
        size = Number(h.getBigUint64(8));
        head = 16;
      }
      else if (size === 0) size = end - p;
      if (size < head || size > end - p) return null;
      if (t === type) return { start: p + head, end: p + size };
      p += size;
    }
    return null;
  }
  const moov = await find(0, file.size, "moov");
  const udta = moov && await find(moov.start, moov.end, "udta");
  const meta = udta && await find(udta.start, udta.end, "meta");
  // iTunes' meta is a full box (4 bytes of version/flags first); some encoders write QuickTime's plain one.
  const ilst = meta && (await find(meta.start + 4, meta.end, "ilst") ?? await find(meta.start, meta.end, "ilst"));
  const covr = ilst && await find(ilst.start, ilst.end, "covr");
  const data = covr && await find(covr.start, covr.end, "data");
  if (!data || data.end - data.start < 8 || data.end - data.start > HEAD_BYTES) return null;
  const v = await read(data.start, data.end - data.start);
  const kind = v.getUint32(0) & 0xffffff; // 13 JPEG, 14 PNG
  const bytes = new Uint8Array(v.buffer, v.byteOffset + 8, v.byteLength - 8).slice();
  return blobOf(bytes, kind === 14 ? "image/png" : kind === 13 ? "image/jpeg" : "");
}
