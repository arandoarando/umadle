// Parallel WebCodecs video encoder worker (used by video.js for multi-core H.264 exports).
// Each worker encodes round-robin GOP chunks of batched I420 frames and recycles batch
// ArrayBuffers back to the main thread once the encoder queue drains, bounding memory.
let encoder = null;
let chunks = [];
let decoderConfig = null;
let encodeError = null;

const COLOR_SPACE = { primaries: "bt709", transfer: "iec61966-2-1", matrix: "bt709", fullRange: true };
const MAX_ENCODER_QUEUE = 12;

self.onmessage = async e => {
  const msg = e.data;
  if (msg.cmd === "init") {
    chunks = [];
    decoderConfig = null;
    encodeError = null;
    try {
      encoder = new VideoEncoder({
        output(chunk, meta) {
          const data = new Uint8Array(chunk.byteLength);
          chunk.copyTo(data);
          chunks.push({ type: chunk.type, timestamp: chunk.timestamp, duration: chunk.duration, data });
          if (meta?.decoderConfig && !decoderConfig) {
            const dc = { ...meta.decoderConfig };
            if (dc.description) {
              const view = dc.description instanceof ArrayBuffer
                ? new Uint8Array(dc.description)
                : new Uint8Array(dc.description.buffer, dc.description.byteOffset, dc.description.byteLength);
              dc.description = new Uint8Array(view);
            }
            decoderConfig = dc;
          }
        },
        error(err) {
          encodeError = err?.message || String(err);
          self.postMessage({ type: "error", message: encodeError });
        },
      });
      encoder.configure(msg.config);
      self.postMessage({ type: "ready" });
    } catch (err) {
      encodeError = err?.message || String(err);
      self.postMessage({ type: "error", message: encodeError });
    }
    return;
  }

  if (msg.cmd === "batch") {
    const { buffer, width, height, frameBytes, frames } = msg;
    if (!encoder || encoder.state !== "configured" || encodeError) {
      self.postMessage({ type: "recycle", buffer }, [buffer]);
      return;
    }
    try {
      const full = new Uint8Array(buffer);
      for (let k = 0; k < frames.length; k++) {
        const f = frames[k];
        const slice = full.subarray(k * frameBytes, (k + 1) * frameBytes);
        const vf = new VideoFrame(slice, {
          format: "I420",
          codedWidth: width,
          codedHeight: height,
          timestamp: f.timestamp,
          duration: f.duration,
          colorSpace: COLOR_SPACE,
        });
        encoder.encode(vf, { keyFrame: f.keyFrame });
        vf.close();
      }
      // Bound internal encoder memory on slower CPUs before acknowledging the batch.
      while (encoder && encoder.state === "configured" && encoder.encodeQueueSize > MAX_ENCODER_QUEUE && !encodeError) {
        await new Promise(r => {
          const onDequeue = () => { clearTimeout(t); r(); };
          const t = setTimeout(() => { encoder?.removeEventListener("dequeue", onDequeue); r(); }, 100);
          encoder.addEventListener("dequeue", onDequeue, { once: true });
        });
      }
      self.postMessage({ type: "recycle", buffer }, [buffer]);
    } catch (err) {
      encodeError = err?.message || String(err);
      self.postMessage({ type: "recycle", buffer }, [buffer]);
      self.postMessage({ type: "error", message: encodeError });
    }
    return;
  }

  if (msg.cmd === "flush") {
    try {
      if (encoder && encoder.state === "configured") await encoder.flush();
      if (encoder && encoder.state !== "closed") encoder.close();
      encoder = null;
      if (encodeError) {
        self.postMessage({ type: "error", message: encodeError });
        return;
      }
      const transfer = chunks.map(c => c.data.buffer);
      if (decoderConfig?.description?.buffer) transfer.push(decoderConfig.description.buffer);
      self.postMessage({ type: "done", chunks, decoderConfig }, transfer);
      chunks = [];
    } catch (err) {
      try { if (encoder && encoder.state !== "closed") encoder.close(); } catch {}
      encoder = null;
      self.postMessage({ type: "error", message: err?.message || String(err) });
    }
    return;
  }

  if (msg.cmd === "close") {
    try { if (encoder && encoder.state !== "closed") encoder.close(); } catch {}
    encoder = null;
    chunks = [];
  }
};
