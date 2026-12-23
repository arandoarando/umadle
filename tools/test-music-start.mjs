import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("../site/index.html", import.meta.url), "utf8");
function section(start, end) {
  const from = html.indexOf(start), to = html.indexOf(end, from + 1);
  assert.ok(from >= 0 && to > from, start);
  return html.slice(from, to);
}

test("Free mode retries a failed prefetch once and reuses a good one", async () => {
  const buffer = {}, calls = [];
  const record = runInNewContext(section("async function builtinRecord(", "async function newSong(") + "builtinRecord", {
    manifest: {}, loadSong(id, signal) { calls.push([id, signal]); return buffer; },
  });
  const controller = new AbortController(), { signal } = controller;
  assert.equal((await record("one", { signal, loaded: Promise.resolve(buffer) })).buffer, buffer);
  assert.equal(calls.length, 0);
  const timeout = () => Promise.reject(new Error("prefetch timed out"));
  assert.equal((await record("two", { signal, loaded: timeout() })).buffer, buffer);
  assert.deepEqual(calls, [["two", signal]]);
  controller.abort();
  await assert.rejects(record("three", { signal, loaded: timeout() }));
  assert.equal(calls.length, 1);
});

test("shared songs wait for Retry on failure while unattended renders still fail fast", async () => {
  for (const RENDERING of [false, true]) {
    let attempts = 0, prompts = 0;
    const result = runInNewContext(
      section("async function untilLoaded(", "function earlyFetch(") +
      section("const playSharedSong =", "if (SHARED_FREE)"), {
        RENDERING, her: Promise.resolve(), roll: { song: "track" }, sharedIn: work => work,
        console: { error() {} }, failedMessage: () => "", bootFailure: () => "",
        failNotice() { prompts++; },
        async newSong() { if (++attempts === 1) throw new Error("failed download"); },
      });
    if (RENDERING) await assert.rejects(result, /failed download/);
    else assert.equal(await result, true);
    assert.equal(prompts, RENDERING ? 0 : 1);
    assert.equal(attempts, RENDERING ? 1 : 2);
  }
});

test("a shared stage can resume on touch release and stops listening once running", () => {
  const events = new EventTarget();
  let activated = false, paused = false, resumes = 0;
  const ctx = { state: "suspended", async resume() { if (activated) resumes++; } };
  runInNewContext(section("const unmute = () =>", "sharedBanner.querySelector(\".tap-sound\").onclick"), {
    ctx, RENDERING: true, sharedRoom() {}, sharedBanner: { classList: { toggle() {} } },
    musicPlaybackPaused: () => paused,
    addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
  });
  events.dispatchEvent(new Event("pointerdown"));
  activated = true;
  events.dispatchEvent(new Event("pointerup"));
  assert.equal(resumes, 1);
  ctx.state = "running";
  ctx.onstatechange();
  events.dispatchEvent(new Event("pointerup"));
  assert.equal(resumes, 1);
  ctx.state = "suspended";
  ctx.onstatechange();
  paused = true;
  events.dispatchEvent(new Event("pointerup"));
  assert.equal(resumes, 1);
  paused = false;
  events.dispatchEvent(new Event("keydown"));
  assert.equal(resumes, 2);
});

test("at zero volume one unmute restores and remembers an audible level", () => {
  const saved = {}, label = {}, gain = { gain: {} }, slider = { value: "0" };
  const toggle = runInNewContext(section("function applyVolume()", "function showVolPop(") + "toggleMute", {
    slider, gain, MAX_GAIN: 0.2, muted: false, stageDuck: false, appMuted: false, otherTab: false,
    backgroundVideo: null, youtubeVolume() {}, touchVolume: { matches: true }, muteButton: {},
    vol: { classList: { toggle() {} } }, volPopMute: { querySelector: () => label, setAttribute() {} },
    store(key, value) { saved[key] = String(value); },
    ctx: { state: "running" }, musicPlaybackPaused: () => false,
  });
  toggle();
  assert.ok(gain.gain.value > 0);
  assert.equal(saved["uma-muted"], "0");
  assert.ok(+saved["uma-volume"] > 0);
  assert.equal(label.textContent, "Mute");
  slider.value = "0.23";
  toggle();
  assert.equal(gain.gain.value, 0);
  assert.equal(label.textContent, "Unmute");
  toggle();
  assert.equal(slider.value, "0.23");
});
