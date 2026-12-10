# Stage Extraction Notes & Playbook

Lessons learned from extracting 3D stage backdrops into `site/placer-models/` for `site/placer.html`, plus a checklist and reference for future extraction sessions.

---

## 1. Ground Rules

- **Cap iconic locations at 10 max per game** (unless the user explicitly asks for more), prioritizing requested maps first and iconic/recognizable playable spaces second.
- **Keep all third-party tools local**: clone/download into `tools/` or `%TEMP%` (never install globally). Clean up large `%TEMP%` extraction dumps once the `.glb` files are verified.
- **Player-facing state only**: each `.glb` should contain everything loaded when playing the level (main geometry, props, and **skybox**) and nothing more (no dev clip boxes, collision meshes, camera-hit volumes, portals, triggers, or unloaded BSP props).
- **Use existing open-source tools first**: search GitHub/NuGet for maintained community extractors/libraries (e.g., `Reclaimer`, `GFDLibrary`, `CriFsV2Lib`, `OWLib`/`DataTool`, `io_scene_owm`, `yk_gmd_io`, `ParManager`) instead of guessing binary formats from scratch.
- **Do not break existing staged maps**: `tools/source_to_glb.py:index_add()` updates `site/placer-models/index.json` safely without disturbing already-placed stages. `site/placer.html` hides placed (`GET /stage/`) and rejected (`GET /stage-rejected/`) maps automatically.

---

## 2. Mandatory QA Checklist (Before Calling Any Game Done)

Every major issue hit in past sessions would have been caught immediately by running these checks on the first converted map of each game:

1. **Verify coordinate axes & transforms from source code**
   - Never assume an intermediate format (`.owmdl`, `.gmd`, `.gfs`, etc.) uses the same up-axis as the placement file.
   - Example: `overtools/OWLib` (`TankLib/ExportFormats/OverwatchModel.cs`) writes `.owmdl` vertices/normals in **Blender Z-up `(X, -Z, Y)`**, while `.owmap` placement records (`translation`, `rotation`, `scale`) are in **Overwatch/glTF Y-up**. Converting `.owmdl` vertices back with `(X, Z, -Y)` stood every building upright.
   - Check unit scale (`cm → m` = `0.01`, Halo world units = `3.048 m`, Source inches = `0.0254 m`, Yakuza/Overwatch = `1.0 m`) against a real bounding box printout.

2. **Verify texture decode rate (~100%) and resolution (no placeholder stubs)**
   - **Never silently ignore `Image.open()` failures on `.dds` files.** Pillow does not decode DX10/BC4/BC5/BC6H/BC7/ATI2/L8/A8L8 DDS variants. Decode to PNG inside the extractor tool whenever possible (e.g., Reclaimer's `DdsImage.WriteToDisk(dst, ImageFormat.Png)` raised Halo: Reach decode rates from ~45% to 99%+).
   - **Check for tiny `<=8×8` placeholder textures.** Some engines (like Persona 5 Royal) embed 8×8 checkerboard stubs inside model files and store the real textures in separate texture archives (`TEX<num>_0k_00.BIN`). Assert `0` unexpected `<=8×8` textures.

3. **Bind diffuse/albedo textures only — never fall back to normal/bump/specular**
   - When a material has no diffuse map, leave it untextured (or skip if it's an invisible volume/decal) rather than falling back to the first texture slot (which grabs purple normal maps, green specular/PBR masks, or lightmaps and makes surfaces look artifacted).

4. **Handle separate alpha-mask textures**
   - Some engines store foliage/decal opacity in a *separate* grayscale texture slot instead of the albedo PNG's alpha channel (e.g., Overwatch slots `1482859648` and `1140682086` on bush/leaf shaders `39`/`53`). Composite that grayscale mask into the albedo's alpha channel and set `"alphaMode": "MASK", "alphaCutoff": 0.5`.

5. **Strip dev/collision/clip/portal/trigger geometry**
   - Explicitly filter by material GUID, shader ID, material name, and node name/properties:
     - **P5R**: skip nodes/ancestors named `atari`, `cam_hit`, `collis`, `dm_*`, or with `fldCollisObj` / `fldCameraCollisObj` / `fldFixCmrHitObject` properties, and `replace_*` materials.
     - **Halo 3 / Reach**: skip `+sky`, `+portal`, `+exactportal`, `seamsealer`, `collision`, `invisible`, `playerclip`, `barrier`, `soft_ceiling`, `kill_volume`; skip biped/character/hologram/fx/camera props.
     - **Overwatch**: skip `CollisionMaterials` (14 GUIDs from `io_scene_owm/shader_metadata.py`), `Shader 35` (dev clip/trigger volumes), and untextured decal/glass/refractive shaders (`34`, `38`, `54`, `56`).

6. **Distinguish multi-part files vs time-of-day variants vs backdrop shells**
   - Check bounding boxes & filenames before merging all files in a folder:
     - **P5R**: `fXXX_YYY_0..k.gfs` are *separate spatial parts* (shell, furniture, back room) with 1-to-1 matching `TEX<num>_00..0k_00.BIN` packs — load all of them.
     - **Yakuza 0**: `_day`, `_eve`, `_ngt`, `_spe` are *time-of-day duplicates* — pick only one (e.g., `_ngt` + `_all`), and avoid loading 160-chunk open-world cities (`st_kamuro` = 489 MB) into one monolithic GLB when self-contained iconic locations exist.
     - **Halo: Reach**: `_000` in campaign maps is often a low-detail distant shell while `_010`/`_020`/`_040` are playable BSPs; clip `scnr` props to the selected BSP's bounding box so props from other BSPs don't float in mid-air.

7. **Pull skyboxes when available**
   - Mark skybox materials with `KHR_materials_unlit` (and `extensionsUsed: ["KHR_materials_unlit"]`) so they render brightly without scene shadows.
   - If a game uses miniature skybox domes rendered by a separate sky camera (e.g., Overwatch Hanamura/King's Row/Lijiang Tower), scale them up around the map center so they surround the stage cleanly.

8. **Use glTF node instancing for prop-heavy maps**
   - `site/placer.html` and `tools/glb_stage.py` both support glTF `node` `translation`/`rotation`/`scale` instancing. Emitting one glTF `mesh` per unique `(model, materialLook)` and instancing via `nodes` keeps huge maps (like Overwatch) at 20–45 MB instead of 300+ MB.

9. **Validate GLB references & `placer.html` custom `extras`**
   - Verify header/chunk lengths, all `accessor`/`bufferView`/`material`/`texture`/`image`/`node` indices, and (for Source 2 maps) `materials[*].extras.s2.lightmap < len(textures)` — a dangling `s2.lightmap` crashes `bakedLight()` in `site/placer.html` with `can't access property "extensions" of undefined`.

---

## 3. Installed Environment & Reusable Tools

- **Python**: System Python 3.12 (`python`) + venv `tools\.venv\Scripts\python.exe`; **Blender 5.2.2 LTS** at `C:\Program Files\Blender Foundation\Blender 5.2\blender.exe` (use `--python-use-system-env` to access Pillow).
- **.NET SDK**: `.NET 10.0` (`dotnet`) for C# extractors.
- **Core GLB helper**: `tools/source_to_glb.py` (`GLB`, `smooth_normals`, `index_add`).
- **Stage picker server**: `python serve.py 8767` → `http://localhost:8767/placer.html` (supports `GET/PUT /stage/<id>` and `GET/PUT /stage-rejected/<id>` stored in `tools/stage-rejected.json`).
- **Existing game converters in `tools/`**:
  - **Persona 4 Golden**: `tools/p4g_to_glb.py` (GMO `fmt2` extra-UV stride handled).
  - **Persona 5 Royal**: `tools/p5r_cpk/` (`CriFsV2Lib` + `P5RCrypto.DecryptionFunction`), `tools/gfs_export/` (`GFDLibrary.dll` + Atlus `TEX*.BIN` PAK loader), `tools/p5r_to_glb.py`.
  - **Halo 3 & Halo: Reach (MCC)**: `tools/halo_mcc_export/` + `tools/reclaimer-src/` + `tools/halo_mcc_to_glb.py`.
  - **Overwatch**: `tools/overwatch-datatool/DataTool.exe` (`extract-maps` + `extract-map-envs`), `tools/io_scene_owm/`, `tools/ow_to_glb.py`, `tools/ow_merge_sky.py`.
  - **Yakuza 0**: `tools/yakuza0_to_glb.py` (exact `ParManager` SLLZ v1 decompressor + `tools/yk_gmd_io/` via Blender 5.2).
  - **Uma Musume**: `tools/uma_env.py`, `tools/mini_env.py`.
  - **Nintendo / noclip**: `tools/oot_to_glb.py`, `tools/melee_to_glb.py`.
