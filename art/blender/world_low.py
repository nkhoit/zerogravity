import bpy, sys, os, addon_utils
"""Decimated copy of the environment kit for the Low and Medium presets."""
root = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
bpy.ops.wm.read_factory_settings(use_empty=True)
addon_utils.enable('io_scene_gltf2', default_set=True)
bpy.ops.import_scene.gltf(filepath=os.path.join(root, 'public', 'models', 'world.glb'))
RATIO = {'rock': 0.16, 'tower': 0.26, 'grandstand': 0.22, 'midrise': 0.6, 'airship': 0.4, 'gate': 0.6, 'gantry': 0.45, 'pylon': 0.5, 'billboard': 0.6}
total = 0
for ob in [o for o in bpy.data.objects if o.type == 'MESH']:
    top = ob
    while top.parent:
        top = top.parent
    ratio = next((v for k, v in RATIO.items() if top.name.startswith(k) or ob.name.startswith(k)), 1.0)
    # Track modules must keep their exact end vertices to tile.
    if ratio < 1.0:
        bpy.context.view_layer.objects.active = ob
        m = ob.modifiers.new('d', 'DECIMATE')
        m.ratio = ratio
        bpy.ops.object.select_all(action='DESELECT')
        ob.select_set(True)
        bpy.ops.object.modifier_apply(modifier='d')
    total += sum(len(p.vertices) - 2 for p in ob.data.polygons)
print('low kit triangles', total)
bpy.ops.export_scene.gltf(filepath=os.path.join(root, 'public', 'models', 'world_low.glb'), export_format='GLB', export_yup=True, export_apply=True,
                          export_vertex_color='ACTIVE', export_all_vertex_colors=True, export_materials='EXPORT', export_animations=False)
