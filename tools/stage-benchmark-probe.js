// Injected into the local Free-mode module by stage-benchmark.mjs. Never shipped to visitors.
const bench = {
  current: null,
  sample: null,
  gpu: [],
  pendingQueries: [],
  frameStart() {
    this.current = this.sample ? { at: performance.now() } : null;
  },
  endSection(key, started) {
    if (this.current) this.current[key] = performance.now() - started;
  },
  gl: renderer.getContext(),
  get timer() { return this.gpuTimer ??= this.gl.getExtension("EXT_disjoint_timer_query_webgl2") ?? false; },
  startRender() {
    if (!this.current || !this.timer) return null;
    const gl = this.gl, ext = this.timer;
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) {
      this.gpu.length = 0;
      for (const query of this.pendingQueries) gl.deleteQuery(query);
      this.pendingQueries.length = 0;
    }
    while (this.pendingQueries.length && gl.getQueryParameter(this.pendingQueries[0], gl.QUERY_RESULT_AVAILABLE)) {
      const query = this.pendingQueries.shift();
      this.gpu.push(gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6);
      gl.deleteQuery(query);
    }
    if (this.pendingQueries.length >= 4) return null;
    const query = gl.createQuery();
    gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
    return query;
  },
  endRender(query) {
    if (!this.current) return;
    if (query) {
      this.gl.endQuery(this.timer.TIME_ELAPSED_EXT);
      this.pendingQueries.push(query);
    }
    this.current.js = performance.now() - this.current.at;
    this.sample.push(this.current);
  },
  async init(count, variant, fixedPose = false) {
    this.variant = variant;
    if (fixedPose) photoState.frozen = true;
    performance.setResourceTimingBufferSize(2048);
    manifest = await fetchJson("manifest.json", { cache: "no-store" }, m => nonEmptyList(m?.music));
    await loadTallLists();
    const patterns = [
      [false, "1001 Special Week - Special Dreamer", "fn_birdbrain_loop"],
      [true, "1001 Special Week - Special Dreamer", "fn_100_pure_love_loop"],
      [false, "1002 Silence Suzuka - Silent Innocence", "fn_apt_loop"],
      [false, "1001 Special Week - Starting Future", "fn_birdbrain_loop"],
      [true, "1002 Silence Suzuka - Silent Innocence", "fn_15_minutes_loop"],
      [false, "1002 Silence Suzuka - Snowy Integrity", "fn_apt_loop"],
    ];
    for (const [isTall, outfit, dance] of patterns) {
      const pool = poolsFor(isTall);
      if (!pool.outfits[outfit.split(" ")[0]]?.includes(outfit) || !pool.dances.includes(dance)) {
        throw new Error(`Missing benchmark asset: ${outfit} / ${dance} / Tall=${isTall}`);
      }
    }
    const picks = i => {
      const [isTall, outfit, dance] = patterns[i % patterns.length];
      return { isTall, outfit, dance };
    };
    duet.on = count > 1;
    duet.count = count;
    duet.unison = false;
    showDuet();
    const loadStart = performance.now();
    await newUma(picks(0));
    fillStage({ loadNew: false });
    await Promise.all(duet.extras.map((e, i) => {
      const { isTall, outfit, dance } = picks(i + 1);
      e.ownTall = isTall;
      return newExtra(i, { outfit, dance });
    }));
    const loadMs = performance.now() - loadStart;
    const entries = performance.getEntriesByType("resource");
    const modelRequests = entries.filter(e => e.name.endsWith(".glb") && /\/(tall|models)\//.test(e.name)).length;
    const clipRequests = entries.filter(e => e.name.endsWith(".umac") && e.name.includes("/anims/")).length;
    if ([uma, ...duet.extras.map(e => e.uma)].filter(Boolean).length !== count) throw new Error("Incomplete roster");
    ready();
    const applyVariant = () => { // Apply after the warm-up so each renderer.info count includes every uploaded resource.
      for (const [i, model] of [uma, ...duet.extras.map(e => e.uma)].entries()) {
        if (variant === "no-outlines") model.traverse(o => { if (o.userData.outline) o.visible = false; });
        if (variant === "no-mini-springs" && !slotTall(i)) model.userData.updateCloth = () => {};
        if (variant === "no-tall-springs" && slotTall(i)) model.userData.updateCloth = () => {};
        if (variant === "no-face") model.userData.updateFace = () => {};
      }
      if (variant === "no-shadows") for (const shadow of [umaShadow, ...duet.extras.map(e => e.shadow)]) shadow.visible = false;
    };
    this.applyVariant = applyVariant;
    if (fixedPose) return { loadMs, modelRequests, clipRequests };
    // Use a real local beat grid and lock each dancer, without changing the audio device.
    this.song = await fetchJson("beats.json", { cache: "no-cache" }).then(({ songs }) =>
      Object.keys(songs).find(track => manifest.music.includes(track) && /^Daft Punk - One More Time\./i.test(track)));
    if (!this.song) throw new Error("Missing benchmark song");
    await newSong(this.song);
    if (!playingGrid) throw new Error("Missing benchmark beat grid");
    this.songStarted = performance.now();
    return { loadMs, modelRequests, clipRequests, song: this.song };
  },
  compareOutlines() {
    const previous = this.variant, dom = renderer.domElement;
    const copy = document.createElement("canvas");
    copy.width = dom.width;
    copy.height = dom.height;
    const ctx = copy.getContext("2d", { willReadFrequently: true });
    const snapshot = variant => {
      this.variant = variant;
      drawStage();
      ctx.clearRect(0, 0, copy.width, copy.height);
      ctx.drawImage(dom, 0, 0);
      return { calls: renderer.info.render.calls, data: ctx.getImageData(0, 0, copy.width, copy.height).data,
        png: copy.toDataURL("image/png").split(",")[1] };
    };
    try {
      const full = snapshot("full-outlines"), lod = snapshot("normal");
      let changed = 0, differences = 0;
      for (let i = 0; i < full.data.length; i += 4) {
        let delta = 0;
        for (let c = 0; c < 4; c++) delta = Math.max(delta, Math.abs(full.data[i + c] - lod.data[i + c]));
        if (delta) changed++;
        differences += delta;
      }
      const pixels = copy.width * copy.height;
      return { pixelChangePercent: changed * 100 / pixels, meanMaxChannelDifference: differences / pixels,
        fullCalls: full.calls, lodCalls: lod.calls, full: full.png, lod: lod.png };
    } finally {
      this.variant = previous;
    }
  },
  fixedPose() {
    // Compare the same posed models and camera across code snapshots, with moving props hidden.
    const dancers = [{ uma, mixer, action: danceAction, clip }, ...duet.extras];
    for (const [i, dancer] of dancers.entries()) {
      const model = dancer.uma;
      model.scale.setScalar(1);
      model.rotation.y = 0;
      dancer.action.time = (0.37 + i * 0.31) % dancer.clip.duration;
      dancer.mixer.update(0);
      model.userData.updateFace();
      model.userData.updateCloth.reset?.();
      model.userData.updateCloth(1 / 60);
    }
    const props = [jukebox, notes.group, stageFx.group];
    const visible = props.map(object => object.visible);
    const background = scene.background, glow = stageFx.outline.glow.value;
    props.forEach(object => { object.visible = false; });
    scene.background = new THREE.Color("#e9edf0");
    stageFx.outline.glow.value = 0;
    try {
      renderer.render(scene, camera);
      return renderer.domElement.toDataURL("image/png").split(",")[1];
    } finally {
      props.forEach((object, i) => { object.visible = visible[i]; });
      scene.background = background;
      stageFx.outline.glow.value = glow;
    }
  },
  async verifyPool() {
    const assert = (ok, message) => { if (!ok) throw new Error(message); };
    const url = modelUrl("1001 Special Week - Snowy Integrity", false);
    const [a, b] = await Promise.all([loadOutfit(url), loadOutfit(url)]);
    const roots = [a.scene, b.scene].map(root => addOutline(prepareModel(root)));
    const meshFrom = (root, match) => {
      let found;
      root.traverse(o => { if (!found && o.isSkinnedMesh && match(o)) found = o; });
      return found;
    };
    const [meshA, meshB] = roots.map(root => meshFrom(root, o => !o.userData.outline && o.material.map));
    assert(meshA.geometry === meshB.geometry, "Outfit geometry is not shared");
    assert(meshA.material !== meshB.material, "Outfit materials are shared");
    assert(meshA.skeleton !== meshB.skeleton && meshA.skeleton.bones.every((bone, i) => bone !== meshB.skeleton.bones[i]),
      "Outfit skeletons are shared");
    const [faceA, faceB] = roots.map(root => meshFrom(root, o => o.material.userData.faceLocator && o.material.map));
    assert(faceA.material.map !== faceB.material.map && faceA.material.map.source === faceB.material.map.source,
      "Faces need private offsets on a shared atlas source");
    roots[0].getObjectByName(faceA.material.userData.faceLocator).position.x = 1;
    roots.forEach(root => root.userData.updateFace());
    assert(!faceA.material.map.offset.equals(faceB.material.map.offset), "One dancer's face changed another's");
    let disposals = 0;
    meshA.geometry.addEventListener("dispose", () => disposals++);
    disposeModel(roots[0]);
    assert(disposals === 0, "Shared geometry disposed while still in use");
    disposeModel(roots[1]);
    assert(disposals === 1, "Last dancer failed to dispose shared geometry");
    const retry = await loadOutfit(url);
    assert(meshFrom(retry.scene, o => o.material.map).geometry !== meshA.geometry, "Disposed outfit reused");
    disposeModel(retry.scene);
    if (duet.extras.length) {
      const original = duet.extras[0].outfit;
      const cancelled = newExtra(0, { outfit: "1003 Tokai Teio - Peak Joy", force: true });
      const latest = newExtra(0, { outfit: original, force: true });
      await Promise.all([cancelled, latest]);
      assert(duet.extras[0].outfit === original, "Superseded outfit swap won");
      duet.on = false;
      fillStage();
      assert(duet.extras.length === 0 && uma.visible, "Duet removal lost the lead");
    }
    return "Outfit sharing, private face/skin state, disposal, retry and superseded swap passed";
  },
  resources() {
    // Renderer-owned outfit resources only. Includes GLB attributes, mip chains and skinning
    // textures. Excludes framebuffer/compositor allocation and driver-specific overhead.
    const attributes = new Set(), cachedTextures = new Map(), geometries = new Set();
    const models = [uma, ...duet.extras.map(e => e.uma)];
    for (const model of models) model.traverse(o => {
      if (!o.isMesh) return;
      if (!geometries.has(o.geometry)) {
        geometries.add(o.geometry);
        for (const a of [...Object.values(o.geometry.attributes), o.geometry.index]) {
          if (a) attributes.add(a.isInterleavedBufferAttribute ? a.data : a);
        }
      }
      const textures = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of textures) {
        for (const t of [...Object.values(m), o.skeleton?.boneTexture]) {
          if (!t?.isTexture || !t.image?.width) continue;
          const keys = cachedTextures.get(t.source) ?? new Map();
          const key = JSON.stringify([t.type, t.format, t.internalFormat, t.colorSpace, t.generateMipmaps,
            t.minFilter, t.magFilter, t.wrapS, t.wrapT, t.anisotropy, t.flipY, t.premultiplyAlpha, t.unpackAlignment]);
          const { width, height } = t.image;
          keys.set(key, t.image.data?.byteLength ?? width * height * 4 * (t.generateMipmaps ? 4 / 3 : 1));
          cachedTextures.set(t.source, keys);
        }
      }
    });
    const geometryBytes = [...attributes].reduce((sum, a) => sum + a.array.byteLength, 0);
    let textureBytes = 0;
    for (const keys of cachedTextures.values()) for (const size of keys.values()) textureBytes += size;
    const gl = this.gl, debug = gl.getExtension("WEBGL_debug_renderer_info");
    return {
      geometryBytes, textureBytes, renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      ...renderer.info.memory, programs: renderer.info.programs?.length,
      ...renderer.info.render,
    };
  },
  run(windowMs) {
    this.applyVariant();
    this.sample = [];
    return new Promise(resolve => setTimeout(() => {
      const frames = this.sample;
      this.sample = this.current = null;
      const gc = this.gpu.slice();
      for (const query of this.pendingQueries) this.gl.deleteQuery(query);
      this.pendingQueries.length = 0;
      resolve({ frames, gpu: gc, resources: this.resources() });
    }, windowMs));
  },
};
window.stageBenchmark = bench;
