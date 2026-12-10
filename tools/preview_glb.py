"""Render a quick 2-angle EEVEE preview PNG of one or more GLB files via headless Blender 5.2."""
import os
import sys
import math
import bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:]
out_dir = argv[0]
glb_paths = argv[1:]
os.makedirs(out_dir, exist_ok=True)

for glb_path in glb_paths:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=glb_path)

    meshes = [o for o in bpy.data.objects if o.type == "MESH" and len(o.data.vertices) > 0]
    if not meshes:
        print("EMPTY:", glb_path)
        continue

    # Compute robust 10%-90% bounds to ignore distant skyboxes
    pts = []
    for o in meshes:
        verts = o.data.vertices
        step = max(1, len(verts) // 50)
        for i in range(0, len(verts), step):
            w = o.matrix_world @ verts[i].co
            pts.append((w.x, w.y, w.z))
    import numpy as np
    arr = np.array(pts, np.float64)
    lo = np.percentile(arr, 15, axis=0)
    hi = np.percentile(arr, 85, axis=0)
    center = 0.5 * (lo + hi)
    span = float(np.linalg.norm(hi - lo))
    dist = max(4.0, min(80.0, span * 0.75))

    # Flat world lighting so textures are clearly visible
    world = bpy.data.worlds.new("W")
    bpy.context.scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs[0].default_value = (0.35, 0.38, 0.45, 1.0)
        bg.inputs[1].default_value = 1.2

    sun_data = bpy.data.lights.new("Sun", type="SUN")
    sun_data.energy = 2.0
    sun = bpy.data.objects.new("Sun", sun_data)
    sun.rotation_euler = (math.radians(45), 0, math.radians(35))
    bpy.context.scene.collection.objects.link(sun)

    cam_data = bpy.data.cameras.new("Cam")
    cam_data.clip_start = 0.1
    cam_data.clip_end = 5000.0
    cam = bpy.data.objects.new("Cam", cam_data)
    bpy.context.scene.collection.objects.link(cam)
    bpy.context.scene.camera = cam

    cam.location = Vector((center[0] + dist * 0.65, center[1] - dist * 0.65, center[2] + dist * 0.45))
    direction = Vector(center) - cam.location
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()

    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 640
    scene.render.resolution_y = 360
    scene.render.image_settings.file_format = "PNG"
    stem = os.path.splitext(os.path.basename(glb_path))[0]
    out_png = os.path.join(out_dir, f"{stem}.png")
    scene.render.filepath = out_png
    bpy.ops.render.render(write_still=True)
    print("RENDERED:", out_png)
