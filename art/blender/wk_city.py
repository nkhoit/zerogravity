"""City towers. Origin at base centre, sea level z=0."""
import math
import numpy as np
from wk_core import (Geo, finish, rotz, norm, lerp, interp, smooth, roundpoly, at_z, ellipse, offset, plan_normals, TAU)


def spin(p, a):
    c, s = math.cos(a), math.sin(a)
    return np.stack([p[:, 0] * c - p[:, 1] * s, p[:, 0] * s + p[:, 1] * c], 1)


def slab(g, plan, z, d, h, mat="White", inner=-1.5, under="White"):
    """Projecting floor slab with a rounded nose."""
    g.band(plan, [(inner, z), (d - .35, z), (d, z + h * .5), (d - .2, z + h), (inner, z + h)], [under, mat, mat, mat, None])


def lip(g, plan, z, d, h, mat="White"):
    """Cheapest floor line: three faces."""
    g.band(plan, [(-.2, z), (d, z + h * .15), (d, z + h * .8), (-.2, z + h)], [mat, mat, mat, None])


def plinth(g, plan, z1=9.0, step=5.0, piers=10, green=None, rng=None):
    """Sea-level base: battered concrete caisson, white promenade, glazed lobby line, piers."""
    g.band(plan, [(step * 1.15, -14), (step * .95, 2.2), (step * 1.25, 2.8), (step * 1.25, 3.7)], ["Concrete", "Concrete", "White"], loop=False, caps=(None, "Concrete"))
    g.band(plan, [(step * 1.27, 3.05), (step * 1.29, 3.05), (step * 1.29, 3.3), (step * 1.27, 3.3)], ["LightWarm", "LightWarm", "LightWarm", None])
    g.band(plan, [(0, 3.7), (0, z1)], "Facade", loop=False)
    g.band(plan, [(-2, z1), (step * .55, z1 + .2), (step * .7, z1 + .8), (step * .55, z1 + 1.5), (-.6, z1 + 1.9)], ["LightWarm", "White", "White", "White"], loop=False, caps=(None, "Concrete"))
    n = plan_normals(plan)
    k = len(plan)
    for i in range(piers):
        j = int(i * k / piers)
        p, q = plan[j], n[j]
        g.beam((*(p + q * step * .95), 3.6), (*(p + q * step * .45), z1 + .5), .7, 1.0, "White", up=(q[0], q[1], 0))
    if green:
        for i in range(green):
            j = rng.integers(k)
            t = rng.uniform()
            p = (plan[j] * (1 - t) + plan[(j + 1) % k] * t) + n[j] * step * rng.uniform(.5, 1.0)
            g.blob((*p, 3.6), rng.uniform(1.5, 2.8), "Foliage", rng)


def mech(g, z, s, rng, n=5, spread=6.0, mat="White"):
    """Rooftop plant: chamfered boxes, a duct run and a couple of masts."""
    for i in range(n):
        w, d, h = rng.uniform(.25, .5) * s, rng.uniform(.25, .5) * s, rng.uniform(.18, .42) * s
        c = rng.uniform(-1, 1, 2) * spread
        g.box((c[0], c[1], z + h / 2), (w, d, h), str(rng.choice(["Graphite", "Metal", mat])), ch=min(w, d) * .15, skip_bottom=True)
        g.box((c[0], c[1], z + h + .25), (w * .7, d * .7, .5), "Graphite", skip_bottom=True)


def garden(g, plan, z, rng, n, r=(1.6, 3.0), band=(-4, -1), arc=None):
    nn = plan_normals(plan)
    k = len(plan)
    for i in range(n):
        j = rng.integers(k)
        if arc and not arc(plan[j]):
            continue
        t = rng.uniform()
        p = plan[j] * (1 - t) + plan[(j + 1) % k] * t + nn[j] * rng.uniform(*band)
        g.blob((*p, z), rng.uniform(*r), "Foliage", rng, flat=rng.uniform(.7, 1.15))


def tower_a():
    """Twisting tower: rounded triangle turning through 115 degrees, spiral ribs, two sky lobbies."""
    g, rng = Geo(), np.random.default_rng(1)
    H, top = 306.0, 330.0
    tri = [(34 * math.cos(a), 34 * math.sin(a)) for a in (math.pi / 2, math.pi * 7 / 6, math.pi * 11 / 6)]
    base = roundpoly(tri, 11, 4, 9.5)
    k = len(base)

    def S(z, o=0.0):
        t = z / H
        s = interp(t, [0, .18, .55, 1], [1.12, 1.0, .90, .64])
        return at_z(spin(offset(base * s, o), math.radians(118) * smooth(-.15, 1.12, t)), z)
    lob = [(98, 107), (201, 210)]
    cuts = [z for a, b in lob for z in (a, a, b, b)]
    z, zs = 9.0, [9.0]
    while z < H - 1:
        z = min(z + 8.6, H)
        if not any(a - 3 < z < b + 3 for a, b in lob):
            zs.append(z)
    zs = sorted(zs + [c for a, b in lob for c in (a, b)])
    rings, tags = [], []
    for z in zs:
        lo = [l for l in lob if l[0] == z]
        hi = [l for l in lob if l[1] == z]
        if lo:
            rings += [S(z), S(z + .01, -3.2)]; tags += ["Graphite", "LobbyGlass"]
        elif hi:
            rings += [S(z - .01, -3.2), S(z)]; tags += ["LightWarm", "Facade"]
        else:
            rings.append(S(z)); tags.append("Facade")
    g.loft(rings, lambda i, j: "Facade" if tags[i] == "LobbyGlass" else tags[i], caps=(None, "Concrete"))
    zz = np.linspace(4, H, 40)
    nb = plan_normals(base)
    c_idx = [int(np.argmax(base @ np.array(v))) for v in tri]
    big = c_idx
    ribs = sorted(set(range(0, k, 2)) | set(big))
    for j in ribs:
        main = j in big
        ztop = top - 2 if main else H + 5
        zr = np.concatenate([zz, np.linspace(H, ztop, 4)[1:]]) if main else np.append(zz, ztop)
        P, N = [], []
        for z in zr:
            r = S(z)
            a = math.radians(118) * smooth(-.15, 1.12, z / H)
            c, s = math.cos(a), math.sin(a)
            n = nb[j]
            n = np.array([n[0] * c - n[1] * s, n[0] * s + n[1] * c, 0])
            p = r[j].copy()
            if main:
                p = p + n * 5.5 * smooth(60, 0, z) - n * 5 * smooth(H - 6, top, z)
            P.append(p); N.append(n)
        w = 3.0 if main else .85
        d = 2.2 if main else 1.0
        g.rib(P, N, w, d, "White", sink=1.0 if main else .3, taper=.45, caps=("White", "White"),
              scale=[(lerp(1.15, .55 if main else .8, min(1, z / top)), 1) for z in zr])
    for z in [30, 52, 74, 97, 107.5, 130, 153, 176, 200, 210.5, 233, 256, 280, 305]:
        r = S(z)
        slab(g, r[:, :2], z, 1.25 if z in (97, 107.5, 200, 210.5, 305) else .8, 1.1 if z in (97, 107.5, 200, 210.5, 305) else .7)
    for a, b in lob:
        garden(g, S(a, -1.2)[:, :2], a + 1, rng, 14, (1.0, 1.9), (-1.2, .3))
    # Crown: light ring hung between the three horns.
    r = S(H)[:, :2]
    g.band(r, [(-1.2, 316), (-.2, 316), (-.2, 318.6), (-1.2, 318.6)], ["LightWarm", "White", "White", "White"])
    g.band(r, [(-5, H), (-5, 312), (-6, 313)], ["Graphite", "White"], loop=False, caps=(None, "Metal"))
    mech(g, 313, 9, rng, 5, 6)
    g.tube([(0, 0, 312), (0, 0, 326), (0, 0, 345)], .7, 6, "Metal", up=(0, 1, 0), scale=[1.4, .8, .2], caps="LightAccent")
    plinth(g, base * 1.12 * 1.18, 10, 9, 12, 16, rng)
    finish("tower_a", g, ao=22, rays=80)


def tower_b():
    """Tapered blade, split at the top by a lit slot; one prong outruns the other."""
    g, rng = Geo(), np.random.default_rng(2)

    def blade(z, x0=None, x1=None, o=0.0):
        t = z / 420
        a = interp(t, [0, .12, .6, 1], [37, 32, 25, 18])
        b = interp(t, [0, .12, .6, 1], [18, 15.5, 12.5, 8.5])
        xs = np.linspace(-1, 1, 13)
        lo, hi = (-a if x0 is None else x0), (a if x1 is None else x1)
        X = lo + (hi - lo) * (xs + 1) / 2
        Y = b * np.maximum(0, 1 - np.abs(X / a) ** 2.2) ** .72 * (1 + .12 * X / a)
        e = 1.6 if x0 is None else 0
        top = [(x, max(y, 1.3)) for x, y in zip(X, Y)]
        p = np.array(top[::-1] + [(x, -y) for x, y in top])
        return offset(p, o) if o else p
    SL = 318.0
    zs = np.concatenate([np.linspace(8, SL, 30)])
    g.loft([at_z(blade(z), z) for z in zs], lambda i, j: "White" if j in (12, 25) else "Facade", caps=(None, "Graphite"))
    # Slot walls flare so the opening reads as an eye from kilometres away.

    def gap(z):
        return 1.2 + 6.4 * math.sin(math.pi * min(1, max(0, (z - SL) / 78))) ** .7
    A0, B0 = np.linspace(SL, 420, 13), np.linspace(SL, 393, 11)

    def aw(z):
        return interp(z / 420, [0, .12, .6, 1], [37, 32, 25, 18])
    g.loft([at_z(blade(z, -aw(z), -gap(z) - 1.5), z) for z in B0], lambda i, j: "White" if j in (12, 25) else "Facade", caps=("Graphite", "White"))
    g.loft([at_z(blade(z, gap(z) - 1.5 if z < 398 else -4 + (z - 398) * .3, aw(z)), z) for z in A0], lambda i, j: "White" if j in (12, 25) else "Facade", caps=("Graphite", "White"))
    for s, Z, off in ((-1, B0, -1.5), (1, A0, -1.5)):
        zz = [z for z in Z if z < 397]
        P = [(s * gap(z) + off - s * .05, 0, z) for z in zz]
        g.rib(P, [(-s, 0, 0)] * len(P), 1.6, .22, "LightWarm", sink=.1)
        for q in (-1, 1):
            P = [(s * gap(z) + off, q * (blade(z)[6][1] - .3), z) for z in zz]
            g.rib(P, [norm((-s * .5, q, 0))] * len(P), 1.8, .9, "White", sink=.6)
    g.box((-1.5, 0, 391), (9, 17, 5), "White", ch=1.5)
    # Edge spines: deep white keels full height.
    for s, zt in ((-1, 396), (1, 428)):
        zz = np.linspace(2, zt, 34)
        g.rib([(s * (aw(min(z, 420)) - .6 + 9 * smooth(46, 0, z)), 0, z) for z in zz], [(s, 0, 0)] * 34, 3.8, 2.6, "White", sink=1.2, taper=.35, caps="White",
              scale=[(lerp(1.35, .55, z / 420), 1) for z in zz])
        g.rib([(s * (aw(min(z, 420)) + 1.9 + 9 * smooth(46, 0, z)), 0, z) for z in zz[6:-1]], [(s, 0, 0)] * 27, .5, .3, "LightCool", sink=.1)
    # Horizontal sunshades that tighten as they climb.
    z = 26.0
    while z < 416:
        d = 1.0
        if z < SL - 2:
            p = [blade(z)]
        else:
            p = [blade(z, gap(z) - 1.5 if z < 398 else -4 + (z - 398) * .3, aw(z))]
            if z < 390:
                p.append(blade(z, -aw(z), -gap(z) - 1.5))
        for q in p:
            g.band(q, [(-.2, z), (d, z + .1), (d, z + .55), (-.2, z + .7)], ["White", "White", "White", None])
        z += lerp(21, 7.5, z / 420)
    # Vertical mullion fins on the broad faces.
    for j in (2, 4, 6, 8, 10, 15, 17, 19, 21, 23):
        zz = np.linspace(8, SL - 3, 13)
        P = [(*blade(z)[j], z) for z in zz]
        g.rib(P, [(*plan_normals(blade(z))[j], 0) for z in zz], .7, 1.3, "White", sink=.3, caps=(None, "White"))
    # Terraced shoulder wings at the base.
    for s, h in ((-1, 58), (1, 84)):
        pl = roundpoly([(s * 22, -13), (s * 47, -10), (s * 50, 10), (s * 22, 13)][::s], 4, 3)
        g.band(pl, [(0, 4), (0, h)], "Facade", loop=False, caps=(None, "Concrete"))
        for z in np.arange(16, h + 1, 14 if s > 0 else 10.5):
            slab(g, pl, z, 1.3, .9)
        slab(g, pl, h, 1.6, 1.6)
        garden(g, pl, h + .6, rng, 12, (1.6, 3.0), (-6, -1.6))
        mech(g, h, 7, rng, 0)
    plinth(g, ellipse(58, 30, 30, 2.6), 9, 8, 14, 18, rng)
    g.tube([(9, 0, 418), (9.5, 0, 436), (9.8, 0, 452)], .8, 6, "Metal", up=(0, 1, 0), scale=[1.2, .7, .15], caps="LightAccent")
    finish("tower_b", g, ao=22, rays=80)


def tower_c():
    """Stacked offset discs with hanging gardens."""
    g, rng = Geo(), np.random.default_rng(3)
    z = 11.0
    mods = [(34, 22), (30, 26), (33, 22), (27, 27), (29, 22), (23, 26), (24, 21), (17, 23)]
    prev = None
    for i, (r, h) in enumerate(mods):
        a = i * 2.25 + .4
        off = np.array([math.cos(a), math.sin(a)]) * (0 if i == 0 else 7.5 - i * .35)
        pl = ellipse(r, r * .88, 22, 2.3) @ rotz(a)[:2, :2].T + off
        core = offset(pl, -4.2)
        # Shallow white bowl that carries the terrace.
        g.band(pl, [(-9, z - 3.2), (-3, z - 2.2), (.6, z - .3), (1.6, z + .5), (1.5, z + 1.5), (.9, z + 1.5), (.8, z + .7)],
               ["White", "White", "White", "White", "White", "White"], loop=False, caps=("White", "Concrete"))
        g.band(pl, [(-.2, z - .72), (.35, z - .52), (.3, z - .3), (-.3, z - .5)], ["LightWarm", "LightWarm", "LightWarm", None])
        g.band(core, [(0, z), (0, z + h - 2)], "Facade", loop=False, caps=(None, "Concrete"))
        slab(g, core, z + h - 2.4, 1.1, 1.5)
        garden(g, core, z + h - 2, rng, 5, (1.4, 2.4), (-5, -2))
        nf = int((h - 3) // 5.2)
        for f in range(1, nf + 1):
            zz = z + f * (h - 2.5) / (nf + 1)
            lip(g, core, zz, 1.9 + .8 * ((f + i) % 2), .8)
        for j in range(0, 22, 4):
            n = plan_normals(core)[j]
            g.rib([(*(core[j] + n * .1), z), (*(core[j] + n * .1), z + h - 2)], [(*n, 0)] * 2, .8, 1.5, "White", sink=.3)
        garden(g, pl, z + .8, rng, 10 if i else 22, (1.8, 3.2), (-2.6, -.4))
        # Trailing planting over the lip.
        for q in range(3):
            j = rng.integers(22)
            n = plan_normals(pl)[j]
            g.blob((*(pl[j] + n * 1.0), z - .4), rng.uniform(1.0, 1.6), "Foliage", rng, flat=1.1)
        z += h
        last = (pl, off)
    pl, off = last
    slab(g, pl, z - 2.2, -1.0, 2.2, inner=-12)
    g.band(offset(pl, -5), [(0, z - .2), (0, z + 3), (-1, z + 4)], ["Graphite", "White"], loop=False, caps=(None, "Metal"))
    m = Geo(); mech(m, z + 4, 6, rng, 4, 3.5); g.merge(m, t=(*off, 0))
    for q in range(5):      # crown of leaning masts
        a = q / 5 * TAU
        c, s = math.cos(a), math.sin(a)
        g.tube([(off[0] + 9 * c, off[1] + 9 * s, z - 1), (off[0] + 11 * c, off[1] + 11 * s, z + 6), (off[0] + 9.5 * c, off[1] + 9.5 * s, z + 13)], .5, 5, "White", up=(s, -c, 0), scale=[1.5, 1, .3], caps="LightAccent")
    plinth(g, ellipse(42, 38, 30, 2.3), 9, 9, 14, 24, rng)
    finish("tower_c", g, ao=16, rays=80)


def tower_d():
    """Two leaning crescents that nearly touch, tied by glazed bridges."""
    g, rng = Geo(), np.random.default_rng(4)
    tops = {-1: 280.0, 1: 248.0}

    def cx(z, s):
        return s * interp(z / 280, [0, .25, .55, .8, 1], [33, 25, 21, 24, 31])

    def plan(z, s, o=0.0):
        t = z / 280
        k = interp(t, [0, .3, 1], [1.12, 1, .72])
        # Outer side a taut arc, inner side slightly hollow.
        a = np.linspace(-1.12, 1.12, 13)
        outer = np.stack([np.cos(a) * 17 - 6, np.sin(a) * 25], 1)
        y = np.linspace(1, -1, 7)
        inner = np.stack([-9 + 2.2 * (1 - y ** 2), y * 21], 1)
        p = np.concatenate([outer, inner]) * k
        p[:, 0] *= s
        p[:, 0] += cx(z, s)
        return offset(p[::s], o)
    for s in (-1, 1):
        T = tops[s]
        zs = np.linspace(7, T, 26)
        kk = len(plan(0, s))
        g.loft([at_z(plan(z, s), z) for z in zs], lambda i, j: "Graphite" if i in (8, 17) else "Facade", caps=(None, "Concrete"))
        zz = np.linspace(4, T + 7, 26)
        for j in range(0, kk):
            jj = j if s > 0 else kk - 1 - j
            if jj < 13 and jj % 2 == 0:
                e = jj in (0, 12)
                m = jj == 6
                P = [(*plan(min(z, T), s)[j], z) for z in zz]
                N = [(*plan_normals(plan(min(z, T), s))[j], 0) for z in zz]
                g.rib(P, N, 2.6 if e else (1.8 if m else .9), 2.6 if e else (2.0 if m else 1.2), "White", sink=.8 if e or m else .3, taper=.45, caps="White")
        for z in np.arange(22, T, 19.5):
            slab(g, plan(z, s), z, .7, .8)
        slab(g, plan(T, s), T - .5, 1.4, 1.8)
        c = np.array([cx(T, s), 0, 0])
        g.band(plan(T, s), [(-4, T), (-4.4, T + 6), (-5.4, T + 7)], ["Graphite", "White"], loop=False, caps=(None, "Metal"))
        m = Geo(); mech(m, T + 7, 7, rng, 4, 4); g.merge(m, t=c)
        g.tube([c + [0, 0, T + 6], c + [0, 0, T + 20], c + [0, 0, T + 34]], .6, 6, "Metal", up=(0, 1, 0), scale=[1.2, .8, .2], caps="LightAccent")
        # Lit seam down the inner face.
        P = [(plan(z, s)[(16 if s > 0 else 3)][0] - s * .05, 0, z) for z in zs]
        g.rib(P, [(-s, 0, 0)] * len(P), 1.2, .3, "LightWarm", sink=.1)
    for z, w, h, gar in ((88, 9, 6, 0), (150, 12, 9, 1), (212, 9, 6, 0)):
        x0, x1 = cx(z, -1) + 5, cx(z, 1) - 5
        xs = np.linspace(x0, x1, 9)
        rings = []
        for x in xs:
            u = 1 + .25 * abs(2 * (x - x0) / (x1 - x0) - 1) ** 2
            zc = z + 1.2 * (1 - (2 * (x - x0) / (x1 - x0) - 1) ** 2)
            rings.append([(x, a * w * u / 2, zc + b * h * u / 2) for a, b in ((-.75, -1), (.75, -1), (1, -.55), (1, .5), (.7, .72), (-.7, .72), (-1, .5), (-1, -.55))])
        g.loft(rings, lambda i, j: "Facade" if j in (2, 6) else ("LightWarm" if j == 0 and i % 2 else "White"))
        for i in range(0, 9):
            r = [np.array(p) for p in rings[i]]
            c = sum(r) / 8
            g.rib(r, [norm((p - c) * [0, 1, 1]) for p in r], .7, .5, "White", loop=True)
        if gar:
            for q in range(12):
                g.blob((rng.uniform(x0 + 3, x1 - 3), rng.uniform(-3.4, 3.4), z + 4.1), rng.uniform(1.0, 1.9), "Foliage", rng)
    pl = roundpoly([(-56, -28), (56, -28), (56, 28), (-56, 28)], 16, 5, 12)
    plinth(g, pl, 9, 8, 16, 26, rng)
    # Podium vault between the towers.
    for y in np.linspace(-20, 20, 7):
        g.rib([(20 * math.cos(a), y, 10 + 12 * math.sin(a)) for a in np.linspace(0, math.pi, 11)], [(math.cos(a), 0, math.sin(a)) for a in np.linspace(0, math.pi, 11)], 1.2, 1.0, "White")
    g.loft([[(19.6 * math.cos(a), y, 10 + 11.6 * math.sin(a)) for a in np.linspace(0, math.pi, 11)] for y in (-20, 20)], "Facade", caps="Facade")
    finish("tower_d", g, ao=20, rays=80)


def tower_e():
    """Glass drum in a white diagrid."""
    g, rng = Geo(), np.random.default_rng(5)

    def R(z):
        return interp(z / 250, [0, .2, .6, .88, 1], [32, 26.5, 22.5, 25, 28])
    H = 224.0
    n = 26
    zs = np.linspace(7, H, 18)
    circ = ellipse(1, 1, n)
    g.loft([at_z(circ * (R(z) - 3.4), z) for z in zs], "Facade", caps=(None, "Concrete"))
    M, LV = 12, 9
    lev = np.linspace(4, 250, LV + 1)
    node = lambda i, l: ((i + .5 * (l % 2)) / M * TAU, lev[l])
    for l in range(LV):
        for i in range(M):
            for q in (0, 1):
                a0, z0 = node(i, l)
                a1, z1 = node(i + (q if l % 2 else q - 1), l + 1)
                P, N = [], []
                for t in np.linspace(0, 1, 3):
                    a, z = lerp(a0, a1, t), lerp(z0, z1, t)
                    P.append((R(z) * math.cos(a), R(z) * math.sin(a), z)); N.append((math.cos(a), math.sin(a), 0))
                w = lerp(1.9, 1.15, l / LV)
                g.sweep(P, [(-.5, -.35), (0, -.6), (.5, -.35), (.36, .5), (-.36, .5)], "White", up=N, scale=[(w, w)] * 3)
    for l in range(1, LV):
        for i in range(M):
            a, z = node(i, l)
            c, s = math.cos(a), math.sin(a)
            w = lerp(1.9, 1.15, l / LV)
            g.box((R(z) * c, R(z) * s, z), (w * 1.3, w * 1.7, w * 2.4), "Metal" if l % 2 else "White", ch=0, M=rotz(a))
            g.beam((R(z) * c, R(z) * s, z), ((R(z) - 4) * c, (R(z) - 4) * s, z), .7, .7, "Graphite")
        zz = lev[l]
        if zz < H:
            slab(g, circ * (R(zz) - 3.4), zz - .6, 2.6, 1.2)
            g.band(circ * (R(zz) - 3.4), [(.02, zz - 1.5), (.25, zz - 1.5), (.25, zz - .75), (.02, zz - .75)], ["LightWarm", "LightWarm", "LightWarm", None])
        mid = (lev[l] + lev[l + 1]) / 2
        if mid < H:
            for q in (.5,):
                zq = lerp(lev[l], lev[l + 1], q)
                lip(g, circ * (R(zq) - 3.4), zq, .8, .7)
    # Open crown.
    g.band(circ * R(250), [(-1.4, 247.4), (.9, 247.4), (1.3, 248.6), (.9, 250.2), (-1.4, 250.2)], ["LightWarm", "White", "White", "White", "Graphite"])
    g.band(circ * (R(H) - 8), [(0, H), (0, H + 10), (-2, H + 11.4)], ["Facade", "White"], loop=False, caps=(None, "Metal"))
    g.band(circ * 13, [(-13 + .01, H + 15), (0, H + 15), (.8, H + 15.8), (0, H + 16.6)], ["White", "White", "White"], loop=False, caps=("White", "Concrete"))
    g.band(circ * 9, [(0, H + 16.65), (1, H + 16.65), (1, H + 16.8), (0, H + 16.8)], "LightCool")
    mech(g, H + 11, 6, rng, 4, 8)
    garden(g, circ * (R(H) - 4), H, rng, 20, (1.2, 2.3), (-3.6, -.8))
    g.tube([(0, 0, H + 10), (0, 0, H + 16)], 3, 8, "Graphite", up=(0, 1, 0))
    plinth(g, circ * 36, 9, 9, 12, 20, rng)
    finish("tower_e", g, ao=18, rays=80)


def tower_f():
    """Sail: straight mast on one edge, bellied curtain wall with white battens."""
    g, rng = Geo(), np.random.default_rng(6)

    def W(z):
        return interp(z / 300, [0, .15, .4, .7, .9, 1], [40, 47, 49, 36, 17, 5])

    def belly(z):
        return interp(z / 300, [0, .35, .7, 1], [13, 19, 13, 2.5])
    n = 15

    def plan(z, o=0.0):
        w, b = W(z), belly(z)
        t = np.linspace(0, 1, n)
        x = -24 + w * t
        front = np.stack([x, -b * np.sin(np.pi * np.clip(t, 0, 1) ** .8) ** .85 - 3.2 * (1 - t) - .4], 1)
        back = np.stack([x, 5.5 * (1 - t) ** .5 + b * .32 * np.sin(np.pi * t) + .4], 1)[::-1]
        p = np.concatenate([front, back])
        return offset(p, o) if o else p
    zs = np.linspace(7, 296, 34)
    g.loft([at_z(plan(z), z) for z in zs], lambda i, j: "White" if j == n - 1 or j == 2 * n - 1 else ("Graphite" if (i in (11, 22)) else "Facade"), caps=(None, "White"))
    # Battens: continuous white blades wrapping the front, lit underneath at every third.
    for i, z in enumerate(np.arange(20, 292, 10.4)):
        p = plan(z)[:n]
        nn = plan_normals(plan(z))[:n]
        P = [(*q, z) for q in p]
        d = 2.4 if i % 3 == 0 else 1.2
        g.sweep(P, [(-.3, -.45), (d, -.25), (d, .1), (-.3, .35)], lambda a, j: None if j == 3 else ("White"), up=(0, 0, 1),
                scale=[(1, 1)] * n, caps="White")
        if i % 3 == 0:
            g.sweep([np.array(q) + [*m * .5, -.5] for q, m in zip(P, nn)], [(-.25, -.1), (.25, -.1), (.25, .1), (-.25, .1)], "LightWarm")
        b = plan(z)[n:]
        g.sweep([(*q, z) for q in b], [(-.2, -.35), (.9, -.25), (.9, .2), (-.2, .3)], lambda a, j: None if j == 3 else "White", caps="White")
    # Mast.
    zz = np.linspace(0, 344, 30)
    g.sweep([(-25.6 - 6 * smooth(40, 0, z) + 2.5 * (z / 344) ** 3, 1.2, z) for z in zz],
            [(-.5, -.3), (-.2, -.5), (.2, -.5), (.5, -.3), (.5, .3), (.2, .5), (-.2, .5), (-.5, .3)], "White", up=(1, 0, 0),
            scale=[(lerp(11, 9, z / 280) if z < 280 else lerp(9, 1.0, (z - 280) / 64), lerp(6.2, 4.6, z / 280) if z < 280 else lerp(4.6, .8, (z - 280) / 64)) for z in zz], caps="LightAccent")
    g.rib([(-28.4 - 6 * smooth(40, 0, z) + 2.5 * (z / 344) ** 3, 1.2, z) for z in zz[3:24]], [(-1, 0, 0)] * 21, 1.0, .4, "LightCool", sink=.5)
    # Leech rib: free edge of the sail.
    zz = np.linspace(4, 298, 34)
    g.rib([(-24 + W(z), 0, z) for z in zz], [(1, -.2, 0)] * 34, 2.6, 2.0, "White", sink=.8, taper=.5, caps="White")
    # Vertical stiffeners fan up the front.
    for j in (3, 6, 9, 12):
        P = [(*plan(z)[j], z) for z in zz]
        g.rib(P, [(*plan_normals(plan(z))[j], 0) for z in zz], .8, 1.5, "White", sink=.3, caps="White")
    # Low companion wing and rear lift core.
    pl = roundpoly([(4, 4), (34, 4), (30, 26), (2, 24)], 5, 3)
    g.band(pl, [(0, 4), (0, 118)], "Facade", loop=False, caps=(None, "Concrete"))
    for z in np.arange(16, 118, 12.75):
        slab(g, pl, z, 1.1, .8)
    slab(g, pl, 118, 1.6, 1.8)
    garden(g, pl, 119, rng, 16, (1.6, 2.8), (-5, -1.6))
    m = Geo(); mech(m, 118.4, 8, rng, 4, 4); g.merge(m, t=(17, 15, 0))
    for j in range(0, len(pl), 4):
        q = plan_normals(pl)[j]
        g.rib([(*pl[j], 5), (*pl[j], 60), (*pl[j], 123)], [(*q, 0)] * 3, 1.2, 1.4, "White", caps="White")
    plinth(g, ellipse(46, 36, 36, 2.6) + [2, 4], 9, 9, 13, 24, rng)
    finish("tower_f", g, ao=20, rays=80)


def tower_g():
    """Landmark spire: three white buttresses round a glass core, ring platforms, long needle."""
    g, rng = Geo(), np.random.default_rng(7)

    def R(z):
        return interp(z, [0, 40, 110, 220, 340, 440, 520, 560], [52, 37, 27, 20, 14.5, 10.4, 6.8, 4.2])
    # Glass core with three lobes.
    n = 21
    th = np.arange(n) / n * TAU
    lob = np.stack([np.cos(th), np.sin(th)], 1) * (.80 + .17 * np.cos(3 * th + math.pi))[:, None]
    zs = np.concatenate([np.linspace(8, 110, 9), np.linspace(125, 540, 21)])
    g.loft([at_z(lob * R(z), z) for z in zs], lambda i, j: "Graphite" if i in (12, 17, 22) else "Facade", caps=(None, "White"))
    zz = np.concatenate([np.linspace(-4, 110, 11), np.linspace(128, 548, 18)])
    for k in range(3):
        a = k / 3 * TAU
        o = np.array([math.cos(a), math.sin(a), 0])
        sc = [(lerp(1, .26, (z / 560) ** .8 if z > 0 else 0), lerp(1, .32, max(0, z) / 560)) for z in zz]
        P = [o * R(z) * .92 + [0, 0, z] for z in zz]
        g.sweep(P, [(-3.4, -5), (3.4, -5), (3.2, 1), (1.3, 4.6), (-1.3, 4.6), (-3.2, 1)], "White", up=[o] * len(P), scale=sc, caps="White")
        g.sweep([p + o * (4.7 * s[1]) for p, s in zip(P, sc)][5:-2], [(-.45, -.2), (.45, -.2), (.45, .15), (-.45, .15)], "LightWarm", up=o, caps="LightWarm", scale=sc[5:-2])
        # Slim secondary rib in each glass bay.
        b = a + math.pi / 3
        o2 = np.array([math.cos(b), math.sin(b), 0])
        for da in (-.24, .24):
            oo = np.array([math.cos(b + da), math.sin(b + da), 0])
            rr = .80 + .17 * math.cos(3 * (b + da) + math.pi)
            g.rib([oo * R(z) * rr + [0, 0, z] for z in zz[1:]], [oo] * (len(zz) - 1), 1.1, 1.4, "White", caps="White", scale=[(lerp(1, .4, max(0, z) / 560), lerp(1, .5, max(0, z) / 560)) for z in zz[1:]])
    for z in np.arange(26, 500, 36):
        g.band(lob * R(z), [(-.2, z), (.9, z + .15), (.9, z + .8), (-.2, z + 1)], ["White", "White", "White", None])
    # Ring platforms, each floated off the shaft on struts.
    c = ellipse(1, 1, 26)
    for z, r, w in ((132, 52, 11), (262, 41, 9), (376, 30, 7), (470, 21, 5)):
        main, g = g, Geo()
        g.band(c * r, [(-w, z + .6), (-w * .5, z - 1.4), (-.6, z - 1.2), (0, z + .2), (.5, z + 2.0), (0, z + 2.6), (-.6, z + 2.7), (-w, z + 2.4)],
               ["White", "White", "White", "White", "White", "White", "Concrete", "Graphite"])
        g.band(c * r, [(-w * .52, z - 1.6), (-w * .34, z - 1.6), (-w * .34, z - 1.3), (-w * .52, z - 1.3)], "LightWarm")
        g.band(c * r, [(.42, z + 1.3), (.62, z + 1.3), (.62, z + 1.7), (.42, z + 1.7)], ["LightCool"] * 3 + [None])
        g.band(c * (r - w * .55), [(-w * .28, z + 2.4), (w * .18, z + 2.4), (w * .24, z + 5.6), (-w * .34, z + 5.6)], ["Graphite", "Facade", "White", "Facade"])
        g.band(c * (r - w * .55), [(-w * .42, z + 5.6), (w * .34, z + 5.6), (w * .3, z + 6.3), (-w * .42, z + 6.3)], "White")
        for k in range(9):
            a = k / 9 * TAU
            o = np.array([math.cos(a), math.sin(a), 0])
            g.beam(o * (r - w * .8) + [0, 0, z + .2], o * R(z - 20) * .85 + [0, 0, z - r * .55], .55, 1.2, "White" if k % 3 == 0 else "Metal", up=o)
            g.beam(o * (r - w + .3) + [0, 0, z + 1.6], o * R(z) * .8 + [0, 0, z + 1.6], .5, .7, "Graphite")
        garden(g, c * r, z + 2.6, rng, int(r * .42), (1.1, 2.2), (-w * .32, -1.2))
        # Each ring is canted a few degrees, precessing up the shaft.
        a, tilt = z * .012, math.radians(6.5)
        ax = np.array([math.cos(a), math.sin(a), 0])
        K = np.array([[0, 0, ax[1]], [0, 0, -ax[0]], [-ax[1], ax[0], 0]])
        M = np.eye(3) + math.sin(tilt) * K + (1 - math.cos(tilt)) * K @ K
        for v in g.v:
            v[:, 2] -= z
        g.soft = [(i, k, c_ - [0, 0, z], q) for i, k, c_, q in g.soft]
        main.merge(g, M, (0, 0, z))
        g = main
    # Needle.
    g.tube([(0, 0, z) for z in (536, 548, 566, 590, 615, 640)], 1, 8, "Metal", up=(0, 1, 0), scale=[4.2, 3.0, 1.9, 1.2, .7, .12], caps="Metal")
    for z, r in ((556, 5.0), (574, 3.6), (596, 2.4)):
        g.band(ellipse(1, 1, 16) * r, [(-1.4, z), (0, z + .3), (0, z + 1.3), (-1.4, z + 1.6)], ["White", "LightAccent", "White", "Graphite"])
    plinth(g, ellipse(60, 60, 30), 11, 12, 18, 26, rng)
    finish("tower_g", g, ao=22, rays=80)


def tower_h():
    """Terminal arcology: planted terraces under a run of overlapping white shells."""
    g, rng = Geo(), np.random.default_rng(8)
    n = 44
    z = 9.0
    steps = [(74, 44, 9), (68, 40, 9), (60, 35, 9), (51, 29, 9)]
    for i, (a, b, h) in enumerate(steps):
        pl = ellipse(a, b, n, 2.5) + [-3 * i, 0]
        g.band(offset(pl, -3.2), [(0, z), (0, z + h)], "Facade", loop=False)
        g.band(pl, [(-5, z + h - .8), (0, z + h - .3), (1.6, z + h + .5), (1.8, z + h + 1.5), (1.2, z + h + 1.9), (.7, z + h + 1.1)], ["White"] * 5, loop=False, caps=(None, "Concrete"))
        g.band(pl, [(-1.4, z + h - .72), (-.7, z + h - .55), (-.7, z + h - .4), (-1.4, z + h - .5)], "LightWarm")
        nn = plan_normals(pl)
        for j in range(0, n, 2):
            g.beam((*(pl[j] - nn[j] * 2.6), z), (*(pl[j] + nn[j] * .4), z + h), .6, 1.3, "White", up=(*nn[j], 0))
        garden(g, pl, z + h + 1, rng, 70 - i * 9, (1.5, 3.4), (-5, -.8))
        z += h
    # Shell roof: seven ribbed vaults, each larger than the last, leaning seaward.
    N = 7
    for k in range(N):
        t = k / (N - 1)
        x = lerp(-50, 40, t)
        hh = 14 + 32 * math.sin(lerp(.55, 2.35, t))
        bb = 14 + 17 * math.sin(lerp(.5, 2.4, t))
        lean = 16

        def P(a, dx, d):
            c, s = math.cos(a), math.sin(a)
            return np.array([x + dx + lean * s ** 1.6 * (.35 + .65 * t), (bb + d) * c, z + 1 + (hh + d) * s ** .85])
        A = np.linspace(0, math.pi, 15)
        w = 15.5
        rings = []
        for a in A:
            f = .35 + .65 * math.sin(a) ** .7
            rings.append([P(a, -w * .5 * f, -2.6), P(a, 0, -.9), P(a, w * .5 * f, 1.0), P(a, w * .5 * f + .7, 1.9), P(a, 0, 1.0), P(a, -w * .5 * f, -1.7)])
        g.loft(rings, lambda i, j: "LightWarm" if j == 2 and 1 < i < 12 else "White", caps="White")
        if k < N - 1:
            rg = [[P(a, w * .30, -2.6), P(a, w * 1.02, -4.6), P(a, w * 1.02, -5.2), P(a, w * .3, -3.2)] for a in A]
            g.loft(rg, lambda i, j: "Facade" if j in (0, 2) else "Graphite")
        for s in (-1, 1):
            g.box((x, s * (bb + .3), z - .6), (6.5, 4, 4), "Graphite", ch=1)
    # Beacon mast and docking arms.
    g.sweep([(48, 0, 38), (51, 0, 62), (52, 0, 84), (52, 0, 100)], [(-.5, -.3), (0, -.5), (.5, -.3), (.5, .3), (0, .5), (-.5, .3)], "White", up=(1, 0, 0), scale=[(7, 5), (4.6, 3.4), (3, 2.2), (.8, .8)], caps="LightAccent")
    c = ellipse(1, 1, 20)
    g.band(c * 9 + [52, 0], [(-6, 78), (0, 79.5), (.6, 81), (0, 82.2), (-6, 82.2)], ["White", "Facade", "White", "White", "Graphite"])
    for s in (-1, 1):
        for x in (-44, -8, 28):
            g.beam((x, s * 40, 7), (x, s * 66, 6), 7, 2.2, "White", caps="White")
            g.box((x, s * 68, 5.6), (13, 9, 2.6), "Graphite", ch=2.4)
            g.box((x, s * 68, 7.05), (11.5, 7.6, .3), "Concrete", ch=2.1)
            g.beam((x, s * 41, 8.25), (x, s * 63.5, 7.3), .5, .15, "LightCool")
            g.tube([(x, s * 68, -14), (x, s * 68, 4.5)], 1.8, 8, "Concrete", up=(1, 0, 0))
    plinth(g, ellipse(76, 46, n, 2.5), 9, 4, 0, 20, rng)
    finish("tower_h", g, ao=16, rays=80)


def midrise():
    g, rng = Geo(), np.random.default_rng(9)
    B = [(-24, -12, 30, 26, 118, .1), (12, 14, 26, 24, 92, -.15), (18, -22, 28, 20, 64, .05), (-20, 24, 22, 20, 76, .2)]
    for i, (x, y, w, d, h, a) in enumerate(B):
        pl = spin(roundpoly([(-w / 2, -d / 2), (w / 2, -d / 2), (w / 2, d / 2), (-w / 2, d / 2)], 5, 1), a) + [x, y]
        up = offset(pl, -3)
        zs = h * (.66 if i % 2 == 0 else .8)
        g.band(pl, [(0, 2), (0, zs * .5), (0, zs)], "Facade", loop=False, caps=(None, "Concrete"))
        g.band(up, [(0, zs), (0, h)], "Facade", loop=False, caps=(None, "Concrete"))
        for z, p in ((zs * .5, pl), (zs, pl), (h, up)):
            g.band(p, [(-.4, z - .2), (1.0, z), (1.0, z + 1.4), (-.8, z + 1.6)], ["White"] * 3 + [None])
        for j in (0, 1, 2, 3, 4, 5, 6, 7):
            q = plan_normals(pl)[j]
            if j % 2 == 0:
                g.rib([(*pl[j], 2), (*pl[j], zs)], [(*q, 0)] * 2, 1.6, 1.2, "White")
        for q in range(2):
            s = rng.uniform(4, 8)
            g.box((x + rng.uniform(-5, 5), y + rng.uniform(-4, 4), h + s * .3), (s, s * .8, s * .6), "Graphite" if q else "White", skip_bottom=True)
        if i < 2:
            g.band(pl, [(1.02, zs + .3), (1.2, zs + .3), (1.2, zs + .7), (1.02, zs + .7)], ["LightWarm"] * 3 + [None])
    pl = roundpoly([(-46, -38), (38, -38), (38, 40), (-46, 40)], 12, 2)
    g.band(pl, [(0, -12), (-1, 2), (.5, 2.6), (.5, 4)], ["Concrete", "Concrete", "White"], loop=False, caps=(None, "Concrete"))
    finish("midrise", g, ao=16, rays=80)


BUILDERS = {f.__name__: f for f in (tower_a, tower_b, tower_c, tower_d, tower_e, tower_f, tower_g, tower_h, midrise)}


def build(want):
    for n, f in BUILDERS.items():
        if want(n):
            f()
