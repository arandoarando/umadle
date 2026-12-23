"""Convert ZoneFbx-exported FFXIV FBX + textures into clean, instanced site/placer-models/ffxiv-*.glb.
Run via headless Blender 5.2:
  blender --background --python tools/ffxiv_fbx_to_glb.py -- <fbx_path> <dst_glb>
"""
import os
import sys
import bpy

argv = sys.argv[sys.argv.index("--") + 1:]
fbx_path, dst_glb = argv[0], argv[1]

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=fbx_path, use_image_search=True, ignore_leaf_bones=True)

# Remove cameras and lights (keep meshes and empties for hierarchy)
for obj in list(bpy.data.objects):
    if obj.type in ("CAMERA", "LIGHT"):
        bpy.data.objects.remove(obj, do_unlink=True)

# Clean materials: diffuse/albedo only (+ alpha mask if image has alpha), roughness=1, metallic=0
for mat in bpy.data.materials:
    nt = mat.node_tree
    if nt is None:
        continue
    bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        continue
    # Find Base Color texture node
    bc_inp = bsdf.inputs.get("Base Color")
    tex_node = None
    if bc_inp and bc_inp.is_linked:
        src = bc_inp.links[0].from_node
        if src.type == "TEX_IMAGE" and src.image is not None:
            tex_node = src
    # Remove non-diffuse links (Normal, Specular, Metallic, Roughness, Emission, Coat)
    for inp_name in ("Normal", "Specular IOR Level", "Specular Tint", "Metallic", "Roughness", "Emission Color", "Emission Strength", "Coat Weight"):
        inp = bsdf.inputs.get(inp_name)
        if inp and inp.is_linked:
            for lk in list(inp.links):
                nt.links.remove(lk)
    if "Metallic" in bsdf.inputs:
        bsdf.inputs["Metallic"].default_value = 0.0
    if "Roughness" in bsdf.inputs:
        bsdf.inputs["Roughness"].default_value = 1.0
    # Remove unused image texture nodes (normal/spec maps) so they aren't packed into GLB
    keep_nodes = {bsdf}
    out_node = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL"), None)
    if out_node:
        keep_nodes.add(out_node)
    if tex_node:
        keep_nodes.add(tex_node)
        # Check if alpha is linked
        a_inp = bsdf.inputs.get("Alpha")
        if a_inp and a_inp.is_linked:
            if hasattr(mat, "blend_method"):
                mat.blend_method = "CLIP"
            if hasattr(mat, "alpha_threshold"):
                mat.alpha_threshold = 0.5
    for n in list(nt.nodes):
        if n not in keep_nodes and n.type == "TEX_IMAGE":
            nt.nodes.remove(n)
    mat.use_backface_culling = False

# Purge orphan normal/spec images
bpy.ops.outliner.orphans_purge(do_local_ids=True, do_linked_ids=True, do_recursive=True)

bpy.ops.export_scene.gltf(
    filepath=dst_glb,
    export_format="GLB",
    export_yup=True,
    export_texcoords=True,
    export_normals=True,
    export_materials="EXPORT",
    export_image_format="WEBP",
    export_image_quality=82,
    export_apply=False,
)
print(f"EXPORTED FFXIV GLB: {dst_glb} ({os.path.getsize(dst_glb)/1e6:.1f} MB)")
