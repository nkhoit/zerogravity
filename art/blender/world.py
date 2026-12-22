"""Deterministic builder for public/models/world.glb.

    blender --background --factory-startup --python art/blender/world.py
    ... -- --only wall,girder --out some/other.glb     (partial build while iterating)

Blender axes are Z-up metres; the exporter writes +Y up, so Blender +Y is glTF -Z.
"""
import importlib
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.dont_write_bytecode = True

import addon_utils
import bpy

ORDER = ["wall", "girder", "tunnel", "gantry", "gate_start", "pylon", "grandstand", "billboard", "lamp", "fin",
         "tower_a", "tower_b", "tower_c", "tower_d", "tower_e", "tower_f", "tower_g", "tower_h", "midrise",
         "rock_a", "rock_b", "rock_c", "rock_d", "airship", "skiff"]


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    opt = dict(zip(argv[::2], argv[1::2]))
    only = set(opt["--only"].split(",")) if "--only" in opt else set(ORDER)
    out = os.path.abspath(opt.get("--out", os.path.join(HERE, "..", "..", "public", "models", "world.glb")))
    os.makedirs(os.path.dirname(out), exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    addon_utils.enable("io_scene_gltf2")
    t0 = time.time()
    for mod in ("wk_track", "wk_city", "wk_rocks"):
        importlib.import_module(mod).build(lambda n: n in only)
        print(f"[kit] {mod} done at {time.time() - t0:.1f}s", flush=True)
    missing = [n for n in only if n not in bpy.data.objects]
    if missing:
        raise RuntimeError(f"missing pieces: {missing}")
    # Write beside the target, then swap, so a reader never sees a half-written file.
    tmp = out[:-4] + ".tmp.glb"
    bpy.ops.export_scene.gltf(filepath=tmp, export_format="GLB", export_yup=True, export_apply=True, export_normals=True,
                              export_texcoords=True, export_vertex_color="ACTIVE", export_all_vertex_colors=False,
                              export_materials="EXPORT", export_animations=False, export_skins=False, export_morph=False,
                              export_cameras=False, export_lights=False, export_extras=False)
    os.replace(tmp, out)
    print(f"[kit] wrote {out} {os.path.getsize(out) / 1e6:.2f} MB, "
          f"{sum(o['tris'] for o in bpy.data.objects)} tris, {time.time() - t0:.1f}s")


try:
    main()
except Exception:
    import traceback
    traceback.print_exc()
    sys.exit(1)
