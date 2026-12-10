# 3D stage backdrops: spec

Status: draft 2026-11-15. Built 2026-11-15, test site only: the page side (`site/backdrop.js`, the Backdrop
picker in Customise's Stage group, `?stage=<id>`) and a Dark Souls route for the build instead of the
Blender one: `python tools/ds1_stage.py <id>` turns a map placed in `site/placer.html` (Maps/<id>/stage.json)
into `site/stages/<id>.glb` + `stages.json`, lit with the game's own DrawParam lighting, lightmaps, fog,
light scattering and tone correction (after noclip.website's renderer). Thumbnails: `stageThumb(id)` in
the console on localhost writes `thumbs/stages/<id>.webp`. Visibility cut: after a build, open
`stage-cut.html?id=<id>` on localhost (renders Maps/<id>/full.glb from 4,160 envelope views, saves
Maps/<id>/visible.json), then build again. Now: Firelink 12.4 MB (7.5 MB compressed), 261k triangles,
93 draw calls; Painted World 12.8 MB (10.0 MB), 148k triangles, 106 draw calls (lightmap atlas). Still
over the budgets below; textures are kept at the most detail they can ever show. Not done: the sky
cubemap and videos (phase 3), and `"stages"` is not in `SITE_FILES`, so nothing here deploys.

## Goal

Let the uma dance *somewhere*: a real 3D location behind her instead of the flat wash. Locations start out as large models (scans, kitbashed scenes, bought or CC-licensed environments). An offline step cuts each one down to only what the page's camera can ever see, bakes its lighting, and compresses it, so a visitor downloads a few MB and a phone can draw it.

A location is purely cosmetic. It never changes a roll, a score, or what a shared link shows anyone else.

## Not in this version

- Locations reacting to the stage effects' spotlights. The lighting is baked, so the spotlights stay on the existing FX layers. A beat-synced brightness tint is a possible later addition (see "Stage FX").
- Shadows from the uma onto the location. A blob or contact shadow is a later addition.
- Lighting the uma to match the location (tinting her by the sky colour).
- Locations in Share embeds (the home-server renderer) and in GIFs. Both keep the wash (see "Videos").
- Day and night variants of one location, and animated parts (water, flags, crowds).
- A lighter "phone" copy of each location. Add one only if the size budget below proves too big on phones.

## How the page works today (what this builds on)

- `site/index.html`: one `THREE.Scene`, one `WebGLRenderer` (pixel ratio ≤ 2), three r169 from `site/vendor/three/`. `scene.background` is a canvas gradient (`stageBackdrop()`, repainted by `paintBackdrop()` on resize and theme change). The stage effects' concert look swaps it for a dark gradient.
- Camera: `PerspectiveCamera(30, aspect, 0.1, 50)`. Locked, `frame()` places it on `VIEW_DIR` (nearly level, from +Z) looking at `STAGE_CENTER = (-0.22, 0.6, 0)`. Unlocked, `OrbitControls` orbit `STAGE_CENTER` with `enablePan: false`, `minDistance: 1.2`, `maxDistance: 9`, `maxPolarAngle: 88°`. `duets.js` raises `maxDistance` to `9 * L.spread`.
- She stands on the floor at y = 0 near the origin, with the jukebox (`props/jukebox.glb`) a little behind her on her right. Units are metres.
- `stage.js` (`createStageFx`) adds the floor rings, the wash backdrop's breathing, spotlights, bursts and camera punch as a `group` in the scene.
- `video.js` films from the page's scene. `film()` keeps `scene.background` unless it's the page wash, which it repaints at the frame's size. The card camera (`cardCamera`, fov 20) sits in front of her at a few metres.
- `build.mjs` writes `deploy-files.txt` from `SITE_FILES` plus the hash-stamped modules. `vendor/` isn't stamped.

The important part: **the camera can never pan, never go below the floor, and stays within 9 m (× duet spread) of one point.** That bounded region (the *view envelope*) is what makes cutting the scene safe.

## Files

```
maps/<id>/source/...        the original model, any format Blender imports (not deployed)
maps/<id>/stage.json        settings for this location (below)
maps/<id>/report.md         written by the build: sizes, triangles, coverage check, review images
site/stages/stages.json     the list the page reads (id, name, credit, sizes, settings)
site/stages/<id>.glb        cut-down location (meshopt + KTX2)
site/stages/<id>-sky.ktx2   far scenery + sky as a cubemap
site/stages/<id>.webp       picker thumbnail
```

`maps/` sits at the repo root, beside `models/` and `music/`, and is never deployed. Add `"stages"` to `SITE_FILES` in `build.mjs`.

### `stage.json`

```json
{
  "name": "Harbour at dusk",
  "spot": [12.4, 0.0, -3.1],      // where she stands, in the source's own units/axes (or omit and use the STAGE empty)
  "facing": 140,                  // degrees: which way her front faces, about the vertical
  "scale": 1,                     // source units -> metres
  "maxDistance": 9,               // furthest the orbit camera may zoom here (≤ 9)
  "far": 90,                      // metres: beyond this, scenery goes into the sky cubemap
  "fog": { "color": "#c9b8d8", "near": 25, "far": 85 },
  "night": false,                 // true: the concert look leaves it as is; false: dims it for the concert look
  "credit": "Model by A. Person (CC-BY 4.0)"
}
```

`spot` is in source units and **Blender's world axes after import (Z up)**: a glTF/FBX/OBJ point (x, y, z) in three.js axes is `[x, -z, y]`. `facing` 0 means her front is +Z in three.js (−Y in Blender), and positive angles turn her toward +X in both.

`site/placer.html` (local only, not in `SITE_FILES`; open it through `serve.py`) writes this file: drop a model in, Shift+click where she stands, turn her, check the clear zone and the page camera's view, and download `stage.json`.

Instead of `spot`/`facing`, the source `.blend` can contain an empty named `STAGE`. Its origin is where she stands. Its -Y axis points toward the default camera (her front). `stage.json` wins if both are given.

## The build: `tools/stage_build.py`

Runs headless in Blender 5.2, then hands off to Node for compression:

```
blender -b -P tools/stage_build.py -- maps/<id>
node tools/stage_pack.mjs maps/<id>
```

### 1. Load and place
- Import `source/`, apply every transform, scale to metres.
- Move and rotate everything so the spot is the origin and her front faces +Z in three.js (−Y in Blender), the same frame as today's stage.
- Raycast straight down at the spot and shift the scene so the ground there is exactly y = 0.
- **Clear zone check:** the box x ∈ [−3, 3], y ∈ [0.02, 2.5], z ∈ [−2, 2] must be empty, so umas, the jukebox and duet layouts don't clip into the scenery. The build lists anything in it and stops. Fix by moving the spot, or by deleting the offending objects in the source.

### 2. View envelope
Camera samples covering everything the page can show:
- Orbit shells around `STAGE_CENTER` at distances 1.2, 2, 3.5, 6 and `maxDistance`, 160 directions each (Fibonacci sphere, polar 0–88°).
- The same shells around the duet orbit target, out to `maxDistance × the largest duet spread`, if that's further.
- The locked `frame()` view at aspects 9:16, 1:1, 16:9 and 21:9, the card camera for a typical uma, and each of those with the camera punch's top zoom.
- Every sample renders at the page's widest fov (the 30° camera at 21:9 gives the widest horizontal view) plus a 5% margin.

### 3. Visibility cut
- Give every face a unique ID colour (24-bit, flat per face) as a colour attribute. Render each sample with Workbench, attribute colour, no anti-aliasing, raw colour management, at 1024 px on the long side.
- Collect every ID that appears in any image. Keep those faces, plus a one-ring of neighbours so thin cracks can't open. Delete the rest.
- Alpha-tested materials (foliage, fences) aren't solid. Run the pass a second time with those objects hidden, and keep the union, so whatever is behind a hedge survives.
- Objects that end up with no faces are removed.

### 4. Far field into the sky
- Faces whose nearest point is further than `far` from the origin are rendered (Cycles, from `STAGE_CENTER`, everything closer hidden) into a cubemap, 1024 px per side, then deleted.
- At `far = 90` and a camera that moves at most 9 m, the parallax error is about 6°: fine for hills, skylines and clouds. Lower `far` only for scenes with nothing big in the distance.

### 5. Simplify by distance
Decimate by how far a face's object is from the origin. Collapse ratios are a starting point, tuned per location in the report:

| Distance | Kept |
|---|---|
| < 15 m | 100% |
| 15–40 m | 50% |
| 40 m – `far` | 20% |

Never decimate inside the clear zone's ground or along silhouettes against the sky. Use Blender's planar decimate first, which costs nothing visually on flat walls and floors.

### 6. Bake lighting
- The page draws the location unlit (`MeshBasicMaterial`), so lighting must be baked in.
- **Tiled-texture scenes:** keep the original textures, and add a second UV set (`UV1`, Smart UV project, 4 px margin) baked with Cycles diffuse direct + indirect into one 2048² lightmap atlas, or 4096² for big scenes. three r169 reads it as `lightMap` with `channel = 1`.
- **Scans and scenes with unique textures:** bake combined lighting straight into the existing texture instead, so there's no lightmap.
- Emissive surfaces (lamps, signs) keep their emissive colour and aren't darkened by the bake.
- Sun, sky and lamps come from the source scene. If it has none, use a Poly Haven HDRI that matches the mood, with its CC0 credit going in `LICENSE.txt`.

### 7. Export and pack
- Join meshes by material, export GLB (+Y up), and drop normals and tangents (unlit materials don't use them).
- `tools/stage_pack.mjs` (Node, `@gltf-transform/core` + `functions`):
  - `dedup`, `prune`, `weld`.
  - `resize` each texture to the largest size it ever shows at in the envelope. The visibility pass records each material's largest screen coverage. Cap at 2048.
  - KTX2: ETC1S for colour maps, UASTC for the lightmap.
  - `meshopt` compression.
  - Writes the GLB, the sky as KTX2, a 512 px WebP thumbnail from the default camera, and the location's entry in `stages.json`.

### 8. Budgets (the build fails over these)

| | Limit |
|---|---|
| GLB + sky download | 8 MB |
| Triangles | 300k |
| Draw calls | 40 |
| GPU texture memory | 48 MB |

### 9. Coverage check
- Render 64 random envelope views (not the step 2 samples) of the **original** scene and the **cut** one, both with the baked materials. Compare them pixel by pixel.
- The build fails if any view has more than 0.3% of pixels differing by more than 8/255 outside the sky. That's a hole where a deleted face should have shown.
- Write the worst three views side by side into `report.md` with the sizes, triangle counts and draw calls. Run the `blender-asset-qa` review sheet on the cut mesh too.

## The page: `site/backdrop.js`

`createBackdrops(app)` returns `{ list, current, set(id), dispose() }`.

- Reads `stages/stages.json` once, on the first time the picker opens (or for `?stage=` while testing). Free mode, daily mode and shared rolls all behave the same.
- `set(id)` loads the GLB **after** the uma's model and dance have loaded, so a location never delays her appearing. It fades the location in over 400 ms, and disposes the previous location's geometry and textures.
- Loading uses the `GLTFLoader` already used for the umas and props, with `KTX2Loader` and `MeshoptDecoder` added. Those are vendored from three r169 into `site/vendor/three/`, with the Basis transcoder (`basis_transcoder.js` + `.wasm`) in `site/vendor/basis/`.
- While a location is on:
  - `scene.background` is the sky cubemap, so `paintBackdrop()` must skip repainting the wash.
  - `scene.fog = new THREE.Fog(...)` comes from `stage.json`. `MeshBasicMaterial` uses fog, and the uma's materials must ignore it (`fog: false`) so she never looks hazy.
  - `controls.maxDistance` becomes `min(current, location.maxDistance × spread)`, and duets clamp the same way.
  - The jukebox, notes and stage FX are unchanged and drawn on top.
  - Switching back to *Plain* restores the wash, removes the fog and restores `maxDistance`.
- Golden Freddy's page never shows locations.
- If loading fails (network, no WebGL2, KTX2 unsupported), stay on *Plain* silently and log one console warning.

### Choosing a location

Customise gets a **Backdrop** picker: *Plain* (today's wash, the default) and then the locations sorted A–Z by name (`byName`, as in the Uma and Dance galleries), each with its thumbnail and credit. The choice is never remembered: every visit starts on *Plain*. It isn't part of a roll, a share link or sync.

CC-BY credits show under the picker and in `privacy.html`'s credits.

### Stage FX

- The floor rings and spotlight pools still draw at y = 0.005. They'll sit on the location's ground, which the build put at y = 0 under her.
- The wash's breathing (`backdrop` effect) is for the plain wash. With a location on, it only shows the drop flash, at half strength.
- Concert look:
  - A location with `night: true` stays as it is.
  - Otherwise its materials are multiplied by a shared `uDim` uniform, eased to 0.35 so the spotlights still show.
  - One uniform covers the whole location, so this costs nothing per frame.

### Videos

- **Saved MP4s** follow the page. The location is in the scene and the sky is `scene.background`, so `film()` already includes it. `frameBackdrop` is only built when the background is the wash, and the sky stays.
- Check that `cardCamera()` stays inside the envelope (it should: it's in front of her at a few metres).
- **GIFs** and the **Share embed** (home-server renderer) hide the location group and use the wash, as today. That keeps GIF palettes small and the renderer's time per roll unchanged.

### Test site first

Ship behind `TEST_HOST` until a location has been checked on a phone. While testing, `?stage=<id>` forces a location. The Stage FX debug panel gets:
- triangles, draw calls and load time;
- a wireframe toggle;
- a toggle that marks the envelope's limit, to see how close a zoomed-out camera gets to the cut.

None of that reaches umadle.me.

## Phases

1. **Pipeline + one pilot location.** Build `stage_build.py` and `stage_pack.mjs` and run them on one location. This phase is done when `report.md` passes the coverage check and the budgets.
2. **Page support on the test site.** `backdrop.js`, the vendored loaders, the picker and fog, plus the FX and concert-look changes. This phase is done when it's checked at 60 fps on desktop and at a steady frame rate on a mid-range phone, at both pixel ratios.
3. **Videos.** Saved MP4s with a location, and GIFs and embeds confirmed unaffected.
4. **umadle.me.** Move it out from behind `TEST_HOST`, then add a changelog line.

## Open questions

- Should a daily roll suggest a location (one per day), or is it always the visitor's own pick?
- Should the jukebox stay on every location, or can a location hide it?
- Is 8 MB the right download ceiling, or should phones get a smaller cap and a lighter copy from the start?
