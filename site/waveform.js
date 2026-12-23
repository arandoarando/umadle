// Waveform loop editor for your own audio file (Customise > Music > Your file): the file's waveform
// with the loop section shaded. Drag either edge (or the section itself) to move the loop, click
// outside it to start the loop there. Edges snap to the track's beats when its BPM is known (hold
// Alt to place freely). The page applies the new section through onCommit(start, end) on release.
//
// state() gives { buffer, start, end, total, period, offset, playhead } (seconds; period/offset of
// the beat grid when known, playhead null when stopped), read on every draw.
const EDGE_PX = 9;

function peaksOf(buffer, columns) {
  const data = buffer.getChannelData(0), other = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
  const per = Math.max(1, Math.floor(data.length / columns)), out = new Float32Array(columns);
  for (let c = 0; c < columns; c++) {
    let peak = 0;
    const from = c * per, to = Math.min(data.length, from + per);
    for (let i = from; i < to; i += 4) {
      const v = Math.abs(data[i]) + (other ? Math.abs(other[i]) : 0);
      if (v > peak) peak = v;
    }
    out[c] = other ? peak / 2 : peak;
  }
  const max = out.reduce((m, v) => Math.max(m, v), 0.0001);
  for (let c = 0; c < columns; c++) out[c] /= max;
  return out;
}

export function createWaveform({ canvas, state, onCommit }) {
  const g = canvas.getContext("2d");
  let cache = null, drag = null, raf = 0;
  const css = name => getComputedStyle(canvas).getPropertyValue(name).trim();

  function geometry() {
    const s = state();
    if (!s?.buffer || !(s.total > 0)) return null;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    return { s, w, h, x: t => t / s.total * w, t: x => Math.min(s.total, Math.max(0, x / w * s.total)) };
  }
  function snap(t, s, free) {
    if (free || !(s.period > 0)) return t;
    const k = Math.round((t - (s.offset || 0)) / s.period);
    return Math.max(0, Math.min(s.total, (s.offset || 0) + k * s.period));
  }

  function draw() {
    const geo = geometry();
    if (!geo || !canvas.isConnected || canvas.offsetParent === null) return;
    const { s, w, h, x } = geo, dpr = devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const cols = Math.max(32, Math.floor(w / 2));
    if (!cache || cache.buffer !== s.buffer || cache.cols !== cols) cache = { buffer: s.buffer, cols, peaks: peaksOf(s.buffer, cols) };
    const start = drag?.start ?? s.start, end = drag?.end ?? s.end;
    const accent = css("--accent") || "#ff4fa0", text = css("--text") || "#888";
    // section
    g.fillStyle = accent;
    g.globalAlpha = 0.16;
    g.fillRect(x(start), 0, x(end) - x(start), h);
    g.globalAlpha = 1;
    // bars
    const mid = h / 2;
    for (let c = 0; c < cols; c++) {
      const cx = c / cols * w, t = c / cols * s.total, inside = t >= start && t <= end;
      const amp = Math.max(1, cache.peaks[c] * (h / 2 - 3));
      g.fillStyle = inside ? accent : text;
      g.globalAlpha = inside ? 0.95 : 0.35;
      g.fillRect(cx, mid - amp, Math.max(1, w / cols - 0.6), amp * 2);
    }
    g.globalAlpha = 1;
    // beat ticks (bars only, so they stay readable)
    if (s.period > 0 && s.total / (s.period * 4) < w / 6) {
      g.fillStyle = text;
      g.globalAlpha = 0.25;
      for (let t = (s.offset || 0) % (s.period * 4); t < s.total; t += s.period * 4) g.fillRect(x(t), h - 4, 1, 4);
      g.globalAlpha = 1;
    }
    // edges
    g.fillStyle = accent;
    for (const t of [start, end]) {
      g.fillRect(x(t) - 1.5, 0, 3, h);
      g.beginPath();
      g.arc(x(t), 6, 5, 0, Math.PI * 2);
      g.fill();
    }
    // playhead
    if (s.playhead != null) {
      g.fillStyle = text;
      g.fillRect(x(s.playhead) - 0.5, 0, 1, h);
    }
  }
  function loop() {
    raf = 0;
    draw();
    if (canvas.isConnected && canvas.offsetParent !== null) raf = requestAnimationFrame(loop);
  }
  const wake = () => { if (!raf) raf = requestAnimationFrame(loop); };

  canvas.addEventListener("pointerdown", e => {
    const geo = geometry();
    if (!geo || e.button !== 0) return;
    const { s, x, t } = geo, px = e.offsetX;
    const nearStart = Math.abs(px - x(s.start)) <= EDGE_PX, nearEnd = Math.abs(px - x(s.end)) <= EDGE_PX;
    let mode = nearEnd && (!nearStart || px > x(s.end)) ? "end" : nearStart ? "start"
      : px > x(s.start) && px < x(s.end) ? "move" : "new";
    drag = { mode, from: t(px), start: s.start, end: s.end, len: s.end - s.start, id: e.pointerId, buffer: s.buffer };
    if (mode === "new") { // the loop starts here, as long as it was
      drag.start = snap(t(px), s, e.altKey);
      drag.end = Math.min(s.total, drag.start + drag.len);
      drag.mode = "move";
      drag.from = t(px);
      drag.start0 = drag.start;
    } else drag.start0 = s.start;
    canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
    wake();
  });
  canvas.addEventListener("pointermove", e => {
    const geo = geometry();
    if (!geo) return;
    const { s, x, t } = geo, px = e.offsetX;
    if (drag && s.buffer !== drag.buffer) { drag = null; wake(); } // the song changed mid-drag: let it go
    if (!drag) {
      const edge = Math.abs(px - x(s.start)) <= EDGE_PX || Math.abs(px - x(s.end)) <= EDGE_PX;
      canvas.style.cursor = edge ? "ew-resize" : px > x(s.start) && px < x(s.end) ? "grab" : "pointer";
      return;
    }
    const now = t(px), min = 1;
    if (drag.mode === "start") drag.start = Math.min(snap(now, s, e.altKey), drag.end - min);
    else if (drag.mode === "end") drag.end = Math.max(snap(now, s, e.altKey), drag.start + min);
    else {
      const start = snap(Math.max(0, Math.min(s.total - drag.len, drag.start0 + now - drag.from)), s, e.altKey);
      drag.start = start;
      drag.end = Math.min(s.total, start + drag.len);
    }
    wake();
  });
  const finish = e => {
    if (!drag || e.pointerId !== drag.id) return;
    const { start, end, buffer } = drag;
    drag = null;
    const s = state();
    // A cancelled drag, or one still held as the song changed, leaves the loop alone.
    if (e.type === "pointerup" && s?.buffer === buffer && (Math.abs(start - s.start) > 0.01 || Math.abs(end - s.end) > 0.01)) {
      onCommit(start, end >= s.total - 0.05 ? null : end);
    }
    wake();
  };
  canvas.addEventListener("pointerup", finish);
  canvas.addEventListener("pointercancel", finish);
  new ResizeObserver(wake).observe(canvas);
  return { refresh: wake };
}
