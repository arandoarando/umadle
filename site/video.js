// Moved out of index.html's main module (createVideo): the "Save video" sections and those after
// it up to "One visit in 100,000". The page's own state comes in through `app`, whose getters (and
// setters, for its lets) read and write the page's variables, so app.uma is always the uma on stage now.
// Uses from the page: DAILY, NOTES, RENDERING, festiveStage, seasonToday, camera, clip, curBuf, curDance, curSong, curUma, danceAction, danceLock, duet, duetShown, encodeShare, extraUmas, filming, frame, freeCamera, jukebox, jukeboxMixer, jukeboxModel, lqChain, lqOn, lqParam, mixer, mod1, nameOf, notes, pageBackdrop, picker, playingGrid, poseStage, rolledDay, scene, scoreRoll, scoreTable, setFilming, shareButton, shareLabel, shareProgress, sharedLoaded, stageBackdrop, stageFx, stageUmas, store, stored, uma, youtubeAudio, say
import * as THREE from "three";
import { t } from "./i18n.js?v=6fc0c3b1";
import { LAMP_PERIOD_MS, createNotes } from "./umac.js?v=ce70a3f1";
import { beatAt, cycleGrid } from "./stage.js?v=36c31799";
import { createLowBitrate } from "./lowbitrate.js?v=eb63a13e";
import { levelOf, scoreInk } from "./score-colours.js?v=ea5ce725";
import { festiveDayOf } from "./xmas.js?v=c7bc63e6";
import { pathView } from "./camera-path.js?v=c96652fc";
import { cameraMotion } from "./camera-motion.js?v=1adc44ff";
import { sequenceTimeline } from "./dance-sequence.js?v=bdce4764";
import { automaticMixFor } from "./mix.js?v=8d08ea39";

export function createVideo(app) {
  // --- Save video: the current uma looped for one pass of the song (at most MAX_VIDEO_SECONDS),
  // encoded in the browser. ---
  const saveButton = document.getElementById("save");
  const VIDEO_HEIGHT = 480, VIDEO_ASPECT = 4 / 3;
  const VIDEO_SHAPES = {
    default: { label: "Default (4:3)", aspect: VIDEO_ASPECT, tag: "" },
    "9:16": { label: "Vertical (9:16)", aspect: 9 / 16, tag: "9x16" },
    "1:1": { label: "Square (1:1)", aspect: 1, tag: "1x1" },
    "16:9": { label: "Wide (16:9)", aspect: 16 / 9, tag: "16x9" },
  };
  function videoDimensions(size, shape = "default") {
    const aspect = VIDEO_SHAPES[shape]?.aspect ?? VIDEO_ASPECT;
    const even = n => Math.max(2, Math.round(n / 2) * 2);
    return aspect < 1 ? { width: even(size), height: even(size / aspect) } : { width: even(size * aspect), height: even(size) };
  }
  const OVERSHOOT = 1.04; // how far over its video budget encodeVideo lets a pass come in (the share embed's)

  // Persistent offscreen WebGLRenderer pool reused across framing previews and video exports
  // (avoids 120-350 ms of WebGL2 context creation and shader recompilation on every export).
  const videoRendererPool = new Map();
  const swWorkerPool = [];
  function compileGlProgram(gl, vsSrc, fsSrc) {
    const mk = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) || "shader compile");
      return sh;
    };
    const vs = mk(gl.VERTEX_SHADER, vsSrc), fs = mk(gl.FRAGMENT_SHADER, fsSrc);
    const pr = gl.createProgram();
    gl.attachShader(pr, vs); gl.attachShader(pr, fs);
    gl.linkProgram(pr);
    gl.deleteShader(vs); gl.deleteShader(fs);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr) || "program link");
    return pr;
  }
  const FS_TRI_VS = `#version 300 es
void main() {
  gl_Position = vec4(vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0, 0.0, 1.0);
}`;
  const STATIC_RESTORE_FS = `#version 300 es
precision highp float;
uniform sampler2D uColor;
uniform sampler2D uDepth;
out vec4 fragColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  fragColor = texelFetch(uColor, p, 0);
  gl_FragDepth = texelFetch(uDepth, p, 0).r;
}`;
  const OVERLAY_BLEND_FS = `#version 300 es
precision highp float;
uniform sampler2D uOverlay;
uniform vec2 uSize;
out vec4 fragColor;
void main() {
  fragColor = texture(uOverlay, gl_FragCoord.xy / uSize);
}`;
  // 1-pass GPU RGB -> BT.709 full-range I420 packer (+ optional overlay alpha blend),
  // matching Chromium's default VideoFrame(canvas) color_range=pc / bt709 / iec61966-2-1.
  // Renders into slice `uYOff` of a vertically stacked K-frame RGBA8 atlas of size
  // (W/4) x (H*3/2 * K) so one gl.readPixels reads K contiguous I420 frames with zero CPU repacking.
  const I420_PACK_FS = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform sampler2D uOverlay;
uniform int uW;
uniform int uH;
uniform int uYOff;
uniform int uHasOverlay;
out vec4 fragColor;
vec3 sampleRgb(vec2 uv) {
  vec3 c = texture(uSrc, uv).rgb;
  if (uHasOverlay == 1) {
    vec4 ov = texture(uOverlay, uv);
    c = mix(c, ov.rgb, ov.a);
  }
  return c;
}
float rgbToY(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float rgbToU(vec3 c) { return dot(c, vec3(-0.114572, -0.385428, 0.5)) + 0.5019608; }
float rgbToV(vec3 c) { return dot(c, vec3(0.5, -0.454153, -0.045847)) + 0.5019608; }
void main() {
  int col = int(gl_FragCoord.x);
  int row = int(gl_FragCoord.y) - uYOff;
  float fW = float(uW), fH = float(uH);
  if (row < uH) {
    float v = (float(uH - 1 - row) + 0.5) / fH;
    float x0 = float(col * 4);
    float y0 = rgbToY(sampleRgb(vec2((x0 + 0.5) / fW, v)));
    float y1 = rgbToY(sampleRgb(vec2((x0 + 1.5) / fW, v)));
    float y2 = rgbToY(sampleRgb(vec2((x0 + 2.5) / fW, v)));
    float y3 = rgbToY(sampleRgb(vec2((x0 + 3.5) / fW, v)));
    fragColor = vec4(y0, y1, y2, y3);
    return;
  }
  int halfCols = uW >> 3;
  int qH = uH >> 2;
  bool isV = row >= uH + qH;
  int planeRow = isV ? (row - uH - qH) : (row - uH);
  int sub = col >= halfCols ? 1 : 0;
  int cRow = planeRow * 2 + sub;
  int cCol0 = (col - sub * halfCols) * 4;
  float v = (float(uH - cRow * 2) - 1.0) / fH;
  vec3 c0 = sampleRgb(vec2((float(cCol0 * 2) + 1.0) / fW, v));
  vec3 c1 = sampleRgb(vec2((float((cCol0 + 1) * 2) + 1.0) / fW, v));
  vec3 c2 = sampleRgb(vec2((float((cCol0 + 2) * 2) + 1.0) / fW, v));
  vec3 c3 = sampleRgb(vec2((float((cCol0 + 3) * 2) + 1.0) / fW, v));
  fragColor = isV
    ? vec4(rgbToV(c0), rgbToV(c1), rgbToV(c2), rgbToV(c3))
    : vec4(rgbToU(c0), rgbToU(c1), rgbToU(c2), rgbToU(c3));
}`;

  function disposeGpuCache(gl, gpu) {
    if (!gpu) return;
    for (const k of ["staticFbo", "resolveFbo", "i420Fbo"]) if (gpu[k]) gl.deleteFramebuffer(gpu[k]);
    for (const k of ["staticColor", "staticDepth", "resolveTex", "i420Tex", "overlayTex"]) if (gpu[k]) gl.deleteTexture(gpu[k]);
    for (const k of ["restoreProg", "i420Prog", "ovProg"]) if (gpu[k]) gl.deleteProgram(gpu[k]);
    if (gpu.vao) gl.deleteVertexArray(gpu.vao);
  }
  function acquireVideoRenderer(transparent, msaa, preserve, preview = false) {
    const key = `${preview ? "p" : "v"}:${transparent ? 1 : 0}:${msaa ? 1 : 0}:${preserve ? 1 : 0}`;
    let entry = videoRendererPool.get(key);
    if (entry && (entry.lost || entry.renderer.getContext()?.isContextLost?.())) {
      videoRendererPool.delete(key);
      entry = null;
    }
    if (!entry) {
      if (videoRendererPool.size >= 3) {
        const [oldKey, old] = videoRendererPool.entries().next().value;
        videoRendererPool.delete(oldKey);
        try { disposeGpuCache(old.renderer.getContext(), old.gpu); old.renderer.dispose(); old.renderer.forceContextLoss(); } catch {}
      }
      let canvas;
      if (typeof OffscreenCanvas !== "undefined") {
        try { canvas = new OffscreenCanvas(2, 2); } catch { canvas = undefined; }
      }
      const renderer = new THREE.WebGLRenderer({ canvas, alpha: transparent, antialias: msaa, preserveDrawingBuffer: preserve, powerPreference: "high-performance", stencil: true });
      renderer.debug.checkShaderErrors = false;
      const gpu = {};
      entry = { renderer, gpu, lost: false };
      const dom = renderer.domElement;
      dom.addEventListener?.("webglcontextlost", () => {
        entry.lost = true;
        if (videoRendererPool.get(key) === entry) videoRendererPool.delete(key);
      });
      videoRendererPool.set(key, entry);
    }
    return entry;
  }
  function ensureStaticCache(video, gl, gpu, w, h) {
    if (gpu.staticW === w && gpu.staticH === h && gpu.staticFbo) return true;
    if (gpu.staticFbo) {
      gl.deleteFramebuffer(gpu.staticFbo);
      gl.deleteTexture(gpu.staticColor);
      gl.deleteTexture(gpu.staticDepth);
    }
    if (!gpu.vao) gpu.vao = gl.createVertexArray();
    if (!gpu.restoreProg) {
      gpu.restoreProg = compileGlProgram(gl, FS_TRI_VS, STATIC_RESTORE_FS);
      gpu.restoreUColor = gl.getUniformLocation(gpu.restoreProg, "uColor");
      gpu.restoreUDepth = gl.getUniformLocation(gpu.restoreProg, "uDepth");
    }
    const mkTex = (internal, fmt, type) => {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, fmt, type, null);
      return tex;
    };
    gpu.staticColor = mkTex(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
    gpu.staticDepth = mkTex(gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.NONE);
    gpu.staticFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, gpu.staticFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, gpu.staticColor, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, gpu.staticDepth, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    video.resetState();
    if (!ok) {
      gl.deleteFramebuffer(gpu.staticFbo); gl.deleteTexture(gpu.staticColor); gl.deleteTexture(gpu.staticDepth);
      gpu.staticFbo = gpu.staticColor = gpu.staticDepth = null;
      return false;
    }
    gpu.staticW = w; gpu.staticH = h;
    return true;
  }
  function ensureOverlayTexture(video, gl, gpu, overlay) {
    if (!gpu.vao) gpu.vao = gl.createVertexArray();
    if (!gpu.ovProg) {
      gpu.ovProg = compileGlProgram(gl, FS_TRI_VS, OVERLAY_BLEND_FS);
      gpu.ovUOv = gl.getUniformLocation(gpu.ovProg, "uOverlay");
      gpu.ovUSize = gl.getUniformLocation(gpu.ovProg, "uSize");
    }
    if (!gpu.overlayTex) gpu.overlayTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, gpu.overlayTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, overlay);
    } finally {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.bindTexture(gl.TEXTURE_2D, null);
      video.resetState();
    }
  }
  function blendOverlayOnCanvas(video, gpu, physW, physH) {
    const gl = video.getContext();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, physW, physH);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(gpu.ovProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gpu.overlayTex);
    gl.uniform1i(gpu.ovUOv, 0);
    gl.uniform2f(gpu.ovUSize, physW, physH);
    gl.bindVertexArray(gpu.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    video.resetState();
  }
  function ensureI420Pass(video, gl, gpu, physW, physH, outW, outH, batchK, overlay) {
    if (!gpu.vao) gpu.vao = gl.createVertexArray();
    if (!gpu.i420Prog) {
      gpu.i420Prog = compileGlProgram(gl, FS_TRI_VS, I420_PACK_FS);
      gpu.i420USrc = gl.getUniformLocation(gpu.i420Prog, "uSrc");
      gpu.i420UOv = gl.getUniformLocation(gpu.i420Prog, "uOverlay");
      gpu.i420UW = gl.getUniformLocation(gpu.i420Prog, "uW");
      gpu.i420UH = gl.getUniformLocation(gpu.i420Prog, "uH");
      gpu.i420UYOff = gl.getUniformLocation(gpu.i420Prog, "uYOff");
      gpu.i420UHasOv = gl.getUniformLocation(gpu.i420Prog, "uHasOverlay");
    }
    if (gpu.resW !== physW || gpu.resH !== physH || !gpu.resolveFbo) {
      if (gpu.resolveFbo) { gl.deleteFramebuffer(gpu.resolveFbo); gl.deleteTexture(gpu.resolveTex); }
      gpu.resolveTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, gpu.resolveTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, physW, physH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gpu.resolveFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, gpu.resolveFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, gpu.resolveTex, 0);
      gpu.resW = physW; gpu.resH = physH;
    }
    const fboW = outW >> 2, fboH = ((outH * 3) >> 1) * batchK;
    if (gpu.i420W !== fboW || gpu.i420H !== fboH || !gpu.i420Fbo) {
      if (gpu.i420Fbo) { gl.deleteFramebuffer(gpu.i420Fbo); gl.deleteTexture(gpu.i420Tex); }
      gpu.i420Tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, gpu.i420Tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, fboW, fboH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gpu.i420Fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, gpu.i420Fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, gpu.i420Tex, 0);
      gpu.i420W = fboW; gpu.i420H = fboH;
    }
    if (overlay) {
      if (!gpu.overlayTex) gpu.overlayTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, gpu.overlayTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, overlay); }
      finally { gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    video.resetState();
  }
  function packI420Slot(video, gpu, physW, physH, outW, outH, slot, hasOverlay) {
    const gl = video.getContext();
    const fboW = outW >> 2, sliceH = (outH * 3) >> 1, yOff = slot * sliceH;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, gpu.resolveFbo);
    gl.blitFramebuffer(0, 0, physW, physH, 0, 0, physW, physH, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, gpu.i420Fbo);
    gl.viewport(0, yOff, fboW, sliceH);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    gl.useProgram(gpu.i420Prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gpu.resolveTex);
    gl.uniform1i(gpu.i420USrc, 0);
    if (hasOverlay && gpu.overlayTex) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, gpu.overlayTex);
      gl.uniform1i(gpu.i420UOv, 1);
      gl.uniform1i(gpu.i420UHasOv, 1);
    } else {
      gl.uniform1i(gpu.i420UHasOv, 0);
    }
    gl.uniform1i(gpu.i420UW, outW);
    gl.uniform1i(gpu.i420UH, outH);
    gl.uniform1i(gpu.i420UYOff, yOff);
    gl.bindVertexArray(gpu.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, physW, physH);
    video.resetState();
  }
  function flushI420Batch(video, gpu, outW, outH, slots, dst) {
    const gl = video.getContext();
    const fboW = outW >> 2, sliceH = (outH * 3) >> 1;
    gl.bindFramebuffer(gl.FRAMEBUFFER, gpu.i420Fbo);
    gl.readPixels(0, 0, fboW, sliceH * slots, gl.RGBA, gl.UNSIGNED_BYTE, dst);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // Renders one cycle of the scene at `opts.fps` (30) on its own canvas: whole dance loops, at least
  // `opts.minCycle` (MIN_CYCLE) long so the notes don't visibly repeat. The lamp scrolls and the notes recur a whole
  // number of times per cycle, so the repeats join up. Edges are smoothed as `opts.msaa` (WebGL's own
  // multisampling, on unless false) and `opts.ss` (outside LQ, each frame drawn that many times the
  // size and scaled down; 1 by default) say: see AA_MODES. `opts.only(i)` false skips frame i
  // (a GIF's palette is made from a sample of the frames first). `opts.signal` aborted (the Save
  // button pressed again) stops it between frames.
  // With the stage effects on and a beat to keep, a video with sound (`opts.audioSeconds`, the
  // song's length in it) is filmed whole instead of as a repeating cycle, so every beat, bar and
  // drop lands with the song; a GIF's cycle gets the song's tempo rounded to whole beats over it.
  // For a share link's `embed` (see embedVideo) she's framed as the share card frames her
  // (cardCamera), on the Adaptive wash, with the jukebox set back behind her (EMBED_JUKEBOX) and the
  // notes rising around her instead of it (EMBED_NOTES), and with no 3D location: each frame is drawn
  // as a fresh page (the home server's renderer) would draw it, whatever stage is up (app.withoutLocation),
  // so the same link's video looks the same whoever filmed it. GIFs and saved videos keep the location.
  // The live view carries on meanwhile: the scene is posed for the video only while a frame is
  // drawn (filmed), put back as it was straight after, and the page gets a turn between frames.
  // If she's swapped for another uma or dance before it's done, it stops with an error.
  const MIN_CYCLE = 6, MIX_GIF_SECONDS = 10;
  const EMBED_JUKEBOX = { position: new THREE.Vector3(-0.55, 0, -2.4), turn: 22 };
  const EMBED_NOTES = { center: new THREE.Vector3(0, 0.7, 0.1), radius: { x: 0.36, y: 0.22 } };
  const sequencePeriod = () => (app.filmedPlayback?.grid ?? app.playingGrid)?.period ?? 0.5;
  const sequenceLength = (steps = []) => {
    const length = sequenceTimeline(steps ?? [], sequencePeriod()).length;
    return steps?.some(step => step.at !== undefined) ? Math.min(MAX_VIDEO_SECONDS, length) : length;
  };
  function currentMixSlots(snapshot) {
    const slot = (index, uma, dance, clip, lock, action) => ({
      slot: index, uma, dance, clip, lock, rate: snapshot?.rates.get(action) ?? lock?.rate ?? app.steadyRate(action),
    });
    const lead = slot(0, app.uma, app.curDance, app.clip, app.danceLock, app.danceAction);
    const extras = app.duet.on ? app.extraUmas().map(e =>
      slot(app.duet.extras.indexOf(e) + 1, e.uma, e.dance, e.clip, e.lock, e.action)) : [];
    return [lead, ...extras];
  }
  async function prepareSequence(signal, lengthSeconds, songOffset = 0, { straight = false, capturedTimeline = null, loopDuration = 0 } = {}) {
    const mix = automaticMixFor(app.duet);
    if (mix) {
      const snapshot = app.filmedPlayback;
      const grid = snapshot ? snapshot.grid : app.playingGrid;
      const timeline = capturedTimeline ?? await mix.recordingTimeline({
        grid, length: lengthSeconds, start: songOffset, slots: currentMixSlots(snapshot), signal, loopDuration,
      });
      const { length, blend, slots, attach } = timeline;
      const tracks = slots.map(({ uma, slot, cues }) => {
        const mixer = new THREE.AnimationMixer(uma.children[0].children[0]);
        const actions = cues.map(cue => {
          const speed = cue.lock === undefined ? (app.sequenceRate?.(slot, cue.dance) ?? { manual: false, rate: cue.rate ?? 1 }) : null;
          const lock = cue.lock !== undefined ? cue.lock : (speed.manual ? null : app.sequenceLock(cue.dance, cue.clip, grid));
          const rate = speed?.manual ? speed.rate : (lock?.rate ?? cue.rate ?? 1);
          return { ...cue, action: mixer.clipAction(cue.clip), lock, rate };
        });
        return { uma, mixer, cues: actions };
      });
      return { length, blend, timed: true, automatic: true, slots: tracks, attach };
    }
    const steps = app.danceSteps;
    if (!steps?.length) return null;
    const grid = app.filmedPlayback?.grid ?? app.playingGrid;
    const period = sequencePeriod(), { length, cues } = sequenceTimeline(steps, period);
    const timed = steps.some(step => step.at !== undefined);
    // Each performer with her stage slot: a group dance gives each slot its own part (animUrl), as live.
    const performers = [{ uma: app.uma, slot: 0 },
      ...(app.duet.on ? app.extraUmas().map(e => ({ uma: e.uma, slot: app.duet.extras.indexOf(e) + 1 })) : [])];
    const slots = await Promise.all(performers.map(async ({ uma, slot }) => {
      const mixer = new THREE.AnimationMixer(uma.children[0].children[0]);
      const size = !!uma.userData.isTall, cache = new Map();
      const list = await Promise.all(cues.map(async cue => {
        if (!cache.has(cue.dance)) cache.set(cue.dance, app.sequenceClip(cue.dance, size, slot)); // loadUmac shares the fetches
        const clip = await cache.get(cue.dance);
        signal?.throwIfAborted();
        if (!clip) return null; // a Tall slot holds its last compatible dance through Mini-only cues
        // Her Speed card's manual speed (Beat sync off) wins over the beat lock, as live (beatsync.js syncAction).
        const speed = app.sequenceRate?.(slot, cue.dance) ?? { manual: false, rate: 1 };
        const lock = speed.manual ? null : app.sequenceLock(cue.dance, clip, grid);
        return { ...cue, clip, action: mixer.clipAction(clip), lock, rate: lock?.rate ?? speed.rate };
      }));
      return { uma, mixer, cues: list.filter(Boolean) };
    }));
    // Start times count from the loop start and come round again each time the song loops, as the
    // live view's sequenceClock does (bug #696). A YouTube track's clock doesn't wrap, and neither
    // does a custom range, which plays straight through.
    const wrap = timed && !straight && !app.youtubeAudio ? (app.trackSection?.length || app.curBuf?.duration || 0) : 0;
    // Your own song's stage clock wraps at its loop too (stageClock), so its beat locks restart each lap.
    const wrapLock = wrap > 0 && !!app.customAudio;
    return { length, timed, wrap, wrapLock, blend: timed ? Math.min(period, 0.3) : Math.min(2 * period, 1.2), slots };
  }

  function poseSequence(sequence, { mixer, cues }, time) {
    const { length, blend, timed, automatic } = sequence, wrap = sequence.wrap ?? 0;
    const lap = wrap > 0 ? Math.floor(Math.max(0, time) / wrap) : 0;
    const t = timed ? (wrap > 0 ? Math.max(0, time) - lap * wrap : time) : app.mod1(time, length);
    // A switch is centred on the cue, as in Dance mix.
    const at = timed ? t : app.mod1(t + blend / 2, length);
    const lastInLap = wrap > 0 ? cues.findLastIndex(cue => cue.at < wrap) : -1; // cues past the loop never play
    let index = cues.findLastIndex(cue => cue.at <= at), carried = false;
    // Before the first start time on a later lap, she keeps the last dance of the lap before, as live.
    if (timed && index < 0 && lap > 0 && lastInLap >= 0) { index = lastInLap; carried = true; }
    if (timed && index < 0) { mixer.stopAllAction(); return false; }
    if (index < 0) index = cues.length - 1;
    const cue = cues[index];
    // The dance before: on a later lap the first cue follows the lap before's last; a timed
    // sequence's very first cue has none (no fade in).
    const prevIndex = index > 0 ? index - 1 : timed && lap > 0 ? lastInLap : timed ? -1 : cues.length - 1;
    const previous = prevIndex >= 0 ? cues[prevIndex] : null;
    const since = carried ? at + wrap - cue.at : timed ? at - cue.at : app.mod1(at - cue.at, length);
    const same = !previous || cue.action === previous.action;
    const amount = same ? 1 : Math.min(1, since / blend);
    const lockTime = sequence.wrapLock ? t : time;
    mixer.stopAllAction();
    const apply = ({ action, clip, lock, rate = 1, phase = 0 }, elapsed, weight) => {
      action.reset().setEffectiveWeight(weight).play();
      action.time = app.mod1(lock ? lock.start + lock.rate * lockTime : phase + rate * elapsed, clip.duration);
    };
    // Timed cues start on their time (not centred), so the outgoing dance has run since its own start.
    const sinceStart = from => at >= from.at ? at - from.at : at + wrap - from.at;
    if (amount < 1) {
      const elapsed = automatic ? t - previous.at : timed ? sinceStart(previous)
        : app.mod1(cue.at - previous.at, length) + since - blend / 2;
      apply(previous, elapsed, 1 - amount);
    }
    // The same dance carried over a lap keeps going rather than jumping back to its first frame.
    const elapsed = timed && previous && same && index === 0 && lap > 0 && !carried ? sinceStart(previous)
      : timed ? since : since - blend / 2;
    apply(cue, elapsed, amount);
    mixer.update(0);
    return true;
  }

  async function danceFrames(width, height, onFrame, useLq, embed, opts = {}) {
    // One reusable channel per export (unthrottled even in a background tab) instead of one per frame.
    const yieldCh = new MessageChannel();
    const yieldToPage = () => new Promise(r => { yieldCh.port1.onmessage = () => r(); yieldCh.port2.postMessage(0); });
    const speed = embed || opts.firstFrame ? "normal" : (opts.speed ?? "normal");
    const fastMode = speed === "fast", slowMode = speed === "slow";
    // Gentle's rest after a slice: yields a display frame so the live stage stays silky smooth
    // (~30-45 fps) and the UI stays responsive without sleeping away most of the export.
    const yieldSlow = () => new Promise(r => {
      if (document.hidden) setTimeout(r, 8);
      else requestAnimationFrame(() => r());
    });
    const dancer = app.uma, dance = app.mixer, action = app.danceAction, filmClip = app.clip;
    // A whole number of her loops at the speed she's dancing (beat sync), so the cycle repeats cleanly.
    // A beat-locked dance films at its locked speed (not the live view's steering) and in step:
    // with the song from its start when there's sound, else (a GIF) with a bounce low on frame 0.
    const snapshot = app.filmedPlayback;
    const rateFor = (action, lock) => snapshot?.rates.get(action) ?? lock?.rate ?? app.steadyRate(action);
    const lock = app.danceLock, rate = rateFor(action, lock), loopSecs = filmClip.duration / rate;
    const startOf = l => !l ? 0 : opts.audioSeconds ? l.start : l.low;
    const danceStart = startOf(lock);
    const fps = opts.fps ?? 30, loops = Math.max(1, Math.ceil((opts.minCycle ?? MIN_CYCLE) / loopSecs));
    const songOffset = opts.songOffset ?? 0;
    const transparent = !embed && !!opts.transparent;
    const ss = useLq && !transparent ? 1 : opts.ss ?? 1;
    const disco = embed ? false : !!app.discoBall;
    const songGrid = (app.stageFx.active() || disco) ? (snapshot ? snapshot.grid : app.playingGrid) : null;
    const spin = !embed && snapshot?.spin;
    const whole = (songGrid || opts.forceWhole || spin) && opts.audioSeconds && !opts.loopOnly;
    const seconds = whole ? opts.audioSeconds : opts.sequence?.timed ? Math.min(MAX_VIDEO_SECONDS, opts.sequence.length)
      : opts.sequence?.length ?? loops * loopSecs;
    const count = Math.max(1, Math.round(seconds * fps));
    const videoGrid = !songGrid ? null : whole || opts.sequence?.automatic ? songGrid : cycleGrid(songGrid, count / fps);
    const stageOn = app.stageFx.active();
    const jukeboxPlace = embed ? null : app.jukeboxPlace;
    // A duet's other umas: each at her own speed in a whole video; in a repeating cycle, nudged to
    // the nearest whole number of her loops over it, so she joins up too. Dancing partners in
    // unison with a dancing lead share the lead's exact rate and phase.
    const isEmoting = idx => !embed && app.emotes?.isActive(idx);
    // The live view keeps her emote on her mixer while filming (index.html's loop); a film of her
    // dance (the embed) mutes it per frame, and putting the live view back poses it again.
    const liveEmoting = idx => !!app.emotes?.isActive(idx);
    const muteEmote = idx => { if (embed && liveEmoting(idx)) app.emotes.mutePose(idx); };
    const partners = app.duet.on ? app.extraUmas().map(e => {
      const idx = app.duet.extras.indexOf(e) + 1;
      const slot = { idx, extra: e, uma: e.uma, mixer: e.mixer, action: e.action, clip: e.clip };
      if (app.duet.unison && !isEmoting(0) && !isEmoting(idx) && e.dance === app.curDance) {
        return { ...slot, length: filmClip.duration, start: danceStart, rate };
      }
      const speed = rateFor(e.action, e.lock), length = e.clip.duration, seconds = count / fps;
      return { ...slot, length, start: startOf(e.lock),
               rate: whole || e.speed?.sync === false ? speed : Math.max(1, Math.round(seconds * speed / length)) * length / seconds };
    }) : [];
    const sequenceSlots = new Map(opts.sequence?.slots.filter(s => s.cues.length).map(s => [s.uma, s]));
    // When Dance Mix is live-chaining during filming, keep any non-sequence fallback (e.g. One dance loop
    // or frames before a timed sequence's first cue) on its own mixer so the live crossfade is untouched.
    const isolateLiveMix = !embed && !!app.danceMixOn;
    const makeFilmPose = (umaObj, c) => {
      const m = new THREE.AnimationMixer(umaObj.children[0].children[0]);
      return { mixer: m, action: m.clipAction(c).play() };
    };
    const leadFallback = isolateLiveMix && (!sequenceSlots.has(app.uma) || opts.sequence?.timed) ? makeFilmPose(app.uma, filmClip) : null;
    const partnerFallbacks = new Map();
    if (isolateLiveMix) {
      for (const p of partners) {
        if (!sequenceSlots.has(p.uma) || opts.sequence?.timed) partnerFallbacks.set(p.uma, makeFilmPose(p.uma, p.clip));
      }
    }
    // mixer.setTime(t) poses her t seconds in at the action's speed. The live pose is put back from
    // the live mixer's current action (and any outgoing Dance Mix crossfade action) so live switches stay smooth.
    const livePoseOf = (m, act, from) => ({
      time: m.time,
      action: act,
      danceTime: act?.time ?? 0,
      rate: act?.getEffectiveTimeScale() ?? 1,
      from: from && from !== act ? from : null,
      fromTime: from && from !== act ? from.time : 0,
      fromRate: from && from !== act ? from.getEffectiveTimeScale() : 1,
    });
    const putBackOf = (m, live) => {
      m.time = live.time;
      if (live.action?.isRunning()) {
        live.action.setEffectiveTimeScale(live.rate);
        live.action.time = live.danceTime;
      }
      if (live.from?.isRunning()) {
        live.from.setEffectiveTimeScale(live.fromRate);
        live.from.time = live.fromTime;
      }
      m.update(0);
    };
    const livePose = () => livePoseOf(app.mixer, app.danceAction, app.activeFadeFrom);
    const putBack = live => putBackOf(app.mixer, live);
    // The Christmas stage (xmas.js): an embed's only in the season, 5-25 Dec (opts.festive), else as the page is.
    const festive = embed ? !!opts.festive : app.festiveStage;
    const cycleNotes = createNotes({ ...app.NOTES, ...(embed ? EMBED_NOTES : {}), period: count / fps, festive });
    cycleNotes.group.visible = false;
    if (!embed) {
      app.notes.group.getWorldPosition(cycleNotes.group.position);
      app.notes.group.parent.getWorldScale(cycleNotes.group.scale);
    }
    let video = null, gpu = null, gl = null, videoLq = null, frameBackdrop = null, animatedBackdrop = null;
    let rendererEntry = null, small = null, useGpuI420 = false, useGpuOverlay = false, i420BatchK = 1, physW = 0, physH = 0;
    const laps = Math.max(1, Math.round(count / fps * 1000 / LAMP_PERIOD_MS));
    app.jukeboxMixer.update(10); // finish the pop-in if it's still going

    // Poses everything for the video's frame i, draws it, and puts the live view back.
    // Tall models keep their own cloth-sim state across exported frames, warmed up before the first
    // frame and restored to the live view's state in the finally so the live stage never twitches.
    const filmCloth = new Map();
    const filmHeads = !embed && app.headtracking?.createFilmRender();
    let lastFilmFrame = -1;
    let lastHeadFrame = -1;
    function poseDancers(frameIdx) {
      app.ragdolls?.lift(); // (ragdoll.js: lying where they fell, all film long)
      app.poser?.lift(); // posed umas (pose.js): the film's mixers write under the pose, as live
      try { poseFilmDancers(frameIdx); } finally { app.poser?.apply(); app.ragdolls?.apply(); }
    }
    function poseFilmDancers(frameIdx) {
      const time = frameIdx / fps, songT = songOffset + time;
      const lead = sequenceSlots.get(app.uma);
      if (isEmoting(0)) {
        lead?.mixer.stopAllAction();
        leadFallback?.mixer.stopAllAction();
        app.emotes.poseSlot(0, app.mixer, app.uma, app.danceAction, app.activeFadeFrom, time);
      } else if (muteEmote(0), !lead || !poseSequence(opts.sequence, lead, songT)) {
        const fm = leadFallback?.mixer ?? app.mixer, fa = leadFallback?.action ?? action;
        if (leadFallback) fa.reset().setEffectiveWeight(1).play();
        fa.setEffectiveTimeScale(rate); // as filming started, even if the song has changed since
        if (danceStart || songOffset) { // in step with the beat (see danceStart) — single mixer eval
          fa.time = app.mod1(danceStart + rate * songT, filmClip.duration);
          fm.update(0);
        } else {
          fm.setTime(time);
        }
      }
      app.uma.scale.setScalar(1); // not part way through popping in
      app.uma.rotation.y = 0; // the slot's transform is inside the pop-in wrapper
      app.uma.userData.updateFace();
      for (const p of partners) {
        const slot = sequenceSlots.get(p.uma), fb = partnerFallbacks.get(p.uma);
        if (isEmoting(p.idx)) {
          slot?.mixer.stopAllAction();
          fb?.mixer.stopAllAction();
          app.emotes.poseSlot(p.idx, p.mixer, p.uma, p.extra.action, p.extra.fade?.from, time);
        } else if (muteEmote(p.idx), !slot || !poseSequence(opts.sequence, slot, songT)) {
          const fm = fb?.mixer ?? p.mixer, fa = fb?.action ?? p.action;
          if (fb) fa.reset().setEffectiveWeight(1).play();
          fa.setEffectiveTimeScale(p.rate);
          if (p.start || songOffset) {
            fa.time = app.mod1(p.start + p.rate * songT, p.length);
            fm.update(0);
          } else {
            fm.setTime(time);
          }
        }
        p.uma.scale.setScalar(1);
        p.uma.rotation.y = 0;
        p.uma.userData.updateFace();
      }
    }
    const clothDancers = [app.uma, ...partners.map(p => p.uma)].filter(r => r?.userData.updateCloth?.save);
    function saveLiveState() {
      const liveCloth = new Map();
      for (const r of clothDancers) liveCloth.set(r, r.userData.updateCloth.save());
      return {
        pose: livePose(), scale: app.uma.scale.x, turn: app.uma.rotation.y, notes: app.notes.group.visible,
        background: app.scene.background, fxGroup: app.stageFx.group.visible, jukebox: app.jukebox.visible,
        at: app.jukebox.position.clone(), facing: app.jukebox.rotation.y,
        jukeScale: jukeboxPlace && app.jukebox.scale.clone(),
        others: partners.map(p => ({ pose: livePoseOf(p.mixer, p.extra.action, p.extra.fade?.from),
                                     scale: p.uma.scale.x, turn: p.uma.rotation.y })),
        liveCloth,
      };
    }
    function restoreLiveState(live) {
      app.ragdolls?.lift();
      app.poser?.lift();
      try { restoreLive(live); } finally { if (app.poser?.anyPosing() || app.ragdolls?.any()) { app.poser?.apply(); app.ragdolls?.apply(); app.followHands?.(); } }
    }
    function restoreLive(live) {
      for (const slot of sequenceSlots.values()) slot.mixer.stopAllAction();
      leadFallback?.mixer.stopAllAction();
      for (const fb of partnerFallbacks.values()) fb.mixer.stopAllAction();
      if (!embed && !transparent && app.cameraBackdrop?.on) app.cameraBackdrop.fit();
      delete app.jukeboxModel.userData.lampScroll;
      cycleNotes.group.visible = false;
      app.notes.group.visible = live.notes;
      app.stageFx.group.visible = live.fxGroup;
      app.jukebox.visible = live.jukebox;
      app.jukebox.position.copy(live.at);
      app.jukebox.rotation.y = live.facing;
      if (live.jukeScale) app.jukebox.scale.copy(live.jukeScale);
      app.scene.background = live.background;
      app.uma.scale.setScalar(live.scale);
      app.uma.rotation.y = live.turn;
      putBack(live.pose);
      if (liveEmoting(0)) app.emotes.poseSlot(0, app.mixer, app.uma, app.danceAction, app.activeFadeFrom);
      app.uma.userData.updateFace();
      partners.forEach((p, k) => {
        const was = live.others[k];
        putBackOf(p.mixer, was.pose);
        if (liveEmoting(p.idx)) app.emotes.poseSlot(p.idx, p.mixer, p.uma, p.extra.action, p.extra.fade?.from);
        p.uma.scale.setScalar(was.scale);
        p.uma.rotation.y = was.turn;
        p.uma.userData.updateFace();
      });
      for (const [r, snap] of live.liveCloth) r.userData.updateCloth.restore(snap);
      app.followHands?.(); // Return held props to the live pose between preview and export frames.
    }
    let followHead = null, placeFollowCamera = null;
    function renderFilmFrame(i, cam, resumeCloth) {
      const trackHeads = !!(filmHeads && app.headtracking.active());
      const stepCloth = stepDt => {
        for (const r of clothDancers) r.userData.updateCloth(stepDt, { film: true });
      };
      let stepDt = 1 / fps;
      if (clothDancers.length) {
        if (lastFilmFrame < 0) {
          for (const r of clothDancers) r.userData.updateCloth.reset();
          const warm = Math.min(count, Math.max(1, Math.round(fps * 0.4)));
          for (let k = warm; k >= 1; k--) {
            poseDancers((i - k + count) % count);
            if (trackHeads) {
              if (followHead) placeFollowCamera(cam);
              app.scene.updateMatrixWorld(true);
              filmHeads(cam, 1 / fps, () => stepCloth(1 / fps));
            } else {
              stepCloth(1 / fps);
            }
          }
        } else {
          if (resumeCloth) for (const r of clothDancers) r.userData.updateCloth.restore(filmCloth.get(r));
          stepDt = Math.max(1, i - lastFilmFrame) / fps;
        }
        lastFilmFrame = i;
      }
      poseDancers(i);
      if (followHead) placeFollowCamera(cam);
      const runFrame = () => {
        if (clothDancers.length) stepCloth(stepDt);
        app.jukeboxModel.userData.lampScroll = (i / count * laps) % 1;
        app.notes.group.visible = false;
        const hideJuke = !embed && !!app.hideJukebox;
        cycleNotes.group.visible = !hideJuke && !app.hideNotes;
        const frameBeat = videoGrid ? beatAt(videoGrid, songOffset + i / fps) : null;
        if (frameBeat && app.stageFx.settings.show) frameBeat.grid = videoGrid;
        app.poseStage(frameBeat, cam,
                  { playing: stageOn, time: i / fps, ambientPeriod: count / fps, notes: cycleNotes, notesClock: i / fps, jukebox: app.jukeboxModel, video: true, embed, festive, disco });
        if (!hideJuke) cycleNotes.render(i / fps, app.stageFx.bop);
        if (embed) {
          app.jukebox.visible = true;
          app.jukebox.position.copy(EMBED_JUKEBOX.position);
          app.jukebox.rotation.y = THREE.MathUtils.degToRad(EMBED_JUKEBOX.turn);
        } else if (hideJuke) {
          app.jukebox.visible = false;
        } else if (jukeboxPlace) {
          app.jukebox.visible = true;
          app.jukebox.position.set(jukeboxPlace.x, 0, jukeboxPlace.z);
          app.jukebox.rotation.y = jukeboxPlace.yaw;
          app.jukebox.scale.setScalar(0.66);
        }
        if (transparent) {
          app.stageFx.group.visible = false;
          app.scene.background = null;
        } else if (frameBackdrop) app.scene.background = frameBackdrop;
        else if (!embed && app.cameraBackdrop?.on) {
          app.cameraBackdrop.fit(width / height);
          app.cameraBackdrop.touch();
        }
        draw();
      };
      const draw = () => {
        if (rendererEntry.lost || gl.isContextLost?.()) throw new Error("WebGL context lost during export");
        try {
          if (!transparent) app.stageFx.settings.show?.prepare(video, cam);
          if (videoLq) { videoLq.render(app.scene, cam, i / fps); return; }
          if (staticCacheActive) {
            if (!staticCaptured) {
              // Capture static opaque stage + background once into staticFbo (keeping renderer's target null
              // so sRGB output and backdrop.js linearOut=0 match the default framebuffer identically).
              // Transparent 3D stage meshes (foliage/glows/fog planes) stay out of the static cache so
              // they keep sorting properly in front of umas during the dynamic pass.
              video.setRenderTarget(null);
              video.clear();
              const savedScene = app.scene.children.map(c => [c, c.visible]);
              const savedFx = app.stageFx.group.children.map(c => [c, c.visible]);
              const savedTree = [];
              const savedBdTrans = [];
              const bdRoot = app.backdrops?.root;
              const staticSet = new Set(staticObjs);
              try {
                for (const c of app.scene.children) {
                  if (c === bdRoot) continue;
                  if (c === app.stageFx.group && staticObjs.length) continue;
                  c.visible = false;
                }
                if (bdRoot) {
                  bdOpaqueMeshes = [];
                  bdRoot.traverse(o => {
                    if (!o.isMesh || !o.visible) return;
                    const mats = Array.isArray(o.material) ? o.material : [o.material];
                    if (mats.some(m => m?.transparent)) {
                      savedBdTrans.push([o, o.visible]);
                      o.visible = false;
                    } else {
                      bdOpaqueMeshes.push(o);
                    }
                  });
                }
                if (staticObjs.length) {
                  for (const c of app.stageFx.group.children) {
                    let keep = staticSet.has(c);
                    if (!keep && c.children?.length) {
                      for (const gc of c.children) if (staticSet.has(gc)) { keep = true; break; }
                      if (keep) {
                        for (const gc of c.children) { savedTree.push([gc, gc.visible]); if (!staticSet.has(gc)) gc.visible = false; }
                      }
                    }
                    if (!keep) c.visible = false;
                  }
                }
                // 1) Render to single-sampled staticFbo for exact staticDepth.
                // 2) If MSAA is active, also render once to the MSAA default framebuffer and resolve COLOR
                //    into staticColor so static edges keep full 4x MSAA anti-aliasing (~1.5 ms once per export).
                gl.bindFramebuffer(gl.FRAMEBUFFER, gpu.staticFbo);
                gl.viewport(0, 0, physW, physH);
                video.render(app.scene, cam);
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                video.resetState();
                if (opts.msaa !== false) {
                  gl.viewport(0, 0, physW, physH);
                  video.render(app.scene, cam);
                  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
                  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, gpu.staticFbo);
                  gl.blitFramebuffer(0, 0, physW, physH, 0, 0, physW, physH, gl.COLOR_BUFFER_BIT, gl.NEAREST);
                  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                  video.resetState();
                }
                if (bdRoot) bdRoot.matrixWorldAutoUpdate = false;
                staticCaptured = true;
              } finally {
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                video.resetState();
                for (const [o, v] of savedBdTrans) o.visible = v;
                for (const [o, v] of savedTree) o.visible = v;
                for (const [o, v] of savedFx) o.visible = v;
                for (const [o, v] of savedScene) o.visible = v;
              }
            }
            // Restore static color + depth into the MSAA default framebuffer via 1 fullscreen triangle,
            // clear stencil, and draw dynamic objects (+ any transparent 3D stage meshes).
            const hadOpaqueBd = bdOpaqueMeshes.map(o => [o, o.visible]);
            const hadStatic = staticObjs.map(o => [o, o.visible]);
            const savedBg = app.scene.background;
            for (const [o] of hadOpaqueBd) o.visible = false;
            for (const [o] of hadStatic) o.visible = false;
            app.scene.background = null;

            const prevAutoClear = video.autoClear;
            try {
              gl.bindFramebuffer(gl.FRAMEBUFFER, null);
              gl.viewport(0, 0, physW, physH);
              gl.disable(gl.SCISSOR_TEST);
              gl.disable(gl.BLEND);
              gl.disable(gl.CULL_FACE);
              gl.disable(gl.STENCIL_TEST);
              gl.colorMask(true, true, true, true);
              gl.depthMask(true);
              gl.enable(gl.DEPTH_TEST);
              gl.depthFunc(gl.ALWAYS);
              gl.stencilMask(0xff);
              gl.clearStencil(0);
              gl.clear(gl.STENCIL_BUFFER_BIT);
              gl.useProgram(gpu.restoreProg);
              gl.activeTexture(gl.TEXTURE0);
              gl.bindTexture(gl.TEXTURE_2D, gpu.staticColor);
              gl.uniform1i(gpu.restoreUColor, 0);
              gl.activeTexture(gl.TEXTURE1);
              gl.bindTexture(gl.TEXTURE_2D, gpu.staticDepth);
              gl.uniform1i(gpu.restoreUDepth, 1);
              gl.bindVertexArray(gpu.vao);
              gl.drawArrays(gl.TRIANGLES, 0, 3);
              gl.bindVertexArray(null);
              video.resetState();

              video.autoClear = false;
              video.render(app.scene, cam);
            } finally {
              video.autoClear = prevAutoClear;
              app.scene.background = savedBg;
              for (const [o, v] of hadOpaqueBd) o.visible = v;
              for (const [o, v] of hadStatic) o.visible = v;
            }
            return;
          }
          video.render(app.scene, cam);
        } finally {
          if (!transparent) app.stageFx.settings.show?.finish?.();
        }
      };
      if (trackHeads) {
        app.scene.updateMatrixWorld(true);
        filmHeads(cam, (i - lastHeadFrame) / fps, runFrame);
        lastHeadFrame = i;
      } else {
        runFrame();
      }
      if (small) {
        if (transparent) small.clearRect(0, 0, width, height);
        small.drawImage(video.domElement, 0, 0, width, height);
      }
    }
    // Frames are filmed in slices: the live view is posed for the video once a slice (not once a
    // frame), the slice's frames filmed back to back, and the live view put back after it, with the
    // page getting its turn between slices. Fast films it all as one slice (the live view paused), with
    // the page's turn every SLICE_MS.fast; Normal's slices are short enough that the live stage keeps
    // drawing between them; Gentle rests a display frame and more after each short slice, so the PC
    // is mostly idle. The video's cloth carries on from slice to slice (filmCloth), as the live view's does.
    const SLICE_MS = { fast: 60, normal: 32, slow: 18 };
    const sliceMs = SLICE_MS[speed] ?? SLICE_MS.normal;
    let slice = null;
    let staticCacheActive = false, staticCaptured = false, staticObjs = [], bdOpaqueMeshes = [];
    function openSlice() {
      if (slice) return;
      app.setRenderPaused?.(true); // while she's posed for the video (an encoder wait can let a frame in)
      slice = { live: saveLiveState(), located: null, first: true };
      if (embed || transparent) slice.located = app.withoutLocation({ preserveCustomLighting: transparent });
    }
    function closeSlice() {
      if (!slice) return;
      const { live, located } = slice;
      slice = null;
      if (lastFilmFrame >= 0) for (const r of clothDancers) filmCloth.set(r, r.userData.updateCloth.save());
      try { located?.(); }
      finally {
        restoreLiveState(live);
        app.setRenderPaused?.(false);
      }
    }

    try {
      app.scene.add(cycleNotes.group);
      rendererEntry = acquireVideoRenderer(transparent, opts.msaa ?? true, !!(useLq && !transparent), !!opts.firstFrame);
      video = rendererEntry.renderer;
      gpu = rendererEntry.gpu;
      gl = video.getContext();
      if (transparent) video.setClearColor(0x000000, 0);
      else video.setClearColor(0x000000, 1);
      videoLq = useLq && !transparent ? createLowBitrate(video) : null;
      videoLq?.setAspect(width / height); // starts on a keyframe, so each loop opens fresh
      video.setPixelRatio(ss);
      video.setSize(width, height, false);
      physW = Math.round(width * ss); physH = Math.round(height * ss);
      useGpuI420 = !!opts.readI420 && !transparent && !useLq && gl instanceof WebGL2RenderingContext;
      useGpuOverlay = !useGpuI420 && !!opts.gpuOverlay && ss === 1 && !transparent && !useLq && gl instanceof WebGL2RenderingContext;
      i420BatchK = useGpuI420 ? Math.max(1, Math.min(opts.readI420.batchK || 8, Math.floor(gl.getParameter(gl.MAX_TEXTURE_SIZE) / ((height * 3) >> 1)))) : 1;
      if (useGpuI420) ensureI420Pass(video, gl, gpu, physW, physH, width, height, i420BatchK, opts.overlay || null);
      else if (useGpuOverlay) ensureOverlayTexture(video, gl, gpu, opts.gpuOverlay);
      small = useGpuI420 || (useLq && !transparent) || ss === 1 ? null : new OffscreenCanvas(width, height).getContext("2d"); // to scale it down to
      if (small) small.imageSmoothingQuality = "high";
      frameBackdrop = transparent ? null : (embed || app.scene.background === app.pageBackdrop
        ? app.stageBackdrop(width * ss, height * ss, embed || undefined, undefined, festive, !embed) : null);
      const customFrames = !embed && !opts.firstFrame && frameBackdrop ? app.customBackdropFrames : null;
      if (!embed) app.refreshStageLighting?.();
      if (customFrames) animatedBackdrop = await customFrames(frameBackdrop, opts.signal);
      let cam;
      if (embed) {
        muteEmote(0); // she's measured dancing, as she's filmed
        const live = livePose();
        action.setEffectiveTimeScale(rate);
        cam = cardCamera(width / height, Array.from({ length: 24 }, (_, i) => i / 24 * count / fps), partners);
        putBack(live);
        if (liveEmoting(0)) app.emotes.poseSlot(0, app.mixer, app.uma, app.danceAction, app.activeFadeFrom);
      } else {
        cam = app.camera.clone(); // from where the camera is, if it's been unlocked and turned
        cam.zoom = cam.userData.lensZoom ?? 1; // the Scene Zoom slider
        if (app.freeCamera) {
          cam.clearViewOffset(); // the page's room for the Customise panel isn't the video's
          cam.aspect = width / height;
          cam.updateProjectionMatrix();
        } else {
          app.frame(cam, width / height, opts.marginX);
        }
      }
      // Keyframes (camera-path.js) start from their first view and go round for as long as the video lasts.
      const path = spin ? spin.path : !embed && opts.firstFrame ? app.pathFilm?.() : null, pathNow = path && pathView();
      const placePathCamera = i => {
        path.sample(path.sample.after(0, i / fps), pathNow);
        cam.position.copy(pathNow.position);
        app.cameraAboveFloor?.(cam, pathNow.target);
        cam.lookAt(pathNow.target);
        cam.fov = pathNow.fov;
        cam.zoom = cam.userData.lensZoom = pathNow.zoom;
        cam.updateProjectionMatrix();
      };
      const spinOffset = spin && !path ? spin.position.clone().sub(spin.target) : null;
      // Follow head (camera-motion.js): the camera keeps its offset from her head, which moves with her.
      // The Save sheet's framing preview has no snapshot yet: it asks the page where the camera is now.
      const follow = spin ? spin.follow : !embed && opts.firstFrame ? app.followFilm?.() : null;
      const followOffset = spin ? spinOffset : follow?.camOffset;
      const followModel = follow ? (follow.slot === 0 ? app.uma : app.duet.extras[follow.slot - 1]?.uma) : null;
      followHead = followModel?.getObjectByName("Head") ?? null;
      placeFollowCamera = c => {
        followHead.updateWorldMatrix(true, false);
        const target = followHead.getWorldPosition(new THREE.Vector3()).add(follow.offset);
        c.position.copy(target).add(followOffset);
        c.lookAt(target);
        app.cameraAboveFloor?.(c, target); // as the live camera does
      };
      // Enable static background Color+Depth FBO cache when camera & 3D backdrop are stationary (and not fading in).
      const canStaticCache = !spin && !transparent && !useLq && !animatedBackdrop && !opts.firstFrame
        && !(!embed && (app.cameraBackdrop?.on || app.backdrops?.fading)) && gl instanceof WebGL2RenderingContext;
      if (canStaticCache) {
        staticObjs = app.stageFx?.staticObjects?.(festive) ?? [];
        const hasBd = !embed && !!app.backdrops?.root?.visible;
        if (hasBd || staticObjs.length > 0) {
          staticCacheActive = ensureStaticCache(video, gl, gpu, physW, physH);
        }
      }
      let sliceAt = performance.now();
      let batchSlot = 0, batchIndices = [];
      let frozenBdRoot = null;
      const dizzyDancers = [app.uma, ...partners.map(p => p.uma)].filter(r => r?.userData.waitDizzyAssets);
      if (dizzyDancers.length) {
        let needDizzy = dizzyDancers.some(r => r.userData.isDizzy?.());
        if (!needDizzy) {
          const clips = [filmClip, ...partners.map(p => p.clip)];
          if (opts.sequence?.slots) for (const s of opts.sequence.slots) for (const c of s.cues) if (c.clip) clips.push(c.clip);
          needDizzy = clips.some(c => c?.tracks?.some(tr => {
            if (!/^Eye_[LR]_Ctrl\.position\[x\]$/.test(tr.name)) return false;
            const v = tr.values;
            for (let k = 0; k < v.length; k++) if (Math.round(v[k]) === 14) return true;
            return false;
          }));
        }
        if (needDizzy) {
          await dizzyDancers[0].userData.waitDizzyAssets();
          opts.signal?.throwIfAborted();
        }
      }
      performance.mark("video:filming");
      for (let i = 0; i < count; i++) {
        opts.signal?.throwIfAborted();
        if (app.uma !== dancer || app.mixer !== dance || partners.some(p => !app.duet.extras.some(e => e.mixer === p.mixer))) throw new Error("She changed while being filmed");
        if (opts.only && !opts.only(i, count)) continue;
        if (animatedBackdrop) await animatedBackdrop.draw(i / fps);
        if (path) placePathCamera(i);
        else if (spinOffset) {
          // Camera motion (camera-motion.js), from where the camera was when filming began.
          cameraMotion(spin.mode, spinOffset, i / fps, spin.speed, cam.position).add(spin.target);
          cam.lookAt(spin.target);
        }
        openSlice();
        renderFilmFrame(i, cam, slice.first);
        if (staticCaptured && !frozenBdRoot && app.backdrops?.root) frozenBdRoot = app.backdrops.root;
        slice.first = false;
        if (useGpuI420) {
          if (i === 0) opts.readI420.onCover?.(video.domElement);
          packI420Slot(video, gpu, physW, physH, width, height, batchSlot, !!opts.overlay);
          batchIndices.push(i);
          batchSlot++;
          const nextIsBoundary = i + 1 === count || opts.readI420.isBoundary?.(i + 1, count);
          if (batchSlot === i420BatchK || nextIsBoundary) {
            const buf = opts.readI420.acquireBatch(i420BatchK);
            flushI420Batch(video, gpu, width, height, batchSlot, buf);
            await onFrame(buf, batchIndices, count, 1 / fps);
            batchSlot = 0;
            batchIndices = [];
          }
        } else {
          if (useGpuOverlay) blendOverlayOnCanvas(video, gpu, physW, physH);
          await onFrame(small?.canvas ?? video.domElement, i, count, 1 / fps);
        }
        if (i === 0) performance.mark("video:first-frame");
        if (opts.firstFrame) break;
        if (performance.now() - sliceAt >= sliceMs && batchSlot === 0) {
          if (!fastMode) closeSlice(); // so the live view gets its frames
          if (slowMode) await yieldSlow(performance.now() - sliceAt);
          else await yieldToPage();
          sliceAt = performance.now();
        }
      }
      if (frozenBdRoot) frozenBdRoot.matrixWorldAutoUpdate = true;
      performance.mark("video:filmed");
    } finally {
      if (app.backdrops?.root) app.backdrops.root.matrixWorldAutoUpdate = true;
      closeSlice();
      leadFallback?.mixer.stopAllAction();
      for (const fb of partnerFallbacks.values()) fb.mixer.stopAllAction();
      app.scene.remove(cycleNotes.group);
      cycleNotes.dispose();
      videoLq?.dispose();
      animatedBackdrop?.dispose();
      frameBackdrop?.dispose();
      // Keep the pooled WebGLRenderer alive for instant reuse on subsequent exports.
      yieldCh.port1.close();
      yieldCh.port2.close();
    }
    return count / fps;
  }

  // The share card's framing (tools/share_card.py, share.php): her outfit thumbnail's box, head to
  // toe with 0.06 clear above and below as thumbs.html frames it, CARD.umaHeight tall and standing
  // on the card's shadow at CARD.umaBottom, out of CARD.size. Dances bob and crouch, so her height
  // is taken from where her head is most of the time (the median over `times`), not at one moment.
  // A little shorter than on the still card, so jumps and raised arms stay in the picture.
  const CARD = { size: 400, umaHeight: 340, umaBottom: 396 };
  function cardCamera(aspect, times, partners = []) {
    const head = app.uma.getObjectByName("Head"), at = new THREE.Vector3();
    const heights = times.map(t => {
      app.mixer.setTime(t);
      app.uma.updateMatrixWorld(true);
      return head ? head.getWorldPosition(at).y : new THREE.Box3().setFromObject(app.uma).max.y - 0.6;
    }).sort((a, b) => a - b);
    const box = heights[heights.length >> 1] + 0.6 + 0.12; // thumbs.html's outfitThumb
    const duetWidth = partners.length ? 2 * (Math.max(Math.abs(app.uma.position.x),
      ...partners.map(p => Math.abs(p.uma.position.x))) + 0.65) : 0;
    const view = Math.max(box * CARD.size / CARD.umaHeight, duetWidth / aspect);
    const mid = -0.06 - (CARD.size - CARD.umaBottom) / CARD.size * view + view / 2;
    const cam = new THREE.PerspectiveCamera(20, aspect, 0.05, 20);
    cam.position.set(0, mid, view / 2 / Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)));
    cam.lookAt(0, mid, 0);
    return cam;
  }

  // The song as it's heard: through the LQ chain if that's on. Always resampled to
  // 48 kHz, which every encoder accepts. A song longer than MAX_VIDEO_SECONDS
  // is cut there, fading out over its last FADE_SECONDS rather than stopping dead. The encoders
  // round the audio up to whole frames, plus Opus's 312-sample lead-in, so a cut at exactly 30 s
  // comes out at 30.016 (AAC) or 30.02: the cut lands on a whole number of AAC's 1024-sample
  // frames with one to spare, which leaves both under MAX_VIDEO_SECONDS.
  // Saved videos (`fill`) are always `seconds` long, the song looping round to fill them (the songs
  // are loops), and fade only if that cuts a pass of the song short.
  const MAX_VIDEO_SECONDS = 30, FADE_SECONDS = 2;
  // How many 48 kHz samples renderSong's sound will be (known before it's rendered, so filming needn't wait for it).
  function songPlan(buf, seconds = MAX_VIDEO_SECONDS, fill = false, exact = false, section = null) {
    const customSec = section?.custom && section.length > 0;
    const secStart = customSec ? Math.min(buf.duration, Math.max(0, section.start)) : 0;
    const secEnd = customSec ? Math.min(buf.duration, Math.max(secStart + 0.05, section.end)) : buf.duration;
    const secDur = Math.max(0.05, secEnd - secStart);
    const limit = exact ? Math.round(seconds * 48000) : (Math.floor(seconds * 48000 / 1024) - 1) * 1024;
    const samples = fill ? limit : Math.min(Math.ceil(secDur * 48000), limit);
    return { customSec, secStart, secEnd, secDur, samples };
  }
  async function renderSong(buf, useLq, seconds = MAX_VIDEO_SECONDS, fill = false, exact = false, section = null) {
    const { customSec, secStart, secEnd, secDur, samples } = songPlan(buf, seconds, fill, exact, section);
    const length = samples / 48000, into = length % secDur;
    const off = new OfflineAudioContext(2, samples, 48000);
    const src = off.createBufferSource();
    src.buffer = buf;
    src.loop = fill;
    if (customSec) {
      src.loopStart = secStart;
      src.loopEnd = secEnd;
    }
    const out = off.createGain();
    out.connect(off.destination);
    if (fill ? into > 0.05 && secDur - into > 0.05 : secDur > length + 0.01) {
      out.gain.setValueAtTime(1, Math.max(0, length - FADE_SECONDS));
      out.gain.linearRampToValueAtTime(0, length);
    }
    if (useLq) {
      const chain = app.lqChain(off);
      await chain.ready;
      src.connect(chain.input);
      chain.output.connect(out);
    } else {
      src.connect(out);
    }
    if (customSec) src.start(0, secStart, fill ? undefined : secDur);
    else src.start();
    return off.startRendering();
  }

  // The overlays' fonts: the system's, then our own cut of Noto Sans JP and Noto Color Emoji for
  // the Japanese and emoji in names and song titles (tools/overlay_fonts.py; build.mjs stamps
  // OVERLAY_FONTS_V). Without them a Chrome with no such fonts (the home renderer's) draws boxes.
  // overlayFonts() loads them once; every path that draws an overlay awaits it first.
  const OVERLAY_FONTS_V = "d7c947bb";
  const OVERLAY_FONT = `system-ui, "Uma Overlay JP", "Uma Overlay Emoji", sans-serif`;
  // Headings and numbers in the page's display face (style.css's --display, fonts/display.woff2),
  // as the page's banner, score and buttons have them.
  const OVERLAY_DISPLAY = `"UmadleDisplay", ${OVERLAY_FONT}`;
  let overlayFontsLoad = null;
  function overlayFonts() {
    return overlayFontsLoad ??= Promise.all([...[["Uma Overlay JP", "overlay-jp.woff2", "100 900"],
                                                 ["Uma Overlay Emoji", "overlay-emoji.woff2", "normal"]].map(async ([family, file, weight]) => {
      try {
        const face = new FontFace(family, `url(${new URL(`./fonts/${file}?v=${OVERLAY_FONTS_V}`, import.meta.url)})`, { weight });
        document.fonts.add(await face.load());
      } catch (e) {
        console.warn(`Overlay font ${file} didn't load`, e); // the overlay still draws, in the system's fonts
      }
    }), document.fonts.load(`700 20px "UmadleDisplay"`).catch(e => console.warn("Display font didn't load", e))]); // declared by style.css
  }
  // A card like the page's: its fill with a soft shadow under it, then an edge.
  function overlayCard(g, color, x, y, w, h, r, edge, edgeWidth = 1, glow = null) {
    g.save();
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    g.shadowColor = glow ?? color("--shade");
    g.shadowBlur = 16;
    g.shadowOffsetY = 3;
    g.fillStyle = color("--card");
    g.fill();
    g.shadowColor = "transparent";
    if (edge) {
      g.beginPath();
      g.roundRect(x + edgeWidth / 2, y + edgeWidth / 2, w - edgeWidth, h - edgeWidth, r - edgeWidth / 2); // inside, like an inset ring
      g.lineWidth = edgeWidth;
      g.strokeStyle = edge;
      g.stroke();
    }
    g.restore();
  }
  // The page's pink gradient (--accent-grad) across x..x+w.
  function accentGrad(g, color, x, w) {
    const grad = g.createLinearGradient(x, 0, x + w, 0);
    grad.addColorStop(0, color("--accent-soft") || "#f25ca0");
    grad.addColorStop(1, color("--accent-deep") || "#d63d86");
    return grad;
  }
  // The score card's edge and glow by rarity (style.css's #score[data-level]).
  const SCORE_EDGES = [null, ["rgba(138,146,162,.32)"], ["rgba(186,138,170,.32)"], ["rgba(242,131,180,.34)"],
                       ["rgba(224,85,154,.38)", "rgba(224,85,154,.16)"], ["rgba(235,176,34,.52)", "rgba(235,176,34,.22)"],
                       ["rgba(224,85,154,.48)", "rgba(224,85,154,.24)"]];

  // A daily roll's video carries the roll over the top of every frame: a Shared roll tag with the
  // day it was rolled, its score in the corner (if the table knows it), and small subtitles with
  // the uma, her outfit and the song. `show` says which of those (tag, score, uma, song) to draw:
  // the daily panel's On the video switches.
  // Song credits show "Artist - Title", never the file's extension.
  const songLabel = song => String(song ?? "").replace(/\.(mp3|ogg|wav|m4a|flac|opus|aac|webm)$/i, "");
  function rollOverlay(width, height, uma, song, day, score, scale = 1, show = { tag: true, score: true, uma: true, song: true }) {
    song = songLabel(song);
    const c = new OffscreenCanvas(Math.round(width * scale), Math.round(height * scale)), g = c.getContext("2d");
    g.scale(scale, scale);
    const css = getComputedStyle(document.documentElement), color = name => css.getPropertyValue(name).trim();
    const date = new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
    g.textAlign = "center";
    g.textBaseline = "alphabetic";
    if (show.xmas >= 0) frostFrame(g, width, height, show.xmas);

    // The tag, styled like the shared page's banner (#shared): the display face in the pink
    // gradient over the day, on a card with a pink inset ring. On square/portrait frames where
    // the centred tag would bump into the score card, it shifts left (or stacks above it on tiny GIFs).
    const y = 12, cardHeight = 64;
    let scoreBox = null;
    if (score && show.score) {
      const rank = score.label.toUpperCase();
      g.font = `700 28px ${OVERLAY_DISPLAY}`;
      const totalWidth = g.measureText(String(score.total)).width;
      g.font = `500 12px ${OVERLAY_FONT}`;
      const outOf = g.measureText(" / 1000").width;
      g.font = `700 11px ${OVERLAY_DISPLAY}`;
      g.letterSpacing = "0.7px";
      const rankWidth = g.measureText(rank).width, pillWidth = rankWidth + 22;
      g.letterSpacing = "0px";
      const w = Math.max(totalWidth + outOf, pillWidth) + 28;
      scoreBox = { rank, totalWidth, outOf, pillWidth, w, sx: width - 12 - w, sy: y };
    }
    if (show.tag) {
      g.font = `700 22px ${OVERLAY_DISPLAY}`;
      g.letterSpacing = "1.1px";
      const titleWidth = g.measureText("SHARED ROLL").width;
      g.font = `13px ${OVERLAY_FONT}`;
      g.letterSpacing = "0px";
      const tagWidth = Math.max(titleWidth, g.measureText(date).width) + 52;
      let x = (width - tagWidth) / 2;
      if (scoreBox && x + tagWidth + 10 > scoreBox.sx) {
        if (12 + tagWidth + 10 <= scoreBox.sx) x = 12;
        else { scoreBox.sy = y + cardHeight + 8; scoreBox.sx = (width - scoreBox.w) / 2; }
      }
      const cx = x + tagWidth / 2;
      overlayCard(g, color, x, y, tagWidth, cardHeight, 18, "rgba(224,85,154,.35)", 2);
      g.font = `700 22px ${OVERLAY_DISPLAY}`;
      g.letterSpacing = "1.1px";
      g.fillStyle = accentGrad(g, color, cx - titleWidth / 2, titleWidth);
      g.fillText("SHARED ROLL", cx, y + 31);
      g.font = `13px ${OVERLAY_FONT}`;
      g.letterSpacing = "0px";
      g.fillStyle = color("--soft");
      g.fillText(date, cx, y + 51);
    }

    // The score, top right, like the page's score card: the total in its rarity's colours over
    // the rank's pill, on a card edged (and, for the rarest, lit) in those colours.
    if (scoreBox) {
      const level = levelOf(score), { rank, totalWidth, outOf, pillWidth, w, sx, sy } = scoreBox;
      const [edge, glow] = SCORE_EDGES[level];
      overlayCard(g, color, sx, sy, w, cardHeight, 18, edge, 1.5, glow);
      const left = sx + (w - totalWidth - outOf) / 2;
      g.textAlign = "left";
      g.font = `700 28px ${OVERLAY_DISPLAY}`;
      g.fillStyle = scoreInk(g, level, left, totalWidth); // its rarity's colours, as on the page
      g.fillText(String(score.total), left, sy + 32);
      g.font = `500 12px ${OVERLAY_FONT}`;
      g.fillStyle = color("--label");
      g.fillText(" / 1000", left + totalWidth, sy + 32);
      // The rank's pill (#score .rank): pink for a top half, gold for the top 5%, a rainbow for the
      // top 1%, and grey for a bottom half.
      const px = sx + (w - pillWidth) / 2, py = sy + 39, ph = 18;
      g.save();
      g.beginPath();
      g.roundRect(px, py, pillWidth, ph, ph / 2);
      if (!score.top) g.fillStyle = color("--track");
      else if (level === 6) {
        const rainbow = g.createLinearGradient(px, 0, px + pillWidth, 0);
        ["#ff4d6d", "#ffa53b", "#ffe14d", "#4dd77a", "#4dc3ff", "#9d6bff"].forEach((s, i, all) => rainbow.addColorStop(i / (all.length - 1), s));
        g.fillStyle = rainbow;
      } else if (level === 5) {
        const gold = g.createLinearGradient(px, 0, px + pillWidth, 0);
        gold.addColorStop(0, "#f6c445");
        gold.addColorStop(0.5, "#f0a92b");
        gold.addColorStop(1, "#f6c445");
        g.fillStyle = gold;
      } else g.fillStyle = accentGrad(g, color, px, pillWidth);
      if (score.top) {
        g.shadowColor = level === 5 ? "rgba(214,150,20,.38)" : "rgba(214,61,134,.38)";
        g.shadowBlur = 8;
        g.shadowOffsetY = 2;
      }
      g.fill();
      g.restore();
      g.textAlign = "center";
      g.font = `700 11px ${OVERLAY_DISPLAY}`;
      g.letterSpacing = "0.7px";
      g.fillStyle = !score.top ? color("--soft") : level === 5 ? "#5a3b00" : "#fff";
      if (score.top && level !== 5) {
        g.shadowColor = level === 6 ? "rgba(0,0,0,.35)" : "rgba(120,18,66,.22)";
        g.shadowBlur = 2;
        g.shadowOffsetY = 1;
      }
      g.fillText(rank, px + pillWidth / 2, py + 13);
      g.shadowColor = "transparent";
      g.letterSpacing = "0px";
    }

    drawCredits(g, width, height, uma, song, show);
    return c;
  }

  // The Christmas season on a share link's video (xmas.js, `day` 0-20): frost creeping in from
  // the edges, and snow heaped along the top with a few flakes down the sides.
  function frostFrame(g, width, height, day) {
    let seed = 1225 + day;
    const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    g.save();
    const r = Math.hypot(width, height) / 2, frost = g.createRadialGradient(width / 2, height / 2, r * 0.6, width / 2, height / 2, r);
    frost.addColorStop(0, "rgba(225,240,255,0)");
    frost.addColorStop(1, "rgba(225,240,255,.75)");
    g.fillStyle = frost;
    g.fillRect(0, 0, width, height);
    g.strokeStyle = "rgba(255,255,255,.9)";
    g.lineWidth = 5;
    g.strokeRect(2.5, 2.5, width - 5, height - 5);
    // Snow along the top: overlapping soft drifts.
    g.fillStyle = "#fff";
    g.shadowColor = "rgba(110,150,205,.4)";
    g.shadowBlur = 5;
    g.shadowOffsetY = 2;
    g.beginPath();
    g.rect(0, 0, width, 5);
    for (let x = -6; x < width + 6;) {
      const w = 22 + rand() * 30, h = 5 + rand() * 8;
      g.ellipse(x + w / 2, 4, w / 2 + 3, h, 0, 0, Math.PI * 2);
      x += w * 0.75;
    }
    g.fill();
    // Flakes down the sides, six-armed.
    g.shadowColor = "rgba(110,150,205,.5)";
    g.shadowBlur = 3;
    g.shadowOffsetY = 0;
    g.strokeStyle = "#fff";
    g.lineCap = "round";
    for (let i = 0; i < 16; i++) {
      const side = i % 2, x = side ? width - 10 - rand() * 34 : 10 + rand() * 34, y = 92 + rand() * (height - 180), s = 3 + rand() * 4;
      g.lineWidth = s > 5 ? 1.6 : 1.2;
      g.beginPath();
      for (let k = 0; k < 3; k++) {
        const a = k * Math.PI / 3 + rand() * 0.3, dx = Math.cos(a) * s, dy = Math.sin(a) * s;
        g.moveTo(x - dx, y - dy);
        g.lineTo(x + dx, y + dy);
      }
      g.stroke();
    }
    g.restore();
  }

  // Subtitles: a small card like the page's "who's dancing" one, her name in pink and her outfit,
  // then the song with its pink note (either line left out by `show`). Each line is drawn as
  // coloured runs, centred together. The daily roll's video has them unless switched off; free
  // mode's only what Customise's On the video chips ask for (download.credits).
  function drawCredits(g, width, height, uma, song, show = { uma: true, song: true }) {
    song = songLabel(song);
    const css = getComputedStyle(document.documentElement), color = name => css.getPropertyValue(name).trim();
    g.textAlign = "center";
    g.textBaseline = "alphabetic";
    const umas = [uma].flat(), crowded = umas.length > 2; // a duet's two get a line each; more, the first and a count
    const umaLines = umas.slice(0, crowded ? 1 : 2).map(m => {
      const [name, outfit] = app.nameOf(m);
      return [["600", color("--strong"), name], ["400", color("--soft"), ` · ${outfit}`]];
    });
    if (crowded) umaLines.push([["400", color("--soft"), `and ${umas.length - 1} more umas`]]);
    const lines = [...(show.uma ? umaLines : []),
                   show.song && [["400", color("--accent") || "#e0559a", "♪ "], ["400", color("--soft"), song]]].filter(Boolean);
    if (!lines.length) return;
    const runWidth = run => { g.font = `${run[0]} 10px ${OVERLAY_FONT}`; return g.measureText(run[2]).width; };
    const lineWidth = line => line.reduce((w, run) => w + runWidth(run), 0);
    const cardWidth = Math.min(Math.max(...lines.map(lineWidth)) + 24, width - 24), cardHeight = 12 + 14 * lines.length;
    overlayCard(g, color, (width - cardWidth) / 2, height - 10 - cardHeight, cardWidth, cardHeight, 12, color("--border"));
    g.textAlign = "left";
    lines.forEach((line, i) => {
      let x = (width - lineWidth(line)) / 2;
      for (const run of line) {
        const w = runWidth(run);
        g.fillStyle = run[1];
        g.fillText(run[2], x, height - 10 - cardHeight + 17 + i * 14);
        x += w;
      }
    });
  }

  function creditsOverlay(width, height, uma, song, scale = 1, show) {
    const c = new OffscreenCanvas(Math.round(width * scale), Math.round(height * scale)), g = c.getContext("2d");
    g.scale(scale, scale);
    drawCredits(g, width, height, uma, song, show);
    return c;
  }
  // The overlay for a width x height frame: laid out as on the 480-high video (by the short side,
  // so vertical frames keep crisp, readable cards), then scaled to fit (no smaller than 3/4).
  function overlayFor(width, height, daily, uma, song, day, score) {
    const scale = Math.max(Math.min(width, height) / VIDEO_HEIGHT, 0.75), w = width / scale, h = height / scale, show = download.overlay;
    if (daily) return Object.values(show).some(Boolean) ? rollOverlay(w, h, uma, song, day, score, scale, show) : null;
    const credits = download.credits; // free mode: just the uma and the song, each as its chip says
    return credits.uma || credits.song ? creditsOverlay(w, h, uma, song, scale, credits) : null;
  }
  // A saved file's uma part: hers, a duet's two, or the first and how many more.
  const umaFileName = uma => { const umas = [uma].flat(); return umas.length > 2 ? `${umas[0]} & ${umas.length - 1} more` : umas.join(" & "); };
  const downloadBlob = (blob, name, link = null) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name.replace(/[\\/:*?"<>|]/g, "");
    if (link) {
      clearDownloadLink(link);
      link.href = a.href;
      link.download = a.download;
      link.hidden = false;
    }
    document.body.append(a);
    a.click();
    a.remove();
    if (!link) setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  };
  function clearDownloadLink(link) {
    if (link.hasAttribute("href")) URL.revokeObjectURL(link.href);
    link.removeAttribute("href");
    link.hidden = true;
  }

  // Only Chromium desktop browsers (Chrome, Edge, Brave, Opera, Arc) capture tab audio via
  // getDisplayMedia. Firefox/Zen ignore audio in getDisplayMedia, so we offer Silent + Mic/loopback there.
  const canCaptureTab = !!navigator.mediaDevices?.getDisplayMedia &&
    typeof MediaRecorder !== "undefined" &&
    !!(navigator.mediaDevices.getSupportedConstraints?.().suppressLocalAudioPlayback || "CaptureController" in window);
  const canCaptureMic = !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";
  function requestYtAudio(mode) {
    if (mode === "mic") {
      return navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
    }
    return navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false },
      preferCurrentTab: true,
      selfBrowserSurface: "include",
      systemAudio: "include",
    });
  }
  // Workaround for YouTube IFrame audio: asks the browser to capture tab audio (Chromium) or a
  // loopback/mic input (Firefox/Zen/Safari) in real time for `seconds` while the player runs, then
  // decodes it into an AudioBuffer for the normal MP4 encoder (full-fps WebGL + beat-phase alignment).
  async function captureTabAudio(streamPromise, mode, seconds, label, signal, hooks = null) {
    label.textContent = t(mode === "mic" ? "Allow audio…" : "Pick this tab…");
    let stream;
    try {
      stream = await streamPromise;
    } catch (e) {
      if (e?.name === "NotAllowedError" || e?.name === "AbortError") {
        if (mode === "mic") app.say("Audio input permission was denied.");
        const err = new Error("Audio capture cancelled");
        err.cancelled = true;
        throw err;
      }
      app.say(mode === "mic" ? "Couldn’t access an audio input device." : "This browser couldn’t capture tab audio. Try Chrome/Edge or switch YouTube audio to Silent.");
      throw e;
    }
    const stopStream = () => { for (const tr of stream.getTracks()) try { tr.stop(); } catch {} };
    let endYt = null;
    try {
      signal?.throwIfAborted();
      const audioTracks = stream.getAudioTracks();
      if (!audioTracks.length) {
        app.say("No tab audio was shared — tick “Also share tab audio” and try again.");
        const err = new Error("No audio track");
        err.cancelled = true;
        throw err;
      }
      endYt = await app.beginYoutubeCapture(signal);
      signal?.throwIfAborted();
      const audioStream = new MediaStream(audioTracks);
      const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find(m => MediaRecorder.isTypeSupported(m));
      const recorder = new MediaRecorder(audioStream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 192000 });
      const chunks = [];
      let songOffset = app.youtubeClock?.() ?? 0;
      const blob = await new Promise((resolve, reject) => {
        let timer = null, tick = null, stoppedEarly = false, done = false;
        const cleanup = () => {
          clearTimeout(timer);
          clearInterval(tick);
          signal?.removeEventListener("abort", onAbort);
          audioTracks[0].removeEventListener("ended", onEnded);
          recorder.ondataavailable = null;
          recorder.onerror = null;
          recorder.onstop = null;
          recorder.onstart = null;
        };
        const finish = () => {
          if (done) return;
          done = true;
          cleanup();
          hooks?.onStop?.();
          resolve(new Blob(chunks, { type: recorder.mimeType || mimeType || "audio/webm" }));
        };
        const fail = err => {
          if (done) return;
          done = true;
          cleanup();
          reject(err);
        };
        const onAbort = () => {
          if (recorder.state !== "inactive") try { recorder.stop(); } catch {}
          fail(signal.reason ?? new DOMException("Aborted", "AbortError"));
        };
        const onEnded = () => {
          stoppedEarly = true;
          if (recorder.state !== "inactive") try { recorder.stop(); } catch {}
          app.say("Tab sharing stopped before the clip finished.");
          const err = new Error("Tab sharing ended early");
          err.cancelled = true;
          fail(err);
        };
        recorder.ondataavailable = e => { if (!done && e.data?.size) chunks.push(e.data); };
        recorder.onerror = e => { if (!done) fail(e.error ?? new Error("Audio capture failed")); };
        recorder.onstop = () => { if (!done && !stoppedEarly && !signal?.aborted) finish(); };
        recorder.onstart = () => {
          if (done || signal?.aborted) {
            if (recorder.state !== "inactive") try { recorder.stop(); } catch {}
            return;
          }
          songOffset = app.youtubeClock?.() ?? 0;
          hooks?.onStart?.(songOffset);
          const startedAt = performance.now();
          label.textContent = t(`Recording audio 0/${Math.round(seconds)}s`);
          tick = setInterval(() => {
            const elapsed = Math.min(seconds, Math.floor((performance.now() - startedAt) / 1000));
            label.textContent = t(`Recording audio ${elapsed}/${Math.round(seconds)}s`);
          }, 200);
          timer = setTimeout(() => {
            if (recorder.state !== "inactive") recorder.stop();
          }, Math.round((seconds + 0.25) * 1000));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        audioTracks[0].addEventListener("ended", onEnded, { once: true });
        try { recorder.start(250); } catch (err) { fail(err); }
      });
      stopStream();
      endYt?.();
      endYt = null;
      signal?.throwIfAborted();
      label.textContent = t("Decoding audio…");
      const buf = await app.decodeAudio(await blob.arrayBuffer());
      if (!buf || buf.duration < 0.2) throw new Error("Captured audio was empty");
      return { buf, songOffset };
    } finally {
      stopStream();
      endYt?.();
    }
  }

  // Saves the video as the Download settings say (mp4Plan), showing progress on `label`; the
  // daily roll's is marked with rollOverlay.
  async function saveVideo(label, daily, signal, ytCapture = null) {
    const dailyMix = daily && app.dailyMixCapture;
    const dailyRoll = daily && !dailyMix && app.tall ? app.todaysRoll?.() : null;
    const uma = dailyRoll?.outfit ?? (!daily && app.duetShown() ? app.stageUmas() : app.curUma), song = app.curSong, useLq = app.lqParam() !== null, day = app.rolledDay, dance = dailyRoll ? dailyRoll.dance : app.curDance;
    const plan = mp4Plan(download.mp4, useLq, daily), { width, height } = plan;
    const useBgVideoAudio = !daily && app.backgroundVideoAudio && !!app.backgroundVideoFile;
    let buf = app.curBuf, songOffset = 0, capturedTimeline = null;
    if (useBgVideoAudio) {
      label.textContent = t("Decoding audio…");
      buf = await app.decodeAudio(await app.backgroundVideoFile.arrayBuffer()).catch(() => null);
      signal?.throwIfAborted();
      if (!buf) buf = new AudioBuffer({ length: 48000, numberOfChannels: 2, sampleRate: 48000 });
    } else if (ytCapture) {
      const mix = !daily && !plan.loopOnly ? automaticMixFor(app.duet) : null;
      let liveCapture = null;
      try {
        ({ buf, songOffset } = await captureTabAudio(ytCapture.promise, ytCapture.mode, plan.seconds, label, signal, mix ? {
          onStart(offset) {
            if (signal?.aborted) return;
            const snapshot = app.filmedPlayback;
            liveCapture = mix.beginLiveCapture({
              grid: snapshot ? snapshot.grid : app.playingGrid,
              start: offset,
              slots: currentMixSlots(snapshot),
            });
          },
          onStop() {
            capturedTimeline = liveCapture?.finish(plan.seconds) ?? null;
            liveCapture = null;
          },
        } : null));
      } finally {
        liveCapture?.cancel();
      }
      signal?.throwIfAborted();
    } else if (!buf) {
      // A YouTube track's sound never reaches the page without capture: the video's saved with silence.
      buf = new AudioBuffer({ length: 48000, numberOfChannels: 2, sampleRate: 48000 });
    }
    // A second pass (encodeVideo's, when the first came out too big) says so, rather than look like a restart.
    let lastPct = -1, lastPass = -1;
    const progress = (p, pass = 0) => {
      const pct = Math.round(p * 100);
      if (pct === lastPct && pass === lastPass) return;
      lastPct = pct; lastPass = pass;
      label.textContent = t(`Saving ${pass ? `again ` : ""}${pct}%`);
    };
    progress(0);
    const table = daily && !dailyMix && await app.scoreTable, score = table && app.scoreRoll(table, { outfit: uma, dance, song });
    await overlayFonts();
    const title = useBgVideoAudio && app.backgroundVideoTitle ? app.backgroundVideoTitle : songLabel(app.customAudio ? app.audioTitle : song);
    const overlay = overlayFor(width, height, daily, uma, daily ? song : title, day, score);
    // Custom range: the file straight through from one timestamp to the other, the dance in step from
    // where it starts (songOffset is song time from the loop section's start, as the beat grid counts it).
    const section = useBgVideoAudio ? null : (plan.range ?? (ytCapture ? null : app.filmedPlayback?.section ?? null));
    if (!useBgVideoAudio && plan.range) {
      songOffset = plan.range.start - (app.filmedPlayback?.section?.start ?? 0);
    }
    const loopDuration = !useBgVideoAudio && !plan.range && !ytCapture && !app.youtubeAudio ? (section?.length || buf.duration || 0) : 0;
    const sequence = (daily && !dailyMix) || plan.loopOnly ? null : await prepareSequence(signal, plan.seconds, songOffset, {
      straight: !!plan.range, capturedTimeline, loopDuration,
    });
    const releaseFilmTimeline = sequence?.attach?.();
    let blob;
    try {
      blob = await encodeVideo({ ...plan, buf, songOffset, section, useLq, overlay, progress, fill: !plan.range, signal, speed: download.speed,
        minCycle: plan.loopOnly ? 0 : undefined,
        sequence, forceWhole: !plan.loopOnly && (!!sequence || !daily && (!!plan.range || !!app.filmedPlayback?.manual || !!ytCapture || !!app.customBackdropFrames || useBgVideoAudio)) });
    } finally {
      releaseFilmTimeline?.();
    }
    const shapeTag = VIDEO_SHAPES[download.shape]?.tag ?? "";
    const parts = useLq ? ["LQ", shapeTag]
      : [plan.quality === "default" && plan.fps === 30 ? "" : `${MP4_QUALITY[plan.quality].label} ${plan.fps}fps`, shapeTag];
    if (dailyMix) parts.unshift("Dance Mix");
    const tag = parts.filter(Boolean).length ? ` (${parts.filter(Boolean).join(" ")})` : "";
    signal?.throwIfAborted();
    window.track?.("video");
    downloadBlob(blob, daily ? `Umadle ${day}${tag}.mp4` : `${title} - ${umaFileName(uma)}${tag}.mp4`, retryDownload);
  }

  // Saves one loop of her dance as a GIF, as the Download settings say: its palette from 16 frames
  // spread over the loop (the notes and lamp are drawn the same both times), then every frame.
  async function saveGif(label, daily, signal) {
    const dailyMix = daily && app.dailyMixCapture;
    const dailyRoll = daily && !dailyMix && app.tall ? app.todaysRoll?.() : null;
    const uma = dailyRoll?.outfit ?? (!daily && app.duetShown() ? app.stageUmas() : app.curUma), song = app.curSong, useLq = app.lqParam() !== null, day = app.rolledDay, dance = dailyRoll ? dailyRoll.dance : app.curDance;
    let lastGifPct = -1;
    const progress = p => {
      const pct = Math.round(p * 100);
      if (pct === lastGifPct) return;
      lastGifPct = pct;
      label.textContent = `Saving ${pct}%`;
    };
    progress(0);
    const { GifWriter, paletteSampler } = await import("./gif.js?v=3fcf1e55");
    const set = download.gif, delay = GIF_DELAY[set.fps], fps = 100 / delay, transparent = !!set.transparent;
    const { width, height } = videoDimensions(set.size, download.shape);
    const table = daily && !dailyMix && await app.scoreTable, score = table && app.scoreRoll(table, { outfit: uma, dance, song });
    await overlayFonts();
    const title = songLabel(app.customAudio ? app.audioTitle : song);
    const overlay = overlayFor(width, height, daily, uma, daily ? song : title, day, score);
    const comp = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
    const grab = canvas => {
      if (transparent) comp.clearRect(0, 0, width, height);
      comp.drawImage(canvas, 0, 0, width, height);
      if (overlay) comp.drawImage(overlay, 0, 0, width, height);
      return comp.getImageData(0, 0, width, height).data;
    };
    const loopDuration = !app.youtubeAudio ? (app.trackSection?.length || app.curBuf?.duration || 0) : 0;
    const sequence = daily && !dailyMix ? null : await prepareSequence(signal, MIX_GIF_SECONDS, 0, { loopDuration });
    const opts = { fps, minCycle: 0, ...aaFor(download.aa, width, height), transparent, speed: download.speed,
                   marginX: download.shape === "default" ? undefined : 0.1, signal, sequence };
    const releaseFilmTimeline = sequence?.attach?.();
    const sampler = paletteSampler({ alpha: transparent });
    let sampled = 0, gif;
    try {
      await danceFrames(width, height, (canvas, i, count) => {
        sampler.add(grab(canvas));
        progress(0.1 * ++sampled / Math.ceil(count / Math.max(1, Math.floor(count / 16))));
      }, useLq, false,
                        { ...opts, only: (i, count) => i % Math.max(1, Math.floor(count / 16)) === 0 });
      gif = new GifWriter(width, height, sampler.finish(set.colours), { alpha: transparent });
      await danceFrames(width, height, (canvas, i, count) => { gif.addFrame(grab(canvas), delay); progress(0.1 + 0.9 * (i + 1) / count); },
                        useLq, false, opts);
    } finally {
      releaseFilmTimeline?.();
    }
    const name = daily ? `Umadle ${day}` : `${title} - ${umaFileName(uma)}`;
    const shapeTag = VIDEO_SHAPES[download.shape]?.tag ?? "";
    const tags = [dailyMix ? "Dance Mix" : "", `${set.size}p`, shapeTag, transparent ? "transparent" : ""].filter(Boolean).join(" ");
    signal?.throwIfAborted();
    window.track?.("video");
    downloadBlob(gif.finish(), `${name} (${tags}).gif`);
  }

  // The uma on stage dancing to `buf` (`seconds` of it, looped round to fill them if `fill`) as an
  // mp4 Blob at `fps`: at most `maxBytes` with the video at most `maxBitrate`, or (no maxBytes) the
  // video at `bitrate`. `overlay` is drawn over every frame; `embed` films her as a share link's
  // embed (see danceFrames); `ss` and `msaa` smooth its edges (see AA_MODES); `hq` tries H.264 High before Baseline.
  // Reports 0-1 to `progress`.
  let aacReady = null; // the WASM AAC encoder, registered once if the browser has no AAC of its own
  // The page's own H.264 encoder (vendor/h264-mp4-encoder.web.js, MIT: minih264 + libmp4v2 in
  // WebAssembly, 1.7 MB): encodeVideo's last resort when the browser can't encode video itself.
  // It needs no WebCodecs: its frames stay Mediabunny packets and the sound goes through the WASM AAC
  // encoder, so it also covers browsers with none at all (Firefox on Android).
  const builtInH264 = (codec, width, height) => codec === "auto" && width % 2 === 0 && height % 2 === 0 &&
    typeof WebAssembly === "object" && typeof OffscreenCanvas === "function";
  let h264Ready = null;
  const loadH264 = () => h264Ready ??= new Promise((resolve, reject) => {
    if (globalThis.HME) return resolve(globalThis.HME);
    const script = Object.assign(document.createElement("script"), { src: new URL("./vendor/h264-mp4-encoder.web.js", import.meta.url).href });
    script.onload = () => globalThis.HME ? resolve(globalThis.HME) : reject(new Error("The H.264 encoder didn't load"));
    script.onerror = () => { h264Ready = null; script.remove(); reject(new Error("The H.264 encoder didn't load")); };
    document.head.append(script);
  });
  async function encodeVideo({ width, height, buf, songOffset = 0, section = null, useLq, overlay, embed, progress, maxBytes, maxBitrate, bitrate,
                               fps = 30, seconds = MAX_VIDEO_SECONDS, fill = false, ss, msaa, marginX, loopOnly = false, minCycle, hq = false, codec = "auto", signal, festive, forceWhole = false, sequence, speed = "normal" }) {
    const mb = await import("./vendor/mediabunny.min.mjs?v=2");
    // Firefox (and Firefox-based browsers like Zen) can't encode AAC with WebCodecs, and an MP4 with
    // Opus sound in it is refused by X ("incompatible codec") and some players: so where AAC's missing,
    // Mediabunny's WASM AAC encoder (FFmpeg's) stands in, loaded only then (about 1 MB).
    if (!aacReady) aacReady = mb.canEncodeAudio("aac", { numberOfChannels: 2, sampleRate: 48000 }).then(async ok => {
      if (!ok) (await import("./vendor/mediabunny-aac-encoder.min.mjs?v=2")).registerAacEncoder();
    }).catch(() => {});
    performance.mark("video:start");
    // The sound's rendered (OfflineAudioContext, off the main thread) while the frames are filmed.
    const audioRender = renderSong(buf, useLq, seconds, fill, forceWhole, section);
    audioRender.catch(() => {}); // (awaited in mux(); filming can fail first)
    await aacReady;
    signal?.throwIfAborted();
    const comp = overlay && new OffscreenCanvas(width, height).getContext("2d");

    // LQ really is low bitrate: crunchy AAC, or Opus pushed lower since it stays clean longer.
    const audioChoices = useLq ? [["aac", 32000], ["opus", 16000], ["aac", 96000]] : [["aac", 128000], ["opus", 128000]];
    let audioCodec, audioBitrate;
    for (const [codec, bitrate] of audioChoices) {
      if (await mb.canEncodeAudio(codec, { numberOfChannels: 2, sampleRate: 48000, quality: new mb.Quality({ bitrate }) })) {
        [audioCodec, audioBitrate] = [codec, bitrate];
        break;
      }
    }
    if (!audioCodec) throw new Error("This browser can't encode audio");
    // The sound's encoded (into a scratch MP4, its packets then read back) while the frames are filmed,
    // so the file's put together straight after the last frame. One go per codec and bitrate: if a codec
    // fails, mux() moves on to the next one as before.
    const audioTracks = new Map();
    const encodedAudio = (codec, bitrate) => {
      const key = `${codec}:${bitrate}`;
      if (!audioTracks.has(key)) {
        const job = (async () => {
          const audio = await audioRender;
          const scratch = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: "in-memory" }), target: new mb.BufferTarget() });
          const source = new mb.AudioBufferSource({ codec, quality: new mb.Quality({ bitrate }) });
          scratch.addAudioTrack(source);
          await scratch.start();
          await source.add(audio);
          await scratch.finalize();
          const input = new mb.Input({ source: new mb.BufferSource(scratch.target.buffer), formats: mb.ALL_FORMATS });
          const track = await input.getPrimaryAudioTrack();
          if (!track) throw new Error(`The ${codec} encoder made no sound`);
          const decoderConfig = await track.getDecoderConfig();
          const packets = [];
          for await (const packet of new mb.EncodedPacketSink(track).packets()) packets.push(packet);
          if (!packets.length) throw new Error(`The ${codec} encoder made no sound`);
          return { packets, decoderConfig };
        })();
        job.catch(() => {});
        audioTracks.set(key, job);
      }
      return audioTracks.get(key);
    };
    encodedAudio(audioCodec, audioBitrate);

    // Encode one cycle of the animation, then repeat its packets for the length of the audio
    // (the song, or its first MAX_VIDEO_SECONDS).
    // The cycle opens on a keyframe, so each copy decodes on its own, and encoding takes the
    // same time however long the song is (some machines only manage ~20 frames a second).
    // The video gets whatever the audio leaves of maxBytes, up to maxBitrate. As the cycle's
    // packets are what the file repeats, its size is known before it's written: if the encoder
    // overshot, the cycle is encoded again a little lower. It's aimed a little under to start with,
    // as encoders run a percent or two over and filming it all again doubles the time; and up to
    // OVERSHOOT over is let through, as maxBytes leaves room under the real limit (share.php's).
    // Only the share embed has a maxBytes now: saved MP4s are a plain bitrate, however big that makes them.
    // A second pass aims lower again, so it's rarely needed a third time.
    const total = songPlan(buf, seconds, fill, forceWhole, section).samples / 48000;
    const videoBudget = maxBytes ? Math.max(50000 * total / 8, maxBytes - audioBitrate * total / 8) : Infinity;
    let videoBitrate = maxBytes ? Math.min(maxBitrate, Math.max(50000, 0.95 * videoBudget * 8 / total)) : bitrate;
    // A codec the browser says it supports can still fail once it's encoding (some Firefox setups'
    // H.264 encoders do, whatever the settings): on Auto the next codec is tried before giving up.
    // With none left (Firefox on Linux encodes through the system's FFmpeg, which many installs lack),
    // the last resort is an H.264 encoder that comes with the page (WebAssembly, wasmCycle): slower,
    // but it needs nothing from the browser or the system, and the file is the same kind of MP4.
    const failed = [];
    let videoCodec, config, chunks, decoderMeta, cycle, cover, wasm = false;
    for (;;) {
      ({ codec: videoCodec, config } = await videoConfig(width, height, fps, videoBitrate, hq, codec, failed));
      if (!videoCodec && builtInH264(codec, width, height)) {
        console.warn(`No browser video encoder worked${failed.length ? ` (${failed.join(", ")} failed)` : ""}: using the built-in H.264 encoder`);
        ({ chunks, decoderMeta, cycle, cover } = await wasmCycle(videoBitrate));
        videoCodec = "avc";
        wasm = true;
        break;
      }
      if (!videoCodec) {
        if (!globalThis.VideoEncoder) throw new Error("This browser can't make MP4s (it needs Firefox 130+, Chrome 94+ or Safari 16.4+). Try GIF.");
        throw new Error(`This browser can't encode ${width}x${height} video at ${fps} fps${codec === "auto" ? "" : ` in ${codec}`}${failed.length ? ` (${failed.join(", ")} failed)` : ""}`);
      }
      try {
        for (let attempt = 0; ; attempt++) {
          ({ chunks, decoderMeta, cycle, cover } = await encodeCycle({ ...config, bitrate: Math.round(videoBitrate) }, attempt));
          if (!chunks.length) throw new Error(`The ${videoCodec} encoder made no frames`);
          const bytes = repeats(chunks, cycle, total).reduce((sum, [chunk]) => sum + chunk.byteLength, 0) + (await cover).size;
          if (bytes <= videoBudget * OVERSHOOT || attempt === 3 || !bytes) break;
          videoBitrate = Math.max(50000, videoBitrate * 0.9 * videoBudget / bytes);
        }
        break;
      } catch (e) {
        if (signal?.aborted || e?.name === "AbortError" || codec !== "auto") throw e;
        console.warn(`${videoCodec} encoding failed, trying another codec`, e);
        failed.push(videoCodec);
      }
    }
    const description = !wasm && videoCodec === "avc" && chunks.length > 0 && avcDescription(chunks[0]);
    if (description) decoderMeta = { ...decoderMeta, decoderConfig: { ...decoderMeta.decoderConfig, description } };

    async function encodeCycle(config, pass) {
      // Multi-core parallel SW H.264 path beats HW NVENC cleanly at <= 480p (~1100 fps vs ~660 fps);
      // above 480p (720p/1080p/4K), zero-readback HW GPU encoding is both faster and higher SSIM.
      const canParallelSw = videoCodec === "avc" && !useLq && typeof Worker !== "undefined"
        && width * height <= 640 * 480 && width % 8 === 0 && height % 4 === 0 && total * fps >= 30;
      if (canParallelSw) {
        const swConfig = { ...config, hardwareAcceleration: "prefer-software", latencyMode: "realtime" };
        const supported = (await VideoEncoder.isConfigSupported(swConfig).catch(() => ({}))).supported;
        if (supported) {
          try {
            return await encodeCycleParallel(swConfig, pass);
          } catch (err) {
            if (signal?.aborted || err?.name === "AbortError") throw err;
            console.warn("Parallel SW H.264 failed, falling back to single encoder", err);
          }
        }
      }
      const chunks = [];
      let decoderMeta, encodeError;
      const encoder = new VideoEncoder({
        output: (chunk, meta) => { chunks.push(chunk); if (meta?.decoderConfig) decoderMeta ??= meta; },
        error: e => encodeError = e,
      });
      encoder.configure(config);
      const gpuOverlay = overlay && !useLq && (ss ?? 1) === 1 ? overlay : null;
      try {
        // The first frame is also kept as the file's cover art, which Windows shows as its thumbnail.
        let cover;
        const cycle = await danceFrames(width, height, async (canvas, i, count, duration) => {
          if (comp && !gpuOverlay) {
            comp.drawImage(canvas, 0, 0);
            comp.drawImage(overlay, 0, 0);
            canvas = comp.canvas;
          }
          if (i === 0) {
            const still = new OffscreenCanvas(width, height);
            still.getContext("2d").drawImage(canvas, 0, 0);
            cover = still.convertToBlob({ type: "image/jpeg", quality: 0.9 });
          }
          const frame = new VideoFrame(canvas, { timestamp: Math.round(i * duration * 1e6), duration: Math.round(duration * 1e6) });
          encoder.encode(frame, { keyFrame: i === 0 || i % (fps * 5) === 0 }); // a filmed-whole video gets one every 5 s
          frame.close();
          // A deeper queue keeps the (hardware) encoder busy while the next frames are drawn: at 4 it sat idle
          // half the time (325 fps at 480p on an RTX 5080 against 690 at 16+). Gentle keeps it short.
          const maxQueue = speed === "slow" ? 4 : 32;
          while (encoder.encodeQueueSize > maxQueue && encoder.state === "configured") { // (a failed encoder never dequeues)
            await new Promise(r => { encoder.addEventListener("dequeue", r, { once: true }); setTimeout(r, 500); });
          }
          progress(0.9 * (i + 1) / count, pass);
        }, useLq, embed, { fps, ss, msaa, marginX, loopOnly, minCycle, audioSeconds: total, songOffset, signal, festive, forceWhole, sequence, speed, gpuOverlay });
        await encoder.flush();
        performance.mark("video:encoded");
        if (encodeError) throw encodeError;
        return { chunks, decoderMeta, cycle, cover };
      } finally {
        if (encoder.state !== "closed") encoder.close();
      }
    }

    async function encodeCycleParallel(swConfig, pass) {
      // OpenH264 internally uses up to 4 slice threads per VideoEncoder instance, so ~cores/4
      // workers saturates all CPU threads without L2/L3 cache thrashing or starving the main thread.
      const cores = navigator.hardwareConcurrency || 4;
      const maxWorkers = speed === "slow"
        ? Math.max(2, Math.min(3, Math.floor(cores / 5)))
        : Math.max(2, Math.min(4, Math.floor(cores / 4)));
      const frameBytes = (width * height * 3) >> 1;
      const batchK = height <= 720 ? 8 : 6;
      const freeBatches = [];
      const workerUrl = new URL("./video-worker.js?v=92fd4946", import.meta.url);
      let workers = null, chunkSize = 0, totalInFlight = 0, workerError = null, waiters = [];
      const notifyWaiters = () => { const list = waiters; waiters = []; for (const r of list) r(); };
      const spawnWorkers = count => {
        // Choose chunkSize small enough (4-6 batches = ~32-48 frames) that ALL workers start
        // encoding concurrently well before maxBatchesInFlight is reached, avoiding single-worker
        // serialization at 1080p where batch buffers are larger.
        const num = Math.max(1, Math.min(maxWorkers, Math.ceil(count / (batchK * 4))));
        const chunkBatches = height <= 720 ? 8 : 6; // 64f @480p (2.13s GOP), 36f @1080p
        chunkSize = batchK * chunkBatches;
        const actualNum = Math.min(num, Math.ceil(count / chunkSize));
        while (swWorkerPool.length < actualNum) swWorkerPool.push(new Worker(workerUrl));
        workers = Array.from({ length: actualNum }, (_, idx) => {
          const w = swWorkerPool[idx];
          let resolveDone, rejectDone;
          const done = new Promise((res, rej) => { resolveDone = res; rejectDone = rej; });
          done.catch(() => {}); // prevent unhandled rejection if filming aborts before Promise.all
          w.onmessage = e => {
            const m = e.data;
            if (m.type === "recycle") {
              freeBatches.push(new Uint8Array(m.buffer));
              totalInFlight = Math.max(0, totalInFlight - 1);
              notifyWaiters();
            } else if (m.type === "done") {
              resolveDone(m);
            } else if (m.type === "error") {
              workerError ??= new Error(m.message || "Worker encode error");
              rejectDone(workerError);
              notifyWaiters();
            }
          };
          w.onerror = err => {
            workerError ??= new Error(err?.message || "Worker failed");
            rejectDone(workerError);
            notifyWaiters();
          };
          w.postMessage({ cmd: "init", config: swConfig });
          return { w, done };
        });
      };
      const acquireBatch = k => freeBatches.length ? freeBatches.pop() : new Uint8Array(frameBytes * k);
      let cover;
      // Ensure maxBatchesInFlight is always >= (numWorkers + 1) * chunkBatches so EVERY worker can
      // stay saturated concurrently without stalling the main thread on Worker 0.
      const chunkBatchesEst = height <= 720 ? 8 : 6;
      const maxBatchesInFlight = Math.max((maxWorkers + 1) * chunkBatchesEst, Math.min(maxWorkers * 10, Math.floor(360e6 / (frameBytes * batchK))));
      let failedWorkers = false;
      const onAbort = () => notifyWaiters();
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        const cycle = await danceFrames(width, height, async (batchBuf, indices, count, duration) => {
          signal?.throwIfAborted();
          if (!workers) spawnWorkers(count);
          if (workerError) throw workerError;
          const chunkIdx = Math.floor(indices[0] / chunkSize);
          const wIdx = chunkIdx % workers.length;
          const frames = indices.map(i => {
            const localIdx = i % chunkSize;
            return {
              timestamp: Math.round(i * duration * 1e6),
              duration: Math.round(duration * 1e6),
              keyFrame: localIdx === 0 || localIdx % (fps * 5) === 0,
            };
          });
          totalInFlight++;
          workers[wIdx].w.postMessage({
            cmd: "batch",
            buffer: batchBuf.buffer,
            width,
            height,
            frameBytes,
            frames,
          }, [batchBuf.buffer]);
          while (totalInFlight > maxBatchesInFlight && !workerError && !signal?.aborted) {
            await new Promise(r => { waiters.push(r); setTimeout(r, 15); });
          }
          signal?.throwIfAborted();
          if (workerError) throw workerError;
          progress(0.9 * (indices[indices.length - 1] + 1) / count, pass);
        }, useLq, embed, {
          fps, ss, msaa, marginX, loopOnly, minCycle, audioSeconds: total, songOffset, signal, festive, forceWhole, sequence, speed,
          overlay,
          readI420: {
            batchK,
            acquireBatch,
            isBoundary: (nextIdx, count) => {
              if (!workers) spawnWorkers(count);
              return nextIdx % chunkSize === 0;
            },
            onCover: coverCanvas => {
              const still = new OffscreenCanvas(width, height);
              const g = still.getContext("2d");
              g.drawImage(coverCanvas, 0, 0, width, height);
              if (overlay) g.drawImage(overlay, 0, 0);
              cover = still.convertToBlob({ type: "image/jpeg", quality: 0.9 });
            },
          },
        });
        if (!workers) return { chunks: [], decoderMeta: null, cycle, cover };
        for (const item of workers) item.w.postMessage({ cmd: "flush" });
        const results = await Promise.all(workers.map(item => item.done));
        performance.mark("video:encoded");
        const chunks = [];
        let decoderMeta = null;
        for (const r of results) {
          if (!decoderMeta && r.decoderConfig) decoderMeta = { decoderConfig: r.decoderConfig };
          for (const c of r.chunks) {
            chunks.push(new EncodedVideoChunk({ type: c.type, timestamp: c.timestamp, duration: c.duration, data: c.data }));
          }
        }
        chunks.sort((a, b) => a.timestamp - b.timestamp);
        return { chunks, decoderMeta, cycle, cover };
      } catch (err) {
        failedWorkers = true;
        throw err;
      } finally {
        signal?.removeEventListener("abort", onAbort);
        if (workers) {
          for (const item of workers) {
            item.w.onmessage = null;
            item.w.onerror = null;
            if (failedWorkers) {
              try { item.w.postMessage({ cmd: "close" }); item.w.terminate(); } catch {}
            }
          }
          if (failedWorkers) swWorkerPool.length = 0;
        }
      }
    }

    // The AAC encoder (the browser's, or the WASM one Firefox gets) can also fail only once it's
    // used: the file is put together again with the next sound codec that's left.
    const audioLeft = audioChoices.slice(audioChoices.findIndex(([c, b]) => c === audioCodec && b === audioBitrate));
    for (let i = 0; ; i++) {
      [audioCodec, audioBitrate] = audioLeft[i];
      try {
        return await mux();
      } catch (e) {
        if (signal?.aborted || e?.name === "AbortError" || i + 1 >= audioLeft.length) throw e;
        if (!await mb.canEncodeAudio(audioLeft[i + 1][0], { numberOfChannels: 2, sampleRate: 48000 }).catch(() => false)) throw e;
        console.warn(`${audioCodec} audio failed, trying ${audioLeft[i + 1][0]}`, e);
      }
    }

    // Films the dance (or the whole film) through the page's own H.264 encoder (h264-mp4-encoder:
    // minih264 in WebAssembly, loaded only now), which writes a video-only MP4; its frames are read
    // back out (Mediabunny) and timed as encodeCycle's are, then muxed with the sound as usual.
    async function wasmCycle(bitrate) {
      const HME = await loadH264();
      const encoder = await HME.createH264MP4Encoder();
      Object.assign(encoder, { width, height, frameRate: fps, kbps: Math.max(250, Math.round(bitrate / 1000)), speed: 8,
                               groupOfPictures: fps * 5, outputFilename: `umadle-${Date.now()}.mp4` });
      const canvas = new OffscreenCanvas(width, height), g = canvas.getContext("2d", { willReadFrequently: true });
      let cover, frameTime = 1 / fps;
      try {
        encoder.initialize();
        const cycle = await danceFrames(width, height, async (frame, i, count, duration) => {
          g.drawImage(frame, 0, 0);
          if (overlay) g.drawImage(overlay, 0, 0);
          if (i === 0) cover = canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
          frameTime = duration;
          encoder.addFrameRgba(g.getImageData(0, 0, width, height).data);
          progress(0.9 * (i + 1) / count, 0);
        }, useLq, embed, { fps, ss, msaa, marginX, loopOnly, minCycle, audioSeconds: total, songOffset, signal, festive, forceWhole, sequence, speed });
        encoder.finalize();
        const file = encoder.FS.readFile(encoder.outputFilename);
        encoder.FS.unlink(encoder.outputFilename);
        const input = new mb.Input({ source: new mb.BufferSource(file), formats: mb.ALL_FORMATS });
        const video = await input.getPrimaryVideoTrack();
        if (!video) throw new Error("The H.264 encoder made no video");
        const decoderConfig = await video.getDecoderConfig();
        // Baseline H.264 (no B-frames): its frames come in display order, each frameTime long. They're
        // kept as Mediabunny packets (a browser without WebCodecs has no EncodedVideoChunk), with the
        // chunk-like timestamp (µs) and byteLength that repeats() and the size sums read.
        const chunks = [];
        for await (const packet of new mb.EncodedPacketSink(video).packets()) {
          const timestamp = Math.round(chunks.length * frameTime * 1e6);
          chunks.push({ timestamp, byteLength: packet.data.byteLength,
                        packet: packet.clone({ timestamp: timestamp / 1e6, duration: frameTime }) });
        }
        if (!chunks.length) throw new Error("The H.264 encoder made no frames");
        return { chunks, decoderMeta: { decoderConfig }, cycle, cover };
      } finally {
        encoder.delete();
      }
    }

    async function mux() {
    const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: "in-memory" }), target: new mb.BufferTarget() });
    const video = new mb.EncodedVideoPacketSource(videoCodec);
    const sound = new mb.EncodedAudioPacketSource(audioCodec);
    // Leave frameRate unset so Mediabunny keeps its default 57600 track timescale (matching mvhd):
    // it divides 30/60/120 fps evenly, avoids rounding short tail frames to 0, and protects against
    // Firefox's MP4 demuxer applying mvhd-scaled elst empty edits in the track's timescale.
    output.addVideoTrack(video);
    output.addAudioTrack(sound);
    try {
      output.setMetadataTags({ images: [{ data: new Uint8Array(await (await cover).arrayBuffer()), mimeType: "image/jpeg", kind: "coverFront" }] });
      signal?.throwIfAborted();
      progress(0.95);
      performance.mark("video:mux");
      const { packets: soundPackets, decoderConfig: soundConfig } = await encodedAudio(audioCodec, audioBitrate);
      performance.mark("video:audio-ready");
      await output.start();
      signal?.throwIfAborted();
      // Sound and pictures go in by time, interleaved: all the sound first then all the video makes
      // players that read the file as it arrives (a link, a chat app) jump between its two ends.
      let sounds = 0;
      const addSound = async until => {
        for (; sounds < soundPackets.length && soundPackets[sounds].timestamp <= until; sounds++)
          await sound.add(soundPackets[sounds], sounds ? undefined : { decoderConfig: soundConfig });
      };

      let packets = 0, lastYield = performance.now();
      const muxYieldCh = signal ? new MessageChannel() : null;
      const muxYield = muxYieldCh ? () => new Promise(r => { muxYieldCh.port1.onmessage = () => r(); muxYieldCh.port2.postMessage(0); }) : null;
      try {
        for (const [chunk, t] of repeats(chunks, cycle, total)) {
          // The muxer's adds can resolve in microtasks, so yield every ~16 ms to keep Cancel responsive
          // without paying Windows' 4 ms setTimeout clamping every 60 packets.
          if (muxYield && (packets & 31) === 0 && performance.now() - lastYield >= 16) {
            await muxYield();
            lastYield = performance.now();
          }
          signal?.throwIfAborted();
          const packet = chunk.packet ?? mb.EncodedPacket.fromEncodedChunk(chunk); // the built-in encoder's are packets already
          await addSound(t);
          await video.add(packet.clone({ timestamp: t, duration: Math.min(packet.duration, total - t) }), packets++ ? undefined : decoderMeta);
        }
        await addSound(Infinity);
        progress(0.99);
        if (muxYield) await muxYield();
        signal?.throwIfAborted();
        await output.finalize();
        if (muxYield) await muxYield();
      } finally {
        if (muxYieldCh) { muxYieldCh.port1.close(); muxYieldCh.port2.close(); }
      }
      signal?.throwIfAborted();
      performance.mark("video:done");
      return new Blob([output.target.buffer], { type: "video/mp4" });
    } finally {
      if (output.state === "started") await output.cancel();
    }
    }
  }

  // The H.264 decoder setup (an avcC) built from the SPS and PPS a keyframe carries, or null if it
  // carries none. Firefox on Windows (its Media Foundation encoder) hands back a broken one, its SPS
  // and PPS each starting with their NAL header twice, and players that trust it (Chromium's, so
  // Discord's) won't play the video at all; the keyframe's own copies are right.
  function avcDescription(chunk) {
    const data = new Uint8Array(chunk.byteLength), nals = {};
    chunk.copyTo(data);
    for (let at = 0; at < data.length;) {
      const length = at + 4 <= data.length ? new DataView(data.buffer).getUint32(at) : 0;
      if (!length || at + 4 + length > data.length) return null; // not 4-byte length-prefixed NALs
      const nal = data.subarray(at + 4, at + 4 + length);
      nals[nal[0] & 31] ??= nal;
      at += 4 + length;
    }
    const sps = nals[7], pps = nals[8];
    if (!sps || !pps) return null;
    const high = ![66, 77, 88].includes(sps[1]); // High and up add 4:2:0, 8-bit, no SPS extensions
    return new Uint8Array([1, sps[1], sps[2], sps[3], 0xff, 0xe1, sps.length >> 8, sps.length & 255, ...sps,
                           1, pps.length >> 8, pps.length & 255, ...pps, ...(high ? [0xfd, 0xf8, 0xf8, 0] : [])]);
  }

  // --- A share link's embed video (umadle.me only: share.php keeps them and puts them in the
  // link's embed tags). Square, framed on the uma as the share card is, with the jukebox set back
  // behind her and the notes rising around her, on the pink wash, with the song; small enough for
  // chat apps to play inline. Made in the sharer's browser when Share's pressed (index.html's
  // prepareEmbed); tools/render-worker can still call it through window.renderEmbed, but nothing
  // queues rolls for it any more. When this look
  // changes, bump share.php's VIDEO_VERSION so links get the new one when they're next shared. ---
  // The stage effects and the daily score layers need far more than the old 1.9 Mbps (whose 5.6 MB
  // cap held 30 s to about 1.4): 3.5 Mbps, and room for 30 s of it.
  const EMBED_SIZE = 480, EMBED_MAX_BYTES = 13.5e6, EMBED_BITRATE = 3500000; // share.php's MAX_VIDEO_BYTES is 15 MB
  // `fast` (the renderer's) gives up some looks for speed: {ss, msaa, size, cycle} (see renderEmbed).
  // It carries the roll's score (top right) and the uma and song (along the bottom), as a saved
  // daily video does, unless `fast.stats` is false; no Shared roll tag, as the link has no day. Its
  // backdrop is always the Adaptive stage's wash, coloured by the score, whichever stage is picked.
  // In the Christmas season, 5-25 Dec (xmas.js), it's dressed for them: the festive stage and a frosty
  // frame (share.php keeps these apart, so links go back to the plain one after).
  async function embedVideo(progress, fast = {}) {
    if (app.customAudio) throw new Error("Public embeds require an Umadle song.");
    const song = app.curSong, buf = app.curBuf;
    const size = fast.size ?? EMBED_SIZE, scale = size / VIDEO_HEIGHT, xmas = festiveDayOf(app.seasonToday());
    let overlay = null;
    const [table] = await Promise.all([app.scoreTable, overlayFonts()]); // so the shown roll's score (and the Adaptive wash it colours) is in
    const stats = fast.stats !== false;
    if (stats || xmas >= 0) {
      const as = app.DAILY && app.tall && app.todaysRoll?.() || { outfit: app.curUma, dance: app.curDance };
      const roll = { outfit: as.outfit, dance: as.dance, song };
      const score = table && app.scoreRoll(table, roll);
      overlay = rollOverlay(size / scale, size / scale, as.outfit, song, null, score, scale,
                            { tag: false, score: stats, uma: stats, song: stats, xmas });
    }
    return encodeVideo({ width: size, height: size, buf, useLq: app.lqParam() !== null, ss: fast.ss, msaa: fast.msaa, loopOnly: fast.cycle,
                         embed: true, overlay, progress, maxBytes: EMBED_MAX_BYTES, maxBitrate: EMBED_BITRATE, festive: xmas >= 0, signal: fast.signal });
  }

  // The renderer's way in (tools/render-worker opens ?s=<token>&render): films the shared roll's
  // embed video, once she and the song are in, and hands it back as a data: URL. It's told how far
  // through it is, from 0 to 1, as it goes (window.renderProgress). The renderer trades looks for
  // speed with `fast`: { ss } supersampling (1, the default, for none), { msaa: false } for no
  // anti-aliasing at all, { size } square, and { cycle: true } to
  // film one short loop and repeat it rather than film the whole song.
  if (app.RENDERING) window.renderEmbed = async (fast = {}) => {
    if (!await app.sharedLoaded) throw new Error("This roll isn't on the site");
    const blob = await embedVideo(p => window.renderProgress?.(p), fast);
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  };

  // What share.php has of the embed video for `token`: { have, queued, rendering, worker } (whether
  // it's there, waiting for the home server's renderer, being filmed by it, and whether the renderer's
  // up), or null if this server takes none (no PHP, as on arando.uk or serve.py, where the request
  // gets the file's source). With `queue`, it's queued for the renderer if it isn't there yet.
  // `e`: the link's own video (index.html's embedKey), rather than the roll's shared one.
  async function embedState(token, queue = false, e = "") {
    try {
      const r = await fetch(`share.php?video=${token}${e ? `&e=${e}` : ""}&${queue ? "queue" : "have"}`,
        queue ? { method: "POST", headers: { "X-Umadle": "1" }, cache: "no-store" } : { method: "GET", cache: "no-store" });
      const body = r.ok ? await r.json() : null;
      return typeof body?.have === "boolean" ? body : null;
    } catch {
      return null;
    }
  }

  // The cycle's chunks, with the time each starts at, copied end to end for `total` seconds.
  // Firefox's Media Foundation H.264 High encoder shifts every chunk's timestamp forward by one
  // frame when using B-frames; rebasing to the earliest chunk keeps video starting at 0 in sync
  // with audio and avoids an empty-edit `elst` box (which Firefox's demuxer mis-scales).
  function repeats(chunks, cycle, total) {
    if (!chunks.length) return [];
    const origin = chunks.reduce((m, c) => Math.min(m, c.timestamp), Infinity);
    const out = [];
    for (let start = 0; start < total - 0.001; start += cycle) {
      for (const chunk of chunks) {
        const t = start + (chunk.timestamp - origin) / 1e6;
        if (t >= total - 0.001) break;
        out.push([chunk, t]);
      }
    }
    return out;
  }

  // Pressed again while it's saving (the button shows a cross then), it stops.
  const CANCEL_ICON = '<path d="M6 6l12 12M18 6 6 18"/>';
  function activeYtAudioMode() {
    if (download.ytAudio === "tab" && canCaptureTab) return "tab";
    if (download.ytAudio === "mic" && canCaptureMic) return "mic";
    return "silent";
  }

  async function save(button, idle, daily) {
    if (button.saving) return button.saving.abort();
    if (daily && app.blockDailyMixCapture()) return;
    if (download.format === "gif" && gifPlan(download.gif).overBudget) return;
    if (app.filming) return; // Share's filming its preview (the one lock, app.setFilming): one at a time
    const useBgVideoAudio = !daily && app.backgroundVideoAudio && !!app.backgroundVideoFile;
    const ytMode = !daily && download.format !== "gif" && app.youtubeAudio && !useBgVideoAudio ? (app.musicPaused ? "silent" : activeYtAudioMode()) : null;
    // Media capture prompts must be invoked synchronously inside the user's click handler before any await.
    const ytCapture = ytMode && ytMode !== "silent" ? { mode: ytMode, promise: requestYtAudio(ytMode) } : null;
    if (ytMode === "silent") {
      app.say("Saving video without sound.");
    }
    const label = button.querySelector("span"), icon = button.querySelector("svg"), was = icon.innerHTML;
    const controller = button.saving = new AbortController(), title = button.title;
    app.setFilming(true); // taken before anything's awaited; no reroll or Photo meanwhile
    if (daily) app.shareButton.disabled = true; // Share may film her too (prepareEmbed)
    button.classList.add("busy");
    button.title = "Cancel";
    icon.innerHTML = CANCEL_ICON;
    let cancelled = false;
    // For bug reports (umaDiag in the page's head): what the last export was set to and how it ended.
    const started = performance.now();
    globalThis.umaDiag?.note("export", { phase: "start", daily, ytMode, settings: download });
    try {
      if (download.format === "gif") await saveGif(label, daily, controller.signal);
      else await saveVideo(label, daily, controller.signal, ytCapture);
      label.textContent = t("Saved");
      globalThis.umaDiag?.note("export", { phase: "saved", seconds: Math.round((performance.now() - started) / 100) / 10 });
    } catch (e) {
      cancelled = controller.signal.aborted || !!e?.cancelled;
      globalThis.umaDiag?.note("export", { phase: cancelled ? "cancelled" : "failed", seconds: Math.round((performance.now() - started) / 100) / 10,
        error: cancelled ? undefined : String(e?.message ?? e).slice(0, 300), stack: cancelled ? undefined : String(e?.stack ?? "").slice(0, 1200) || undefined });
      if (cancelled) label.textContent = t("Cancelled");
      else {
        console.error(e);
        label.textContent = t("Couldn't save");
        // Say why, so a bug report can quote it (the button only has room for "Couldn't save").
        if (e?.message) app.say(`${t("Couldn't save")}: ${e.message}`);
      }
    }
    button.saving = null;
    button.disabled = true;
    button.classList.remove("busy");
    button.title = title;
    icon.innerHTML = was;
    if (daily) app.shareButton.disabled = false;
    app.setFilming(false);
    // Back after a moment, unless Share's started filming since (prepareEmbed gives it back when it's done).
    setTimeout(() => { label.textContent = idle(); button.disabled = app.filming; }, cancelled ? 1200 : 2500);
  }
  // Save (free mode) and the daily roll's MP4 button open the Save sheet: what's drawn on the video,
  // MP4 or GIF and their settings, and its own Save button, which starts it on the button that opened
  // it (that one shows the progress, and pressed again while it's saving, cancels).
  const mp4Button = document.getElementById("share-mp4");
  const sheet = document.getElementById("save-sheet"), goButton = document.getElementById("save-go");
  const retryDownload = Object.assign(document.createElement("a"), { className: "save-retry", textContent: t("Download again"), hidden: true });
  sheet.append(retryDownload);
  const framing = sheet.querySelector(".framing");
  const frameStatus = sheet.querySelector("#frame-status");
  const guides = sheet.querySelector("#frame-grid");
  guides.onclick = () => guides.setAttribute("aria-pressed",
    framing.parentElement.classList.toggle("show-guides"));
  const shapeSelect = sheet.querySelector("#dl-shape");
  const shapeButtons = Object.entries(VIDEO_SHAPES).map(([key, shape]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.shape = key;
    button.textContent = key === "default" ? "4:3" : key;
    button.style.setProperty("--ratio", shape.aspect);
    button.title = t(shape.label);
    button.onclick = () => {
      shapeSelect.value = key;
      shapeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    };
    sheet.querySelector("#frame-shapes").append(button);
    return button;
  });
  let framingRequest = 0, framingKey = "";
  function showFraming() {
    if (!sheet.open || !app.uma || !app.clip || app.filming) return;
    const transparent = download.format === "gif" && download.gif.transparent;
    const useLq = app.lqParam() !== null && !transparent;
    const key = `${download.shape}:${transparent}:${useLq}`;
    if (key === framingKey) return;
    framingKey = key;
    const request = ++framingRequest;
    const { width, height } = videoDimensions(432, download.shape);
    frameStatus.textContent = t("Preparing preview…");
    framing.hidden = true;
    requestAnimationFrame(async () => {
      if (request !== framingRequest || !sheet.open || app.filming) {
        if (request === framingRequest) { framingKey = ""; frameStatus.textContent = ""; } // try again next time
        return;
      }
      try {
        app.hideEditing?.(true);
        await danceFrames(width, height, canvas => {
          if (request !== framingRequest || !sheet.open) return;
          frameStatus.textContent = "";
          framing.width = width;
          framing.height = height;
          framing.getContext("2d").drawImage(canvas, 0, 0);
          framing.hidden = false;
        }, useLq, false, { firstFrame: true, transparent, marginX: download.shape === "default" ? undefined : 0.1 });
      } catch (error) {
        if (request === framingRequest) { frameStatus.textContent = t("Preview unavailable"); framingKey = ""; }
        console.warn("Couldn’t show video framing", error);
      }
      finally { app.hideEditing?.(false); }
    });
  }
  let sheetDaily = false;
  function openSheet(daily) {
    if (daily && app.blockDailyMixCapture()) return;
    sheetDaily = daily;
    sheet.showModal();
    showDownload();
    goButton.focus({ preventScroll: true }); // (a phone's sheet scrolls: it opens at the top, title and close showing)
    sheet.scrollTop = 0;
  }
  saveButton.onclick = () => saveButton.saving ? saveButton.saving.abort() : openSheet(false);
  mp4Button.onclick = () => mp4Button.saving ? mp4Button.saving.abort() : app.filming || openSheet(true);
  goButton.onclick = () => {
    if (app.filming) { sheet.close(); return; }
    // Start save() BEFORE closing the dialog so transient user activation stays intact for getDisplayMedia/getUserMedia.
    if (sheetDaily) save(mp4Button, () => download.format === "gif" ? "GIF" : "MP4", true);
    else save(saveButton, () => document.body.classList.contains("free-editor") ? "Export" : "Save", false);
    sheet.close();
  };
  sheet.querySelector(".close").onclick = () => sheet.close();
  sheet.addEventListener("close", () => {
    if (sheet.open) return;
    framingRequest++;
    framingKey = "";
    framing.hidden = true;
    frameStatus.textContent = "";
  });
  // The backdrop: a real click outside the sheet's box. A click on its own padding, or the synthetic one some
  // browsers fire on the dialog after picking from an Advanced dropdown (at 0,0), used to close it too.
  sheet.addEventListener("click", e => {
    if (e.target !== sheet || (!e.clientX && !e.clientY)) return;
    const r = sheet.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) sheet.close();
  });

  // --- Download settings: the Save sheet (both modes),
  // remembered in this browser. They say what the MP4 button (free mode's Save) makes. The default
  // MP4 is 640x480 at 30 fps at an Auto bitrate (no size target any more), now always 30
  // seconds long, the song looping round if it's shorter. A GIF is one loop of her dance, looping
  // forever, without sound. ---
  const MP4_QUALITY = { default: { label: "480p", option: "Default (480p)", height: 480 },
                        360: { label: "360p", height: 360 }, 720: { label: "720p", height: 720 },
                        1080: { label: "1080p", height: 1080 }, 1440: { label: "1440p", height: 1440 }, "4k": { label: "4K", height: 2160 } };
  const MP4_FPS = [30, 60, 120], MP4_LENGTHS = [10, 20, 30, 45, 60];
  // Length can also be "full" (one pass of the song, at most MAX_FULL_SECONDS) or "range".
  const MAX_FULL_SECONDS = 600;
  // The Bitrate slider's stops: Auto, then these Mbps (the old menu's 2, 5, 10, 20, 40 and 80 among
  // them, so a remembered choice stays).
  const MP4_BITRATES = ["auto", ...[1, 1.5, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100, 120].map(m => m * 1e6)];
  // Auto: the first that works of H.264, VP9 and AV1 (H.264 plays everywhere). The others are
  // smaller at the same quality, but not everything plays them.
  const MP4_CODECS = { auto: "Auto", avc: "H.264 (plays everywhere)", hevc: "HEVC / H.265", vp9: "VP9", av1: "AV1 (smallest, slowest)" };
  const AUDIO_BITRATE = 128000, LQ_AUDIO_BITRATE = 32000;
  const GIF_SIZES = [240, 360, 480, 720], GIF_COLOURS = [256, 128, 64, 32];
  // A GIF's frame delays are whole hundredths of a second, and browsers slow anything under 2 to
  // 10, so these are the rates a GIF really plays at (50 fps being as fast as one goes), with each
  // one's delay.
  const GIF_DELAY = { 15: 7, 20: 5, 25: 4, 33: 3, 50: 2 };
  // How saved MP4s' and GIFs' edges are smoothed (download.aa): not at all; Fast, the graphics
  // card's own multisampling, as the page itself is drawn, at next to no cost; or supersampled, each
  // frame drawn 2 to 4 times the width and height (multisampled too) and scaled down, smoother on
  // hair and thin lines but 4 to 16 times the drawing. Supersampled frames are drawn no taller than
  // 4320 px, so the biggest sizes get less of it.
  const AA_MODES = { none: "None", fast: "Fast (default)", ss2: "Supersample 2×", ss3: "Supersample 3×", ss4: "Supersample 4× (slowest)" };
  const RENDER_SPEEDS = { normal: "Normal (default)", slow: "Gentle (less PC load)", fast: "Fast (pause preview)" };
  function aaFor(mode, width, height = width) {
    const times = +mode.slice(2) || 1;
    return { msaa: mode !== "none", ss: Math.min(times, Math.max(1, Math.floor(5760 / Math.max(width, height)))) };
  }
  const DOWNLOAD_DEFAULTS = { format: "mp4", shape: "default", speed: "normal", mp4: { quality: "default", fps: 30, length: 30, bitrate: "auto", codec: "auto" },
                              gif: { size: 360, fps: 25, colours: 256, transparent: false }, aa: "fast", ytAudio: canCaptureTab ? "tab" : "silent", overlay: { score: true, tag: true, uma: true, song: true },
                              credits: { uma: false, song: false } }; // overlay: the daily roll's video; credits: free mode's, off until asked for
  const download = (() => {
    const d = structuredClone(DOWNLOAD_DEFAULTS);
    try {
      const s = JSON.parse(app.stored("uma-download") ?? "{}"), keep = (ok, set) => ok && set();
      keep(["mp4", "gif"].includes(s.format), () => d.format = s.format);
      keep(Object.hasOwn(VIDEO_SHAPES, s.shape ?? ""), () => d.shape = s.shape);
      keep(Object.hasOwn(RENDER_SPEEDS, s.speed ?? ""), () => d.speed = s.speed);
      keep(Object.hasOwn(MP4_QUALITY, s.mp4?.quality), () => d.mp4.quality = s.mp4.quality);
      keep(MP4_FPS.includes(s.mp4?.fps), () => d.mp4.fps = s.mp4.fps);
      keep(MP4_LENGTHS.includes(s.mp4?.length) || ["loop", "full", "range"].includes(s.mp4?.length), () => d.mp4.length = s.mp4.length);
      keep(MP4_BITRATES.includes(s.mp4?.bitrate), () => d.mp4.bitrate = s.mp4.bitrate);
      keep(Object.hasOwn(MP4_CODECS, s.mp4?.codec ?? ""), () => d.mp4.codec = s.mp4.codec);
      keep(GIF_SIZES.includes(s.gif?.size), () => d.gif.size = s.gif.size);
      keep(Object.hasOwn(GIF_DELAY, s.gif?.fps ?? ""), () => d.gif.fps = s.gif.fps);
      keep(GIF_COLOURS.includes(s.gif?.colours), () => d.gif.colours = s.gif.colours);
      keep(typeof s.gif?.transparent === "boolean", () => d.gif.transparent = s.gif.transparent);
      keep(Object.hasOwn(AA_MODES, s.aa ?? ""), () => d.aa = s.aa);
      keep(["tab", "mic", "silent"].includes(s.ytAudio), () => d.ytAudio = s.ytAudio);
      if (d.ytAudio === "tab" && !canCaptureTab) d.ytAudio = "silent";
      if (d.ytAudio === "mic" && !canCaptureMic) d.ytAudio = "silent";
      for (const k of Object.keys(d.overlay)) keep(typeof s.overlay?.[k] === "boolean", () => d.overlay[k] = s.overlay[k]);
      for (const k of Object.keys(d.credits)) keep(typeof s.credits?.[k] === "boolean", () => d.credits[k] = s.credits[k]);
      // The Credits switch these chips replaced was one setting for both, kept on its own.
      if (!s.credits && app.stored("uma-video-credits") === "1") d.credits = { uma: true, song: true };
    } catch {}
    return d;
  })();

  // Auto: 5 Mbps at 640x480 30 fps, growing a little slower than the pixels and the frame rate (as
  // bigger frames compress better): 720p about 11, 1080p 19, 1440p 29 and 4K 50 Mbps at 30 fps, half
  // as much again at 60. Her flat colours alone needed far less, but the stage effects (lights,
  // particles, the crowd, mirrors) smear into blocks below this. The daily roll's video gets 40% on
  // top for its score layers. Rounded to half a Mbps, at most 120.
  const autoBitrate = (width, height, fps, daily = false) => {
    const rate = 5e6 * (width * height / (640 * 480)) ** 0.7 * (fps / 30) ** 0.65 * (daily ? 1.4 : 1);
    return Math.min(120e6, Math.max(1e6, Math.round(rate / 5e5) * 5e5));
  };
  // What an MP4 with settings `m` will be: encodeVideo's options, plus its quality and an estimated
  // size in bytes. LQ keeps its crunchy
  // low-bitrate look whatever the settings say, apart from the length.
  // The song's loop as it plays: its chosen section, or the whole song.
  function songSpan() {
    if (!sheetDaily && app.backgroundVideoAudio && app.backgroundVideoDuration > 0) return app.backgroundVideoDuration;
    const sec = app.trackSection;
    return sec?.length > 0 ? sec.length : app.curBuf?.duration || 0;
  }
  // The range belongs to the decoded track, with the start of its loop as the default.
  const rangeAvailable = () => !app.DAILY && !app.youtubeAudio && !app.backgroundVideoAudio && !!app.curBuf;
  const range = { file: null, from: null, to: null };
  function videoRange() {
    const total = app.curBuf.duration, sec = app.trackSection;
    if (range.file !== app.curSong) Object.assign(range, { file: app.curSong, from: null, to: null });
    const from = Math.min(Math.max(0, range.from ?? sec?.start ?? 0), Math.max(0, total - 1));
    const to = Math.min(total, from + MAX_FULL_SECONDS, Math.max(from + 1, range.to ?? from + 30));
    return { start: from, end: to, length: to - from, custom: true };
  }
  function danceLoopSeconds() {
    if (!app.clip || !app.danceAction) return 0;
    const rate = app.danceLock?.rate ?? app.steadyRate(app.danceAction);
    return rate > 0 ? app.clip.duration / rate : 0;
  }
  function videoLength(m) {
    if (m.length === "loop") {
      const loop = danceLoopSeconds();
      return { seconds: loop > 0 ? Math.min(MAX_FULL_SECONDS, loop) : 3, loopOnly: true };
    }
    if (m.length === "full") {
      const span = songSpan();
      return { seconds: span > 0 ? Math.min(MAX_FULL_SECONDS, span) : 30 };
    }
    if (m.length === "range") return rangeAvailable() ? { seconds: videoRange().length, range: videoRange() } : { seconds: 30 };
    return { seconds: m.length };
  }
  // `daily`: the daily roll's video, which Auto gives more (autoBitrate). No size targets: the file
  // is as big as its bitrate and length make it.
  function mp4Plan(m, useLq, daily = false) {
    const length = videoLength(m);
    return { ...mp4PlanFor(m, useLq, length.seconds, daily), range: length.range, loopOnly: !!length.loopOnly };
  }
  function mp4PlanFor(m, useLq, seconds, daily = false) {
    const shape = download.shape;
    const marginX = shape === "default" ? undefined : 0.1;
    if (useLq) {
      const { width, height } = videoDimensions(480, shape), bitrate = 300000;
      return { quality: "default", width, height, fps: 30, seconds, marginX, bitrate, estimate: (bitrate + LQ_AUDIO_BITRATE) * seconds / 8 };
    }
    const { width, height } = videoDimensions(MP4_QUALITY[m.quality].height, shape), fps = m.fps;
    const base = { quality: m.quality, width, height, fps, seconds, marginX, ...aaFor(download.aa, width, height), hq: m.quality !== "default", codec: m.codec };
    const auto = autoBitrate(width, height, fps, daily);
    const bitrate = m.bitrate === "auto" ? auto : m.bitrate;
    return { ...base, bitrate, auto, estimate: (bitrate + AUDIO_BITRATE) * seconds / 8 };
  }

  // H.264's levels: [level_idc, most macroblocks a second, most macroblocks a frame].
  const AVC_LEVELS = [[0x1f, 108000, 3600], [0x20, 216000, 5120], [0x28, 245760, 8192], [0x2a, 522240, 8704], [0x32, 589824, 22080],
                      [0x33, 983040, 36864], [0x34, 2073600, 36864], [0x3c, 4177920, 139264], [0x3d, 8355840, 139264], [0x3e, 16711680, 139264]];
  // The first encoder this browser has for width x height at fps: H.264 at a level that allows it
  // (Baseline first, as it plays everywhere, or High first for `hq`), then VP9, then AV1, each at a
  // level for the size and rate; or only `only` ("avc", "hevc", "vp9" or "av1"). { codec, config },
  // or {} if none.
  // VP9 and AV1 are usually encoded in software, and asked for in realtime mode: in Firefox that's
  // about 5x faster (a 480p60 AV1 save took 3.75 min a pass, now a minute; VP9 61 s, now 13 s) for a
  // little more size, which the bitrate caps anyway. H.264 and HEVC are the graphics card's either way.
  // `skip`: codecs that already failed mid-save, so "auto" moves on to the next one.
  async function videoConfig(width, height, fps, bitrate, hq, only = "auto", skip = []) {
    if (!globalThis.VideoEncoder?.isConfigSupported || !globalThis.VideoFrame) return {};
    const mbs = Math.ceil(width / 16) * Math.ceil(height / 16);
    const level = (AVC_LEVELS.find(([, rate, size]) => size >= mbs && rate >= mbs * fps) ?? AVC_LEVELS.at(-1))[0];
    const avcLevel = level.toString(16).toUpperCase().padStart(2, "0");
    const px = width * height, fast = fps > 30, faster = fps > 60;
    const vp9 = px <= 983040 && !fast ? "31" : px <= 2228224 ? (faster ? "50" : fast ? "41" : "40") : faster ? "52" : fast ? "51" : "50";
    const av1 = px <= 665856 && !fast ? "04" : px <= 2228224 ? (faster ? "12" : fast ? "09" : "08") : faster ? "14" : fast ? "13" : "12";
    const hevc = px <= 2228224 ? (faster ? "150" : fast ? "123" : "120") : faster ? "156" : fast ? "153" : "150"; // level x 30
    const avc = [["avc", `avc1.42E0${avcLevel}`], ["avc", `avc1.6400${avcLevel}`]];
    const all = [...(hq ? avc.reverse() : avc), ["vp9", `vp09.00.${vp9}.08`], ["av1", `av01.0.${av1}M.08`], ["hevc", `hvc1.1.6.L${hevc}.B0`]];
    const tries = (only === "auto" ? all.filter(([codec]) => codec !== "hevc") : all.filter(([codec]) => codec === only))
      .filter(([codec]) => !skip.includes(codec));
    for (const [codec, string] of tries) {
      const base = { codec: string, width, height, bitrate: Math.round(bitrate), framerate: fps,
                     ...(codec === "vp9" || codec === "av1" ? { latencyMode: "realtime" } : {}),
                     ...(codec === "avc" ? { avc: { format: "avc" } } : codec === "hevc" ? { hevc: { format: "hevc" } } : {}) };
      for (const hw of ["prefer-hardware", undefined]) {
        const config = hw ? { ...base, hardwareAcceleration: hw } : base;
        if ((await VideoEncoder.isConfigSupported(config).catch(() => ({}))).supported) return { codec, config };
      }
    }
    return {};
  }

  // A GIF's rough size in bytes a pixel: the first frame whole, then only what changes each frame,
  // which is less the faster the frames come and the fewer the colours (fitted to saved GIFs;
  // dances that move more come out bigger).
  const GIF_BYTES = { first: 0.45, frame: 0.088, colours: { 256: 1, 128: 0.86, 64: 0.73, 32: 0.59 } };
  function gifPlan(g) {
    const { width, height } = videoDimensions(g.size, download.shape), fps = 100 / GIF_DELAY[g.fps];
    const loop = automaticMixFor(app.duet) ? MIX_GIF_SECONDS : sequenceLength(app.danceSteps) ||
      (app.clip && app.danceAction ? app.clip.duration / app.steadyRate(app.danceAction) : 3);
    const frames = Math.max(1, Math.round(loop * fps)), px = width * height;
    const overBudget = frames > 600 || frames * px > 180e6;
    const perFrame = GIF_BYTES.frame * Math.sqrt(25 / fps) * GIF_BYTES.colours[g.colours] * (g.transparent ? 1.2 : 1);
    return { width, height, frames, loop, overBudget, estimate: px * GIF_BYTES.first * (g.transparent ? 0.65 : 1) + (frames - 1) * px * perFrame };
  }

  function lengthOptions() {
    const span = songSpan(), loop = danceLoopSeconds();
    return [...MP4_LENGTHS.map(l => [l, `${l} s${l === 30 ? " (default)" : ""}`]),
            ["loop", `One dance loop${loop > 0 ? ` (${loop.toFixed(1)} s)` : ""}`],
            ["full", `Full song${span > 0 ? ` (${app.formatTimestamp(Math.min(MAX_FULL_SECONDS, span))})` : ""}`],
            ...(rangeAvailable() || download.mp4.length === "range" ? [["range", "Custom range"]] : [])];
  }
  const megabytes = bytes => bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`;
  const downloadRow = sheet.querySelector(".downloads"), sizeOut = document.getElementById("dl-size");
  const formatButtons = [...document.querySelectorAll("#dl-format button")];
  const speedButtons = [...document.querySelectorAll("#dl-speed button")];
  const gifBgButtons = [...document.querySelectorAll("#gif-bg button")];
  const ytAudioRow = document.getElementById("dl-yt-row");
  const ytAudioButtons = [...document.querySelectorAll("#dl-yt-audio button")];
  const ytExplain = document.getElementById("dl-yt-explain");
  const selects = {
    "dl-shape": [() => download.shape, v => download.shape = v, Object.entries(VIDEO_SHAPES).map(([k, s]) => [k, s.label])],
    "mp4-quality": [() => download.mp4.quality, v => download.mp4.quality = v, Object.entries(MP4_QUALITY)
      .sort(([, a], [, b]) => a.height - b.height).map(([k, q]) => [k, q.option ?? q.label])],
    "mp4-fps": [() => download.mp4.fps, v => download.mp4.fps = +v, MP4_FPS.map(f => [f, `${f} fps`])],
    "mp4-length": [() => download.mp4.length, v => download.mp4.length = Number.isNaN(+v) ? v : +v, lengthOptions()],
    "mp4-codec": [() => download.mp4.codec, v => download.mp4.codec = v, Object.entries(MP4_CODECS)],
    "gif-size": [() => download.gif.size, v => download.gif.size = +v,
                 GIF_SIZES.map(h => [h, `${{ 240: "Small", 360: "Medium", 480: "Large", 720: "Extra large" }[h]} (${h}p)${h === 360 ? ", default" : ""}`])],
    "gif-fps": [() => download.gif.fps, v => download.gif.fps = +v,
                Object.keys(GIF_DELAY).map(f => [+f, `${f} fps${+f === 25 ? " (default)" : +f === 50 ? " (a GIF's fastest)" : ""}`])],
    "gif-colours": [() => download.gif.colours, v => download.gif.colours = +v,
                    GIF_COLOURS.map(c => [c, `${c} colours${c === 256 ? " (best)" : c === 32 ? " (smallest)" : ""}`])],
    "dl-aa": [() => download.aa, v => download.aa = v, Object.entries(AA_MODES)],
  };
  for (const [id, [get, set, options]] of Object.entries(selects)) {
    const select = document.getElementById(id);
    select.replaceChildren(...options.map(([value, text]) => new Option(text, value)));
    select.value = get();
    select.onchange = () => { set(select.value); downloadChanged(); };
  }
  // Bitrate: a slider from Auto (far left) through MP4_BITRATES' stops, its value beside it.
  const bitrateSlider = document.getElementById("mp4-bitrate"), bitrateOut = document.getElementById("mp4-bitrate-out");
  bitrateSlider.max = MP4_BITRATES.length - 1;
  bitrateSlider.value = Math.max(0, MP4_BITRATES.indexOf(download.mp4.bitrate));
  bitrateSlider.oninput = () => { download.mp4.bitrate = MP4_BITRATES[+bitrateSlider.value] ?? "auto"; downloadChanged(); };
  const mbps = b => `${+(b / 1e6).toFixed(1)} Mbps`;
  for (const b of formatButtons) b.onclick = () => { download.format = b.dataset.format; downloadChanged(); };
  for (const b of speedButtons) b.onclick = () => { download.speed = b.dataset.speed; downloadChanged(); };
  for (const b of gifBgButtons) b.onclick = () => { download.gif.transparent = b.dataset.bg === "transparent"; downloadChanged(); };
  for (const b of ytAudioButtons) b.onclick = () => { download.ytAudio = b.dataset.yt; downloadChanged(); };
  // On the video: the daily roll's score, date, uma and song (download.overlay), or free mode's uma
  // and song (download.credits), each on or off.
  const overlayButtons = [...document.querySelectorAll("#dl-overlay button")];
  const overlayParts = () => app.DAILY ? download.overlay : download.credits;
  for (const b of overlayButtons) b.onclick = () => { overlayParts()[b.dataset.part] = !overlayParts()[b.dataset.part]; downloadChanged(); };

  // The panel, the download button and the size estimate, after any change (and a new dance or LQ).
  let sizeCheck = 0;
  async function showDownload() {
    showFraming();
    const gif = download.format === "gif", useLq = app.lqParam() !== null;
    for (const button of shapeButtons) button.setAttribute("aria-pressed", button.dataset.shape === download.shape);
    const dims = gif ? videoDimensions(download.gif.size, download.shape) : mp4Plan(download.mp4, useLq, sheetDaily);
    sheet.querySelector("#frame-resolution").textContent = `${dims.width} × ${dims.height} px`;
    downloadRow.classList.toggle("gif", gif);
    const ytMode = activeYtAudioMode();
    for (const b of formatButtons) b.setAttribute("aria-pressed", b.dataset.format === download.format);
    for (const b of speedButtons) b.setAttribute("aria-pressed", b.dataset.speed === download.speed);
    for (const b of gifBgButtons) b.setAttribute("aria-pressed", (b.dataset.bg === "transparent") === !!download.gif.transparent);
    for (const b of ytAudioButtons) {
      if (b.dataset.yt === "tab") b.hidden = !canCaptureTab;
      if (b.dataset.yt === "mic") b.hidden = canCaptureTab || !canCaptureMic;
      b.setAttribute("aria-pressed", b.dataset.yt === ytMode);
    }
    const bgAudio = !sheetDaily && app.backgroundVideoAudio && !!app.backgroundVideoFile;
    if (ytAudioRow) ytAudioRow.hidden = gif || bgAudio || !app.youtubeAudio;
    const ytSeg = document.getElementById("dl-yt-audio");
    if (ytSeg) ytSeg.hidden = !canCaptureTab && !canCaptureMic;
    if (ytExplain) {
      ytExplain.hidden = gif || bgAudio || !app.youtubeAudio;
      if (!ytExplain.hidden) {
        ytExplain.textContent = t(
          ytMode === "tab"
            ? "YouTube’s player keeps its audio private, so your browser asks to share this tab to include sound. Only the audio is used — your screen isn’t recorded or uploaded."
            : ytMode === "mic"
              ? "This browser doesn’t support tab audio capture, so an audio input (such as Stereo Mix or a virtual loopback) is used instead. For direct tab audio, use Chrome or Edge."
              : canCaptureTab
                ? "YouTube’s player keeps its audio private. Choose Record tab to include sound in your MP4."
                : "This browser doesn’t support tab audio capture. Save silent here, choose Mic / loopback, or use Chrome or Edge for tab audio."
        );
      }
    }
    for (const b of overlayButtons) {
      b.disabled = sheetDaily && app.dailyMixCapture && b.dataset.part === "score";
      b.setAttribute("aria-pressed", !b.disabled && !!overlayParts()[b.dataset.part]);
    }
    if (!mp4Button.classList.contains("busy")) mp4Button.querySelector("span").textContent = gif ? "GIF" : "MP4";
    mp4Button.title = gif ? "Download this roll as a GIF" : "Download this roll as an mp4 video";
    saveButton.title = gif ? "Save this uma as a GIF" : "Save this uma and song as an mp4";
    goButton.querySelector("span").textContent = gif ? "Save GIF" : "Save MP4";
    const check = ++sizeCheck;
    sizeOut.classList.remove("bad");
    goButton.disabled = false;
    if (gif) {
      const g = gifPlan(download.gif);
      if (g.overBudget) {
        sizeOut.classList.add("bad");
        sizeOut.textContent = t("This GIF would have too many frames. Try MP4, a faster speed or smaller GIF settings.");
        goButton.disabled = true;
        return;
      }
      sizeOut.innerHTML = `≈ ${megabytes(g.estimate)}<small>${g.loop.toFixed(1)} s loop, ${g.width}×${g.height}</small>`;
      return;
    }
    const lengthSelect = document.getElementById("mp4-length");
    lengthSelect.replaceChildren(...lengthOptions().map(([value, text]) => new Option(t(text), value)));
    lengthSelect.value = download.mp4.length;
    const showRange = download.mp4.length === "range" && rangeAvailable();
    for (const f of rangeFields) f.hidden = !showRange;
    if (showRange) {
      const r = videoRange();
      for (const [input, v] of [[fromInput, r.start], [toInput, r.end]]) {
        if (document.activeElement !== input) input.value = app.formatTimestamp(v);
        input.removeAttribute("aria-invalid");
      }
    }
    const plan = mp4Plan(download.mp4, useLq, sheetDaily);
    bitrateSlider.value = Math.max(0, MP4_BITRATES.indexOf(download.mp4.bitrate));
    bitrateSlider.disabled = useLq;
    bitrateOut.textContent = useLq ? `LQ · ${mbps(plan.bitrate)}` : download.mp4.bitrate === "auto" ? `${t("Auto")} · ${mbps(plan.auto)}` : mbps(plan.bitrate);
    bitrateSlider.setAttribute("aria-valuetext", bitrateOut.textContent); // (its value is only the stop's number)
    const ytNote = bgAudio
      ? `<small>${t("Uses background video audio")}</small>`
      : !app.youtubeAudio ? ""
        : ytMode === "tab"
          ? `<small>${t(`Includes tab audio (${Math.round(plan.seconds)} s capture)`)}</small>`
          : ytMode === "mic"
            ? `<small>${t(`Includes audio input (${Math.round(plan.seconds)} s capture)`)}</small>`
            : `<small>${t("Video only (no sound)")}</small>`;
    sizeOut.innerHTML = `≈ ${megabytes(plan.estimate)}<small>${useLq ? `LQ is on, ${plan.width}×${plan.height}` : `${plan.width}×${plan.height}`}</small>${ytNote}`;
    // Not every browser can make every size and rate (4K at 120 fps, say): checked, and said so.
    const { codec } = await videoConfig(plan.width, plan.height, plan.fps, plan.bitrate, plan.hq, plan.codec);
    if (check !== sizeCheck || codec) return;
    // On Auto, the page's own H.264 encoder (encodeVideo's last resort) makes it anyway, just slower.
    if (builtInH264(plan.codec, plan.width, plan.height)) {
      sizeOut.insertAdjacentHTML("beforeend", `<small>${t("Uses the built-in encoder (slower)")}</small>`);
      return;
    }
    sizeOut.classList.add("bad");
    sizeOut.textContent = t("This browser can’t encode MP4 at these settings. Try a lower quality or GIF.");
    goButton.disabled = true;
  }
  // Custom range's timestamps (m:ss, or seconds): set on Enter or leaving the box.
  const rangeFields = [...document.querySelectorAll("#save-sheet .range")];
  const fromInput = document.getElementById("mp4-from"), toInput = document.getElementById("mp4-to");
  for (const [input, key] of [[fromInput, "from"], [toInput, "to"]]) {
    const apply = () => {
      const v = app.parseTimestamp(input.value);
      if (Number.isNaN(v)) { input.setAttribute("aria-invalid", "true"); return; }
      videoRange(); // forget another file's timestamps first
      range[key] = v;
      if (key === "from" && v !== null && range.to !== null && range.to <= v) range.to = null;
      showDownload();
    };
    input.onchange = apply;
    input.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); input.blur(); } };
  }
  function downloadChanged() {
    app.store("uma-download", JSON.stringify(download));
    showDownload();
  }
  document.addEventListener("uma:download", showDownload);
  showDownload();

  return { download, downloadBlob, embedState, embedVideo, mp4Button, saveButton };
}
