"""Karst sea stacks: signed-distance fields -> OpenVDB meshing -> decimation."""
import math
import bpy
import numpy as np
import openvdb
from mathutils.kdtree import KDTree
from wk_core import Geo, finish, norm


class Noise:
    """Tiled gradient noise on a 64^3 lattice, vectorised."""
    def __init__(self, seed):
        r = np.random.default_rng(seed)
        g = r.normal(size=(64, 64, 64, 3))
        self.g = (g / np.linalg.norm(g, axis=-1, keepdims=True)).astype(np.float32)

    def __call__(self, x, y, z):
        x, y, z = np.broadcast_arrays(x, y, z)
        xi, yi, zi = np.floor(x).astype(np.int32), np.floor(y).astype(np.int32), np.floor(z).astype(np.int32)
        fx, fy, fz = (x - xi).astype(np.float32), (y - yi).astype(np.float32), (z - zi).astype(np.float32)
        ux, uy, uz = (f * f * f * (f * (f * 6 - 15) + 10) for f in (fx, fy, fz))
        out = 0
        for a in (0, 1):
            wx = ux if a else 1 - ux
            for b in (0, 1):
                wy = uy if b else 1 - uy
                for c in (0, 1):
                    wz = uz if c else 1 - uz
                    g = self.g[(xi + a) & 63, (yi + b) & 63, (zi + c) & 63]
                    out = out + wx * wy * wz * (g[..., 0] * (fx - a) + g[..., 1] * (fy - b) + g[..., 2] * (fz - c))
        return out * 1.6


def blocks(x, y, z, sx, sy, sz, seed):
    """Voronoi cells in stretched space: per-cell random value and distance to the border."""
    r = np.random.default_rng(seed).random((32, 32, 32, 4)).astype(np.float32)
    p = [x / sx, y / sy, z / sz]
    i = [np.floor(a).astype(np.int32) for a in p]
    fr = [(a - b).astype(np.float32) for a, b in zip(p, i)]
    f1 = np.full(x.shape, 9.0, np.float32); f2 = f1.copy(); val = np.zeros(x.shape, np.float32)
    for a in (-1, 0, 1):
        for b in (-1, 0, 1):
            for c in (-1, 0, 1):
                g = r[(i[0] + a) & 31, (i[1] + b) & 31, (i[2] + c) & 31]
                q = np.sqrt((a + g[:, 0] - fr[0]) ** 2 + (b + g[:, 1] - fr[1]) ** 2 + (c + g[:, 2] - fr[2]) ** 2)
                m = q < f1
                f2 = np.where(m, f1, np.minimum(f2, q)); val = np.where(m, g[:, 3], val); f1 = np.where(m, q, f1)
    return val, f2 - f1


def smin(a, b, k):
    h = np.clip(0.5 + 0.5 * (b - a) / k, 0, 1)
    return b * (1 - h) + a * h - k * h * (1 - h)


def mesh_sdf(d, origin, h, target, name):
    """Mesh a dense SDF array and decimate to roughly `target` triangles."""
    grid = openvdb.FloatGrid(float(4 * h))
    grid.copyFromArray(np.clip(d, -4 * h, 4 * h).astype(np.float32))
    pts, tris, quads = grid.convertToPolygons(0.0, 0.0)
    pts = pts * h + np.asarray(origin)
    me = bpy.data.meshes.new(name)
    q = np.concatenate([quads[:, [0, 1, 2]], quads[:, [0, 2, 3]], tris]).astype(np.int64)
    # Winding is decided by signed volume, not by the mesher's convention.
    P = pts[q] - pts.mean(0)
    if np.einsum("ij,ij->", P[:, 0], np.cross(P[:, 1], P[:, 2])) < 0:
        q = q[:, ::-1]
    me.from_pydata(pts.tolist(), [], q.tolist())
    me.validate()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    n = 2 * len(quads) + len(tris)
    if n > target:
        mod = ob.modifiers.new("d", "DECIMATE")
        mod.ratio = target / n
    dg = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(dg)
    m2 = ev.to_mesh()
    V = np.array([v.co for v in m2.vertices])
    F = [list(p.vertices) for p in m2.polygons]
    ev.to_mesh_clear()
    bpy.data.objects.remove(ob)
    bpy.data.meshes.remove(me)
    return V, F


def blur(a):
    for ax in range(3):
        n = a.shape[ax]
        i = np.arange(n)
        a = .68 * a + .16 * (np.take(a, np.maximum(i - 1, 0), ax) + np.take(a, np.minimum(i + 1, n - 1), ax))
    return a


def resample(a, step):
    """Linear resample of a 3D array at a coarser spacing."""
    for ax in range(3):
        n = a.shape[ax]
        t = np.arange(0, n - 1, step)
        i = t.astype(int)
        f = (t - i).astype(np.float32).reshape([-1 if k == ax else 1 for k in range(3)])
        a = np.take(a, i, ax) * (1 - f) + np.take(a, i + 1, ax) * f
    return a


def keep_large(V, F, minfaces=60):
    """Drop floating crumbs left over from noise."""
    parent = list(range(len(V)))

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a
    for f in F:
        r = find(f[0])
        for i in f[1:]:
            parent[find(i)] = r
    roots = [find(f[0]) for f in F]
    cnt = {}
    for r in roots:
        cnt[r] = cnt.get(r, 0) + 1
    return [f for f, r in zip(F, roots) if cnt[r] >= minfaces]


def rock(name, seed, pillars, h, rock_tris, leaf_tris, arch=None, flute=1.0, sea=6.0, tree=1.0):
    """pillars: (x, y, radius, height, squash, angle, taper)."""
    rng = np.random.default_rng(seed)
    nz = Noise(seed)
    ext = 16
    x0 = min(p[0] - p[2] * 1.35 for p in pillars) - ext
    x1 = max(p[0] + p[2] * 1.35 for p in pillars) + ext
    y0 = min(p[1] - p[2] * 1.35 for p in pillars) - ext
    y1 = max(p[1] + p[2] * 1.35 for p in pillars) + ext
    z1 = max(p[3] for p in pillars) + 24
    z0 = -14.0
    X = np.arange(x0, x1, h, dtype=np.float32)[:, None, None]
    Y = np.arange(y0, y1, h, dtype=np.float32)[None, :, None]
    Z = np.arange(z0, z1, h, dtype=np.float32)[None, None, :]
    H = z1 - 24

    # Domain warp makes footprints irregular and lets walls lean and overhang.
    wx = 13 * nz(X / 55, Y / 55, Z / 95) + 5 * nz(X / 22 + 7, Y / 22, Z / 38)
    wy = 13 * nz(X / 55 + 19, Y / 55, Z / 95 + 5) + 5 * nz(X / 22, Y / 22 + 31, Z / 38)
    Xw, Yw = X + wx, Y + wy
    d = None
    for (px, py, r, hh, sq, ang, tp) in pillars:
        c, s = math.cos(ang), math.sin(ang)
        u = (Xw - px) * c + (Yw - py) * s
        v = (-(Xw - px) * s + (Yw - py) * c) / sq
        t = np.clip(Z / hh, 0, 1.2)
        # Sheer through the middle, a slight belly, shoulders rounding off near the top.
        rad = r * (1 - tp * t + 0.10 * np.sin(t * 5.2 + px)) * np.sqrt(np.clip(1.02 - np.clip((t - 0.80) / 0.24, 0, 1) ** 2.2, 0.0004, 1))
        q = np.sqrt(u * u + v * v)
        dd = np.maximum((q - rad) * min(1, sq + .15), (Z - hh) * 0.8)
        d = dd if d is None else smin(d, dd, 7.0)
    # All detail is evaluated only in a shell round the surface; the rest of the grid is far from it.
    near = np.abs(d) < 15
    full = d.astype(np.float32)
    shp = d.shape
    d = full[near]
    x, y, z = (np.broadcast_to(a, shp)[near] for a in (X, Y, Z))
    # Bedding: irregular strata, each stepped in or out, with a dark parting line eroded between beds.
    zz = z + 0.06 * x - 0.045 * y + 5 * nz(x / 38, y / 38, z / 60 + 3)
    edges = [-30.0]
    while edges[-1] < H + 40:
        edges.append(edges[-1] + rng.choice([3.6, 5, 7, 11, 17, 24]) * rng.uniform(.85, 1.2))
    edges = np.array(edges)
    b = np.clip(np.searchsorted(edges, zz) - 1, 0, len(edges) - 2)
    step = rng.choice([-1, 1], len(edges)) * rng.uniform(1.0, 3.6, len(edges))
    f = (zz - edges[b]) / (edges[b + 1] - edges[b])
    brk = np.clip(nz(x / 27, y / 27 + 9, z / 55) * 1.6 + .75, .15, 1)
    d = d + step[b] * brk + 1.5 * (0.5 - f) * brk
    gap = np.minimum(zz - edges[b], edges[b + 1] - zz)
    d = d + 3.4 * np.exp(-(gap / (1.15 * h)) ** 2) * brk
    # Vertical fluting: sharp-edged solution channels, nearly constant in height.
    fw = 3.0 * nz(x / 16, y / 16, z / 45 + 11)
    for fr, amp, zs in ((17.0, 6.0, 130.0), (8.0, 4.0, 90.0), (4.9 * h ** .5, 2.3, 60.0)):
        n = nz((x + fw) / fr, (y + fw) / fr, z / zs + fr)
        d = d + flute * amp * (np.clip(1 - np.abs(n) * 3.8, 0, 1) ** 1.3 - 0.2)
    # Joint blocks: tall Voronoi cells pushed in or out, cracked along their borders.
    r1, crack = blocks(x + 2 * nz(x / 8, y / 8, z / 12), y + 2 * nz(x / 8 + 5, y / 8, z / 12), z, 8.5, 8.5, 17.0, seed)
    d = d + 2.7 * (r1 - 0.5) + 1.3 * np.clip(1 - crack / 0.13, 0, 1)
    r2, _ = blocks(x, y, z, 3.9, 3.9, 6.5, seed + 50)
    d = d + 1.2 * (r2 - 0.5)
    full[near] = d
    d = full
    # Wave-cut notch at the waterline.
    d = d + sea * np.exp(-((Z - 2.5) / 5.0) ** 2) * (0.75 + 0.8 * nz(X / 20, Y / 20, Z * 0 + 2))
    if arch:
        ax, az, aw, ah, dirx = arch
        c, s = math.cos(dirx), math.sin(dirx)
        a = (X - ax) * c + Y * s + 0.35 * wx
        up = np.where(Z > az, (Z - az) / ah, (Z - az) / (az + 30.0) * 0.35)
        hole = (np.sqrt((a / aw) ** 2 + up ** 2) - 1) * aw * 0.8 + 3.0 * nz(X / 12, Y / 12, Z / 12 + 1.7)
        d = np.maximum(d, -hole)
    d = np.maximum(d, z0 + 2 - Z)
    d = blur(d.astype(np.float32))      # features thinner than the decimated mesh would only leave shards
    V, F = mesh_sdf(d, (x0, y0, z0), h, rock_tris, name)
    F = keep_large(V, F)

    # Trees: scatter crown spheres on flat ground found in the SDF, then mesh them as one canopy.
    inside = d < 0
    top = inside[:, :, :-1] & ~inside[:, :, 1:]
    gz = d[:, :, 2:] - d[:, :, :-2]
    gx = np.zeros_like(d); gx[1:-1] = d[2:] - d[:-2]
    gy = np.zeros_like(d); gy[:, 1:-1] = d[:, 2:] - d[:, :-2]
    up = np.zeros_like(d); up[:, :, 1:-1] = gz
    slope = up / (np.sqrt(gx * gx + gy * gy + up * up) + 1e-6)
    ix, iy, iz = np.nonzero(top & (slope[:, :, :-1] > 0.42))
    pz = z0 + iz * h
    ok = pz > 16
    ix, iy, iz, pz = ix[ok], iy[ok], iz[ok], pz[ok]
    px, py = x0 + ix * h, y0 + iy * h
    mask = nz(px / 19, py / 19, pz / 25 + 21) + 0.30 * (pz / H) + 0.25 * (slope[ix, iy, iz] > 0.72)
    sl = slope[ix, iy, iz]
    pick = np.nonzero(((mask > -0.42) & (sl > .68)) | ((mask > -.02) & (sl > .55)) | (mask > .14))[0]
    pick = pick[np.argsort(-(mask[pick] + rng.uniform(0, .45, len(pick))))]
    # Clumps 2 to 8 m across, overlapping: mostly small, a few emergent trees on level ground.
    taken, crowns = {}, []
    sc = h ** .75 * tree
    for i in pick:
        flat_ = slope[ix[i], iy[i], iz[i]]
        r = (1.35 + 1.1 * rng.random() ** 1.5 + (1.7 * rng.random() ** 2.5 if flat_ > .72 else 0)) * sc
        key = (int(px[i] // 5), int(py[i] // 5), int(pz[i] // 5))
        clash = False
        for a in (-1, 0, 1):
            for b in (-1, 0, 1):
                for c in (-1, 0, 1):
                    for q in taken.get((key[0] + a, key[1] + b, key[2] + c), ()):
                        if (q[0] - px[i]) ** 2 + (q[1] - py[i]) ** 2 + (q[2] - pz[i]) ** 2 < (0.53 * (q[3] + r)) ** 2:
                            clash = True
        if clash:
            continue
        taken.setdefault(key, []).append((px[i], py[i], pz[i], r))
        crowns.append((px[i], py[i], pz[i] + r * rng.uniform(.0, .45), r, rng.uniform(.7, 1.05)))
        if flat_ < .85 and rng.random() < .16:        # drapes hanging off the lip
            gg = np.array([gx[ix[i], iy[i], iz[i]], gy[ix[i], iy[i], iz[i]]])
            gg = gg / (np.linalg.norm(gg) + 1e-6)
            rr, cx, cy, cz = max(min(r, 1.9 * sc) * .9, 1.35 * sc), px[i], py[i], pz[i]
            for k in range(rng.integers(3, 8)):
                cz -= rr * 1.25
                j = [int((c - o) / h) for c, o in ((cx, x0), (cy, y0), (cz, z0))]
                if j[2] < 3:
                    break
                # Follow the cliff: step along the field gradient back onto the surface.
                w = d[min(max(j[0], 0), d.shape[0] - 1), min(max(j[1], 0), d.shape[1] - 1), j[2]]
                if abs(w) > 7:
                    break
                cx -= gg[0] * (w - .2 * rr); cy -= gg[1] * (w - .2 * rr)
                crowns.append((cx, cy, cz, rr, 1.45))
                rr *= rng.uniform(.84, .97)
        if len(crowns) >= 3500:
            break
    # Lone balls on a bare wall look like peas; keep a few, lose the rest. Then break every
    # crown up with smaller lobes so no clump is a clean sphere.
    A = np.array(crowns)
    near_n = np.array([np.sum(np.linalg.norm(A[:, :3] - a[:3], axis=1) < 1.5 * (a[3] + A[:, 3])) - 1 for a in A])
    crowns = [c for c, k in zip(crowns, near_n) if k >= 3 or rng.random() < .12]
    lobes = []
    for (cx, cy, cz, r, fl) in crowns:
        for _ in range(rng.integers(3, 6)):
            v = norm(rng.normal(size=3) + [0, 0, .35])
            q = r * rng.uniform(.42, .68)
            lobes.append((cx + v[0] * r * .78, cy + v[1] * r * .78, cz + v[2] * r * fl * .72, q, rng.uniform(.7, 1.1)))
    crowns = [(x, y, z, r * .86, fl) for x, y, z, r, fl in crowns] + lobes
    used = np.unique(np.array(F))      # only cliff that survived the crumb filter can carry plants
    kv = KDTree(len(used))
    for i in used:
        kv.insert(V[i], int(i))
    kv.balance()
    crowns = [c for c in crowns if kv.find(c[:3])[2] < c[3] + 1.5 * h]      # nothing floats

    # One closed canopy: union of the crowns as an SDF, meshed at whatever voxel size meets the budget.
    leaf = np.full(d.shape, 9.0, np.float32)
    ax, ay, az_ = X[:, 0, 0], Y[0, :, 0], Z[0, 0, :]
    for (cx, cy, cz, r, fl) in crowns:
        R = r * max(1, fl) * 1.3 + 2 * h
        sl = tuple(slice(max(0, int((c - R - o) / h)), int((c + R - o) / h) + 1) for c, o in ((cx, x0), (cy, y0), (cz, z0)))
        q = np.sqrt((ax[sl[0]][:, None, None] - cx) ** 2 + (ay[sl[1]][None, :, None] - cy) ** 2
                    + ((az_[sl[2]][None, None, :] - cz) / fl) ** 2) - r
        leaf[sl] = np.minimum(leaf[sl], q)
    leaf = np.maximum(leaf, -(d + 1.6))   # only a thin skirt sinks into the cliff
    lo_, hi_, hl, best = h * .7, h * 5, h * 1.7, None
    for _ in range(7):      # bisect the voxel size onto the triangle budget
        LV, LF = mesh_sdf(resample(leaf, hl / h), (x0, y0, z0), hl, 10 ** 9, name + "_leaf")
        # The underside of the canopy is buried in the cliff; nobody can see it.
        fc = LV[np.array(LF)].mean(1)
        ci = np.clip(((fc - [x0, y0, z0]) / h).astype(int), 0, np.array(d.shape) - 1)
        LF = [f for f, w in zip(LF, d[ci[:, 0], ci[:, 1], ci[:, 2]]) if w > -.35]
        LF = keep_large(LV, LF, 26)
        if len(LF) <= leaf_tris:
            best, hi_ = (LV, LF, hl), hl
            if len(LF) > .93 * leaf_tris:
                break
        else:
            lo_ = hl
        hl = (lo_ + hi_) / 2
    LV, LF, hl = best
    print(f"[kit]   {name} canopy: {len(crowns)} crowns, voxel {hl:.2f} m, {len(LF)} tris")

    # The mesher rounds everything off, so snap each vertex back onto the crown that owns it.
    # Normals are that crown's own (spherical), and the seams between crowns are darkened.
    kd = KDTree(len(crowns))
    for i, c in enumerate(crowns):
        kd.insert(c[:3], i)
    kd.balance()
    C = np.array(crowns)
    leaf_n, leaf_s = np.zeros_like(LV), np.ones(len(LV))
    j1, j2 = nz(LV[:, 0] / 1.7, LV[:, 1] / 1.7, LV[:, 2] / 1.7), nz(LV[:, 0] / 1.7 + 9, LV[:, 1] / 1.7, LV[:, 2] / 1.7)
    for i, p in enumerate(LV):
        k = [j for _, j, _ in kd.find_n(p, 14)]
        q = p - C[k, :3]
        s = np.sqrt(q[:, 0] ** 2 + q[:, 1] ** 2 + (q[:, 2] / C[k, 4]) ** 2) - C[k, 3]
        o = np.argsort(s)
        a, r, fl = q[o[0]], C[k[o[0]], 3], C[k[o[0]], 4]
        n = norm(a / [1, 1, fl * fl])
        LV[i] = p - n * np.clip(s[o[0]], -.7 * hl, .7 * hl) + n * j1[i] * .45 * r ** .5
        leaf_n[i] = n + [j2[i] * .6, j1[i] * .6, .2 + .3 * j2[i]]
        seam = min(1, (s[o[1]] - s[o[0]]) / (.5 * r)) if len(o) > 1 else 1
        leaf_s[i] = (.40 + .60 * seam ** .8) * (.62 + .38 * min(1, max(0, .6 + .7 * a[2] / (r * fl))))
    # Keep the soft normal on the visible side of its surface.
    T = LV[np.array(LF)]
    fn = np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0])
    vn = np.zeros_like(LV)
    for k in range(3):
        np.add.at(vn, np.array(LF)[:, k], fn)
    leaf_n = norm(norm(leaf_n) + .7 * norm(vn))

    g = Geo()
    P = V[np.array(F)]
    nn = np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0])
    nn /= np.linalg.norm(nn, axis=1, keepdims=True) + 1e-9
    c = P.mean(1)
    green = (nn[:, 2] > 0.60 - 0.28 * (c[:, 2] / H) - 0.35 * nz(c[:, 0] / 9, c[:, 1] / 9, c[:, 2] / 9)) & (c[:, 2] > 11)
    # Turf only where something grows.
    green &= np.array([kd.find(p)[2] for p in c]) < 3.6 * sc
    # A lone green or grey triangle reads as a glitch, so take a majority vote with neighbours.
    vote = np.zeros(len(V)); cnt = np.zeros(len(V))
    Fa = np.array(F)
    for k in range(3):
        np.add.at(vote, Fa[:, k], green); np.add.at(cnt, Fa[:, k], 1)
    vv = vote / np.maximum(cnt, 1)
    green = vv[Fa].mean(1) > 0.5
    # Recentre on the footprint so the origin is the base centre.
    near = V[(V[:, 2] > 5) & (V[:, 2] < 40)]
    cen = np.array([*(near[:, :2].min(0) + near[:, :2].max(0)) / 2, 0])
    g.v = [V - cen, LV - cen]
    g.n = len(V) + len(LV)
    g.f = [list(f) for f in F] + [[i + len(V) for i in f] for f in LF]
    g.m = ["Foliage" if q else "Rock" for q in green] + ["Foliage"] * len(LF)
    g.uv = [None] * len(g.f)
    finish(name, g, ao=20, rays=96, angle=42, per_vertex=True, floor=0.2, ao_fine=4.5,
           normals=np.concatenate([np.full_like(V, np.nan), leaf_n]), shade=np.concatenate([np.ones(len(V)), leaf_s]))


def build(want):
    if want("rock_a"):
        rock("rock_a", 3, [(0, 0, 27, 160, .8, .4, .16), (25, 9, 19, 124, .9, 1.2, .18), (-23, -13, 17, 101, .8, 2, .12),
                           (9, -23, 13, 66, 1, 0, .15)], 1.0, 14600, 17300)
    if want("rock_b"):
        rock("rock_b", 8, [(0, 0, 31, 240, .7, 1.0, .24), (-25, 13, 23, 186, .85, .3, .2), (23, -15, 20, 152, .8, 2.2, .15),
                           (31, 13, 15, 97, .9, .4, .15), (-7, -31, 15, 74, .9, 0, .1)], 1.25, 14600, 17300)
    if want("rock_c"):
        # Two legs joined by a thick lintel; the arch cuts through along Y.
        rock("rock_c", 5, [(-43, 0, 25, 120, .85, .2, .14), (0, 3, 28, 112, .62, .0, .05), (39, -3, 21, 101, .9, 1.0, .14),
                           (61, 7, 13, 56, .9, .3, .2)], 1.0, 14600, 17300, arch=(0, 26, 20, 42, 0.0))
    if want("rock_d"):
        rock("rock_d", 12, [(0, 0, 37, 320, .72, .6, .34), (-29, 21, 29, 258, .8, 1.4, .26), (31, 9, 27, 214, .8, .2, .22),
                            (9, -35, 23, 164, .9, .9, .18), (-39, -17, 19, 124, .9, 0, .15), (51, -21, 15, 84, .9, .3, .15)],
             1.3, 14600, 17300)
