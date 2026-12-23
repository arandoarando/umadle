import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { readEmbeddedCover } from "../site/embedded-cover.js";
import { decodeLocalAudio } from "../site/local-audio.js";

const signal = () => new AbortController().signal;
const nativeBuffer = { length: 48000, numberOfChannels: 2, sampleRate: 48000 };

function riffChunk(tag, body) {
  const head = Buffer.alloc(8);
  head.write(tag);
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]);
}

function adpcmWave(codec) {
  const ima = codec === 0x11;
  const block = ima
    ? Buffer.from([0, 1, 0, 0, 0, 255, 0, 0, 0x11, 0, 0, 0, 0x99, 0, 0, 0])
    : Buffer.from([0, 0, 16, 0, 16, 0, 0, 1, 0, 255, 0, 0, 0, 0, 0x1f]);
  const format = Buffer.alloc(ima ? 20 : 26);
  format.writeUInt16LE(codec, 0);
  format.writeUInt16LE(2, 2);
  format.writeUInt32LE(8000, 4);
  format.writeUInt16LE(block.length, 12);
  format.writeUInt16LE(4, 14);
  format.writeUInt16LE(format.length - 18, 16);
  format.writeUInt16LE(ima ? 9 : 3, 18);
  if (!ima) {
    format.writeUInt16LE(1, 20);
    format.writeInt16LE(256, 22);
  }
  const fact = Buffer.alloc(4);
  fact.writeUInt32LE(3);
  return riffChunk("RIFF", Buffer.concat([Buffer.from("WAVE"), riffChunk("fmt ", format),
    riffChunk("JUNK", Buffer.from([1])), riffChunk("fact", fact), riffChunk("data", block)]));
}

test("the byte decoder uses file contents and ignores misleading filename and MIME", async () => {
  const context = {
    sampleRate: 48000,
    decodeAudioData: async bytes => {
      assert.deepEqual([...new Uint8Array(bytes)], [0xff, 0xfb, 0x90, 0x64]);
      return nativeBuffer;
    },
  };
  for (const type of ["", "audio/x-wav", "audio/wave", "audio/mp3", "application/octet-stream"]) {
    const file = new File([new Uint8Array([0xff, 0xfb, 0x90, 0x64])], "misnamed.wav", { type });
    assert.equal(await decodeLocalAudio(file, context, signal()), nativeBuffer);
  }
});

test("a WAVE container at the exact end of an ID3 tag is passed to the native decoder", async () => {
  const wav = riffChunk("RIFF", Buffer.from("WAVE"));
  const tag = Buffer.from([73, 68, 51, 3, 0, 0, 0, 0, 0, 3, 65, 66, 67]);
  const context = {
    sampleRate: 48000,
    decodeAudioData: async bytes => {
      assert.deepEqual(Buffer.from(bytes), wav);
      return nativeBuffer;
    },
  };
  assert.equal(await decodeLocalAudio(new File([tag, wav], "tagged.wav"), context, signal()), nativeBuffer);
});

test("decoding uses a bounded sample rate on high-rate audio devices", async () => {
  const old = globalThis.OfflineAudioContext;
  globalThis.OfflineAudioContext = class {
    constructor(channels, frames, rate) { assert.deepEqual([channels, frames, rate], [1, 1, 48000]); }
    async decodeAudioData() { return { ...nativeBuffer, length: 239 * 48000 }; }
  };
  try {
    const file = new File(["MP3"], "track.mp3");
    const decoded = await decodeLocalAudio(file, { sampleRate: 192000 }, signal());
    assert.equal(decoded.length / decoded.sampleRate, 239);
  } finally { globalThis.OfflineAudioContext = old; }
});

test("file size, decoded duration and decoded memory still have limits", async () => {
  const limit = 100 * 1024 * 1024;
  const file = { size: limit, arrayBuffer: async () => new ArrayBuffer(8) };
  let decoded = { ...nativeBuffer, length: 600 * 48000 };
  const context = { sampleRate: 48000, decodeAudioData: async () => decoded };
  assert.equal(await decodeLocalAudio(file, context, signal()), decoded);
  await assert.rejects(decodeLocalAudio({ size: limit + 1 }, context, signal()), { code: "file_size" });
  decoded = { ...decoded, length: decoded.length + 1 };
  await assert.rejects(decodeLocalAudio(file, context, signal()), { code: "file_duration" });
  decoded = { ...nativeBuffer, length: 239 * 48000, numberOfChannels: 6 };
  await assert.rejects(decodeLocalAudio(file, context, signal()), { code: "file_duration" });
});

test("read failures, native decode failures and abandoned loads have distinct outcomes", async () => {
  const unreadable = { size: 1, arrayBuffer: async () => { throw new Error("disconnected drive"); } };
  await assert.rejects(decodeLocalAudio(unreadable, {}, signal()), { code: "file_read" });
  const file = new File(["not audio"], "bad.wav");
  const context = { sampleRate: 48000, decodeAudioData: async () => { throw new Error("invalid audio"); } };
  await assert.rejects(decodeLocalAudio(file, context, signal()), { code: "file_decode" });
  const load = new AbortController();
  context.decodeAudioData = async () => { load.abort(); return nativeBuffer; };
  await assert.rejects(decodeLocalAudio(file, context, load.signal), { name: "AbortError" });
});

test("both ADPCM WAV variants decode after a native failure with correct channel order", async () => {
  const context = {
    sampleRate: 48000,
    decodeAudioData: async bytes => {
      structuredClone(bytes, { transfer: [bytes] });
      throw new Error("unsupported codec");
    },
    createBuffer(channels, length, sampleRate) {
      const output = Array.from({ length: channels }, () => new Float32Array(length));
      return { numberOfChannels: channels, length, sampleRate, getChannelData: c => output[c] };
    },
  };
  for (const [codec, expected] of [[0x11, [[256, 258, 260], [-256, -258, -260]]], [2, [[0, 256, 272], [0, -256, -272]]]]) {
    const bytes = adpcmWave(codec);
    const wav = new File([bytes, "trailing bytes"], "track.wav");
    const decoded = await decodeLocalAudio(wav, context, signal());
    assert.equal(decoded.sampleRate, 8000);
    assert.deepEqual([0, 1].map(c => Array.from(decoded.getChannelData(c), n => n * 32768)), expected);
    const truncated = new File([bytes.subarray(0, bytes.length - 4)], "truncated.wav");
    await assert.rejects(decodeLocalAudio(truncated, context, signal()), { code: "file_decode" });
  }
});

function id3Cover(frame, version = 3, flags = 0) {
  const size = frame.length;
  return new File([Buffer.from([73, 68, 51, version, 0, flags, size >> 21 & 127, size >> 14 & 127, size >> 7 & 127, size & 127]), frame], "cover.mp3");
}

test("ID3 cover extraction handles valid covers, unsynchronisation and malformed frames", async () => {
  const jpeg = Buffer.alloc(48, 0x26);
  jpeg.set([0xff, 0xd8, 0xff, 0xe0]);
  const apic = Buffer.concat([Buffer.from("\0image/jpeg\0\x03\0"), jpeg]);
  const frame = Buffer.concat([Buffer.from("APIC\0\0\0\0\0\0"), apic]);
  frame.writeUInt32BE(apic.length, 4);
  const cover = await readEmbeddedCover(id3Cover(frame));
  assert.equal(cover.type, "image/jpeg");
  assert.deepEqual(Buffer.from(await cover.arrayBuffer()), jpeg);

  const escaped = Buffer.concat([apic.subarray(0, 15), Buffer.from([0]), apic.subarray(15, 17), Buffer.from([0]), apic.subarray(17)]);
  const v4 = Buffer.concat([Buffer.from("APIC\0\0\0\0\0\0"), escaped]);
  v4[7] = escaped.length;
  assert.deepEqual(Buffer.from(await (await readEmbeddedCover(id3Cover(v4, 4, 0x80))).arrayBuffer()), jpeg);

  frame.writeUInt32BE(apic.length + 1, 4);
  assert.equal(await readEmbeddedCover(id3Cover(frame)), null);
  const missingTerminator = Buffer.concat([Buffer.from("APIC\0\0\0\x50\0\0\x03"), Buffer.alloc(79, 65)]);
  assert.equal(await readEmbeddedCover(id3Cover(missingTerminator)), null);
  assert.equal(await readEmbeddedCover(new File([adpcmWave(2)], "track.wav")), null);
  assert.equal(await readEmbeddedCover(new File(["ID3"], "truncated.mp3")), null);
});

test("an invalid MP4 box cannot make cover parsing search beyond its parent", async () => {
  const bogusSize = Buffer.from([0x7f, 0xff, 0xff, 0xff]);
  const file = new File([Buffer.from("\0\0\0\x08ftyp"), bogusSize, Buffer.from("moov")], "malformed.m4a");
  assert.equal(await readEmbeddedCover(file), null);
});

test("worker transport failures leave a track ready for manual BPM", async () => {
  const html = readFileSync(new URL("../site/index.html", import.meta.url), "utf8");
  const source = html.slice(html.indexOf("async function analyseTrack("), html.indexOf("function startTrackAnalysis("));
  let failure, terminated = 0;
  const analyse = runInNewContext(`${source}\nanalyseTrack`, {
    Worker: class {
      constructor() { if (failure === "construction") throw new Error("worker blocked"); }
      postMessage() {
        if (failure === "post") throw new Error("could not send samples");
        if (failure === "message") this.onmessageerror();
        if (failure === "runtime") this.onerror({ preventDefault() {} });
      }
      terminate() { terminated++; }
    },
    setTimeout, clearTimeout, trackSection: () => null, whileLoading: work => work,
  });
  for (failure of ["construction", "post", "message", "runtime"]) {
    const track = {};
    await analyse({ track, buffer: { ...nativeBuffer, getChannelData: () => new Float32Array(nativeBuffer.length) } }, signal());
    assert.equal(track.analysed, true);
    assert.equal(track.tempo, undefined);
  }
  assert.equal(terminated, 3);
});
