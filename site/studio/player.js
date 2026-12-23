// Play, pause and the playhead while it runs. The sound's own clock leads, so picture and music can't drift.
// With "Play every scene" on, it carries on from one shot of the video into the next.
import { settings } from "./store.js?v=e3dfaa0a";
import { emitter } from "./util.js?v=aacc31de";

export function createPlayer({ doc, audio, film }) {
  const { on: hear, emit } = emitter();
  let on = false, waiting = false, held = false, last = 0, a = 0, b = 0, rev = 0, sig = "", token = 0, crossed = false, stopAt = null, queued = false;
  const D = () => doc.project.settings.duration, half = () => 0.5 / doc.project.settings.fps;
  // The shot of the video, else the marked range, else all of the scene: that's what plays (and loops).
  const span = () => { const r = film.on ? film.here() : null; return r ? [r.a, r.b] : doc.project.range ?? [0, D()]; };
  const heard = () => JSON.stringify([doc.project.scene, span(), film.on, doc.project.objects.filter(o => ["jukebox", "audio", "video", "layer"].includes(o.type)).map(o => [o.hidden, o.props.volume, o.tracks.volume, o.clips])]);
  function mark() { [a, b] = span(); rev = doc.rev; sig = heard(); last = doc.time; queued = false; }
  function begin(t) {
    [a, b] = span();
    if (t < a - half() || t >= b - half()) { t = a; doc.setTime(t); }
    mark();
    audio.play(doc.time, b);
    if (film.on) film.warm(film.after(film.here()));
  }
  // until: a time in the whole video to stop at (a preview of a transition).
  async function play({ until = null } = {}) {
    if (!doc.project) return;
    stopAt = until;
    if (on) { if (!waiting && !held) begin(doc.time); return; }
    on = waiting = true;
    const my = ++token;
    audio.stopTrying();
    audio.unlock();
    emit("play");
    await audio.ready();
    if (my !== token) return;
    waiting = false;
    emit("play");
    if (!held) begin(doc.time);
  }
  function pause() {
    if (!on) return;
    on = waiting = false;
    stopAt = null;
    token++;
    audio.stop();
    emit("play");
  }
  function cross(to) { // into the next shot
    film.go(to);
    crossed = true;
    const flowing = queued && audio.takeNext();
    if (flowing) { mark(); film.warm(film.after(to)); } else begin(to.a);
  }
  // Called each frame: moves the playhead on. True while playing.
  function step() {
    crossed = false;
    if (!on || waiting || held) return on && !waiting;
    if (Math.abs(doc.time - last) > 1e-6) begin(doc.time); // moved by hand: carry on from there
    if (doc.rev !== rev) { rev = doc.rev; if (heard() !== sig) begin(doc.time); }
    let t = audio.clock() ?? doc.time;
    const r = film.on ? film.here() : null, next = r && film.after(r);
    if (stopAt !== null && r && r.start + t - r.a >= stopAt) { pause(); return false; }
    if (next && !queued && b - t < 1) { audio.queue(next.scene.objects, next.a, next.b, b); queued = true; }
    if (t >= b) {
      if (next) { cross(next); t = Math.max(a, audio.clock() ?? a); }
      else {
        if (!settings.loop) { pause(); doc.setTime(b); return false; }
        if (r) film.go(film.list()[0]); else doc.setTime(a);
        crossed = !!r;
        begin(doc.time);
        return true;
      }
    }
    if (settings.trueFps) { const f = doc.project.settings.fps; t = Math.max(a, Math.floor(t * f + 1e-6) / f); }
    if (t !== doc.time) doc.setTime(t);
    last = doc.time;
    return true;
  }
  return {
    on: hear, play, pause, toggle: () => on ? pause() : play(), step,
    // While the playhead's being dragged, the sound waits.
    hold(v) { held = v; if (!on || waiting) return; if (v) audio.stop(); else begin(doc.time); },
    get playing() { return on; }, get waiting() { return waiting; }, get crossed() { return crossed; },
  };
}
