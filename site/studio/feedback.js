// Studio's own What's new, the list of shortcuts, and bug reports. Reports go to Umadle's report list under
// "Studio", with the project attached if the reporter likes. Where there's no list to send to (the test site has
// no server side), the report's saved as a file instead.
import { GROUPS } from "./commands.js?v=baf284d4";
import { setSetting, settings, toFile } from "./store.js?v=e3dfaa0a";
import { CHANGES, dateOf, dayOf } from "./changes.js?v=296111ca";
import { TEST_HOST, bytes, dialog, download, h, toast, toggleField } from "./util.js?v=aacc31de";

const PROJECT_MAX = 1000000; // characters of base64 the server takes

export function createFeedback(S) {
  function news() {
    if (!CHANGES.length) return;
    setSetting("seenVersion", CHANGES[0].id);
    S.ui?.refresh();
    S.home?.sync();
    const day = c => h("article", h("h3", dateOf(c)), h("ul", c.lines.map(l => h("li", l)), c.fixes?.length ? h("li", h("a", { href: `studio/bugs.html#${dayOf(c)}`, target: "_blank", rel: "noopener" }, `${c.fixes.length} bug fix${c.fixes.length === 1 ? "" : "es"}`)) : ""));
    dialog({ title: "What's new in Studio", cls: "news", body: [CHANGES.map(day), h("footer.fine", h("p", "umadle.me is not associated or connected to any other umadle project. It’s a completely self-funded hobby project and does not make money or accept donations."), h("p", "Umadle is a fan project and is not affiliated with Cygames."))], actions: [{ label: "Report a bug", run: () => { setTimeout(report); } }, { label: "Close", primary: true }] });
  }
  function shortcuts() {
    const { C, keyLabel } = S.commands, line = (label, key) => h("p", h("span", label), h("kbd", key));
    dialog({ title: "Keyboard shortcuts", cls: "wide", body: [h("div.keycols",
      h("section", h("h3", "Viewport"), line("Rotate view", "Drag"), line("Pan view", "Right-drag"), line("Zoom", "Scroll"), line("Select multiple", "Shift click"), line("Frame selected", "Double-click")),
      h("section", h("h3", "Timeline"), line("Zoom", "Ctrl scroll"), line("Scroll sideways", "Shift scroll"), line("Copy while dragging", "Alt drag"), line("Ignore snapping", "Alt while dragging"), line("Select multiple", "Drag a box"), line("Fine-tune value", "Shift drag")),
      GROUPS.map(g => { const list = Object.values(C).filter(c => c.group === g && keyLabel(c.id)); return list.length ? h("section", h("h3", g), list.map(c => line(c.label.replace(/…$/, ""), keyLabel(c.id)))) : null; }))],
      actions: [{ label: "Change shortcuts", run: () => { setTimeout(() => S.settingsBox("keys")); } }, { label: "Close", primary: true }] });
  }

  // --- Reports ---
  function guess() {
    const ua = navigator.userAgent, p = navigator.userAgentData?.platform || navigator.platform || "", v = re => ua.match(re)?.[1]?.split(".")[0];
    const platform = /iPad/.test(ua) || (/Mac/.test(p) && navigator.maxTouchPoints > 1) ? "iPad" : /iPhone/.test(ua) ? "iPhone" : /Android/.test(ua) ? "Android" : /CrOS/.test(ua) ? "Chromebook" : /Win/.test(p) ? "Windows PC" : /Mac/.test(p) ? "Mac" : /Linux/.test(p) ? "Linux PC" : "";
    const list = [["Edge", /Edg(?:A|iOS)?\/([\d.]+)/], ["Opera", /OPR\/([\d.]+)/], ["Samsung Internet", /SamsungBrowser\/([\d.]+)/], ["Firefox", /(?:Firefox|FxiOS)\/([\d.]+)/], ["Chrome", /(?:Chrome|CriOS)\/([\d.]+)/], ["Safari", /Version\/([\d.]+).*Safari/]], hit = list.find(([, re]) => re.test(ua));
    return { platform, browser: hit ? `${hit[0]} ${v(hit[1])}` : "" };
  }
  function diag() {
    const P = S.isOpen ? S.doc.project : null, count = {};
    for (const o of P?.objects ?? []) count[o.type] = (count[o.type] ?? 0) + 1;
    let gpu = "";
    try { const gl = S.engine.renderer.getContext(), x = gl.getExtension("WEBGL_debug_renderer_info"); gpu = x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : ""; } catch {}
    const info = S.engine?.renderer.info;
    return { studio: true, page: location.pathname, errors: studioLog.slice(-15).map(e => ({ t: e.t, msg: e.msg })), device: { ua: navigator.userAgent.slice(0, 300), screen: `${innerWidth}x${innerHeight}@${devicePixelRatio}`, cores: navigator.hardwareConcurrency, memory: navigator.deviceMemory, touch: matchMedia("(pointer: coarse)").matches, gpu },
      project: P && { size: `${P.settings.width}x${P.settings.height}`, fps: P.settings.fps, seconds: P.settings.duration, objects: count, clips: P.objects.reduce((n, o) => n + o.clips.length, 0), keys: P.objects.reduce((n, o) => n + Object.values(o.tracks).reduce((m, t) => m + t.length, 0), 0), time: S.doc.time, view: S.viewport?.view, posing: S.posing?.on },
      drawing: info && { calls: info.render.calls, triangles: info.render.triangles, textures: info.memory.textures }, settings: { quality: settings.quality, theme: settings.theme, scale: settings.scale } };
  }
  const base64 = async blob => { const url = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(r.error); r.readAsDataURL(blob); }); return url.slice(url.indexOf(",") + 1); };
  function report() {
    const g = guess(), body = h("textarea.text", { rows: 6, maxLength: 1000, placeholder: "Describe what happened and what you were doing.", ariaLabel: "What went wrong", autofocus: true, onkeydown: e => e.stopPropagation(), oninput: () => sync() });
    const platform = h("input.text", { type: "text", value: g.platform, maxLength: 80 }), browser = h("input.text", { type: "text", value: g.browser, maxLength: 80 }), status = h("p.status", { role: "status" });
    let attach = S.isOpen, id = crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    const box = toggleField({ value: attach, label: "Attach this project", onInput: v => { attach = v; } }), about = h("small.note", "Helps reproduce the issue. Imported media isn't included.");
    if (S.isOpen) toFile(S.doc.project, { withMedia: false }).then(b => { about.textContent = `${bytes(b.size)}. Imported media isn't included.`; }).catch(() => {});
    const d = dialog({ title: "Report a Studio bug", body: h("div.report", body, S.isOpen && h("div.row", { style: { gridTemplateColumns: "auto 1fr" } }, box.el, h("span", h("b", "Attach this project"), h("br"), about)), h("div.two", h("label.stack", "Device", platform), h("label.stack", "Browser", browser)), h("p.note", "Includes recent errors and scene info, nothing personal."), status), actions: [{ label: "Cancel" }, { label: "Send report", primary: true, run: () => { send(); return false; } }] });
    const sync = () => { d.buttons[1].disabled = !body.value.trim(); };
    sync();
    async function send() {
      const text = body.value.trim(), first = text.split(/\r?\n/).find(l => l.trim()).trim(), title = first.length > 80 ? `${first.slice(0, 79).trimEnd()}…` : first;
      d.buttons[1].disabled = true;
      status.dataset.tone = "";
      status.textContent = "Sending…";
      const payload = { category: "studio", title, body: text, platform: platform.value.trim(), browser: browser.value.trim(), request_id: id, website: "" };
      const extra = diag();
      let file = null;
      if (attach && S.isOpen) try { file = await base64(await toFile(S.doc.project, { withMedia: false })); } catch (e) { console.warn(e); }
      const tooBig = file && file.length > PROJECT_MAX;
      if (new TextEncoder().encode(JSON.stringify(extra)).length < 30000) payload.diag = extra;
      if (file && !tooBig) payload.project = file;
      let r = null, gone = false;
      try {
        const res = await fetch("suggest.php?a=feature", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", "X-Umadle": "1" }, body: JSON.stringify(payload) });
        if ((res.headers.get("content-type") ?? "").includes("json")) r = { status: res.status, data: await res.json() }; else gone = true;
      } catch { gone = !navigator.onLine ? false : TEST_HOST; }
      if (r?.data?.ok) { d.close("sent"); toast(`Report sent. Thank you.${tooBig ? " The project was too large to attach." : ""}`, { tone: "good", ms: 5000 }); return; }
      if (gone) { // the test site: nowhere to send it, so it's a file to pass on
        download(new Blob([JSON.stringify({ umadleStudioReport: 1, at: new Date().toISOString(), ...payload, ...(file ? { project: file } : {}) }, null, 1)], { type: "application/json" }), `studio-bug-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, "-")}.json`);
        d.close("file");
        toast("Reports can't be sent from this copy, so yours was saved as a file.", { ms: 8000 });
        return;
      }
      id = crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
      status.dataset.tone = "bad";
      status.textContent = r?.data?.code === "quota_exceeded" ? "You've reached the limit of 5 reports today. Try again tomorrow." : r?.status === 429 ? "Too many reports at once. Try again in a few minutes." : r?.data?.error ?? "Couldn't send the report. Check your connection and try again.";
      d.buttons[1].disabled = false;
    }
  }
  return { news, shortcuts, report, get any() { return CHANGES.length > 0; }, get fresh() { return CHANGES.length > 0 && settings.seenVersion !== CHANGES[0].id; } };
}
