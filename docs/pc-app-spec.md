# Umadle app (Windows): spec

Status: as built, 2026-12-10 (v0.1.0). Desktop only: the Android build was dropped the same day (code, SDK and keystore deleted). It replaces the earlier plan, which streamed models on desktop and used a sidecar yt-dlp. The code is in `app/`.

## Goal

A downloadable Umadle that is **free mode only** and plays **the user's own music**:

- There's no daily roll, scoring, account, sync, suggestions, share upload or site music.
- On first launch it asks for a music folder, then analyses every track for BPM, beats, bars, energy and drops. Each file is analysed once, and the results are cached.
- Users build playlists from that folder.
- A YouTube downloader saves videos or playlists as audio into the music folder.
- **Device audio** listens to what's playing and drives the stage FX and dance tempo.
- Content: umas (mini and tall), dances (the Fortnite emotes included), and the Umamusume stages. Users can import their own props and stages.
- **Windows** is a portable zip: extract it and run `Umadle.exe`. It works fully offline; only YouTube downloads need the internet. It's hosted on gofile, not IONOS.

## Architecture: Tauri 2

Tauri 2 is a Rust shell, with the site running in WebView2.

**Why not a native renderer?** The site is about 37k lines of three.js: umac animation, CySpring physics, stage FX, the dance mix, backdrops, props, and photo, GIF and MP4 export. A native port would be a second codebase that falls further behind with every release. WebView2 renders WebGL through the same ANGLE/D3D11 path as Edge, so drawing speed matches the site. Rust handles what the browser can't do, or does slowly: scanning, decoding and analysing audio, downloads, loopback capture and file I/O.

**One codebase.** `site/` stays the single source of truth.

- The `umadle://` protocol serves the page at `https://umadle.localhost/`. That origin is a secure context, so worklets, `crypto.subtle` and WebCodecs all work.
- `content.rs` injects `window.UMADLE_APP = { version, platform }` and the classes `umadle-app umadle-<platform>`, then adds `app/app.css` and `app/app.js` to index.html.
- App-only UI lives in `app/web/`:
  - `app.js`: the library card, YouTube card, Device audio, imports and save routing.
  - `app.css`.
  - `i18n-app.js`: its strings in ja, zh, es, pt and pt-BR.
- The site only gets small hooks gated by `UMADLE_APP` (see "Page changes"). The protocol also rewrites a few files as it serves them:
  - `manifest.json` loses its music.
  - `stages/stages.json` keeps only `uma-*` stages, plus any imported ones.
  - `props/lib/index.json` gains the imported props.
  - `sw.js` becomes a worker that unregisters itself.
  - `.php` is refused.

### Where files come from

The protocol (`content.rs`) looks in this order:

1. **Dev builds only:** `site/` and `app/web/`, served live.
2. **Embedded core** (`dist-core`, about 9 MB, compiled into the exe): code, vendor, fonts, icons, i18n, the jukebox, and `score-table.json` without the per-song scores.
   - Tauri's resolver answers unknown paths with index.html, so that fallback is treated as a miss.
3. **`content/` beside the exe**: models, tall, anims, props, umas, crowd, the uma stages with their skies, and thumbs. About 8.4 GB in 14k files.

Nothing is fetched from the internet.

## Music library

- **Folders:** chosen on first launch (the welcome dialog). More can be added under Music → Your music → Music folders.
- **Scan** (`library.rs`): walkdir over the audio extensions, skipping hidden files and `*.part.*` downloads; tags and cover art via `lofty`.
- **Analysis** (`app/audio`, the `umadle-audio` crate): symphonia decodes, then a port of `bpm-worker.js` and `beats.py` runs. It outputs bpm, offset, confidence, `doubt`, downbeat, energy digits and drops.
  - It runs on a rayon pool using half the cores, at about 4,000× realtime.
  - Accuracy against the site's 200 songs: 151 at the same tempo, 33 at an octave or 3:2, 16 wrong.
- **Cache:** `library.json` in app data, keyed by path, size and mtime. User tempo edits are kept too.
- **Playback:** tracks play through the page's custom-track queue (`umadleHooks.playTracks`), served from `/library/<id>` with Range support. The precomputed tempo means beat sync, the phrase lock, stage FX, the crowd and the dance mix all work unchanged.
- **Playlists:** new, rename, delete, add and reorder. They're saved in `library.json`. Shuffle plays the shown list in random order.

## YouTube download

- yt-dlp.exe is downloaded from GitHub on first use into app data and updated once a day (`-U`).
  - Format: `bestaudio[ext=m4a]`, which needs no ffmpeg.
  - Files go to `<music folder>/YouTube/<playlist or Singles>/`.
- It sends `yt-progress` events; finished files are scanned and analysed straight away.
- Downloading from YouTube is against YouTube's terms. The user asked for it, and the UI says "Only download what you have the right to".

## Device audio

- WASAPI loopback of the default output device (cpal).
- **Live tracker** (`audio/src/live.rs`):
  - Tempo comes from 8 s of onset envelope, with hysteresis; phase from the last 6 s.
  - It updates every 0.5 s.
  - Offline check: 20 of 28 songs at the right tempo, 17 with the next beat within 40 ms.
- **Page side:** a silent 60 s track stands in for the song. `umadleHooks.setTempo` keeps its tempo, offset, energy and drops in step with the live beat.
  - An Earlier/Later nudge sets the latency, which is saved.
- **Recording:** the tracker thread keeps the last 180 s heard as 16-bit stereo. Gaps are padded with silence by the clock, because loopback sends nothing while the device is idle.
  - On Save (not GIFs), the page calls `live_clip(seconds)`. That writes the clip as a WAV in `cache/live-clips/`, analyses it and serves it at `/live-clip/<name>`.
  - The page plays the clip muted as the current track, runs the site's normal export, then goes back to live listening. The video has the last part heard, with its own beat.
  - Checked on 2026-12-10: a desktop export of music at 120 BPM (the clip analysed at 120.43).

## Imports

- **Props:** `.glb`, `.gltf` or `.vrm`. They're copied into `app data/imports/`, measured and thumbnailed in the page, and listed under Props → Your models.
- **Stages:** `.glb`. A new root node sets the scale and puts the floor at y = 0. The stage borrows the look and lighting of the athletics stadium and is listed under Your stages, with a Size button to rescale it.
- Files can be dropped on the window. Imported files never leave the device.

## Video export

- The export code is the site's own: mediabunny and WebCodecs, with `prefer-hardware` tried first for every codec.
  - In WebView2, H.264 is the hardware encoder (checked: `isConfigSupported` reports true).
- **Saving:** a save dialog, then the bytes go straight to disk through a raw IPC body.
- Checked on 2026-12-10: a 30 s 640×480 H.264 + AAC MP4.

## Page changes (all behind `UMADLE_APP`)

- `index.html`:
  - `IS_FREE_URL` is true in the app.
  - `newSong` asks the app for a random library song.
  - The `umadleHooks` block before `playLocal`.
  - `updateTrackTempo` reports tempo edits.
  - No service worker.
  - The manifest check accepts an empty music list.
- `stage.js`: `beatGrid`'s custom branch uses `down`, `energy` and `drops` when they're given.
- `local-audio.js`: higher file and decode limits in the app.
- `i18n.js`: merges `app/i18n-app.js` in the app, imported through a variable so `build.mjs` doesn't try to stamp it.
- `app.css` hides everything daily, account, share, site-music and install related, including the You, Your data and Danger zone settings groups.

## Build and release

- **Prerequisites:**
  - Rust (MSVC).
  - Node.
  - 7-Zip.
- **`node app/pack.mjs desktop`** builds `dist-core`, then the release exe, hard-links `content/` into `release/Umadle/` and zips it in store mode as `release/Umadle-<v>-windows.zip`.
  - `--no-zip` skips the zip for test runs.
  - A leak check fails the build on any `.php`, `.db` or `.env` file, a secret pattern or an IONOS host.
- **Testing:**
  - Run with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333`. `UMADLE_TEST_SAVE_DIR` skips the save dialog.
- **Unsigned exe:** SmartScreen warns on first run ("More info → Run anyway").

## Open questions

- Non-Umamusume stages don't ship (only the uma stages are in `content/`).
