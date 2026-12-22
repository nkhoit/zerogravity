"""Geometry kernel for the world kit: lofts, sweeps, bands, AO bake, mesh output.

Every solid is a loft, so one signed-volume test per primitive is enough to
guarantee outward normals no matter how the caller mirrors or bends the rings.
"""
import math
import bpy
import bmesh
import numpy as np
from mathutils.bvhtree import BVHTree

TAU = math.tau
LIGHTS = {"LightWarm", "LightCool", "LightAccent", "Screen"}
MATERIALS = {
    # name: (base colour, metallic, roughness, emission strength)
    "White": ((0.86, 0.85, 0.82), 0.0, 0.32, 0),
    "Graphite": ((0.055, 0.06, 0.07), 0.6, 0.42, 0),
    "Metal": ((0.55, 0.56, 0.58), 1.0, 0.3, 0),
    "Facade": ((0.05, 0.09, 0.12), 0.3, 0.08, 0),
    "GlassClear": ((0.5, 0.65, 0.7), 0.0, 0.05, 0),
    "LightWarm": ((1.0, 0.72, 0.42), 0.0, 0.5, 4),
    "LightCool": ((0.35, 0.8, 1.0), 0.0, 0.5, 4),
    "LightAccent": ((1.0, 0.28, 0.08), 0.0, 0.5, 4),
    "Screen": ((0.2, 0.55, 0.9), 0.0, 0.4, 2),
    "Rock": ((0.46, 0.42, 0.36), 0.0, 0.92, 0),
    "Foliage": ((0.10, 0.17, 0.05), 0.0, 0.95, 0),
    "Concrete": ((0.5, 0.48, 0.45), 0.0, 0.8, 0),
    "Crowd": ((1.0, 1.0, 1.0), 0.0, 0.85, 0),   # hue lives in the vertex colour
}


def norm(a):
    a = np.asarray(a, float)
    n = np.linalg.norm(a, axis=-1, keepdims=True)
    return a / np.where(n < 1e-12, 1, n)


def rotz(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1.0]])


def lerp(a, b, t):
    return a + (b - a) * t


def smooth(a, b, x):
    t = min(1, max(0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def interp(x, xs, ys):
    """Monotone-looking smooth interpolation through control points (Catmull-Rom)."""
    xs, ys = np.asarray(xs, float), np.asarray(ys, float)
    m = np.gradient(ys, xs)
    i = int(np.clip(np.searchsorted(xs, x) - 1, 0, len(xs) - 2))
    h = xs[i + 1] - xs[i]
    t = (np.clip(x, xs[0], xs[-1]) - xs[i]) / h
    return ((2 * t**3 - 3 * t**2 + 1) * ys[i] + (t**3 - 2 * t**2 + t) * h * m[i]
            + (-2 * t**3 + 3 * t**2) * ys[i + 1] + (t**3 - t**2) * h * m[i + 1])


# ---------------------------------------------------------------- plan shapes
def ellipse(a, b, k, n=2.0, phase=0.0):
    t = np.arange(k) / k * TAU + phase
    c, s = np.cos(t), np.sin(t)
    return np.stack([a * np.sign(c) * np.abs(c) ** (2 / n), b * np.sign(s) * np.abs(s) ** (2 / n)], 1)


def roundpoly(pts, r, seg=3, maxlen=None):
    """Polygon with filleted corners; long edges optionally subdivided."""
    pts = np.asarray(pts, float)
    n = len(pts)
    rs = r if hasattr(r, "__len__") else [r] * n
    out = []
    for i in range(n):
        p, a, b = pts[i], pts[i - 1], pts[(i + 1) % n]
        da, db = norm(a - p), norm(b - p)
        ang = math.acos(np.clip(np.dot(da, db), -1, 1))
        if rs[i] <= 0 or abs(ang - math.pi) < 1e-3:
            out.append(p)
            continue
        d = rs[i] / math.tan(ang / 2)
        c = p + norm(da + db) * rs[i] / math.sin(ang / 2)
        p0, p1 = p + da * d - c, p + db * d - c
        w = math.acos(np.clip(np.dot(norm(p0), norm(p1)), -1, 1))
        for k in range(seg + 1):
            t = k / seg
            out.append(c + (p0 * math.sin((1 - t) * w) + p1 * math.sin(t * w)) / math.sin(w))
    out = np.array(out)
    if maxlen:
        res = []
        for i in range(len(out)):
            a, b = out[i], out[(i + 1) % len(out)]
            k = max(1, int(math.ceil(np.linalg.norm(b - a) / maxlen)))
            res += [a + (b - a) * t / k for t in range(k)]
        out = np.array(res)
    return out


def plan_normals(p):
    e = norm(np.roll(p, -1, 0) - p)
    area = 0.5 * np.sum(p[:, 0] * np.roll(p[:, 1], -1) - np.roll(p[:, 0], -1) * p[:, 1])
    s = 1 if area > 0 else -1
    en = np.stack([e[:, 1], -e[:, 0]], 1) * s
    pn = np.roll(en, 1, 0)
    m = norm(en + pn)
    return m / np.maximum(0.45, np.sum(m * en, 1, keepdims=True))


def offset(p, d):
    return p + plan_normals(p) * d if abs(d) > 1e-9 else p


def at_z(p, z):
    return np.column_stack([p, np.full(len(p), float(z))])


# ---------------------------------------------------------------- builder
class Geo:
    def __init__(self):
        self.v, self.f, self.m, self.uv = [], [], [], []
        self.tint = {}      # face index -> linear RGB multiplied into the baked AO
        self.soft = []      # (first vertex, count, centre, radius) of shrubs that want spherical normals
        self.n = 0

    def add(self, verts, faces, mats, uvs, inside=None):
        V = np.asarray(verts, float)
        c = V.mean(0) if inside is None else np.asarray(inside, float)
        vol = 0.0
        for f in faces:
            a = V[f[0]] - c
            for k in range(1, len(f) - 1):
                b, d = V[f[k]] - c, V[f[k + 1]] - c
                vol += (a[0] * (b[1] * d[2] - b[2] * d[1]) + a[1] * (b[2] * d[0] - b[0] * d[2])
                        + a[2] * (b[0] * d[1] - b[1] * d[0]))
        flip = vol < 0
        base = self.n
        for f, m, u in zip(faces, mats, uvs):
            if m is None:
                continue
            f = [base + i for i in f]
            if flip:
                f = f[::-1]
                u = u[::-1] if u is not None else None
            self.f.append(f)
            self.m.append(m)
            self.uv.append(u)
        self.v.append(V)
        self.n += len(V)

    def loft(self, rings, mat, closed=True, loop=False, caps=None, inside=None, uref=0, screen=False):
        """rings (R,N,3). mat: name or f(i_ring, j_side). caps: name or (first, last)."""
        P = np.asarray(rings, float)
        R, N = P.shape[:2]
        nj = N if closed else N - 1
        ref = P[uref]
        d = np.linalg.norm(np.roll(ref, -1, 0) - ref, axis=1)
        u = np.concatenate([[0], np.cumsum(d)])
        faces, mats, uvs = [], [], []
        for i in range(R if loop else R - 1):
            i2 = (i + 1) % R
            for j in range(nj):
                j2 = (j + 1) % N
                m = mat if (mat is None or isinstance(mat, str)) else mat(i, j)
                faces.append([i * N + j, i * N + j2, i2 * N + j2, i2 * N + j])
                mats.append(m)
                if screen:
                    a, b, c, e = j / nj, (j + 1) / nj, i / (R - 1), (i + 1) / (R - 1)
                    uvs.append([(a, c), (b, c), (b, e), (a, e)])
                elif m == "Facade":
                    uvs.append([(u[j], P[i, j, 2]), (u[j + 1], P[i, j2, 2]),
                                (u[j + 1], P[i2, j2, 2]), (u[j], P[i2, j, 2])])
                else:
                    uvs.append(None)
        if caps:
            c0, c1 = (caps, caps) if isinstance(caps, str) else caps
            faces += [list(range(N))[::-1], [(R - 1) * N + j for j in range(N)]]
            mats += [c0, c1]
            uvs += [None, None]
        self.add(P.reshape(-1, 3), faces, mats, uvs, inside)

    def band(self, plan, prof, mat, z=0, loop=True, caps=None, xf=None):
        """Extrude a profile [(offset, z)] around a plan. loop=True gives a closed slab ring."""
        rings = [at_z(offset(plan, o), z + h) for o, h in prof]
        if xf:
            rings = [xf(r) for r in rings]
        mt = mat if isinstance(mat, str) else (lambda i, j: mat[i % len(mat)])
        self.loft(rings, mt, loop=loop, caps=caps)

    def sweep(self, path, prof, mat, up=(0, 0, 1), scale=None, caps=None, loop=False):
        """prof (k,2) in (side, up) space swept along path."""
        path = np.asarray(path, float)
        n = len(path)
        t = np.roll(path, -1, 0) - np.roll(path, 1, 0) if loop else np.gradient(path, axis=0)
        t = norm(t)
        U = np.broadcast_to(np.asarray(up, float), (n, 3))
        side = norm(np.cross(t, U))
        U = np.cross(side, t)
        prof = np.asarray(prof, float)
        s = np.ones((n, 2)) if scale is None else np.asarray(scale, float).reshape(n, -1) * np.ones((1, 2))
        rings = [path[i] + side[i] * prof[:, :1] * s[i, 0] + U[i] * prof[:, 1:2] * s[i, 1] for i in range(n)]
        self.loft(rings, mat, loop=loop, caps=caps)

    def rib(self, path, out, w, d, mat, sink=0.25, taper=0.7, caps=None, loop=False, scale=None):
        """Protruding fin hugging a surface; the buried inner face is never built."""
        prof = [(-w / 2, -sink), (w / 2, -sink), (w / 2 * taper, d), (-w / 2 * taper, d)]
        self.sweep(path, prof, lambda i, j: None if j == 0 else (mat if isinstance(mat, str) else mat(i, j)),
                   up=out, caps=caps, loop=loop, scale=scale)

    def tube(self, path, r, k, mat, up=(0, 0, 1), caps=None, scale=None, loop=False):
        a = np.arange(k) / k * TAU + TAU / k / 2
        self.sweep(path, np.stack([np.cos(a), np.sin(a)], 1) * r, mat, up, scale, caps, loop)

    def beam(self, a, b, w, h, mat, up=(0, 0, 1), caps=None):
        self.sweep([a, b], [(-w / 2, -h / 2), (w / 2, -h / 2), (w / 2, h / 2), (-w / 2, h / 2)], mat, up, caps=caps)

    def box(self, c, s, mat, ch=0.0, M=None, top=None, skip_bottom=False, tt=1.0):
        """Box centred on c; ch chamfers the vertical edges, tt tapers the top."""
        x, y, z = s[0] / 2, s[1] / 2, s[2] / 2
        if ch:
            q = [(x, -y + ch), (x, y - ch), (x - ch, y), (-x + ch, y), (-x, y - ch), (-x, -y + ch), (-x + ch, -y), (x - ch, -y)]
        else:
            q = [(x, -y), (x, y), (-x, y), (-x, -y)]
        q = np.array(q)
        r = np.stack([at_z(q, -z), at_z(q * tt, z)])
        if M is not None:
            r = r @ np.asarray(M).T
        self.loft(r + np.asarray(c, float), mat, caps=(None if skip_bottom else (top or mat), top or mat))

    def prism(self, poly, axis, a, b, mat, caps=True):
        """Extrude a 2D polygon along x (y,z), y (x,z) or z (x,y)."""
        def f(w):
            return [{"x": (w, p[0], p[1]), "y": (p[0], w, p[1]), "z": (p[0], p[1], w)}[axis] for p in poly]
        cm = None if not caps else (caps if isinstance(caps, str) else (mat if isinstance(mat, str) else "Graphite"))
        self.loft([f(a), f(b)], mat, caps=cm)

    def merge(self, other, M=None, t=(0, 0, 0)):
        """Append another builder transformed by a proper rotation M and offset t."""
        V = np.concatenate(other.v)
        if M is not None:
            V = V @ np.asarray(M).T
        b = self.n
        self.tint.update({i + len(self.f): c for i, c in other.tint.items()})
        R = np.eye(3) if M is None else np.asarray(M)
        self.soft += [(i + b, k, R @ np.asarray(c) + np.asarray(t, float), r) for i, k, c, r in other.soft]
        self.v.append(V + np.asarray(t, float))
        self.f += [[i + b for i in f] for f in other.f]
        self.m += other.m
        self.uv += other.uv
        self.n += len(V)

    def blob(self, c, r, mat, rng, flat=0.75, k=6):
        """Tree crown or shrub: jittered dome with an off-centre apex, 3k triangles."""
        a = (np.arange(k) + rng.uniform(0, 1)) / k * TAU
        lo = r * rng.uniform(.62, .95, k)
        hi = r * rng.uniform(.78, 1.22, k)
        a2 = a + rng.uniform(-.25, .25, k) + .3
        h = r * flat
        V = [(c[0] + math.cos(t) * q, c[1] + math.sin(t) * q, c[2] - .35 * h) for t, q in zip(a, lo)]
        V += [(c[0] + math.cos(t) * q, c[1] + math.sin(t) * q, c[2] + h * e) for t, q, e in zip(a2, hi, rng.uniform(.25, .62, k))]
        V.append((c[0] + rng.uniform(-.25, .25) * r, c[1] + rng.uniform(-.25, .25) * r, c[2] + h * rng.uniform(1.0, 1.3)))
        F = [[i, (i + 1) % k, k + (i + 1) % k, k + i] for i in range(k)] + [[k + i, k + (i + 1) % k, 2 * k] for i in range(k)]
        self.soft.append((self.n, len(V), np.array([c[0], c[1], c[2] - .1 * h]), r))
        self.add(V, F, [mat] * len(F), [None] * len(F), inside=(c[0], c[1], c[2]))


# ---------------------------------------------------------------- AO + output
def fib_dirs(n):
    i = np.arange(n) + 0.5
    phi = np.arccos(1 - 2 * i / n)
    th = math.pi * (1 + 5 ** 0.5) * i
    return np.stack([np.cos(th) * np.sin(phi), np.sin(th) * np.sin(phi), np.cos(phi)], 1)


def bake_ao(me, dist, rays, per_vertex, occluders, copies, floor):
    nv, nl, np_ = len(me.vertices), len(me.loops), len(me.polygons)
    co = np.empty(nv * 3, np.float32); me.vertices.foreach_get("co", co); co = co.reshape(-1, 3)
    polys = [tuple(p.vertices) for p in me.polygons]
    allv, allp = [co], list(polys)
    base = nv
    for off in copies:
        allv.append(co + np.asarray(off, np.float32))
        allp += [tuple(i + base for i in p) for p in polys]
        base += nv
    for quad in occluders:
        allv.append(np.asarray(quad, np.float32))
        allp.append(tuple(range(base, base + len(quad))))
        base += len(quad)
    # GlassClear barely occludes, so it is left out of the BVH.
    clear = {i for i, m in enumerate(me.materials) if m.name == "GlassClear"}
    if clear:
        flags = [p.material_index in clear for p in me.polygons]
        k = 1 + len(copies)
        keep = [not flags[i % np_] if i < np_ * k else True for i in range(len(allp))]
        allp = [p for p, q in zip(allp, keep) if q]
    bvh = BVHTree.FromPolygons(np.concatenate(allv).tolist(), allp, epsilon=0.0)

    lv = np.empty(nl, np.int32); me.loops.foreach_get("vertex_index", lv)
    ln = np.empty(nl * 3, np.float32); me.corner_normals.foreach_get("vector", ln); ln = ln.reshape(-1, 3)
    pc = np.empty(np_ * 3, np.float32); me.polygons.foreach_get("center", pc); pc = pc.reshape(-1, 3)
    pn = np.empty(np_ * 3, np.float32); me.polygons.foreach_get("normal", pn); pn = pn.reshape(-1, 3)
    pt = np.empty(np_, np.int32); me.polygons.foreach_get("loop_total", pt)
    pm = np.empty(np_, np.int32); me.polygons.foreach_get("material_index", pm)
    lp = np.repeat(np.arange(np_), pt)

    key = np.column_stack([lv, np.round(ln * 12).astype(np.int32)]) if not per_vertex else lv[:, None]
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    inv = inv.ravel()
    if per_vertex:
        order = first
    else:
        order = np.arange(nl)
    P = co[lv[order]]
    C = pc[lp[order]]
    d = C - P
    L = np.linalg.norm(d, axis=1, keepdims=True) + 1e-9
    P = P + d / L * np.minimum(0.18 * L, dist * 0.06) if not per_vertex else P
    N = ln[order]
    P = P + N * dist * 0.0015 + pn[lp[order]] * dist * 0.0015
    dirs = fib_dirs(rays)
    W = N @ dirs.T
    W2 = pn[lp[order]] @ dirs.T
    W = np.where((W > 0.03) & (W2 > 0.01), W, 0)
    dl = dirs.tolist()
    vis = np.empty(len(order))
    cast = bvh.ray_cast
    for i, p in enumerate(P.tolist()):
        w = W[i]
        idx = np.nonzero(w)[0]
        tot = occ = 0.0
        for k in idx.tolist():
            q = w[k]
            tot += q
            h = cast(p, dl[k], dist)
            if h[3] is not None:
                occ += q * (1 - (h[3] / dist) ** 0.8)
        vis[i] = 1 - occ / tot if tot else 1
    if per_vertex:
        ao = vis[inv]
    else:
        s = np.bincount(inv, vis); c = np.bincount(inv)
        ao = (s / c)[inv]
    ao = floor + (1 - floor) * np.clip(ao, 0, 1) ** 1.25
    lit = np.array([m.name in LIGHTS for m in me.materials])
    ao[lit[pm[lp]]] = 1
    return ao


def material(name):
    m = bpy.data.materials.get(name)
    if m:
        return m
    col, metal, rough, emit = MATERIALS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*col, 1)
    b.inputs["Metallic"].default_value = metal
    b.inputs["Roughness"].default_value = rough
    if emit:
        b.inputs["Emission Color"].default_value = (*col, 1)
        b.inputs["Emission Strength"].default_value = emit
    m.use_backface_culling = True
    return m


def finish(name, g, ao=8.0, rays=48, angle=32, per_vertex=False, occluders=(), copies=(), floor=0.28,
           normals=None, shade=None, ao_fine=None):
    """normals: per-vertex override (NaN rows keep the mesh normal). shade: per-vertex AO multiplier.
    ao_fine: radius of a second, tighter AO bake multiplied into the first."""
    V = np.concatenate(g.v)
    if g.soft:
        normals = np.full_like(V, np.nan) if normals is None else normals
        shade = np.ones(len(V)) if shade is None else shade
        for i, k, c, r in g.soft:
            q = V[i:i + k] - c
            normals[i:i + k] = norm(q / r + [0, 0, .25])
            shade[i:i + k] = .5 + .5 * np.clip(.35 + q[:, 2] / r, 0, 1)
    me = bpy.data.meshes.new(name)
    used = sorted(set(g.m), key=list(MATERIALS).index)
    for m in used:
        me.materials.append(material(m))
    remap, faces, mats, uvs, tint = {}, [], [], [], []
    for fi, (f, m, u) in enumerate(zip(g.f, g.m, g.uv)):
        # Lofts that pinch to a point leave repeated corners; drop them.
        pts = [tuple(np.round(V[i], 5)) for i in f] if len(f) <= 4 else None
        if pts and len(set(pts)) < len(pts):
            keep = [k for k in range(len(f)) if pts[k] != pts[k - 1]]
            if len(keep) < 3:
                continue
            f = [f[k] for k in keep]
            u = [u[k] for k in keep] if u is not None else None
        faces.append([remap.setdefault(i, len(remap)) for i in f])
        mats.append(used.index(m))
        uvs.append(u)
        tint.append(g.tint.get(fi, (1, 1, 1)))
    idx = np.fromiter(remap.keys(), int, len(remap))
    V = V[idx]
    me.from_pydata(V.tolist(), [], faces)
    if me.validate(clean_customdata=False):
        raise RuntimeError(f"{name}: invalid topology")
    me.polygons.foreach_set("material_index", mats)

    bm = bmesh.new(); bm.from_mesh(me)
    lim = math.radians(angle)
    green = used.index("Foliage") if "Foliage" in used else None
    bm.faces.index_update()
    for f in bm.faces:
        f.smooth = True
    for e in bm.edges:
        leafy = green is not None and all(mats[f.index] == green for f in e.link_faces)
        e.smooth = len(e.link_faces) == 2 and (leafy or e.calc_face_angle(4) < lim)
    bm.to_mesh(me); bm.free()
    me.update()
    if normals is not None:
        lv = np.empty(len(me.loops), np.int32); me.loops.foreach_get("vertex_index", lv)
        cn = np.empty(len(me.loops) * 3, np.float32); me.corner_normals.foreach_get("vector", cn); cn = cn.reshape(-1, 3)
        nn = np.asarray(normals)[idx][lv]
        # Only faces of that material take the override, never the cliff they touch.
        cn = np.where(np.isnan(nn), cn, nn)
        me.normals_split_custom_set(cn.tolist())

    # Non-architectural surfaces get box-projected metre UVs so detail maps can be used.
    pn = np.empty(len(faces) * 3, np.float32); me.polygons.foreach_get("normal", pn); pn = pn.reshape(-1, 3)
    if name.startswith("rock"):
        pass
    else:
        uvl = me.uv_layers.new(name="UVMap")
        flat = np.empty((len(me.loops), 2), np.float32)
        k = 0
        for f, u, n in zip(faces, uvs, pn):
            if u is None:
                a = int(np.argmax(np.abs(n)))
                p = V[f]
                u = p[:, 1:3] if a == 0 else (p[:, [0, 2]] if a == 1 else p[:, 0:2])
            flat[k:k + len(f)] = u
            k += len(f)
        uvl.data.foreach_set("uv", flat.ravel())

    a = bake_ao(me, ao, rays, per_vertex, occluders, copies, floor)
    if ao_fine:
        a = a ** .8 * bake_ao(me, ao_fine, rays, per_vertex, occluders, copies, .4) ** .8
    if shade is not None:
        lv = np.empty(len(me.loops), np.int32); me.loops.foreach_get("vertex_index", lv)
        a = a * np.asarray(shade)[idx][lv]
    a = np.clip(a, min(floor, .2), 1)
    col = me.color_attributes.new("Color", "FLOAT_COLOR", "CORNER")
    a = np.round(a * 255) / 255
    rgb = np.repeat(np.array(tint, np.float32), [len(f) for f in faces], axis=0) * a[:, None]
    col.data.foreach_set("color", np.column_stack([rgb, np.ones_like(a)]).astype(np.float32).ravel())
    me.color_attributes.active_color = col
    me.color_attributes.render_color_index = 0
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    me.calc_loop_triangles()
    ob["tris"] = len(me.loop_triangles)
    lo, hi = V.min(0), V.max(0)
    print(f"[kit] {name:11s} tris={ob['tris']:6d} min=({lo[0]:.1f},{lo[1]:.1f},{lo[2]:.1f}) "
          f"max=({hi[0]:.1f},{hi[1]:.1f},{hi[2]:.1f}) ao[{a.min():.2f},{a.mean():.2f}]", flush=True)
    return ob
