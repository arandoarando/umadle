// The app plays whole albums and mixes from the user's library, so it allows longer files.
const APP = globalThis.UMADLE_APP;
const FILE_BYTES = (APP ? 400 : 100) * 1024 * 1024;
const DECODED_BYTES = (APP ? 512 : 224) * 1024 * 1024;
const DURATION_SECONDS = APP ? 1200 : 600;
const MAX_DECODE_RATE = 48000;
let standardRateDecoder;

const audioError = code => Object.assign(new Error(code), { code });

function checkDecodedSize(frames, channels, sampleRate) {
  if (!(frames > 0 && channels > 0 && sampleRate > 0)) throw audioError("file_decode");
  if (frames / sampleRate > DURATION_SECONDS || frames * channels * 4 > DECODED_BYTES) {
    throw audioError("file_duration");
  }
}

async function readBytes(file, signal) {
  signal.throwIfAborted();
  try {
    return await file.arrayBuffer();
  } catch {
    signal.throwIfAborted();
    throw audioError("file_read");
  }
}

function waveOffset(view) {
  const isWave = start => start + 12 <= view.byteLength
    && view.getUint32(start) === 0x52494646 && view.getUint32(start + 8) === 0x57415645;
  if (isWave(0)) return 0;
  // Some exports prepend an ID3 tag to WAV. Strip it only where its exact end starts a RIFF/WAVE.
  if (view.byteLength < 22 || view.getUint16(0) !== 0x4944 || view.getUint8(2) !== 0x33) return null;
  const version = view.getUint8(3);
  if (version < 2 || version > 4) return null;
  let size = 0;
  for (let i = 6; i < 10; i++) {
    const byte = view.getUint8(i);
    if (byte & 0x80) return null;
    size = size * 128 + byte;
  }
  const start = 10 + size + (version === 4 && (view.getUint8(5) & 0x10) ? 10 : 0);
  return isWave(start) ? start : null;
}

export async function decodeLocalAudio(file, context, signal) {
  signal.throwIfAborted();
  if (file.size > FILE_BYTES) throw audioError("file_size");
  if (!file.size) throw audioError("file_decode");
  let bytes = await readBytes(file, signal);
  signal.throwIfAborted();
  const start = waveOffset(new DataView(bytes)); // decodeAudioData takes ownership of the bytes.
  if (start > 0) bytes = bytes.slice(start);
  let buffer;
  try {
    // decodeAudioData resamples to the context's rate. A 192 kHz output device would otherwise
    // make a short stereo MP3 take four times the memory it takes at 48 kHz.
    const decoder = context.sampleRate > MAX_DECODE_RATE
      ? (standardRateDecoder ??= new OfflineAudioContext(1, 1, MAX_DECODE_RATE)) : context;
    buffer = await decoder.decodeAudioData(bytes);
  } catch {
    signal.throwIfAborted();
    if (start === null) throw audioError("file_decode");
    const waveBytes = await readBytes(start === 0 ? file : file.slice(start), signal);
    signal.throwIfAborted();
    buffer = decodeAdpcmWave(new DataView(waveBytes), context);
  }
  signal.throwIfAborted();
  // Validate the decoded frames. Container durations can be estimates or stale (e.g. Xing tags).
  checkDecodedSize(buffer.length, buffer.numberOfChannels, buffer.sampleRate);
  return buffer;
}

function decodeAdpcmWave(view, context) {
  let format = null, data = null, factFrames = 0;
  const end = Math.min(view.byteLength, 8 + view.getUint32(4, true));
  for (let p = 12; p + 8 <= end;) {
    const tag = view.getUint32(p), size = view.getUint32(p + 4, true), start = p + 8;
    if (size > end - start) throw audioError("file_decode");
    if (tag === 0x666d7420) format ??= { start, size }; // fmt
    if (tag === 0x64617461) data ??= { start, size }; // data
    if (tag === 0x66616374 && size >= 4) factFrames = view.getUint32(start, true); // fact
    p = start + size + size % 2;
  }
  if (!format || format.size < 20 || !data) throw audioError("file_decode");
  const p = format.start, codec = view.getUint16(p, true);
  if (codec !== 0x11 && codec !== 2) throw audioError("file_decode");
  const ima = codec === 0x11;
  const channels = view.getUint16(p + 2, true), rate = view.getUint32(p + 4, true);
  const alignment = view.getUint16(p + 12, true), bits = view.getUint16(p + 14, true);
  const extra = view.getUint16(p + 16, true), samplesPerBlock = view.getUint16(p + 18, true);
  const header = (ima ? 4 : 7) * channels;
  if (channels < 1 || channels > 2 || bits !== 4 || extra < 2 || extra > format.size - 18 || alignment < header) {
    throw audioError("file_decode");
  }
  const blockFrames = size => {
    if (size < header) return 0;
    const payload = size - header;
    return ima ? 1 + 8 * Math.floor(payload / (4 * channels)) : 2 + 2 * payload / channels;
  };
  if (samplesPerBlock < 1 || samplesPerBlock > blockFrames(alignment)) throw audioError("file_decode");
  const coefficients = ima ? null : msCoefficients(view, p + 20, extra - 2);
  const fullBlocks = Math.floor(data.size / alignment);
  const availableFrames = fullBlocks * samplesPerBlock + Math.min(samplesPerBlock, blockFrames(data.size % alignment));
  const frames = Math.min(availableFrames, factFrames || availableFrames);
  checkDecodedSize(frames, channels, rate);
  let buffer;
  try { buffer = context.createBuffer(channels, frames, rate); }
  catch { throw audioError("file_decode"); }
  const output = Array.from({ length: channels }, (_, c) => buffer.getChannelData(c));
  for (let at = data.start, frame = 0; frame < frames; at += alignment) {
    const count = Math.min(samplesPerBlock, frames - frame);
    for (let c = 0; c < channels; c++) {
      const dest = output[c].subarray(frame, frame + count);
      if (ima) decodeImaBlock(view, at, c, channels, dest);
      else decodeMsBlock(view, at, c, channels, dest, coefficients);
    }
    frame += count;
  }
  return buffer;
}

const clip16 = value => Math.max(-32768, Math.min(32767, value));
const IMA_INDEX = [-1, -1, -1, -1, 2, 4, 6, 8];
const IMA_STEPS = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
  50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253,
  279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166,
  1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428,
  4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289,
  16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];

function decodeImaBlock(view, at, channel, channels, dest) {
  const head = at + channel * 4;
  let sample = view.getInt16(head, true), index = view.getUint8(head + 2);
  if (index > 88) throw audioError("file_decode");
  dest[0] = sample / 32768;
  const payload = at + channels * 4;
  for (let i = 1; i < dest.length; i++) {
    const nibble = i - 1, group = Math.floor(nibble / 8), withinGroup = nibble % 8;
    const byte = view.getUint8(payload + (group * channels + channel) * 4 + (withinGroup >> 1));
    const code = withinGroup % 2 ? byte >> 4 : byte & 15;
    const step = IMA_STEPS[index], magnitude = code & 7;
    const diff = ((2 * magnitude + 1) * step) >> 3;
    sample = clip16(sample + (code & 8 ? -diff : diff));
    index = Math.max(0, Math.min(88, index + IMA_INDEX[magnitude]));
    dest[i] = sample / 32768;
  }
}

const MS_ADAPT = [230, 230, 230, 230, 307, 409, 512, 614, 768, 614, 512, 409, 307, 230, 230, 230];

function msCoefficients(view, at, size) {
  if (size < 2) throw audioError("file_decode");
  const count = view.getUint16(at, true);
  if (!count || count > 256 || 2 + count * 4 > size) throw audioError("file_decode");
  return Array.from({ length: count }, (_, i) => [view.getInt16(at + 2 + i * 4, true), view.getInt16(at + 4 + i * 4, true)]);
}

function decodeMsBlock(view, at, channel, channels, dest, coefficients) {
  const coeff = coefficients[view.getUint8(at + channel)];
  if (!coeff) throw audioError("file_decode");
  const [c1, c2] = coeff;
  let delta = view.getUint16(at + channels + 2 * channel, true);
  let recent = view.getInt16(at + 3 * channels + 2 * channel, true);
  let older = view.getInt16(at + 5 * channels + 2 * channel, true);
  dest[0] = older / 32768;
  if (dest.length > 1) dest[1] = recent / 32768;
  const payload = at + 7 * channels;
  for (let i = 2; i < dest.length; i++) {
    const nibble = (i - 2) * channels + channel, byte = view.getUint8(payload + (nibble >> 1));
    const code = nibble % 2 ? byte & 15 : byte >> 4;
    const error = code >= 8 ? code - 16 : code;
    const sample = clip16(Math.trunc((recent * c1 + older * c2) / 256) + error * delta);
    older = recent;
    recent = sample;
    delta = Math.max(16, Math.min(65535, (MS_ADAPT[code] * delta) >> 8));
    dest[i] = sample / 32768;
  }
}
