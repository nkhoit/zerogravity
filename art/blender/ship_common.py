"""Geometry kit for the ship generator.

Every visible part is a patch of a parametric surface `surf(u, s) -> xyz`. Hulls are
lofts through rounded-polygon sections; armour, petals, louvres and light strips are
`panel`s, i.e. thick chamfered offsets of a (u, s) region of a hull, so they always
follow the curvature underneath and leave real gaps between each other.
"""
import math
import os

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

ARC = 0.36  # share of a corner's u-range spent on its rounded part


# ---------------------------------------------------------------- interpolation
def makima(x, y, xq):
    x = np.asarray(x, float)
    y = np.asarray(y, float)
    ext = (slice(None),) + (None,) * (y.ndim - 1)
    h = np.diff(x)
    m = np.diff(y, axis=0) / h[ext]
    if len(x) == 2:
        return y[0] + (xq - x[0])[ext] * m[0]
    a = 2 * m[0] - m[1]
    b = 2 * a - m[0]
    c = 2 * m[-1] - m[-2]
    d = 2 * c - m[-1]
    M = np.concatenate([[b], [a], m, [c], [d]])
    w1 = np.abs(M[3:] - M[2:-1]) + np.abs(M[3:] + M[2:-1]) / 2
    w2 = np.abs(M[1:-2] - M[:-3]) + np.abs(M[1:-2] + M[:-3]) / 2
    w = w1 + w2
    flat = w < 1e-12
    w = np.where(flat, 1, w)
    t = np.where(flat, 0, (w1 * M[1:-2] + w2 * M[2:-1]) / w)
    i = np.clip(np.searchsorted(x, xq, side="right") - 1, 0, len(x) - 2)
    hh = h[i][ext]
    q = ((xq - x[i]) / h[i])[ext]
    return (
        (2 * q**3 - 3 * q**2 + 1) * y[i]
        + (q**3 - 2 * q**2 + q) * hh * t[i]
        + (-2 * q**3 + 3 * q**2) * y[i + 1]
        + (q**3 - q**2) * hh * t[i + 1]
    )


# --------------------------------------------------------------------- surfaces
class Surf:
    du = 0.2
    canon = False

    def orient(self, s):
        self.sign = 1.0
        u = np.linspace(0, self.period, 24, endpoint=False) + 0.013
        p = self(u, np.full_like(u, s))
        n = self.normal(u, np.full_like(u, s))
        self.sign = 1.0 if np.mean(np.sum((p - p.mean(0)) * n, -1)) > 0 else -1.0

    def normal(self, u, s):
        e = 2e-3
        lo, hi = self.range
        a = self(u + e, s) - self(u - e, s)
        b = self(u, np.clip(s + e, lo, hi)) - self(u, np.clip(s - e, lo, hi))
        n = np.cross(a, b) * self.sign
        return n / np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-12)


class Loft(Surf):
    """Loft through closed control polygons, corners rounded by r in 0..1."""

    canon = True

    def __init__(self, stations):
        stations = sorted(stations, key=lambda t: t[0])
        self.S = np.array([t[0] for t in stations], float)
        self.D = np.array([t[1] for t in stations], float)
        self.M = self.D.shape[1]
        self.period = self.M
        self.range = (self.S[0], self.S[-1])
        self.orient(self.S.mean())

    def __call__(self, u, s):
        u, s = np.broadcast_arrays(np.asarray(u, float), np.asarray(s, float))
        shape = u.shape
        u = u.ravel()
        su, inv = np.unique(s.ravel(), return_inverse=True)
        C = makima(self.S, self.D, su)[inv.ravel()]
        k = np.floor(u + 0.5).astype(int)
        t = (u - k)[:, None]
        n = np.arange(len(u))
        P = C[n, k % self.M, :3]
        A = (P + C[n, (k - 1) % self.M, :3]) / 2
        B = (P + C[n, (k + 1) % self.M, :3]) / 2
        r = np.clip(C[n, k % self.M, 3], 0.02, 0.97)[:, None]
        a = P + r * (A - P)
        c = P + r * (B - P)
        q = np.clip((t + ARC) / (2 * ARC), 0, 1)
        arc = (1 - q) ** 2 * a + 2 * q * (1 - q) * P + q**2 * c
        lead = A + (a - A) * np.clip((t + 0.5) / (0.5 - ARC), 0, 1)
        tail = c + (B - c) * np.clip((t - ARC) / (0.5 - ARC), 0, 1)
        out = np.where(t < -ARC, lead, np.where(t > ARC, tail, arc))
        return out.reshape(shape + (3,))


class Rev(Surf):
    """Barrel around +Y: u = angle, s = y, radius from a (y, r) table."""

    du = 0.17

    def __init__(self, c, table, sx=1.0, sz=1.0, n=2.0):
        table = sorted(table)
        self.y = np.array([t[0] for t in table], float)
        self.r = np.array([t[1] for t in table], float)
        self.c, self.sx, self.sz, self.n = np.array(c, float), sx, sz, n
        self.period = 2 * math.pi
        self.range = (self.y[0], self.y[-1])
        self.orient(self.y.mean())

    def __call__(self, u, s):
        u, s = np.broadcast_arrays(np.asarray(u, float), np.asarray(s, float))
        r = np.interp(s, self.y, self.r)
        d = unit_ring(u, self.sx, self.sz, self.n)
        return np.stack([self.c[0] + r * d[..., 0], self.c[1] + s, self.c[2] + r * d[..., 1]], -1)


def unit_ring(t, sx=1.0, sz=1.0, n=2.0):
    c, s = np.cos(t), np.sin(t)
    k = (np.abs(c) ** n + np.abs(s) ** n) ** (-1.0 / n)
    return np.stack([sx * k * c, sz * k * s], -1)


def body(rows, rounding):
    """Loft along Y. Rows are (y, [(x, z)...]) half sections, top centre to belly centre."""
    st = []
    for row in rows:
        y, half = row[0], row[1]
        r = row[2] if len(row) > 2 else rounding
        pts = [(x, y, z, r[i]) for i, (x, z) in enumerate(half)]
        pts += [(-x, y, z, r[i]) for i, (x, z) in list(enumerate(half))[-2:0:-1]]
        st.append((y, pts))
    return Loft(st)


def pod(rows, rounding, poly):
    """Loft along Y of one polygon scaled per row: (y, cx, cz, half_w, half_h[, rake[, roundness]]).
    roundness blends the section towards a circle so the hull can meet a round exhaust."""
    k = len(poly)
    circle = [(1.05 * math.sin(2 * math.pi * i / k), 1.05 * math.cos(2 * math.pi * i / k)) for i in range(k)]
    st = []
    for row in rows:
        y, cx, cz, w, h = row[:5]
        rake = row[5] if len(row) > 5 else 0.0
        t = row[6] if len(row) > 6 else 0.0
        pts = []
        for (px, pz), (qx, qz), rr in zip(poly, circle, rounding):
            px, pz, rr = px + (qx - px) * t, pz + (qz - pz) * t, rr + (0.95 - rr) * t
            pts.append((cx + px * w, y + rake * pz * h, cz + pz * h, rr))
        st.append((y, pts))
    return Loft(st)


AERO = [(0, 0), (0.09, 0.40), (0.36, 0.55), (0.74, 0.32), (1, 0.09), (1, -0.09), (0.7, -0.22), (0.34, -0.42), (0.08, -0.34)]
AERO_R = [0.7, 0.95, 0.97, 0.97, 0.25, 0.25, 0.97, 0.97, 0.95]


def wing(rows, prof=AERO, rnd=AERO_R):
    """Aerofoil loft. Rows are (s, (x, y, z) of leading edge, chord, thickness, roll_deg[, pitch_deg])."""
    st = []
    for row in rows:
        s, le, ch, th, roll = row[:5]
        pit = math.radians(row[5]) if len(row) > 5 else 0.0
        a = math.radians(roll)
        up = np.array([-math.sin(a), 0, math.cos(a)])
        back = np.array([0, -1.0, 0]) * math.cos(pit) - up * math.sin(pit)
        upp = up * math.cos(pit) + np.array([0, -1.0, 0]) * math.sin(pit)
        pts = [tuple(np.array(le) + back * c * ch + upp * t * th) + (rnd[i],) for i, (c, t) in enumerate(prof)]
        st.append((s, pts))
    return Loft(st)


# ---------------------------------------------------------------------- builder
class Builder:
    def __init__(self, name):
        self.name = name
        self.parts = {}
        self.empties = []

    def add(self, mat, V, F, mirror=True):
        V = np.asarray(V, float).reshape(-1, 3)
        vs, fs, n = self.parts.setdefault(mat, [[], [], 0])
        for m in (False, True) if mirror else (False,):
            n = self.parts[mat][2]
            vs.append(V * [-1, 1, 1] if m else V)
            fs.extend([tuple(n + i for i in (reversed(f) if m else f)) for f in F])
            self.parts[mat][2] += len(V)

    def empty(self, suffix, loc, radius=0.1):
        self.empties.append((f"{self.name}_{suffix}", tuple(loc), radius))


def grid_faces(na, nb, flip, wrap=False):
    F = []
    for i in range(na if wrap else na - 1):
        i2 = (i + 1) % na
        for j in range(nb - 1):
            q = (i * nb + j, i2 * nb + j, i2 * nb + j + 1, i * nb + j + 1)
            F.append(q[::-1] if flip else q)
    return F


def canon_u(u0, u1):
    lo, hi = min(u0, u1), max(u0, u1)
    c = [k + t for k in range(math.floor(lo) - 1, math.ceil(hi) + 2) for t in (-0.34, 0, 0.34)]
    out = [lo] + [x for x in c if lo + 0.06 < x < hi - 0.06] + [hi]
    return np.array(out if u1 > u0 else out[::-1])


def skin(b, mat, surf, s0=None, s1=None, ds=0.24, caps=(True, True), mirror=False, u=None):
    lo, hi = surf.range
    s0 = lo if s0 is None else s0
    s1 = hi if s1 is None else s1
    if u is None:
        if surf.canon:
            u = np.array([k + t for k in range(surf.M) for t in (-0.34, 0, 0.34)])
        else:
            u = np.linspace(0, surf.period, 40, endpoint=False)
    s = np.linspace(s0, s1, max(2, int(math.ceil((s1 - s0) / ds)) + 1))
    P = surf(u[:, None], s[None, :])
    na, nb = P.shape[:2]
    flip = surf.sign < 0
    V = P.reshape(-1, 3)
    F = grid_faces(na, nb, flip, wrap=True)
    for j, on, fl in ((0, caps[0], flip), (nb - 1, caps[1], not flip)):
        if on:
            c = len(V)
            V = np.vstack([V, P[:, j].mean(0)])
            for i in range(na):
                q = (((i + 1) % na) * nb + j, i * nb + j, c)
                F.append(q[::-1] if fl else q)
    b.add(mat, V, F, mirror)


def _edge(e):
    if isinstance(e, (int, float)):
        return lambda t: np.full_like(t, float(e)), []
    ts = [p[0] for p in e]
    vs = [p[1] for p in e]
    return lambda t: np.interp(t, ts, vs), [t for t in ts if 0 < t < 1]


def _samples(n, brk, e):
    t = [x for x in np.linspace(0, 1, n + 1)[1:-1] if e * 1.4 < x < 1 - e * 1.4 and all(abs(x - k) > 0.3 / n for k in brk)]
    return np.array(sorted([0, e, 1 - e, 1] + t + [k for k in brk if e * 1.2 < k < 1 - e * 1.2]))


def panel(b, mat, surf, u0, u1, s0, s1, h=0.03, bev=0.012, base=-0.012, back=False, mirror=True, ds=0.28, nu=None):
    """Thick chamfered plate over a (u, s) region. Region edges may be polylines:
    u edges as [(t along s, u)], s edges as [(t along u, s)]. h may be (at s0, at s1)."""
    fu0, bu0 = _edge(u0)
    fu1, bu1 = _edge(u1)
    fs0, bs0 = _edge(s0)
    fs1, bs1 = _edge(s1)
    m = np.array([0.5])
    uu = np.linspace(fu0(m)[0], fu1(m)[0], 9)
    sm = (fs0(m)[0] + fs1(m)[0]) / 2
    wa = max(np.linalg.norm(np.diff(surf(uu, np.full(9, sm)), axis=0), axis=1).sum(), 1e-4)
    ss = np.linspace(fs0(m)[0], fs1(m)[0], 9)
    um = (fu0(m)[0] + fu1(m)[0]) / 2
    wb = max(np.linalg.norm(np.diff(surf(np.full(9, um), ss), axis=0), axis=1).sum(), 1e-4)
    ea, eb = min(bev / wa, 0.3), min(bev / wb, 0.3)
    if surf.canon and isinstance(u0, (int, float)) and isinstance(u1, (int, float)) and nu is None and not (bs0 or bs1):
        cu = canon_u(u0, u1)
        t = (cu - u0) / (u1 - u0)
        a = np.array([0, ea] + [x for x in t[1:-1] if ea * 1.3 < x < 1 - ea * 1.3] + [1 - ea, 1])
    else:
        n = nu or max(1, math.ceil(abs(fu1(m)[0] - fu0(m)[0]) / surf.du))
        a = _samples(n, sorted(set(bs0 + bs1)), ea)
    c = _samples(max(1, math.ceil(wb / ds)), sorted(set(bu0 + bu1)), eb)
    A, C = np.meshgrid(a, c, indexing="ij")
    U = fu0(C) + (fu1(C) - fu0(C)) * A
    S = fs0(A) + (fs1(A) - fs0(A)) * C
    P, N = surf(U, S), surf.normal(U, S)
    H = np.full_like(A, h) if isinstance(h, (int, float)) else h[0] + (h[1] - h[0]) * C
    rim = (A == 0) | (A == 1) | (C == 0) | (C == 1)
    H = np.where(rim, H - bev * 0.9, H)
    na, nb = A.shape
    flip = surf.sign * (fu1(m)[0] - fu0(m)[0]) * (fs1(m)[0] - fs0(m)[0]) < 0
    V = [(P + N * H[..., None]).reshape(-1, 3)]
    F = grid_faces(na, nb, flip)
    loop = [i * nb for i in range(na)] + [(na - 1) * nb + j for j in range(1, nb)]
    loop += [i * nb + nb - 1 for i in range(na - 2, -1, -1)] + [j for j in range(nb - 2, 0, -1)]
    o = na * nb
    low = (P + N * base).reshape(-1, 3)
    V.append(low[loop])
    L = len(loop)
    for i in range(L):
        j = (i + 1) % L
        q = (loop[i], o + i, o + j, loop[j])
        F.append(q[::-1] if flip else q)
    if back:
        o2 = o + L
        ia = [0, na // 2, na - 1] if na > 3 else list(range(na))
        ib = [0] + list(range(2, nb - 2, 2)) + [nb - 1]
        V.append(np.array([low[i * nb + j] for i in ia for j in ib]))
        F += [tuple(o2 + k for k in f) for f in grid_faces(len(ia), len(ib), not flip)]
    b.add(mat, np.vstack(V), F, mirror)


def louvres(b, mat, surf, u0, u1, s0, s1, n, h=(0.045, 0.004), fill=0.72, bev=0.006, base=-0.012, mirror=True, nu=3):
    """Bank of tilted slats; h = (rear edge, front edge) heights."""
    st = (s1 - s0) / n
    for i in range(n):
        t = (i + 0.5) / n
        w = lambda e: e if isinstance(e, (int, float)) else float(np.interp(t, [p[0] for p in e], [p[1] for p in e]))
        panel(b, mat, surf, w(u0), w(u1), s0 + st * i, s0 + st * (i + fill), h, bev, base, mirror=mirror, ds=1, nu=nu)


def sweep(b, mat, ring, centre, prof, mirror=True, cap=None):
    """Sweep a closed xz ring through (scale, dy) steps. Front-to-back = outward facing."""
    ring = np.asarray(ring, float)
    centre = np.asarray(centre, float)
    n = len(ring)
    d = ring - centre
    x, z = d[:, 0], d[:, 2]
    area = np.sum(x * np.roll(z, -1) - np.roll(x, -1) * z)
    V = np.stack([centre + d * [k, 1, k] + [0, dy, 0] for k, dy in prof], 1)
    F = grid_faces(n, len(prof), area < 0, wrap=True)
    V = V.reshape(-1, 3)
    if cap is not None:
        j = cap % len(prof)
        c = len(V)
        V = np.vstack([V, V[j::len(prof)].mean(0)])
        fl = (area < 0) != (j == 0)
        for i in range(n):
            q = (i * len(prof) + j, ((i + 1) % n) * len(prof) + j, c)
            F.append(q[::-1] if fl else q)
    b.add(mat, V, F, mirror)


def ring_of(c, sx=1.0, sz=1.0, n=2.0, k=48):
    r = unit_ring(np.linspace(0, 2 * math.pi, k, endpoint=False), sx, sz, n)
    return np.stack([c[0] + r[:, 0], np.full(k, c[1]), c[2] + r[:, 1]], -1)


def revolve(b, mat, c, prof, sx=1.0, sz=1.0, n=2.0, k=48, mirror=True, cap=None):
    sweep(b, mat, ring_of(c, sx, sz, n, k), c, prof, mirror, cap)


def block(b, mat, c, size, bev=0.01, rot=None, mirror=True, seg=1):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector(v.co[i] * size[i] for i in range(3))
    bmesh.ops.bevel(bm, geom=bm.edges[:], offset=bev, segments=seg, affect="EDGES", profile=0.5)
    M = Matrix.Translation(Vector(c)) @ (rot.to_4x4() if rot else Matrix())
    bm.verts.index_update()
    b.add(mat, [M @ v.co for v in bm.verts], [tuple(v.index for v in f.verts) for f in bm.faces], mirror)
    bm.free()


def rot(x=0, y=0, z=0):
    return (Matrix.Rotation(math.radians(z), 3, "Z") @ Matrix.Rotation(math.radians(y), 3, "Y") @ Matrix.Rotation(math.radians(x), 3, "X"))


def pipe(b, mat, pts, r, k=8, step=0.14, mirror=True):
    pts = np.array(pts, float)
    d = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(pts, axis=0), axis=1))])
    P = makima(d, pts, np.linspace(0, d[-1], max(2, int(d[-1] / step) + 1))) if len(pts) > 2 else pts
    T = np.gradient(P, axis=0)
    T /= np.linalg.norm(T, axis=1, keepdims=True)
    x = np.cross(T[0], [0.13, 0.2, 0.97])
    if np.linalg.norm(x) < 0.1:
        x = np.cross(T[0], [1, 0, 0])
    V = []
    for p, t in zip(P, T):
        x = x - t * np.dot(x, t)
        x /= np.linalg.norm(x)
        y = np.cross(t, x)
        a = np.linspace(0, 2 * math.pi, k, endpoint=False)[:, None]
        V.append(p + r * (np.cos(a) * x + np.sin(a) * y))
    V = np.array(V)
    m = len(P)
    F = [(i * k + j, i * k + (j + 1) % k, (i + 1) * k + (j + 1) % k, (i + 1) * k + j) for i in range(m - 1) for j in range(k)]
    F += [tuple(range(k))[::-1], tuple((m - 1) * k + j for j in range(k))]
    b.add(mat, V.reshape(-1, 3), F, mirror)


def bolts(b, mat, surf, pts, h, r=0.012, mirror=True):
    for u, s in pts:
        p = surf(np.array([u]), np.array([s]))[0]
        n = surf.normal(np.array([u]), np.array([s]))[0]
        x = np.cross(n, [0.1, 1, 0.05])
        x /= np.linalg.norm(x)
        y = np.cross(n, x)
        a = np.linspace(0, 2 * math.pi, 6, endpoint=False)[:, None]
        rg = np.cos(a) * x + np.sin(a) * y
        V = np.vstack([p + n * (h - 0.004) + rg * r, p + n * (h + r * 0.28) + rg * r * 0.75])
        F = [(i, (i + 1) % 6, 6 + (i + 1) % 6, 6 + i) for i in range(6)] + [tuple(range(6, 12))]
        b.add(mat, V, F, mirror)


def on(surf, u, s, h=0.0):
    u, s = np.array([float(u)]), np.array([float(s)])
    return surf(u, s)[0] + surf.normal(u, s)[0] * h


def outlet(b, surf, s, depth=0.22, inner=0.8, slats=5):
    """Hollow tail of a hull: rolled rim, dark duct, cooling slats and a light bar."""
    u = np.array([i + q for i in range(surf.M) for q in (-0.36, -0.12, 0.12, 0.36)])
    ring = surf(u, np.full(len(u), s))
    c = ring.mean(0)
    sweep(b, "Carbon", ring, c, [(1.0, 0.0), (1.015, -0.02), (1.0, -0.05), (inner + 0.03, -0.06), (inner, -0.035), (inner - 0.06, depth)], False, cap=-1)
    w, h = np.ptp(ring[:, 0]) * inner, np.ptp(ring[:, 2]) * inner
    for i in range(slats):
        k = (i + 0.5) / slats * 2 - 1
        mat, th = ("Glow", 0.016) if i == slats - 2 else ("Metal", 0.010)
        block(b, mat, (c[0], c[1] + 0.02, c[2] + k * h * 0.44), (w * (1 - 0.35 * abs(k) ** 2), 0.07, th), 0.003, None if mat == "Glow" else rot(x=22), mirror=False)


def fairings(b, mat, surf, spots, length, w, h):
    """Slim teardrop hinge / actuator covers lying on a wing surface, spots = [(u at centre, s)]."""
    for u, s in spots:
        c = on(surf, u, s)
        n = surf.normal(np.array([float(u)]), np.array([float(s)]))[0]
        f = on(surf, u + 0.05, s) - on(surf, u - 0.05, s)
        f /= np.linalg.norm(f)
        x = np.cross(f, n)
        V, k = [], 8
        prof = [(-0.5, 0.02), (-0.42, 0.45), (-0.2, 0.95), (0.05, 1.0), (0.3, 0.62), (0.5, 0.05)]
        for q, g in prof:
            for i in range(k):
                a = math.pi * i / (k - 1)
                V.append(c + f * q * length + x * math.cos(a) * w * g + n * (math.sin(a) * h * g - 0.006))
        F = [(i * k + j, i * k + j + 1, (i + 1) * k + j + 1, (i + 1) * k + j) for i in range(len(prof) - 1) for j in range(k - 1)]
        p = np.array(V)
        q0 = F[2 * (k - 1) + 3]
        if np.dot(np.cross(p[q0[1]] - p[q0[0]], p[q0[3]] - p[q0[0]]), n) < 0:
            F = [q[::-1] for q in F]
        b.add(mat, V, F)


def blade(b, mat, x, prof, th):
    """Flat fence in the yz plane, prof = [(y, z)...]."""
    n = len(prof)
    a = sum(prof[i][0] * prof[(i + 1) % n][1] - prof[(i + 1) % n][0] * prof[i][1] for i in range(n))
    prof = prof if a > 0 else prof[::-1]
    V = [(x + sx * th / 2, y, z) for sx in (1, -1) for y, z in prof]
    F = [tuple(range(n)), tuple(range(2 * n - 1, n - 1, -1))] + [(i, n + i, n + (i + 1) % n, (i + 1) % n) for i in range(n)]
    b.add(mat, V, F, abs(x) > 1e-3)


def hatch(b, surf, u0, u1, s0, s1, h, mat="Paint", rim=0.012, mirror=True):
    """Access cover sitting in a dark seam on top of an armour plate of height h."""
    um, sm = (u0 + u1) / 2, (s0 + s1) / 2
    du = rim * abs(u1 - u0) / max(np.linalg.norm(on(surf, u0, sm) - on(surf, u1, sm)), 1e-3)
    ds = rim * abs(s1 - s0) / max(np.linalg.norm(on(surf, um, s0) - on(surf, um, s1)), 1e-3)
    panel(b, "Carbon", surf, u0, u1, s0, s1, h + 0.003, 0.002, h - 0.01, mirror=mirror, ds=0.25)
    panel(b, mat, surf, u0 + du, u1 - du, s0 + ds, s1 - ds, h + 0.009, 0.005, h, mirror=mirror, ds=0.25)


# ----------------------------------------------------------------- turbomachinery
def blades(b, mat, c, r0, r1, n, y0, y1, twist, th, sx=1.0, sz=1.0, p=2.0, mirror=True):
    """Radial vanes between radii r0..r1, spanning dy y0..y1, leaning by `twist` rad."""
    for i in range(n):
        a = 2 * math.pi * (i + 0.5) / n
        V = []
        for r in (r0, (r0 + r1) / 2, r1):
            for y, t in ((y0, -twist / 2), (y1, twist / 2)):
                for w in (-th / 2 / r, th / 2 / r):
                    q = unit_ring(np.array([a + t + w]), sx, sz, p)[0] * r
                    V.append((c[0] + q[0], c[1] + y, c[2] + q[1]))
        F = []
        for k in (0, 4):
            F += [(k, k + 4, k + 5, k + 1), (k + 2, k + 3, k + 7, k + 6), (k, k + 2, k + 6, k + 4), (k + 1, k + 5, k + 7, k + 3)]
        b.add(mat, V, F, mirror)


def nozzle(b, c, R, sx=1.0, sz=1.0, n=2.0, petals=16, length=0.42, barrel=0.35, mirror=True, blades_n=11, k=36, turn=0.0, ribs=3, rods=True, rails=True):
    """Variable-area exhaust. c = centre of the exit plane; the engine extends towards +Y."""
    L = length
    kw = dict(sx=sx, sz=sz, n=n, mirror=mirror)
    ik = dict(kw, k=k)
    w = [(1.13 * R, L + barrel)]
    for i in range(ribs):
        y = L + barrel - barrel * (i + 0.35) / ribs
        g = barrel / ribs * 0.22
        w += [(1.13 * R, y + g), (1.21 * R, y + g * 0.6), (1.21 * R, y - g * 0.6), (1.13 * R, y - g)]
    w += [(1.13 * R, L + 0.01), (1.23 * R, L + 0.005), (1.25 * R, L - 0.015), (1.25 * R, L - 0.05), (1.22 * R, L - 0.065), (1.08 * R, L - 0.065)]
    revolve(b, "Metal", c, w, k=k + 6, **kw)
    outer = Rev(c, [(0, 1.035 * R), (L * 0.35, 1.12 * R), (L * 0.75, 1.185 * R), (L - 0.05, 1.195 * R)], sx, sz, n)
    inner = Rev(c, [(0.02, 0.965 * R), (L * 0.4, 1.035 * R), (L, 1.09 * R)], sx, sz, n)
    st = 2 * math.pi / petals
    th = 0.05 * R
    for i in range(petals):
        a = i * st + turn
        panel(b, "Metal", outer, [(0, a + st * 0.13), (0.3, a + st * 0.055), (1, a + st * 0.05)], [(0, a + st * 0.87), (0.3, a + st * 0.945), (1, a + st * 0.95)], 0.0, L - 0.06, 0.0, 0.008, -th, back=True, mirror=mirror, ds=L / 2, nu=1 if petals > 15 else 2)
        if rails:
            panel(b, "Metal", outer, a + st * 0.36, a + st * 0.64, L * 0.12, L - 0.085, (0.012, 0.03), 0.006, -0.004, mirror=mirror, ds=L, nu=1)
        panel(b, "Carbon", inner, a - st * 0.3, a + st * 0.3, 0.025, L - 0.08, 0.0, 0.004, -th * 0.6, mirror=mirror, ds=L, nu=1)
    revolve(b, "Carbon", c, [(0.9 * R, 0.62 * L), (0.97 * R, 0.62 * L - 0.02), (1.04 * R, 0.62 * L), (1.09 * R, L)][::-1], **ik)
    lip = [(0.93, 0.10 * L + 0.05), (0.95, 0.10 * L + 0.03), (0.985, 0.10 * L + 0.05), (1.0, 0.55 * L)]
    revolve(b, "Metal", c, [(q * R, y) for q, y in lip[::-1]] + [(0.925 * R, 0.10 * L + 0.09)], **ik)
    liner = [(0.925 * R, 0.10 * L + 0.09)]
    for i in range(3):
        y = 0.10 * L + 0.09 + (0.86 * L - 0.10 * L - 0.09) * i / 3
        g = (0.86 * L - 0.10 * L - 0.09) / 3
        q = (0.925 - 0.025 * (i + 1)) * R
        liner += [(q, y + g * 0.15), (q, y + g * 0.7), (q + 0.02 * R, y + g * 0.75), (q + 0.02 * R, y + g)]
    revolve(b, "Carbon", c, liner + [(0.80 * R, 0.86 * L)], **ik)
    revolve(b, "Nozzle", c, [(0.845 * R, 0.86 * L), (0.80 * R, 0.86 * L), (0.78 * R, 0.90 * L), (0.78 * R, 1.0 * L)], **ik)
    revolve(b, "Carbon", c, [(0.80 * R, 0.96 * L), (0.77 * R, 1.35 * L)], **ik)
    revolve(b, "Nozzle", c, [(0.775 * R, 1.3 * L), (0.55 * R, 1.33 * L), (0.24 * R, 1.33 * L)], **ik)
    revolve(b, "Metal", c, [(0.012 * R, 0.52 * L), (0.10 * R, 0.56 * L), (0.20 * R, 0.72 * L), (0.27 * R, 0.96 * L), (0.29 * R, 1.12 * L), (0.29 * R, 1.34 * L)][::-1], cap=-1, **ik)
    revolve(b, "Nozzle", c, [(0.285 * R, 1.10 * L), (0.325 * R, 1.09 * L), (0.325 * R, 1.05 * L), (0.28 * R, 1.03 * L)], **ik)
    blades(b, "Metal", c, 0.27 * R, 0.80 * R, blades_n, 1.02 * L, 1.24 * L, 0.32, 0.05 * R, sx, sz, n, mirror)
    if rods:
        for i in range(0, petals, 2):
            q = unit_ring(np.array([(i + 0.5) * st + turn]), sx, sz, n)[0]
            p0 = (c[0] + q[0] * 1.24 * R, c[1] + L + barrel * 0.72, c[2] + q[1] * 1.24 * R)
            p1 = (c[0] + q[0] * 1.17 * R, c[1] + L * 0.55, c[2] + q[1] * 1.17 * R)
            pipe(b, "Metal", [p0, p1], 0.03 * R, 8, mirror=mirror)


def intake(b, surf, s_lip, wall=0.12, depth=0.7, fan=True, mirror=True, lip="Paint"):
    """Open mouth at the front end of a hull loft: rolled lip, duct, fan and spinner."""
    u = np.array([i + t for i in range(surf.M) for t in (-0.36, -0.12, 0.12, 0.36)])
    ring = surf(u, np.full(len(u), s_lip))
    c = ring.mean(0)
    w = 1 - wall
    m = 1 - wall / 2
    r_ = wall * 0.22
    sweep(b, lip, ring, c, [(1.0, -0.05), (1.022, -0.045), (1.022, 0.0), (1.0, 0.035), (m + r_, 0.055), (m - r_, 0.05), (w, 0.02), (w - 0.006, -0.01)][::-1], mirror)
    sweep(b, "Accent", ring, c, [(w - 0.006, -0.01), (w - 0.02, -0.012), (w - 0.024, -0.05), (w - 0.012, -0.05)][::-1], mirror)
    sweep(b, "Carbon", ring, c, [(w - 0.012, -0.05), (w - 0.03, -0.18), (w - 0.09, -depth * 0.6), (w - 0.10, -depth)][::-1], mirror)
    if fan:
        R = min(np.ptp(ring[:, 0]), np.ptp(ring[:, 2])) / 2 * (w - 0.10)
        kx, kz = np.ptp(ring[:, 0]) / 2 * (w - 0.10) / R, np.ptp(ring[:, 2]) / 2 * (w - 0.10) / R
        yb = -depth + 0.02
        cc = (c[0], c[1], c[2])
        revolve(b, "Carbon", cc, [(1.35 * R, yb - 0.04), (0.02 * R, yb - 0.04)][::-1], kx, kz, k=32, mirror=mirror)
        blades(b, "Metal", cc, 0.26 * R, 1.0 * R, 16, yb, yb + 0.10, 0.34, 0.035 * R, kx, kz, 2.0, mirror)
        revolve(b, "Paint2", cc, [(0.01 * R, yb + 0.30), (0.09 * R, yb + 0.28), (0.2 * R, yb + 0.18), (0.28 * R, yb + 0.05), (0.28 * R, yb - 0.04)], k=24, mirror=mirror, cap=0)
    return c


# -------------------------------------------------------------- scene assembly
def prune(b):
    """Delete faces nobody can see: every ray leaving them meets the back of another face,
    so they are buried inside a solid (hull under armour, wing spars inside engines)."""
    V, F, owner, off = [], [], [], 0
    for m, (vs, fs, n) in b.parts.items():
        V.append(np.vstack(vs))
        F += [tuple(off + i for i in f) for f in fs]
        owner += [m] * len(fs)
        off += n
    V = np.vstack(V)
    tree = BVHTree.FromPolygons(V.tolist(), F)
    cast = tree.ray_cast

    def buried(p, d):
        n = cast(p, d)[1]
        return n is not None and n[0] * d[0] + n[1] * d[1] + n[2] * d[2] > 0

    keep = {m: [] for m in b.parts}
    start = {}
    for i, (m, f) in enumerate(zip(owner, F)):
        start.setdefault(m, i)
        hidden = False
        if len(f) <= 4:
            q = V[list(f)]
            if len(f) == 3:
                q = np.vstack([q, q[2]])
            nr = np.cross(q[2] - q[0], q[3] - q[1])
            ln = np.linalg.norm(nr)
            if ln > 1e-9:
                nr = nr / ln
                t = q[1] - q[0] if np.linalg.norm(q[1] - q[0]) > 1e-6 else q[2] - q[0]
                t = t / np.linalg.norm(t)
                bt = np.cross(nr, t)
                dirs = [nr] + [nr * 0.5 + s * 0.87 for s in (t, -t, bt, -bt)]
                mid = q.mean(0)
                o = nr * 0.0015
                hidden = all(buried(mid + (c - mid) * k + o, d) for c, k in [(q[0], 0)] + [(c, 0.9) for c in q] for d in dirs)
                if hidden:
                    na = min(60, int(max(np.linalg.norm(q[1] - q[0]), np.linalg.norm(q[2] - q[3])) / 0.012) + 1)
                    nb = min(60, int(max(np.linalg.norm(q[3] - q[0]), np.linalg.norm(q[2] - q[1])) / 0.012) + 1)
                    x, y = np.meshgrid((np.arange(na) + 0.5) / na, (np.arange(nb) + 0.5) / nb)
                    x, y = x.ravel()[:, None], y.ravel()[:, None]
                    pts = (q[0] * (1 - x) + q[1] * x) * (1 - y) + (q[3] * (1 - x) + q[2] * x) * y + o
                    dn = nr.tolist()
                    hidden = all(buried(p, dn) for p in pts.tolist())
        if not hidden:
            keep[m].append(i - start[m])
    for m, p in b.parts.items():
        p[1] = [p[1][i] for i in keep[m]]



MATS = {
    "Paint": dict(c=(0.80, 0.82, 0.84), m=0.0, r=0.28, coat=1.0),
    "Paint2": dict(c=(0.02, 0.09, 0.32), m=0.2, r=0.3, coat=1.0),
    "Accent": dict(c=(1.0, 0.22, 0.02), m=0.0, r=0.3, coat=1.0),
    "Carbon": dict(c=(0.022, 0.023, 0.026), m=0.0, r=0.42, coat=0.35),
    "Metal": dict(c=(0.42, 0.39, 0.36), m=1.0, r=0.33, coat=0.0),
    "Glass": dict(c=(0.012, 0.018, 0.028), m=0.0, r=0.04, coat=1.0),
    "Glow": dict(c=(0.1, 0.6, 1.0), m=0.0, r=0.4, coat=0.0, e=6.0),
    "Nozzle": dict(c=(0.35, 0.75, 1.0), m=0.0, r=0.4, coat=0.0, e=3.0),
}


def materials():
    out = {}
    for name, d in MATS.items():
        m = bpy.data.materials.new(name)
        if not m.node_tree:
            m.use_nodes = True
        p = m.node_tree.nodes["Principled BSDF"]
        p.inputs["Base Color"].default_value = d["c"] + (1,)
        p.inputs["Metallic"].default_value = d["m"]
        p.inputs["Roughness"].default_value = d["r"]
        p.inputs["Coat Weight"].default_value = d["coat"]
        p.inputs["Coat Roughness"].default_value = 0.04
        if "e" in d:
            p.inputs["Emission Color"].default_value = d["c"] + (1,)
            p.inputs["Emission Strength"].default_value = d["e"]
        m.use_backface_culling = True
        out[name] = m
    return out


def hemisphere(n):
    i = np.arange(n) + 0.5
    r = np.sqrt(i / n)
    a = math.pi * (1 + 5**0.5) * i
    return np.stack([r * np.cos(a), r * np.sin(a), np.sqrt(1 - i / n)], -1)


def bake_ao(objs, rays, reach=1.3):
    """Greyscale AO per (vertex, corner normal), mirrored so both sides match exactly."""
    V, F, keys, off = [], [], [], 0
    for o in objs:
        me = o.data
        n, nl = len(me.vertices), len(me.loops)
        co = np.empty(n * 3)
        me.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3)
        li = np.empty(nl, int)
        me.loops.foreach_get("vertex_index", li)
        nr = np.empty(nl * 3)
        me.corner_normals.foreach_get("vector", nr)
        V.append(co)
        F += [[off + i for i in p.vertices] for p in me.polygons]
        off += n
        k = np.hstack([co[li], nr.reshape(-1, 3)])
        k[k[:, 0] < 0] *= [-1, 1, 1, -1, 1, 1]
        keys.append(k)
    K = np.round(np.vstack(keys), 3) + 0.0
    U, inv = np.unique(K, axis=0, return_inverse=True)
    inv = inv.ravel()
    tree = BVHTree.FromPolygons(np.vstack(V).tolist(), F)
    N = U[:, 3:]
    T = np.cross(N, np.where(np.abs(N[:, 2:3]) < 0.9, [[0, 0, 1.0]], [[1.0, 0, 0]]))
    T /= np.maximum(np.linalg.norm(T, axis=1, keepdims=True), 1e-9)
    Bt = np.cross(N, T)
    H = hemisphere(rays)
    D = H[None, :, 0:1] * T[:, None] + H[None, :, 1:2] * Bt[:, None] + H[None, :, 2:3] * N[:, None]
    O = (U[:, :3] + N * 0.005).tolist()
    cast = tree.ray_cast
    ao = np.empty(len(U))
    for i, (o, ds) in enumerate(zip(O, D.tolist())):
        occ = 0.0
        for d in ds:
            hit = cast(o, d, reach)[3]
            if hit is not None:
                occ += (1 - hit / reach) ** 0.6
        ao[i] = 1 - occ / rays
    ao = np.clip(0.16 + 0.9 * ao, 0.22, 1.0)[inv]
    k = 0
    for o in objs:
        me = o.data
        nl = len(me.loops)
        at = me.color_attributes.new("Color", "FLOAT_COLOR", "CORNER")
        at.data.foreach_set("color", np.column_stack([np.repeat(ao[k:k + nl, None], 3, 1), np.ones(nl)]).astype(np.float32).ravel())
        me.color_attributes.active_color = at
        me.color_attributes.render_color_index = 0
        k += nl
    return len(U)


def assemble(b, mats, rays=56, angle=48):
    """Weld, shade, recentre, UV, bake AO and parent everything below one root empty."""
    if rays:
        prune(b)
    allv = np.vstack([v for p in b.parts.values() for v in p[0]])
    lo, hi = allv.min(0), allv.max(0)
    shift = np.array([0, -(lo[1] + hi[1]) / 2, -lo[2]])
    root = bpy.data.objects.new(b.name, None)
    bpy.context.collection.objects.link(root)
    objs = []
    for mat in MATS:
        if mat not in b.parts:
            continue
        vs, fs, _ = b.parts[mat]
        me = bpy.data.meshes.new(f"{b.name}_{mat}")
        me.from_pydata((np.vstack(vs) + shift).tolist(), [], fs)
        bm = bmesh.new()
        bm.from_mesh(me)
        bmesh.ops.remove_doubles(bm, verts=[v for v in bm.verts if abs(v.co.x) < 1e-5], dist=1e-5)
        bmesh.ops.dissolve_degenerate(bm, edges=bm.edges[:], dist=1e-5)
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
        bm.to_mesh(me)
        bm.free()
        me.shade_smooth()
        me.set_sharp_from_angle(angle=math.radians(angle))
        me.materials.append(mats[mat])
        o = bpy.data.objects.new(f"{b.name}_{mat}", me)
        bpy.context.collection.objects.link(o)
        o.parent = root
        md = o.modifiers.new("wn", "WEIGHTED_NORMAL")
        md.keep_sharp = True
        md.weight = 60
        dg = bpy.context.evaluated_depsgraph_get()
        new = bpy.data.meshes.new_from_object(o.evaluated_get(dg))
        o.modifiers.clear()
        o.data = new
        new.name = f"{b.name}_{mat}"
        uv = new.uv_layers.new(name="UVMap")
        n, nl = len(new.vertices), len(new.loops)
        co = np.empty(n * 3)
        new.vertices.foreach_get("co", co)
        li = np.empty(nl, int)
        new.loops.foreach_get("vertex_index", li)
        q = co.reshape(-1, 3)[li]
        uv.data.foreach_set("uv", np.column_stack([(q[:, 0] + 2.5) / 5, (q[:, 1] + 4) / 8]).ravel())
        objs.append(o)
    if rays:
        bake_ao(objs, rays)
    info = dict(name=b.name, size=(hi - lo).round(3).tolist(), tris={}, empties=[])
    for o in objs:
        o.data.calc_loop_triangles()
        info["tris"][o.data.materials[0].name] = len(o.data.loop_triangles)
    info["total"] = sum(info["tris"].values())
    for name, loc, r in b.empties:
        e = bpy.data.objects.new(name, None)
        e.location = np.array(loc) + shift
        e.scale = (r, r, r)
        e["radius"] = r
        e.empty_display_size = 1.0
        e.parent = root
        bpy.context.collection.objects.link(e)
        info["empties"].append((name, [round(float(x), 3) for x in e.location], r))
    return root, info


def export_glb(path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path[:-4] + ".tmp.glb"
    bpy.ops.export_scene.gltf(
        filepath=tmp, export_format="GLB", export_yup=True, export_apply=False, export_extras=True,
        export_normals=True, export_texcoords=True, export_materials="EXPORT", export_vertex_color="ACTIVE",
        export_active_vertex_color_when_no_material=True, export_animations=False, export_cameras=False, export_lights=False,
    )
    os.replace(tmp, path)


# ---------------------------------------------------------------------- preview
VIEWS = {
    "rear": ((-3.6, -8.4, 3.4), (0.05, -0.8, 0.5), 38),
    "chase": ((0, -9.0, 3.6), (0, -0.6, 0.5), 42),
    "front": ((4.0, 7.2, 2.0), (0, 0.1, 0.6), 40),
    "side": ((10.5, 0, 1.2), (0, 0, 0.7), 46),
    "top": ((0, -0.01, 17.5), (0, 0, 0), 46),
    "under": ((-3.5, -6.5, -2.6), (0, -0.4, 0.5), 46),
    "close": ((-2.4, -6.2, 2.3), (-0.2, -1.7, 0.6), 34),
}
LIVERY = {
    "lance": ((0.78, 0.80, 0.82), (0.55, 0.02, 0.015), (1.0, 0.35, 0.02)),
    "solstice": ((0.85, 0.42, 0.02), (0.06, 0.07, 0.08), (0.05, 0.75, 0.8)),
    "ironwake": ((0.03, 0.12, 0.30), (0.70, 0.72, 0.74), (1.0, 0.45, 0.0)),
    "nightjar": ((0.02, 0.17, 0.12), (0.72, 0.66, 0.52), (1.0, 0.12, 0.05)),
}


def render(outdir, roots, views, res=(1280, 720), samples=48, sun=130, ao=False):
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    pr = bpy.context.preferences.addons["cycles"].preferences
    pr.compute_device_type = "OPTIX"
    pr.get_devices()
    for d in pr.devices:
        d.use = d.type == "OPTIX"
    sc.cycles.device = "GPU"
    sc.cycles.samples = samples
    sc.cycles.use_denoising = True
    sc.render.resolution_x, sc.render.resolution_y = res
    sc.render.image_settings.file_format = "PNG"
    sc.view_settings.view_transform = "AgX"
    sc.view_settings.look = "AgX - Medium High Contrast"
    w = bpy.data.worlds.new("w")
    if not w.node_tree:
        w.use_nodes = True
    sc.world = w
    nt = w.node_tree
    sky = nt.nodes.new("ShaderNodeTexSky")
    sky.sky_type = "MULTIPLE_SCATTERING"
    sky.sun_elevation = math.radians(24)
    sky.sun_rotation = math.radians(sun)
    sky.sun_intensity = 0.6
    bg = nt.nodes["Background"]
    bg.inputs["Strength"].default_value = 0.16
    nt.links.new(sky.outputs[0], bg.inputs[0])
    me = bpy.data.meshes.new("floor")
    me.from_pydata([(-200, -200, -0.35), (200, -200, -0.35), (200, 200, -0.35), (-200, 200, -0.35)], [], [(0, 1, 2, 3)])
    fl = bpy.data.objects.new("floor", me)
    fm = bpy.data.materials.new("floor")
    if not fm.node_tree:
        fm.use_nodes = True
    fm.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.16, 0.16, 0.165, 1)
    fm.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.55
    me.materials.append(fm)
    sc.collection.objects.link(fl)
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    sc.collection.objects.link(cam)
    sc.camera = cam
    os.makedirs(outdir, exist_ok=True)
    for name in MATS:  # hide back faces so inverted normals show up as holes, like WebGL
        mt = bpy.data.materials[name].node_tree
        shader, final = mt.nodes["Principled BSDF"], mt.nodes["Material Output"]
        geo, mix, clear = (mt.nodes.new("ShaderNode" + k) for k in ("NewGeometry", "MixShader", "BsdfTransparent"))
        if ao:
            at = mt.nodes.new("ShaderNodeVertexColor")
            at.layer_name = "Color"
            shader = mt.nodes.new("ShaderNodeEmission")
            mt.links.new(at.outputs[0], shader.inputs[0])
        mt.links.new(geo.outputs["Backfacing"], mix.inputs[0])
        mt.links.new(shader.outputs[0], mix.inputs[1])
        mt.links.new(clear.outputs[0], mix.inputs[2])
        mt.links.new(mix.outputs[0], final.inputs[0])
    for r in roots:
        for q in roots:
            for c in q.children:
                c.hide_render = q is not r
        for m, col in zip(("Paint", "Paint2", "Accent"), LIVERY[r.name]):
            bpy.data.materials[m].node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = col + (1,)
        for v in views:
            loc, tgt, fov = VIEWS[v]
            cam.location = loc
            fl.hide_render = loc[2] < 0
            cam.rotation_euler = (Vector(tgt) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
            cam.data.angle = math.radians(fov)
            sc.render.filepath = os.path.join(outdir, f"{r.name}_{v}{'_ao' if ao else ''}.png")
            bpy.ops.render.render(write_still=True)
