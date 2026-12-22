"""Renders the exported GLB (not the source meshes) so export faults show up too.

    blender --background --factory-startup --python art/blender/world_preview.py -- <glb> <outdir> <shot> [shot...]
Shots: any piece name, name@azimuth,elevation,zoom, or `composed` / `drive`.
"""
import math
import os
import sys

import addon_utils
import bpy
import numpy as np
from mathutils import Matrix, Vector

glb, outdir, *shots = sys.argv[sys.argv.index("--") + 1:]
bpy.ops.wm.read_factory_settings(use_empty=True)
for a in ("io_scene_gltf2", "cycles"):
    addon_utils.enable(a)
bpy.ops.import_scene.gltf(filepath=glb)
sc = bpy.context.scene
kit = {o.name: o for o in sc.objects if o.type == "MESH"}
for o in kit.values():
    o.hide_render = True

sc.render.engine = "CYCLES"
pref = bpy.context.preferences.addons["cycles"].preferences
try:
    pref.compute_device_type = "OPTIX"
    pref.get_devices()
    for d in pref.devices:
        d.use = d.type == "OPTIX"
    sc.cycles.device = "GPU"
except Exception as e:
    print("CPU fallback", e)
sc.cycles.samples = 64
sc.cycles.use_denoising = True
sc.cycles.max_bounces = 6
sc.cycles.transparent_max_bounces = 24
sc.render.resolution_x, sc.render.resolution_y = 1280, 720
sc.view_settings.view_transform = "AgX"
sc.view_settings.look = "AgX - Medium High Contrast"

w = bpy.data.worlds.new("w"); sc.world = w; w.use_nodes = True
nt = w.node_tree
sky = nt.nodes.new("ShaderNodeTexSky")
sky.sky_type = "MULTIPLE_SCATTERING"
sky.sun_elevation = math.radians(12)
SUN = math.radians(215)
sky.sun_rotation = SUN
sky.sun_disc = False
nt.links.new(sky.outputs[0], nt.nodes["Background"].inputs[0])
nt.nodes["Background"].inputs[1].default_value = 0.22
sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
sun.data.energy = 4.5
sun.data.angle = math.radians(0.6)
sun.data.color = (1, .74, .48)
e = math.radians(12)
sd = Vector((math.sin(SUN) * math.cos(e), math.cos(SUN) * math.cos(e), math.sin(e)))
sun.rotation_euler = sd.to_track_quat("Z", "Y").to_euler()
sc.collection.objects.link(sun)


def node(nt, t, **k):
    n = nt.nodes.new(t)
    for a, b in k.items():
        setattr(n, a, b)
    return n


def math_(nt, op, a, b=0.0):
    n = node(nt, "ShaderNodeMath", operation=op)
    for i, v in enumerate((a, b)):
        if hasattr(v, "links") or isinstance(v, bpy.types.NodeSocket):
            nt.links.new(v, n.inputs[i])
        else:
            n.inputs[i].default_value = v
    return n.outputs[0]


for m in bpy.data.materials:
    if not m.use_nodes:
        continue
    nt = m.node_tree
    b = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if not b:
        continue
    at = node(nt, "ShaderNodeVertexColor")
    at.layer_name = "Color"
    mix = node(nt, "ShaderNodeMix", data_type="RGBA", blend_type="MULTIPLY")
    mix.inputs[0].default_value = 1
    base = tuple(b.inputs["Base Color"].default_value) if not b.inputs["Base Color"].links else (.5, .5, .5, 1)
    name = m.name.split(".")[0]
    cols = {"White": (.86, .85, .82, 1), "Graphite": (.055, .06, .07, 1), "Rock": (.46, .42, .36, 1), "Foliage": (.10, .17, .05, 1), "Concrete": (.5, .48, .45, 1), "Metal": (.55, .56, .58, 1), "Crowd": (1, 1, 1, 1)}
    mix.inputs[6].default_value = cols.get(name, base)
    nt.links.new(at.outputs[0], mix.inputs[7])
    if name in cols:
        nt.links.new(mix.outputs[2], b.inputs["Base Color"])
    if name == "Facade":
        uv = node(nt, "ShaderNodeUVMap"); s = node(nt, "ShaderNodeSeparateXYZ")
        nt.links.new(uv.outputs[0], s.inputs[0])
        fu = math_(nt, "FRACT", math_(nt, "DIVIDE", s.outputs[0], 3.0))
        fv = math_(nt, "FRACT", math_(nt, "DIVIDE", s.outputs[1], 4.0))
        win = math_(nt, "MULTIPLY", math_(nt, "GREATER_THAN", fu, .08), math_(nt, "GREATER_THAN", fv, .22))
        comb = node(nt, "ShaderNodeCombineXYZ")
        nt.links.new(math_(nt, "FLOOR", math_(nt, "DIVIDE", s.outputs[0], 3.0)), comb.inputs[0])
        nt.links.new(math_(nt, "FLOOR", math_(nt, "DIVIDE", s.outputs[1], 4.0)), comb.inputs[1])
        wn = node(nt, "ShaderNodeTexWhiteNoise", noise_dimensions="2D")
        nt.links.new(comb.outputs[0], wn.inputs[0])
        ramp = node(nt, "ShaderNodeMix", data_type="RGBA")
        ramp.inputs[6].default_value = (.30, .30, .30, 1); ramp.inputs[7].default_value = (.03, .06, .08, 1)
        nt.links.new(win, ramp.inputs[0])
        nt.links.new(ramp.outputs[2], b.inputs["Base Color"])
        nt.links.new(math_(nt, "SUBTRACT", .5, math_(nt, "MULTIPLY", win, .40)), b.inputs["Roughness"])
        b.inputs["Specular IOR Level"].default_value = 1.0
        b.inputs["Emission Color"].default_value = (1, .66, .35, 1)
        nt.links.new(math_(nt, "MULTIPLY", math_(nt, "MULTIPLY", win, math_(nt, "GREATER_THAN", wn.outputs[0], .92)), .7), b.inputs["Emission Strength"])
    if name == "GlassClear":
        b.inputs["Transmission Weight"].default_value = 1; b.inputs["Roughness"].default_value = .02
        b.inputs["IOR"].default_value = 1.05
    if name == "Screen":
        uv = node(nt, "ShaderNodeUVMap")
        nt.links.new(uv.outputs[0], b.inputs["Emission Color"]); b.inputs["Emission Strength"].default_value = 1.2
    if name == "Rock":
        n = node(nt, "ShaderNodeTexNoise"); n.inputs["Scale"].default_value = .25; n.inputs["Detail"].default_value = 8
        g = node(nt, "ShaderNodeNewGeometry"); nt.links.new(g.outputs["Position"], n.inputs["Vector"])
        bp = node(nt, "ShaderNodeBump"); bp.inputs["Strength"].default_value = .6; bp.inputs["Distance"].default_value = 1.2
        nt.links.new(n.outputs[0], bp.inputs["Height"]); nt.links.new(bp.outputs[0], b.inputs["Normal"])

    # The game culls back faces, so make them invisible here as well: inverted geometry shows as holes.
    if name != "GlassClear":
        out = next(n for n in nt.nodes if n.type == "OUTPUT_MATERIAL")
        mx = node(nt, "ShaderNodeMixShader"); tr = node(nt, "ShaderNodeBsdfTransparent"); ge = node(nt, "ShaderNodeNewGeometry")
        nt.links.new(ge.outputs["Backfacing"], mx.inputs[0]); nt.links.new(b.outputs[0], mx.inputs[1]); nt.links.new(tr.outputs[0], mx.inputs[2])
        nt.links.new(mx.outputs[0], out.inputs[0])


def flat(name, col, rough, size, z, metal=0):
    me = bpy.data.meshes.new(name)
    sx, sy = size
    me.from_pydata([(-sx, -sy, z), (sx, -sy, z), (sx, sy, z), (-sx, sy, z)], [], [(0, 1, 2, 3)])
    o = bpy.data.objects.new(name, me); sc.collection.objects.link(o)
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*col, 1); b.inputs["Roughness"].default_value = rough; b.inputs["Metallic"].default_value = metal
    me.materials.append(m)
    return o, m


cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam")); sc.collection.objects.link(cam); sc.camera = cam
cam.data.clip_end = 60000
sea, sm = flat("sea", (.02, .07, .09), .12, (30000, 30000), 0)
nb = sm.node_tree.nodes
nz = nb.new("ShaderNodeTexNoise"); nz.inputs["Scale"].default_value = .06; nz.inputs["Detail"].default_value = 6
gg = nb.new("ShaderNodeNewGeometry"); bp = nb.new("ShaderNodeBump"); bp.inputs["Strength"].default_value = .5; bp.inputs["Distance"].default_value = 2
sm.node_tree.links.new(gg.outputs["Position"], nz.inputs["Vector"]); sm.node_tree.links.new(nz.outputs[0], bp.inputs["Height"])
sm.node_tree.links.new(bp.outputs[0], nb["Principled BSDF"].inputs["Normal"])
ground, _ = flat("ground", (.32, .32, .33), .7, (4000, 4000), 0)
temps = []


def put(name, loc, rot=0.0, scale=(1, 1, 1)):
    o = bpy.data.objects.new("i_" + name, kit[name].data)
    o.matrix_world = Matrix.Translation(loc) @ Matrix.Rotation(rot, 4, "Z") @ Matrix.Diagonal((*scale, 1)) @ BASE[name]
    sc.collection.objects.link(o); temps.append(o)
    return o


BASE = {n: o.matrix_world.to_3x3().to_4x4() for n, o in kit.items()}


def look(eye, tgt, lens=35):
    cam.data.lens = lens
    cam.location = eye
    cam.rotation_euler = (Vector(tgt) - Vector(eye)).to_track_quat("-Z", "Y").to_euler()


def clear():
    for o in temps:
        bpy.data.objects.remove(o)
    temps.clear()


def render(path):
    sc.render.filepath = path
    sc.render.image_settings.file_format = "JPEG"; sc.render.image_settings.quality = 92
    bpy.ops.render.render(write_still=True)
    print("[shot]", path)


def track(y0, n, H, hw=16.0, only_right=False):
    for i in range(n):
        for s in (-1, 1):
            put("wall", (s * hw, y0 + i * 8, H), 0, (s, 1, 1))
            if i % 2 == 0:
                put("girder", (0, y0 + i * 8, H), 0, (s * hw / 16, 1, 1))
    o, m = flat("road", (.10, .105, .115), .38, (hw, n * 4), 0)
    o.location = (0, y0 + n * 4, H); temps.append(o)


def city(H):
    for n, x, y, r in (("tower_a", -190, 560, .3), ("tower_b", 210, 760, .4), ("tower_c", 150, 330, 0), ("tower_d", -380, 900, .7),
                       ("tower_e", 330, 480, 0), ("tower_f", -120, 1050, .2), ("tower_g", 90, 1500, 0), ("tower_h", -420, 420, 1.2),
                       ("midrise", 480, 900, .5), ("midrise", -620, 1300, 1), ("rock_a", 118, 170, .5), ("rock_b", -160, 280, 0),
                       ("rock_c", 420, 1200, .4), ("rock_d", -330, 1500, 0), ("rock_b", 620, 1500, 2), ("rock_a", -700, 800, 2)):
        put(n, (x, y, 0), r)


for s in shots:
    clear()
    ground.hide_render = True; sea.hide_render = False
    if s in ("composed", "drive", "side", "tunnelin", "aerial", "stands", "standsclose"):
        H = 70
        track(-40, 60, H)
        city(H)
        put("gantry", (0, 95, H)); put("gate_start", (0, 260, H)); put("pylon", (0, 120, H)); put("pylon", (0, 24, H)); put("pylon", (0, 216, H))
        put("billboard", (34, 150, H)); put("grandstand", (22, 190, H))
        for y in range(0, 90, 30):
            put("lamp", (19, y + 10, H))
        for y in range(40, 90, 8):
            put("fin", (-20, y, H))
        put("airship", (-90, 420, 190), .8); put("skiff", (24, 60, H + 14), .3)
        if s == "tunnelin":
            for i in range(6):
                put("tunnel", (0, -20 + i * 16, H), 0, (1, 1, 1))
            look((-5, -14, H + 3.2), (2, 60, H + 4), 20)
        elif s == "stands":
            look((-6, 166, H + 3.2), (29, 184, H + 7), 30)
        elif s == "standsclose":
            look((15, 176, H + 3.4), (28, 187, H + 6), 45)
        elif s == "drive":
            look((3, -18, H + 3.0), (-1, 80, H + 6), 20)
        elif s == "side":
            look((95, 20, H - 22), (-10, 110, H + 4), 28)
        elif s == "aerial":
            look((-420, -260, 260), (0, 520, 120), 30)
        else:
            look((-42, -34, H + 16), (6, 130, H + 4), 26)
        render(os.path.join(outdir, s + ".jpg"))
        continue
    name, _, arg = s.partition("@")
    az, el, zoom = (float(v) for v in arg.split(",")) if arg else (-55, 2, .86)
    o = put(name, (0, 0, 0))
    bb = [o.matrix_world @ Vector(c) for c in o.bound_box]
    lo = Vector([min(c[i] for c in bb) for i in range(3)]); hi = Vector([max(c[i] for c in bb) for i in range(3)])
    big = name.startswith(("tower", "rock", "midrise"))
    if name in ("wall", "girder", "tunnel"):
        n = 3
        for k in range(1, n):
            put(name, (0, k * (hi.y - lo.y), 0))
        hi.y += (n - 1) * (hi.y - lo.y)
    if not big:
        sea.hide_render = True; ground.hide_render = False
        lift = -lo.z + (6 if name in ("girder", "airship", "pylon", "skiff") else 0)
        if name in ("wall", "tunnel", "gantry", "gate_start", "grandstand", "billboard", "lamp", "fin"):
            lift = 0
        for t in temps:
            t.matrix_world = Matrix.Translation((0, 0, lift)) @ t.matrix_world
        lo.z += lift; hi.z += lift
    if big or name in ('grandstand', 'billboard', 'gate_start', 'gantry'):
        lo.z = max(lo.z, 0)
    c = (lo + hi) / 2
    rad = (hi - lo).length / 2
    a, e2 = math.radians(az), math.radians(el)
    d = Vector((math.cos(a) * math.cos(e2), math.sin(a) * math.cos(e2), math.sin(e2)))
    asp = max((hi.z - lo.z) / 0.95, (hi - lo).xy.length / 1.75) * 1.12
    dist = asp / (2 * math.tan(math.atan(12 / 50))) * 1.0 / zoom + (0 if big else 0)
    dist = max(dist * 1.75 * .57, 2)
    eye = c + d * dist
    eye.z = max(eye.z, 1.0 if not big else 12)
    look(eye, c, 50)
    render(os.path.join(outdir, name + ("_" + arg.replace(",", "_") if arg else "") + ".jpg"))
