// Everything Studio can put in a scene, from the same lists and folders the rest of Umadle uses: umas and
// outfits (mini and tall), dances, emotes, props, stages and songs, plus whatever this visitor imported in
// Free mode or here. Lists load once, on first use; nothing's copied.
import { assetUrl, loadUmac, registerClip } from "../umac.js?v=ce70a3f1";
import { catalogSongs, resolveSong, songAudioUrl } from "../song-filename.mjs?v=97dedcec";
import { userFiles, fileId, extOf, titleOf, MAX_IMPORT_BYTES } from "../user-files.js?v=683c8222";
import { byName } from "./util.js?v=aacc31de";
import { media } from "./store.js?v=e3dfaa0a";
import { checkMotion } from "./motion-file.js?v=cf166011";
import { motionRef } from "./model.js?v=28ee42dd";

const json = (url, fallback) => fetch(url, { cache: "no-cache" }).then(r => { if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.json(); })
  .catch(e => { if (fallback === undefined) throw e; console.warn(e); return fallback; });
const once = make => { let p = null; return () => p ??= make().catch(e => { p = null; throw e; }); };

export const nameOf = model => {
  const m = /^\d+ (.+?) - (.+)$/.exec(model ?? "");
  return !m ? [String(model ?? ""), ""] : [m[1], model === "1002 Silence Suzuka - Silent Innocence" ? "Innocent Silence" : m[2]];
};
export const thumb = (kind, id) => `thumbs/${kind}/${encodeURIComponent(id)}.webp`;
const plain = s => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
// Every word typed is somewhere in the name.
export function matcher(query) {
  const words = plain(query).split(/\s+/).filter(Boolean);
  return text => { const t = plain(text); return words.every(w => t.includes(w)); };
}

// --- Umas ---
// { charas: [{ id, name, mini: [outfit], tall: [outfit] }], tallHeights: Map(outfit -> scale), tallSet, miniSet }
export const umas = once(async () => {
  const [mini, tallRows, heights] = await Promise.all([json("models/index.json"), json("tall/index.json", []), json("tall/heights.json", {})]);
  const charas = new Map(), scale = new Map();
  const of = model => { const id = model.split(" ")[0]; return charas.get(id) ?? charas.set(id, { id, name: nameOf(model)[0], mini: [], tall: [] }).get(id); };
  for (const m of mini) of(m).mini.push(m);
  const tall = tallRows.map(row => {
    const name = typeof row === "string" ? row : row?.name ?? row?.outfit ?? row?.model, own = row?.heightScale ?? row?.scale, cm = heights[name.split(" ")[0]];
    const k = own > 0 ? own : cm > 0 ? cm / 160 : 1;
    scale.set(name, k);
    of(name).tall.push(name);
    return name;
  });
  return { charas: [...charas.values()].sort((a, b) => byName(a.name, b.name)), tallHeights: scale, miniSet: new Set(mini), tallSet: new Set(tall) };
});
export const umaUrl = (outfit, tall) => `${tall ? "tall" : "models"}/${encodeURIComponent(outfit)}.glb`;

// --- Dances and emotes ---
const PARTS = { anm_min_mde_type00_03_03_loop: "abcd", anm_min_mde_type00_01_03_loop: "abc", anm_min_mde_type00_01_04_loop: "abc", anm_min_mde_type00_06_03_loop: "abcde" };
const SOURCES = { pubg: "PUBG", ffxiv: "FFXIV", mixamo: "Mixamo", misc: "Misc" };
// { list: [{ id, name, source, tall, user }], byId }
export const dances = once(async () => {
  const [anims, tallAnims, names, sources, mine] = await Promise.all([json("anims/index.json"), json("anims/tall/index.json", []), json("anims/names.json", {}), json("anims/sources.json", {}), userFiles.list("anim")]);
  const tall = new Set(tallAnims), loops = anims.filter(a => a.endsWith("_loop"));
  const list = loops.map((id, i) => ({ id, name: names[id] ?? `Dance ${i + 1}`, source: id.startsWith("fn_") ? SOURCES[sources[id]] ?? "Fortnite" : "Original", tall: tall.has(id), user: false }));
  for (const rec of mine) list.push(registerDance(rec));
  for (const rec of await media.list("motion").catch(() => [])) list.push(await registerMotion(rec).catch(() => null));
  const all = list.filter(Boolean).sort((a, b) => byName(a.name, b.name));
  return { list: all, byId: new Map(all.map(d => [d.id, d])) };
});
export function danceUrl(id, tall, slot = 0) {
  const parts = PARTS[id], part = parts?.[slot % parts.length];
  return `anims/${tall ? "tall/" : ""}${!part || part === "a" ? id : `${id.slice(0, -"_loop".length)}_${part}`}.umac`;
}
// An animation file the visitor imported, as a dance for either size (anim-import.js retargets it here).
function registerDance(rec, source = null) {
  const id = `fn_user_${rec.id}_loop`;
  let read = source ? Promise.resolve(source) : null;
  for (const tall of [false, true]) registerClip(danceUrl(id, tall), async () => {
    const m = await import("../anim-import.js?v=86aa242a");
    const [src, rigs] = await Promise.all([read ??= m.readAnimation(rec.file).catch(e => { read = null; throw e; }), m.loadRigs()]);
    return m.retarget(src, rigs[tall ? "tall" : "mini"], id);
  });
  return { id, name: rec.name, source: "Imported", tall: true, user: true };
}
const lazily = make => { let p = null; return async (...a) => (await (p ??= make().catch(e => { p = null; throw e; })))(...a); };
// A move taken from a video (capture-ui.js), as a dance for either size. Its file's kept with Studio's other media.
async function registerMotion(rec) {
  const id = motionRef(rec.id), { seconds } = await checkMotion(rec.file);
  const clip = lazily(() => import("./motion.js?v=d87c0b3e").then(M => M.clipsOf(rec, id)));
  for (const tall of [false, true]) registerClip(danceUrl(id, tall), () => clip(tall));
  return { id, name: rec.name, source: "From a video", tall: true, user: true, motion: rec.id, seconds };
}
export async function addMotion(rec) {
  const D = await dances(), entry = await registerMotion(rec);
  if (!D.byId.has(entry.id)) { D.list.unshift(entry); D.byId.set(entry.id, entry); }
  return D.byId.get(entry.id);
}
export async function dropMotion(entry) { await media.remove(entry.motion); const D = await dances(); D.byId.delete(entry.id); D.list.splice(D.list.indexOf(entry), 1); }
// The captured moves a project from a file brought with it.
export async function syncMotions(ids) { const D = await dances(); for (const id of ids) if (/^m/.test(id) && !D.byId.has(motionRef(id))) { const rec = await media.get(id).catch(() => null); if (rec) await addMotion(rec).catch(e => console.warn("A captured move couldn't be read.", e)); } }
// [{ id, name, file, tallFile, duration, tallDuration, idle, loop, tallLoop, expression, folder, charas }]
export const emotes = once(async () => { const list = await json("emotes.json"); return { list, byId: new Map(list.map(e => [e.id, e])) }; });
export function emoteFor(entry, outfit) { const own = entry?.charas?.[outfit?.split(" ")[0]]; return own ? { ...entry, ...own } : entry; }

const clips = new Map();
export function animation(url) {
  if (!clips.has(url)) clips.set(url, loadUmac(url).catch(e => { clips.delete(url); throw e; }));
  return clips.get(url);
}
export const dropAnimation = url => { clips.delete(url); };

// --- Props ---
export const props = once(async () => {
  const [data, mine] = await Promise.all([json("props/lib/index.json"), userFiles.list("prop")]);
  const list = [...mine.map(userProp), ...data.props];
  return { list, byId: new Map(list.map(x => [x.id, x])), categories: [...(mine.length ? [{ id: "imported", name: "Imported" }] : []), ...data.categories] };
});
const userProp = rec => ({ id: `user-${rec.id}`, name: rec.name, category: "imported", size: rec.size, scale: rec.scale, user: true, thumb: rec.thumb });
export const propThumb = entry => entry?.thumb ?? thumb("props", entry?.id ?? "");
const userProps = new Map();
export function userPropModel(id) {
  if (!userProps.has(id)) userProps.set(id, Promise.all([userFiles.get(id.replace(/^user-/, "")), import("../model-import.js?v=ab67f233")]).then(async ([rec, m]) => {
    if (!rec) throw new Error("That imported prop isn't on this device.");
    return m.propFromModel(await m.readModel(new File([rec.file], `${rec.name}.${rec.ext}`))).root;
  }).catch(e => { userProps.delete(id); throw e; }));
  return userProps.get(id);
}

// --- Stages ---
const PLAIN_LOOK = { fog: { near: 25, far: 85, color: [0.8, 0.84, 0.92], max: 0 }, radScale: 4,
  scatter: { betaRay: 1, betaMie: 1, hgg: 0, distanceMul: 0, blend: 0, sunDir: [0.35, 0.85, 0.4], sunColor: [0, 0, 0], reflectance: [1, 1, 1] },
  toneCorrect: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] };
const userStage = rec => ({ id: `user-${rec.id}`, name: rec.name, game: "Imported", credit: "", user: true, bytes: rec.file?.size ?? 0, night: false, exposure: 1, umaLight: [1, 1, 1], look: PLAIN_LOOK, thumb: rec.thumb,
  load: async () => { const m = await import("../model-import.js?v=ab67f233"); return m.stageFromModel(await m.readModel(new File([rec.file], `${rec.name}.${rec.ext}`))).root; } });
export const stages = once(async () => {
  const [list, mine] = await Promise.all([json("stages/stages.json"), userFiles.list("stage")]);
  const first = s => s.user ? 0 : /^Umamusume/.test(s.game ?? "") ? 1 : 2; // the visitor's own, then her own world, then everyone else's
  const all = [...mine.map(userStage), ...list].sort((a, b) => first(a) - first(b) || byName(a.game || "Other", b.game || "Other") || byName(a.name, b.name));
  return { list: all, byId: new Map(all.map(s => [s.id, s])) };
});
export const stageThumb = s => s?.thumb ?? thumb("stages", s?.id ?? "");

// --- Songs ---
export const songTitle = file => String(file ?? "").replace(/\.[^.]+$/, "");
// { list: [file], uma: Set, covers: Set, resolve(name), genre(file) }
export const songs = once(async () => {
  const [manifest, facets] = await Promise.all([json("manifest.json"), json("song-facets.json", {})]);
  const all = new Set(manifest.music), covers = new Set(manifest.art);
  return { list: catalogSongs(manifest), all, uma: new Set(manifest.umaSongs ?? []), covers, facets, resolve: name => resolveSong(name, all, manifest.renamed ?? {}) };
});
export const songThumb = (S, file) => S.covers.has(songTitle(file) + ".jpg") ? thumb("songs", songTitle(file)) : "thumbs/jukebox-crest.webp";
export { assetUrl, songAudioUrl };
// Where each song's beats fall (beats.json), and the tempos beat sync compares (score table's meta and bpm).
export const beatData = once(async () => {
  const [beats, meta, bpm, sync] = await Promise.all([json("beats.json", { songs: {} }), json("scores/meta.json", { dances: [] }), json("scores/bpm.json", {}), json("dance-sync.json", { dances: {} })]);
  const songs = {};
  for (const [name, n] of Object.entries(bpm)) songs[name] = { bpm: n };
  for (const [name, b] of Object.entries(beats.songs ?? {})) if (b.bpm) (songs[name] ??= {}).bpm ??= b.bpm;
  return { beats: beats.songs ?? {}, table: { dances: meta.dances ?? [], songs }, sync: sync.dances ?? {} };
});

// --- Bringing files in ---
// Animations, props and stages go to the same place Free mode keeps them (user-files.js), so they turn up in
// both. Sounds and pictures are Studio's own (store.js media).
export const IMPORTS = {
  dance: { label: "animation", accept: ".vmd,.bvh,.fbx,.glb,.gltf" }, prop: { label: "prop", accept: ".glb,.gltf,.vrm,.fbx,.obj" }, stage: { label: "stage", accept: ".glb,.gltf,.vrm,.fbx,.obj" },
  audio: { label: "sound", accept: "audio/*,.mp3,.wav,.ogg,.m4a,.flac,.opus,.aac" }, image: { label: "picture", accept: "image/png,image/jpeg,image/webp,image/gif,image/avif" },
  video: { label: "video", accept: "video/*,.mp4,.mov,.webm,.mkv,.m4v" },
};
export async function importFile(kind, file) {
  if (kind === "video") {
    if (file.size > 1e9) throw new Error("That video is over the 1 GB limit.");
    const { readVideo } = await import("./screens.js?v=fd3b17df"), { url } = await readVideo(file);
    URL.revokeObjectURL(url);
    return media.add(file, kind);
  }
  if (file.size > MAX_IMPORT_BYTES) throw new Error("That file is over the 200 MB limit.");
  const ext = extOf(file.name);
  if (kind === "audio" || kind === "image") {
    if (kind === "image") {
      if (/svg/i.test(file.type)) throw new Error("SVG files aren't supported. Save it as a PNG first.");
      (await createImageBitmap(file).catch(() => { throw new Error("That picture couldn't be read."); })).close();
    }
    return media.add(file, kind);
  }
  if (!IMPORTS[kind].accept.split(",").includes(`.${ext}`)) throw new Error(`Studio can't read .${ext} files as ${kind === "dance" ? "animations" : `${kind}s`}. It takes ${IMPORTS[kind].accept.replaceAll(",", ", ")}.`);
  if (kind === "dance") {
    const m = await import("../anim-import.js?v=86aa242a"), source = await m.readAnimation(file);
    m.retarget(source, (await m.loadRigs()).mini, "check");
    const rec = { id: await fileId(file, "anim"), kind: "anim", name: titleOf(file.name), ext, file, at: Date.now() };
    await userFiles.put(rec);
    const entry = registerDance(rec, source), D = await dances();
    if (!D.byId.has(entry.id)) { D.list.unshift(entry); D.byId.set(entry.id, entry); }
    return entry;
  }
  const m = await import("../model-import.js?v=ab67f233"), group = await m.readModel(file), id = await fileId(file, kind);
  if (kind === "prop") {
    const { root, size, scale } = m.propFromModel(group);
    const rec = await userFiles.put({ id, kind, name: titleOf(file.name), ext, file, at: Date.now(), size, scale, thumb: m.thumbnail(root) });
    const entry = userProp(rec), P = await props();
    userProps.set(entry.id, Promise.resolve(root));
    if (!P.byId.has(entry.id)) { P.list.unshift(entry); P.byId.set(entry.id, entry); if (P.categories[0]?.id !== "imported") P.categories.unshift({ id: "imported", name: "Imported" }); }
    return entry;
  }
  const triangles = group.userData.triangles, { root } = m.stageFromModel(group);
  const extra = { triangles, thumb: m.thumbnail(root, { width: 320, height: 180, stage: true }) };
  m.disposeModel(root);
  const rec = await userFiles.put({ id, kind, name: titleOf(file.name), ext, file, at: Date.now(), ...extra });
  const entry = userStage(rec), S = await stages();
  if (!S.byId.has(entry.id)) { S.list.unshift(entry); S.byId.set(entry.id, entry); }
  return entry;
}
