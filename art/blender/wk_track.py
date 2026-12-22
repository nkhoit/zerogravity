"""Track modules (bent along the course by the game) and rigid trackside structures."""
import math
import numpy as np
from wk_core import Geo, finish, rotz, norm, lerp, interp, smooth, roundpoly, at_z, ellipse, TAU


def yrings(pts, ys):
    return [[(x, y, z) for x, z in pts] for y in ys]


# ---------------------------------------------------------------- modules
def wall():
    g, L = Geo(), 8.0
    P = [(0.00, -0.34, "Graphite"), (0.00, 0.11, "Graphite"), (0.10, 0.15, "LightCool"), (0.12, 0.25, "Graphite"),
         (0.05, 0.31, "Graphite"), (0.17, 0.75, "Graphite"), (0.33, 0.80, "LightAccent"), (0.36, 0.98, "White"),
         (0.15, 1.05, "White"), (0.14, 1.13, "White"), (0.25, 1.40, "Graphite"), (0.275, 1.445, "White"), (0.40, 1.62, "White"),
         (0.60, 1.71, "White"), (0.84, 1.69, "White"), (1.12, 1.48, "White"), (1.36, 1.10, "White"),
         (1.36, 0.98, "Graphite"), (1.08, 0.82, "Graphite"), (0.92, -0.34, "Graphite")]
    pts = [(x, z) for x, z, _ in P]
    g.loft(yrings(pts, [0, 0.10, 2, 4, 6, 8]),
           lambda i, j: "Graphite" if i == 0 and P[j][2] == "White" else P[j][2])
    for k in range(8):       # cooling ribs on the inner face
        y = 0.5 + k
        q = [(0.09, 0.285), (0.005, 0.33), (0.10, 0.73), (0.20, 0.765)]
        g.loft([[(x, y + s * .07, z) for x, z in q] for s in (-1, 1)],
               lambda i, j: None if j == 3 else "Graphite", caps="Graphite")
    for k in range(4):       # outer brackets under the cowl
        y = 1.0 + 2 * k
        q = [(0.94, -0.3), (1.12, -0.3), (1.30, 0.94), (1.06, 0.84)]
        g.loft([[(x, y + s * .09, z) for x, z in q] for s in (-1, 1)],
               lambda i, j: None if j in (3, 2) else "Graphite", caps="Graphite")
    # Raked blade fin with a lit leading edge: the thing that flicks past the camera.
    rings = []
    for x, y, z, c, t in ((1.02, 3.55, 0.70, 1.9, .34), (1.42, 3.72, 1.25, 1.5, .30),
                          (1.72, 4.02, 1.85, 1.05, .22), (1.84, 4.34, 2.35, .70, .14), (1.86, 4.50, 2.60, .42, .08)):
        rings.append([(x + a * t, y + b * c, z + b * c * -0.12) for a, b in
                      ((-.16, -.5), (.16, -.5), (.5, -.1), (.35, .35), (0, .5), (-.35, .35), (-.5, -.1))])
    g.loft(rings, lambda i, j: "LightAccent" if j == 0 and i in (1, 2) else "White", caps=(None, "White"))
    finish("wall", g, ao=1.3, rays=96, copies=[(0, L, 0), (0, -L, 0)], angle=30,
           occluders=[[(-9, -8, 0), (0, -8, 0), (0, 16, 0), (-9, 16, 0)]])


def girder():
    g, L = Geo(), 16.0
    P = [(0, -4.5, "White"), (2.1, -4.5, "White"), (2.75, -4.12, "LightCool"), (2.95, -3.82, "White"),
         (3.75, -2.15, "Graphite"), (4.4, -1.72, "Graphite"), (11.4, -1.18, "Graphite"), (13.5, -1.12, "LightAccent"),
         (13.85, -1.14, "White"), (14.35, -1.75, "White"), (15.0, -1.98, "White"), (15.6, -1.72, "White"),
         (15.95, -1.1, "White"), (16.0, -0.35, "White")]
    pts = [(x, z) for x, z, _ in P]
    g.loft(yrings(pts, np.arange(0, 17, 2.0)), lambda i, j: P[j][2], closed=False, inside=(6, 8, -0.4))
    for k in range(4):
        y = 2 + 4 * k
        # Tapered outrigger with a white flange.
        q = [(2.9, -3.75), (13.95, -1.62), (13.7, -1.1), (4.0, -1.7)]
        g.loft([[(x, y + s * .22, z) for x, z in q] for s in (-1, 1)],
               lambda i, j: "Graphite" if j == 0 else None, caps="Graphite")
        f = [(3.0, -3.86), (14.0, -1.72), (14.0, -1.60), (3.0, -3.72)]
        g.loft([[(x, y + s * .5, z) for x, z in f] for s in (-1, 1)], "White", caps="White")
        # Collar around the keel.
        c0 = [(0, -4.5), (2.1, -4.5), (2.75, -4.12), (3.75, -2.15)]
        c1 = [(0, -4.66), (2.17, -4.66), (2.92, -4.2), (3.95, -2.2)]
        r = [[(x, yy, z) for x, z in c] for c, yy in ((c0, y - .45), (c1, y - .35), (c1, y + .35), (c0, y + .45))]
        g.loft(r, "Graphite", closed=False, inside=(1, y, -3))
    for x, z, r, k, m in ((5.6, -2.35, .26, 6, "Metal"), (6.7, -2.1, .17, 4, "Graphite")):
        a = np.arange(k) / k * TAU + .4
        g.loft([[(x + r * math.cos(t), y, z + r * math.sin(t)) for t in a] for y in np.arange(0, 17, 2.0)], m)
    for y, x in ((4, 9.2), (12, 9.8)):
        g.box((x, y, -1.68), (1.8, 2.2, .75), "White", ch=.3, tt=1.15)
        g.box((x, y, -2.08), (1.1, .16, .08), "LightWarm", skip_bottom=False)
    finish("girder", g, ao=3.5, rays=96, copies=[(0, L, 0), (0, -L, 0)],
           occluders=[[(-16, -16, -.3), (16.4, -16, -.3), (16.4, 32, -.3), (-16, 32, -.3)],
                      [(0, -16, -4.5), (0, -16, 0), (0, 32, 0), (0, 32, -4.5)]])


def tunnel():
    g, L = Geo(), 16.0
    A, B, N = 17.0, 11.2, 2.7

    def arch(t, d=0.0):
        """t in 0..1 from right springing to left; d offsets outward."""
        a = t * math.pi
        c, s = math.cos(a), math.sin(a)
        p = np.array([A * np.sign(c) * abs(c) ** (2 / N), B * abs(s) ** (2 / N)])
        n = norm(np.array([np.sign(c) * abs(c) ** (2 - 2 / N) / A, abs(s) ** (2 - 2 / N) / B]) + 1e-9)
        return p + n * d
    ys = np.arange(0, 17, 2.0)
    # Solid shell in two strips, leaving a long clerestory on the +X shoulder.
    lo, hi = (0.0, 0.20), (0.44, 1.0)
    seams = {.62: .628, .80: .808}
    for (t0, t1), k in ((lo, 5), (hi, 11)):
        ts = list(np.linspace(t0, t1, k + 1))
        if t0:      # graphite reveals running the length of the vault
            ts = sorted([t for t in ts if min(abs(t - s) for s in seams) > .02] + [q for p in seams.items() for q in p])
        ts = np.array(ts)
        k = len(ts) - 1
        inner = [arch(t, 0.0) for t in ts]
        outer = [arch(t, 0.75) for t in ts[::-1]]
        pts = inner + outer
        pts[0] = pts[0] + [0, 0] if t0 > 0 else np.array([A, -0.35])
        if t0 == 0:
            pts[-1] = np.array([A + .75, -0.35])
        if t1 == 1:
            pts[k] = np.array([-A, -0.35]); pts[k + 1] = np.array([-A - .75, -0.35])

        def m(i, j, ts=ts, k=k):
            if j < k:
                z = arch((ts[j] + ts[j + 1]) / 2)[1]
                return "Graphite" if z < 4.2 or ts[j + 1] - ts[j] < .01 else "White"
            return "White" if j != k and j != 2 * k + 1 else "Graphite"
        g.loft(yrings(pts, ys), m, caps="Graphite")
    # Clerestory: glass below, open sky above, split by a slim mullion.
    ts = np.linspace(0.20, 0.33, 4)
    pts = [arch(t, .34) for t in ts] + [arch(t, .42) for t in ts[::-1]]
    g.loft(yrings(pts, ys), "GlassClear")
    for t in (0.33,):
        c = arch(t, .38)
        g.loft(yrings([c + q for q in ([-.35, -.2], [.25, -.4], [.4, .1], [-.2, .35])], ys), "White")
    # Continuous strips with a graphite housing on each side.
    for s in (1, -1):
        q = [(A - .02, 2.55), (A - .34, 2.62), (A - .40, 2.72), (A - .40, 3.02), (A - .34, 3.12), (A - .1, 3.2)]
        g.loft(yrings([(s * x, z) for x, z in q], ys),
               lambda i, j: None if j == 5 else ("LightCool" if j == 2 else "Graphite"))
    # Main ribs: deep portal frames, lit on the soffit.
    n = 20
    for y, big in ((2, 1), (6, 0), (10, 1), (14, 0)):
        w, din, dout = (.62, .75, 1.5) if big else (.22, .28, 1.05)
        prof = [(-w, .1), (-w * .8, -din), (-w * .28, -din), (-w * .22, -din + .12), (w * .22, -din + .12),
                (w * .28, -din), (w * .8, -din), (w, .1), (w * .7, dout), (-w * .7, dout)]
        if not big:
            prof = [prof[i] for i in (0, 1, 6, 7, 8, 9)]
        rings = []
        for i in range(n + 1):
            t = i / n
            f = 1 + .55 * abs(2 * t - 1) ** 3
            r = []
            for a, d in prof:
                # Ribs die into the wall at the base so they never stand in the racing line.
                p = arch(min(max(t, 1e-4), 1 - 1e-4), d * (f if d > 0 else smooth(.0, .11, min(t, 1 - t)) * .97 + .03))
                r.append((p[0], y + a, p[1] if 0 < i < n else -.35))
            rings.append(r)
        if big:
            g.loft(rings, lambda i, j: "LightWarm" if j == 3 else ("White" if j in (7, 8, 9) else "Graphite"), caps="Graphite")
        else:
            g.loft(rings, lambda i, j: "White", caps="Graphite")
    finish("tunnel", g, ao=6, rays=96, copies=[(0, L, 0), (0, -L, 0)],
           occluders=[[(-17, -16, 0), (17, -16, 0), (17, 32, 0), (-17, 32, 0)]])


# ---------------------------------------------------------------- overhead structures
def sup(a, b, n, t):
    c, s = math.cos(t), math.sin(t)
    return np.array([a * np.sign(c) * abs(c) ** (2 / n), 0, b * abs(s) ** (2 / n)])


def screen(g, c, w, h, bow=0.0, seg=1, tilt=0.0, frame=.25, depth=.5):
    """Screen facing -Y with housing. bow>0 curves the ends toward the viewer."""
    c = np.asarray(c, float)
    xs = np.linspace(-1, 1, seg + 1)

    def P(x, z, d):
        return c + [x * w / 2, -bow * x * x + d + z * tilt, z]
    g.loft([[P(x, z, 0) for x in xs] for z in (-h / 2, h / 2)], "Screen", closed=False, screen=True,
           inside=c + [0, 50, 0])
    H = h / 2 + frame
    rings = []
    ex = [-1 - 2 * frame / w] + list(xs[1:-1]) + [1 + 2 * frame / w]
    for x in ex:
        rings.append([P(x, -H, -.10), P(x, -H + .06, -.16), P(x, -h / 2, -.12), P(x, -h / 2, .04), P(x, h / 2, .04), P(x, h / 2, -.12), P(x, H - .06, -.16),
                      P(x, H, -.10), P(x, H * .9, depth), P(x, -H * .9, depth)])
    g.loft(rings, lambda i, j: "Graphite" if j in (2, 3, 4, 8) else "White", caps="White")


def cradle(g, xe, hw, hh):
    """Under-track tie beam: links the feet below the girder so nothing floats."""
    xs = np.linspace(-1, 1, 17)
    path = [(x * xe, 0, -5.1 - hh + 3.2 * abs(x) ** 2.6) for x in xs]
    g.sweep(path, [(-hw, -hh * .4), (-hw * .6, -hh), (hw * .6, -hh), (hw, -hh * .4), (hw, hh * .5), (hw * .7, hh), (-hw * .7, hh), (-hw, hh * .5)],
            lambda i, j: "Graphite" if j in (1, 5) or i in (3, 12) else "White", scale=[(lerp(.75, 1.25, abs(x)), lerp(1.2, 1.0, abs(x))) for x in xs], caps="Graphite")
    g.sweep([np.array(p) + [0, 0, -hh * lerp(1.2, 1, abs(x)) - .04] for p, x in zip(path, xs)][3:14], [(-.14, -.05), (.14, -.05), (.14, .06), (-.14, .06)], "LightCool", caps="LightCool")


def gantry():
    g = Geo()
    n = 40
    T = [lerp(-0.045, math.pi + .045, i / n) for i in range(n + 1)]

    def spine(t, a, b, e=3.0):
        p = sup(a, b, e, min(max(t, 1e-3), math.pi - 1e-3))
        if t < 0 or t > math.pi:
            p[2] = -2.2
        return p
    # Main white blade: broad swept feet, slim crown, asymmetric aerofoil section.
    path = [spine(t, 24.2, 17.4) for t in T]
    sc = [(lerp(.62, 1.25, abs(2 * i / n - 1) ** 2.2), lerp(.72, 1.5, abs(2 * i / n - 1) ** 2.4)) for i in range(n + 1)]
    prof = [(-1.75, -.10), (-1.55, .28), (-.6, .62), (.5, .62), (1.5, .30), (1.75, -.05), (1.2, -.42), (.55, -.5), (.45, -.36), (-.45, -.36), (-.55, -.5), (-1.2, -.42)]
    cen = np.array([0, 0, 4.0])
    up = [norm(p - cen) for p in path]
    g.sweep(path, prof, lambda i, j: "Graphite" if j in (7, 9) or i in (6, 33) else ("LightWarm" if j == 8 else "White"), up=up, scale=sc, caps="White")
    # Inner graphite chord pair and web.
    chord = [spine(t, 22.6, 15.4, 3.2) for t in T]
    for s in (-1, 1):
        g.tube([p + [0, s * .7, 0] for p in chord], .17, 6, "Graphite", up=up)
    ins = [spine(t, 22.45, 15.22, 3.2) for t in T]
    g.rib(ins, [-u for u in up], .34, .1, "LightAccent", sink=.1)
    for i in range(3, n - 3, 2):
        for s in (-1, 1):
            a, b = path[i] - up[i] * .3 + [0, s * .8 * sc[i][0], 0], chord[i + 1] + [0, s * .7, 0]
            c = path[i + 2] - up[i + 2] * .3 + [0, s * .8 * sc[i][0], 0]
            g.beam(a, b, .13, .13, "Metal", up=(0, 1, 0)); g.beam(b, c, .13, .13, "Metal", up=(0, 1, 0))
        g.beam(chord[i + 1] + [0, -.7, 0], chord[i + 1] + [0, .7, 0], .12, .12, "Metal")
    # Outrigger arch: springs from the feet, sweeps back and floats clear of the crown.
    hi = [spine(t, 24.9, 21.2, 2.6) + [0, 2.1 * math.sin(max(0, min(math.pi, t))) ** 1.5, 0] for t in T]
    g.sweep(hi, [(-1.4, -.06), (-.7, -.26), (.8, -.2), (1.4, .02), (.7, .26), (-.7, .2)], lambda i, j: "White", up=up,
            scale=[(lerp(.62, 1.3, abs(2 * i / n - 1) ** 2), lerp(.8, 1.5, abs(2 * i / n - 1) ** 2)) for i in range(n + 1)], caps="White")
    for i in range(10, 31, 2):
        g.beam(path[i] + up[i] * .3, hi[i] - up[i] * .05, .75, .12, "White" if i % 4 else "Graphite", up=(1, 0, 0))
    g.rib([p - u * .16 for p, u in zip(hi, up)][8:33], [-u for u in up[8:33]], .3, .1, "LightWarm", sink=.05)
    cradle(g, 24.4, 1.5, .55)
    # Feet: graphite boots, uplights.
    for s in (-1, 1):
        g.box((s * 24.1, 0, -.6), (3.3, 5.6, 3.4), "Graphite", ch=.9, tt=.78)
        g.box((s * 24.1, 0, 1.22), (2.0, 3.6, .3), "Metal", ch=.6)
        g.box((s * 22.62, 0, .3), (.16, 2.6, .22), "LightCool")
        g.prism([(s * 22.9, -1.8), (s * 25.7, -1.8), (s * 26.6, 1.2), (s * 25.2, 5.2)], "y", -.35, .35, "White")
        g.beam((s * 23.35, -1.95, 1.4), (s * 23.0, -1.66, 7.6), .10, .18, "LightAccent", up=(1, 0, 0))
    # Signage hung below the crown, above the 11 m clearance line.
    screen(g, (0, -1.55, 13.35), 8.6, 1.9, bow=.35, seg=6, tilt=-.10)
    for s in (-1, 1):
        screen(g, (s * 8.2, -1.6, 13.3), 4.6, 1.5, seg=1, tilt=-.10)
        for x in (s * 1.8, s * 7, s * 9.4):
            g.beam((x, -1.0, 14.0), (x, -.3, 16.4), .16, .16, "Graphite", up=(1, 0, 0))
    finish("gantry", g, ao=4, rays=64)


def gate_start():
    g = Geo()
    sec = np.array([(-.5, -.28), (-.30, -.5), (-.14, -.5), (-.09, -.42), (.09, -.42), (.14, -.5), (.30, -.5), (.5, -.28),
                    (.5, .22), (.24, .5), (-.24, .5), (-.5, .22)])
    zs = [-3, -1, .5] + list(np.linspace(2, 24.6, 17)) + [25.8, 26.6]
    for s in (-1, 1):
        rings = []
        for z in zs:
            t = (z + 3) / 29.6
            cx = 26.6 + 2.4 * math.sin(t * math.pi) * .4 + 3.2 * t ** 2.6
            w = interp(t, [0, .15, .5, .85, 1], [8.6, 7.0, 5.2, 4.2, 1.6])
            d = interp(t, [0, .15, .5, .85, 1], [13, 10.5, 7.0, 5.6, 2.4])
            rings.append([(s * (cx + a * w), 1.2 * t + b * d + 2.2 * t * t, z) for a, b in sec])
        g.loft(rings, lambda i, j: "LightWarm" if j == 3 and 3 <= i < 18 else ("Graphite" if j in (2, 4) or i in (0, 1) else "White"), caps="White")
        # Graphite reveals and light blades wrapped round the inner flank.
        for z in (1.3, 2.7, 4.1):
            t = (z + 3) / 29.6
            cx = 26.6 + 2.4 * math.sin(t * math.pi) * .4 + 3.2 * t ** 2.6
            w = interp(t, [0, .15, .5, .85, 1], [8.6, 7.0, 5.2, 4.2, 1.6])
            g.box((s * (cx - w * .5 - .02), .5, z), (.5, 5.2, .7), "Graphite", ch=.15)
            g.box((s * (cx - w * .5 - .30), .5, z), (.14, 4.6, .22), "LightCool")
        # Rear buttress: a second, thinner blade leaning away.
        b = [(27, 5.0, -3), (28.2, 7.4, 5), (29.6, 8.2, 12), (31.4, 7.6, 19), (33.6, 6.4, 24.4)]
        g.sweep([(s * x, y, z) for x, y, z in b], [(-.5, -.12), (0, -.22), (.5, -.1), (.5, .1), (0, .22), (-.5, .12)], "White",
                up=(1, 0, 0), scale=[(5.2, 5), (4.2, 5), (3.2, 4), (2.2, 3), (.7, 1.4)], caps="White")
        for z, y0, y1 in ((6, 3.6, 6.2), (12, 4.2, 7), (17, 4.6, 6.8)):
            g.beam((s * 27.6, y0, z), (s * (28.4 + z * .1), y1, z + 1), .5, .5, "Graphite", caps=None)
        g.box((s * 26.8, 1.2, -1.6), (12.5, 17, 2.6), "Graphite", ch=3, tt=.86)
        g.box((s * 26.8, 1.2, -.22), (11.2, 15.4, .3), "Concrete", ch=2.7)
        # Haunch easing tower into bridge, lit along the soffit; stays outside the 38 x 11 m envelope.
        h = [(25.3, 2.6), (23.9, 7.0), (21.6, 10.7), (18.3, 12.35), (13.6, 13.2)]
        h = [(s * interp(t, range(5), [p[0] for p in h]), .2 - .2 * t, interp(t, range(5), [p[1] for p in h])) for t in np.linspace(0, 4, 17)]
        g.sweep(h, [(s * u, v) for u, v in ((.10, -1.8), (.30, -1.3), (.30, -.3), (.22, -.22), (.22, .22), (.30, .3), (.30, 1.3), (.10, 1.8), (-.6, 1.4), (-.6, -1.4))],
                lambda i, j: "LightAccent" if j == 3 else "White", up=(0, 1, 0), scale=[(1, lerp(1.25, .8, k / 16)) for k in range(17)], caps="White")
    # Bridge: bowed box girder carrying the main screen.
    xs = np.linspace(-26.5, 26.5, 25)

    def bow(x):
        return 1.6 - 3.0 * (1 - (x / 26.5) ** 2)
    rings = []
    for x in xs:
        u = (x / 26.5) ** 2
        y, top = bow(x), 21.3 + 1.6 * u
        q = [(-1.9, 13.0 + .3 * u), (-2.3, 13.9), (-2.1, 20.6 + u), (-1.2, top), (1.6, top - .2), (2.6, 19.4 + u), (2.6, 14.6), (1.6, 12.9 + .3 * u),
             (.5, 12.55 + .3 * u), (.35, 12.7 + .3 * u), (-.35, 12.7 + .3 * u), (-.5, 12.55 + .3 * u)]
        rings.append([(x, y + a, z) for a, z in q])
    g.loft(rings, lambda i, j: "LightAccent" if j == 9 else ("Graphite" if j in (1, 5, 6, 7, 8, 10, 11) else "White"), caps="White")
    cx = 17.5
    c = np.array([0, bow(0) - 2.95, 17.2])
    screen(g, c, 2 * cx, 6.3, bow=-(3.0 * (cx / 26.5) ** 2), seg=16, tilt=-.05, frame=.38, depth=.7)
    # Vertical louvres either side of the screen.
    for s in (-1, 1):
        for k in range(6):
            x = s * (18.9 + k * .85)
            g.box((x, bow(x) - 2.6, 17.1), (.2, .95, 6.2 - k * .45), "White")
        g.box((s * 21, bow(21) - 2.36, 17.1), (4.6, .1, .3), "LightCool")
    # Start lights: a rail of hooded pods.
    g.beam((-9.5, -3.6, 12.35), (9.5, -3.6, 12.35), .3, .22, "Metal", caps="Metal")
    for x in np.linspace(-9.5, 9.5, 5):
        g.beam((x, bow(x) - 1.2, 13.1), (x, -3.6, 12.4), .2, .2, "Graphite", up=(1, 0, 0))
        g.box((x, -3.65, 11.95), (2.3, .8, .95), "Graphite", ch=.2)
        for q in (-.55, .55):
            a = np.arange(10) / 10 * TAU
            g.loft([[(x + q + .36 * math.cos(t), yy, 11.95 + .36 * math.sin(t)) for t in a] for yy in (-4.0, -4.12)], "Metal", caps=("Metal", "LightAccent"))
    # Twin crest wings, the silhouette seen from across the bay.
    for s in (-1, 1):
        pts, scl = [], []
        for k in range(15):
            t = k / 14
            x = lerp(.4, 34, t)
            pts.append((s * x, bow(min(x, 26.5)) + 1.2 + 2.6 * t, 22.3 + 1.6 * t + 5.4 * t ** 2.2 + 1.2 * math.sin(t * math.pi)))
            scl.append((lerp(6.2, 1.2, t ** 1.3) * (.06 + .94 * smooth(0, .34, t)), lerp(1.3, .35, t) * (.3 + .7 * smooth(0, .3, t))))
        g.sweep(pts, [(-.5, -.05), (-.25, -.28), (.25, -.22), (.5, 0), (.2, .26), (-.3, .24)], "White", up=(0, -.72, .7), scale=scl, caps="White")
        g.sweep([np.array(p) + np.array([0, -.7, -.72]) * q[0] * .5 for p, q in zip(pts, scl)], [(-.09, -.09), (.09, -.09), (.09, .09), (-.09, .09)], "LightWarm", caps="LightWarm")
        for k in (2, 5, 8):
            g.beam(np.array(pts[k]) - [0, 0, .1], (pts[k][0] * .93, bow(pts[k][0]), 20.6), .5, .28, "Graphite", up=(1, 0, 0))
    cradle(g, 27.0, 2.4, .9)
    # Rear space truss.
    for z in (14.4, 20.4):
        g.tube([(x, bow(x) + 4.6, z) for x in xs[1:-1]], .2, 6, "Graphite")
    for i in range(1, 23):
        x0, x1 = xs[i], xs[i + 1]
        a, b = (14.4, 20.4) if i % 2 else (20.4, 14.4)
        g.beam((x0, bow(x0) + 4.6, a), (x1, bow(x1) + 4.6, b), .2, .2, "Metal", up=(0, 1, 0))
        if i % 2:
            g.beam((x0, bow(x0) + 4.6, a), (x0, bow(x0) + 2.4, a + .6), .2, .2, "Metal")
            g.beam((x1, bow(x1) + 4.6, b), (x1, bow(x1) + 2.4, b - .8), .2, .2, "Metal")
    finish("gate_start", g, ao=6, rays=64)


def pylon():
    g = Geo()
    hexa = np.array([(-.5, -.18), (-.32, -.5), (-.05, -.5), (-.035, -.40), (.035, -.40), (.05, -.5), (.32, -.5), (.5, -.18),
                     (.5, .18), (.32, .5), (.05, .5), (.035, .40), (-.035, .40), (-.05, .5), (-.32, .5), (-.5, .18)])
    lit = (3, 11)
    # Blade shaft, waisted then flaring into the sea.
    zs = [-19, -23, -28, -36, -36.4, -48, -60, -60.4, -75, -90, -90.4, -110, -130, -130.4, -150, -175, -200]
    rings = []
    for z in zs:
        t = (-z - 19) / 181
        w = interp(t, [0, .05, .12, .35, .65, 1], [6.4, 7.0, 6.2, 5.2, 6.4, 10.5])
        d = interp(t, [0, .05, .12, .35, .65, 1], [3.4, 4.4, 4.4, 3.6, 4.4, 7.5])
        rings.append(np.column_stack([hexa[:, 0] * w, hexa[:, 1] * d, np.full(16, z)]))
    g.loft(rings, lambda i, j: "Graphite" if i in (3, 6, 9, 12) else ("LightCool" if j in lit and i < 9 else ("Graphite" if j in (2, 3, 4, 10, 11, 12) else "White")), caps="White")
    # Arms of the Y.
    for s in (-1, 1):
        rings = []
        for t in np.linspace(0, 1, 11):
            x = interp(t, [0, .3, .7, 1], [1.7, 2.9, 5.0, 6.1])
            z = interp(t, [0, .3, .7, 1], [-24, -17, -7, -1.2])
            w = interp(t, [0, .4, 1], [3.6, 2.7, 1.9])
            d = interp(t, [0, .5, 1], [4.0, 3.4, 4.6])
            a = interp(t, [0, .5, 1], [.1, .30, .05])
            c, n = np.array([s * x, 0, z]), np.array([s * math.cos(a), 0, -math.sin(a)])
            rings.append([c + n * p * w * s + [0, q * d, 0] for p, q in
                          ((-.5, -.3), (-.3, -.5), (.3, -.5), (.5, -.3), (.5, .3), (.3, .5), (-.3, .5), (-.5, .3))])
        g.loft(rings, lambda i, j: "Graphite" if i == 8 else "White", caps="White")
        # Light seam down the inside of each arm.
        g.sweep([np.array([s * (interp(t, [0, .3, .7, 1], [1.7, 2.9, 5.0, 6.1]) - interp(t, [0, .4, 1], [3.6, 2.7, 1.9]) * .5 - .0), 0,
                           interp(t, [0, .3, .7, 1], [-24, -17, -7, -1.2])]) for t in np.linspace(.25, .92, 8)],
                [(-.16, -.09), (.16, -.09), (.16, .09), (-.16, .09)], "LightWarm", up=(1, 0, 0), caps="LightWarm")
    g.tube([(-5.0, 0, -8.6), (5.0, 0, -8.6)], .42, 8, "Metal")
    g.tube([(-3.9, 0, -13.4), (3.9, 0, -13.4)], .36, 8, "Metal")
    # Cradle.
    g.prism([(-7.2, -.25), (-6.6, -1.5), (-4.6, -2.3), (4.6, -2.3), (6.6, -1.5), (7.2, -.25), (7.2, 0), (-7.2, 0)], "y", -2.4, 2.4, "White", caps="White")
    for s in (-1, 1):
        g.prism([(-7.6, -.9), (-6.7, -1.9), (-4.6, -2.7), (4.6, -2.7), (6.7, -1.9), (7.6, -.9), (7.6, -.02), (-7.6, -.02)], "y", s * 2.0 - .35, s * 2.0 + .35, "Graphite")
        g.box((s * 5.9, 0, -.1), (1.8, 5.8, .18), "Metal", ch=.3)
    finish("pylon", g, ao=6, rays=64)


# ---------------------------------------------------------------- trackside
def lin(h):
    """sRGB hex to the linear RGB that glTF COLOR_0 expects."""
    c = np.array([int(h[i:i + 2], 16) for i in (0, 2, 4)]) / 255
    return np.where(c <= .04045, c / 12.92, ((c + .055) / 1.055) ** 2.4)


TEAMS = [lin(h) for h in ("D8432A", "17878A", "E09B2A", "1E3260", "EADFC6")]     # vermilion teal amber navy cream
MUTED = [lin(h) for h in ("5C6672", "3B4048", "8A8578", "B9AF9C", "4F6275", "6E7560", "7A4B48", "C9C4BA", "2E3A4C", "96826A", "55504E", "A3A9AE")]
SKIN = [lin(h) for h in ("F0C8A4", "E0AC82", "C68A5E", "A06A44", "754A30", "50321F")]
HAIR = [lin(h) for h in ("1B1614", "2E211A", "4A3323", "7A5A35", "B08C54", "8C8A88")]
LEGS = [lin(h) for h in ("2B3850", "24262B", "44566E", "8B7D64", "3C3A3A")]


def person(g, o, fwd, rng, shirt, standing, cheer, near):
    """One spectator, 24 to 40 triangles. o: floor point under the hips, fwd: unit facing vector."""
    f = np.array([fwd[0], fwd[1], 0.0])
    r = np.array([f[1], -f[0], 0.0])
    s = rng.uniform(1.0, 1.15)
    lean = rng.uniform(-.03, .13)
    skin, hair, legs = SKIN[rng.choice(6, p=(.2, .24, .2, .15, .12, .09))], HAIR[rng.integers(6)], LEGS[rng.integers(5)]
    if rng.random() < .28:
        hair = shirt if rng.random() < .6 else TEAMS[rng.integers(5)]      # caps
    wide = rng.uniform(.92, 1.12)

    def P(x, y, z):       # x to the right, y forward, z up, metres before scaling
        return o + (r * x * wide + f * (y + lean * z) + [0, 0, z]) * s

    def part(V, F, cols, soft=None, inside=None):
        n = len(g.f)
        if soft:
            g.soft.append((g.n, len(V), np.asarray(soft[0]), soft[1] * s))
        g.add(V, F, ["Crowd"] * len(F), [[(0, 0)] * len(q) for q in F], inside)
        g.tint.update({n + i: c for i, c in enumerate(cols)})

    def ring(w, d, z, y=0.0):
        return [P(-w, y - d, z), P(w, y - d, z), P(w, y + d, z), P(-w, y + d, z)]

    def wrap(a, b):
        return [[a + i, a + (i + 1) % 4, b + (i + 1) % 4, b + i] for i in range(4)]
    hip = .86 if standing else .44
    # Rounded torso: waist, chest, neck. Standing figures get legs.
    # The lower back faces the seat and is left open.
    V = ring(.165, .11, hip) + ring(.225, .115, hip + .45) + ring(.075, .07, hip + .55)
    part(V, [q for i, q in enumerate(wrap(0, 4)) if i != 0] + wrap(4, 8), [shirt] * 7, (P(0, 0, hip + .20), .40), inside=P(0, 0, hip + .25))
    if standing:
        part(ring(.13, .08, 0) + ring(.165, .112, hip + .02), wrap(0, 4)[1:], [legs] * 3, (P(0, 0, .5), .5), inside=P(0, 0, .4))
    elif near:
        k = [P(-.16, .06, .60), P(.16, .06, .60), P(.17, .50, .52), P(-.17, .50, .52), P(-.14, .52, .04), P(.14, .52, .04)]
        part(k, [[0, 1, 2, 3], [3, 2, 5, 4], [0, 3, 4], [1, 5, 2]], [legs] * 4, inside=P(0, .3, .35))
    # Head: jaw, brow, crown. Hair or cap covers the top and back, the face looks forward.
    z = hip + .54
    V = ring(.072, .075, z, .015) + ring(.108, .122, z + .185, .01) + [P(0, -.01, z + .30)]
    part(V, wrap(0, 4) + [[4 + i, 4 + (i + 1) % 4, 8] for i in range(4)], [hair, skin, skin, skin] + [hair] * 4, (P(0, .01, z + .13), .15))
    if cheer:       # arms are two-sided tapered blades
        both = rng.random() < .7
        for q in (-1, 1):
            sleeve = shirt if rng.random() < .45 else skin
            if both or q > 0:
                tx, ty, tz = q * rng.uniform(.20, .40), rng.uniform(.02, .20), hip + rng.uniform(.86, 1.02)
            else:
                tx, ty, tz = q * .20, .30, hip + .16
            for e in (.03, -.03):       # apart, so neither face shadows the other
                V = [P(q * .13, .03 + e, hip + .45), P(q * .25, .03 + e, hip + .37), P(tx + q * .045, ty + e, tz), P(tx - q * .045, ty + e, tz)]
                part(V, [[0, 1, 2, 3]], [sleeve], inside=P(q * .2, -20 * e, hip + .6))


def seats(g, rng, W, R, half, rows, vom, budget):
    """Bench rows split by aisles, then spectators in supporter clusters until the triangle budget is spent."""
    edges = np.linspace(-half, half, 11)
    aisle = .65 / R
    for i, (d, z, tier) in enumerate(rows):
        for k in range(10):
            a0, a1 = edges[k] + aisle, edges[k + 1] - aisle
            q = [(d + .56, z + .30), (d + .52, z + .42), (d + .93, z + .40), (d + 1.02, z + .80), (d + 1.07, z + .80), (d + 1.05, z + .30)]
            m = "White" if (k + i // 3) % 3 == 0 else "Graphite"
            g.loft([[W(x, a, zz) for x, zz in q] for a in (a0, a1)], lambda i_, j, m=m: m if j < 4 else None)
    # Supporter blocks: (angle, row, radius in metres, team).
    blocks = [(rng.uniform(-half, half) * R, rng.uniform(0, len(rows)), rng.uniform(4.5, 9.5), t % 5) for t in range(15)]
    seat = []
    for i, (d, z, tier) in enumerate(rows):
        for k in range(10):
            a, end = edges[k] + aisle + .32 / R, edges[k + 1] - aisle - .28 / R
            while a < end:
                hidden = tier == 0 and any(abs(d + .7 - 5.6) < 2.1 and abs(a - v) * R < 1.75 for v in vom)
                if not hidden:
                    x = a * R
                    pull = [(math.exp(-(((x - bx) / br) ** 2 + ((i - bi) * 1.25 / br) ** 2) * 1.4), t) for bx, bi, br, t in blocks]
                    w, team = max(pull)
                    # Friends arrive in groups: a slow wave along each row opens gaps between them.
                    wave = .5 + .5 * math.sin(x * 1.9 + 7.3 * i + 1.6 * math.sin(x * .53 + i))
                    seat.append((.55 * rng.random() + .30 * wave + .55 * w + (.10 if tier == 0 else 0), len(seat), d, z, tier, a, w, team))
                a += .70 / R
    count, start = 0, sum(len(f) - 2 for f in g.f)
    used = start
    for score, _, d, z, tier, a, w, team in sorted(seat, reverse=True):
        standing = rng.random() < .16 + .22 * w
        cheer = rng.random() < .10 + .30 * w
        cost = 26 + (6 if standing else 0 if tier else 6) + (8 if cheer else 0)
        if used + cost > budget:
            break
        used += cost; count += 1
        shirt = TEAMS[team] if rng.random() < min(.76, 1.05 * w) else (MUTED[rng.integers(12)] if rng.random() < .9 else TEAMS[rng.integers(5)])
        shirt = np.clip(shirt * rng.uniform(.82, 1.14), 0, .9)
        yaw = a + math.pi + rng.normal(0, .28)
        o = np.array(W(d + (.40 if standing else .72), a + rng.normal(0, .03) / R, z))
        person(g, o, (math.cos(yaw), math.sin(yaw)), rng, shirt, standing, cheer, tier == 0)
    print(f"[kit]   grandstand: {count} spectators in {len(seat)} seats, {used - start} crowd tris, {start} structure tris")


def grandstand():
    g = Geo()
    rng = np.random.default_rng(44)
    R, C = 255.0, np.array([4.0 - 255.0, 0.0])
    half = math.asin(45 / R)

    def W(d, a, z):
        return (C[0] + (R + d) * math.cos(a), (R + d) * math.sin(a), z)
    A = np.linspace(-half, half, 21)

    def strip(q, mat, aa=A, caps=None, dz=None):
        g.loft([[W(d, a, z + (dz(a) if dz else 0)) for d, z in q] for a in aa], mat, caps=caps)
    rows = []
    # Lower bowl.
    q, d, z = [(0, 0), (0, 1.5)], .5, 1.5
    q.append((d, z))
    for r in range(9):
        z += .6355; q.append((d, z)); rows.append((d, z, 0)); d += 1.161; q.append((d, z))
    q += [(d, 0)]
    strip(q, lambda i, j: "White" if j == 0 else ("Metal" if j == 1 else "Concrete"), caps="White")
    strip([(-.06, .55), (-.06, .8), (.02, .8), (.02, .55)], "LightCool")
    dl, zl = d, z
    # Hospitality level: warm glass behind white columns.
    strip([(dl - .1, zl), (dl - .1, zl + 3.6), (dl + 6, zl + 3.6), (dl + 6, zl)], lambda i, j: "Facade" if j in (0, 2) else "Graphite", caps="Facade")
    strip([(dl - .3, zl + 3.25), (dl - .3, zl + 3.45), (dl, zl + 3.45), (dl, zl + 3.25)], "LightWarm")
    for a in np.linspace(-half, half, 31):
        p, q_ = W(dl - .35, a, zl), W(dl - .9, a, zl + 3.7)
        g.beam(p, q_, .22, .3, "White", up=(1, 0, 0))
    # Upper bowl, sculpted white belly.
    d, z = dl - 2.4, zl + 4.4
    q = [(dl + 7.5, zl + 2.2), (dl + 2, zl + 2.9), (dl - 1.4, zl + 3.6), (d - .5, z - .3), (d - .6, z + .9), (d - .3, z + .9), (d - .3, z)]
    for r in range(9):
        z += .831; q.append((d, z)); rows.append((d, z, 1)); d += 1.1; q.append((d, z))
    q += [(d + .4, z + 1.6), (d + .8, z + 1.6), (d + 1.6, z - 3), (dl + 9.4, zl + 1)]
    strip(q, lambda i, j: "White" if j < 6 or j > 24 else "Concrete", caps="White")
    strip([(dl - 3.06, zl + 4.5), (dl - 3.06, zl + 4.75), (dl - 2.9, zl + 4.75), (dl - 2.9, zl + 4.5)], "LightAccent")
    du, zu = d, z
    # Hull and legs: carries the stand over open water, legs are clipped by the sea.
    strip([(0, 0), (.6, -1.6), (4, -3.6), (dl + 3, -4.6), (dl + 7.6, -3.2), (dl + 8.8, 0)], lambda i, j: "White" if j in (0, 1, 3, 4) else "Graphite", caps="Graphite")
    strip([(3.6, -3.72), (4.1, -3.78), (4.1, -3.5), (3.6, -3.4)], "LightCool")
    for a in (-half * .66, 0, half * .66):
        for lean in (-1, 1):
            c, e = W(dl * .55, a, -4), W(dl * .55, a, -200)
            g.sweep([(c[0] + 1, c[1] + lean * (6.5 - 5.2 * t), lerp(-3.4, -34, t)) for t in (0, .3, .65, 1)],
                    [(-.5, -.25), (-.25, -.5), (.25, -.5), (.5, -.25), (.5, .25), (.25, .5), (-.25, .5), (-.5, .25)], "White", up=(1, 0, 0), scale=[(2.2, 5.5), (2.0, 4.4), (2.3, 4.0), (2.8, 4.2)])
        g.sweep([(c[0] + 1, c[1], z) for z in (-31, -36, -36.5, -80, -140, -200)], [(-.5, -.25), (-.25, -.5), (.25, -.5), (.5, -.25), (.5, .25), (.25, .5), (-.25, .5), (-.5, .25)],
                lambda i, j: "Graphite" if i == 1 else "White", up=(1, 0, 0), scale=[(5.4, 4.6), (5.2, 4.8), (5.2, 4.8), (5.2, 5), (6.4, 6), (8, 8)], caps="White")
    # Rear structure.
    strip([(dl + 5.9, 0), (dl + 5.9, zl + 3), (dl + 8.8, zl + 3), (dl + 8.8, 0)], "Facade", caps="Facade")
    for a in np.linspace(-half, half, 13):
        path = [W(dl + 9.6, a, 0), W(dl + 9.9, a, 7), W(dl + 11.4, a, 13), W(du + 2.2, a, zu + 2), W(du + .8, a, zu + 6.0)]
        g.sweep(path, [(-.22, -.5), (.22, -.5), (.22, .5), (-.22, .5)], "White", up=(0, 1, 0), scale=[(1, 1.6), (1, 1.1), (1, 1.2), (1, 1), (1, .7)])
        # Canopy rafters.
        n = 7
        g.sweep([W(lerp(du + 3, 1.5, k / n), a, zu + 6.0 + 2.2 * math.sin(k / n * 2.2) - .35) for k in range(n + 1)],
                [(-.14, -.3), (.14, -.3), (.14, .3), (-.14, .3)], "Graphite", scale=[(1, lerp(1.6, .5, k / n)) for k in range(n + 1)])
    # Wing canopy.
    top, bot = [], []
    for k in range(9):
        t = k / 8
        dd = lerp(du + 4.4, .2, t)
        zz = zu + 6.0 + 2.2 * math.sin(min(1.02, max(0, (du + 3 - dd) / (du + 1.5))) * 2.2)
        th = .75 * math.sin(math.pi * (.08 + .9 * (1 - t))) + .08
        top.append((dd, zz + th)); bot.append((dd, zz))
    droop = lambda a: 1.6 * (1 - (a / half) ** 2)
    strip(top + bot[::-1], lambda i, j: "White" if j != 8 else "LightWarm", caps="White", dz=droop)
    for t in (3, 5):
        dd, zz = bot[t]
        strip([(dd - .15, zz - .16), (dd + .15, zz - .16), (dd + .15, zz - .02), (dd - .15, zz - .02)], "LightWarm", dz=droop)
    vom = (-half * .6, -half * .2, half * .2, half * .6)
    seats(g, rng, W, R, half, rows, vom, budget=44700)
    for a in vom:      # vomitories
        c = W(5.6, a, 4.3)
        g.box(c, (3.0, 2.6, 2.6), "White", ch=.3, M=None)
        g.box((c[0] - 1.52, c[1], c[2] - .1), (.08, 1.7, 1.9), "LightWarm")
    finish("grandstand", g, ao=3, rays=64)


def billboard():
    g = Geo()
    screen(g, (0, 0, 24), 24, 10, bow=2.6, seg=18, frame=.55, depth=1.0, tilt=-.06)
    for x in np.linspace(-10, 10, 9):     # back ribs
        y = -2.6 * (x / 12) ** 2
        g.prism([(y + 1.0, 19.6), (y + 1.9, 21.5), (y + 2.0, 26.0), (y + .8, 28.6)], "x", x - .14, x + .14, "Graphite")
    g.sweep([(x, -2.6 * (x / 12) ** 2 + 1.7, 24) for x in np.linspace(-11, 11, 13)], [(-.35, -.35), (.35, -.35), (.35, .35), (-.35, .35)], "Metal", caps="Metal")
    # Mast: a pair of crossing blades.
    for s, m in ((-1, "White"), (1, "White")):
        pts = [(s * 5.2, 3.6, 0), (s * 4.3, 3.7, 5), (s * 2.6, 3.4, 11), (s * 1.6, 2.7, 17), (s * 2.4, 2.1, 23), (s * 5.0, 1.7, 28.2)]
        pts = [np.array([interp(t, range(6), [p[k] for p in pts]) for k in range(3)]) for t in np.linspace(0, 5, 16)]
        g.sweep(pts, [(-.5, -.2), (-.2, -.5), (.2, -.5), (.5, -.2), (.5, .2), (.2, .5), (-.2, .5), (-.5, .2)], m, up=(0, 1, 0),
                scale=[(lerp(2.6, 1.0, t / 15), lerp(3.4, 1.3, t / 15)) for t in range(16)], caps=m)
    g.box((0, 3.4, 10), (5.0, 1.1, .9), "Graphite", ch=.3)
    g.box((0, 2.9, 16.5), (3.4, 1.4, .9), "Graphite", ch=.3)
    g.box((0, 2.82, 10), (4.6, .1, .2), "LightAccent")
    g.box((0, 3.4, -.2), (14, 7, 1.6), "Concrete", ch=2, tt=.9)
    # Single stem to the sea bed.
    g.sweep([(0, 3.4, z) for z in (-.6, -4, -9, -9.4, -60, -200)], [(-.5, -.25), (-.25, -.5), (.25, -.5), (.5, -.25), (.5, .25), (.25, .5), (-.25, .5), (-.5, .25)],
            lambda i, j: "Graphite" if i == 2 else "White", up=(0, 1, 0), scale=[(12, 6), (6.5, 4.6), (4.6, 3.8), (4.6, 3.8), (4.8, 4), (8, 7)], caps="White")
    # Swept brow above the screen.
    g.sweep([(x, -2.6 * (x / 12) ** 2 - .4, 29.85 + .5 * (x / 13.5) ** 2) for x in np.linspace(-13.5, 13.5, 13)],
            [(-1.1, -.06), (1.3, -.2), (1.3, .1), (-1.1, .06)], "White", caps="White")
    finish("billboard", g, ao=4, rays=64)


def lamp():
    g = Geo()
    n = 14
    pts = []
    for i in range(n + 1):
        t = i / n
        pts.append((interp(t, [0, .35, .65, .85, 1], [0, .55, .1, -1.9, -5.2]), 0, interp(t, [0, .35, .65, .85, 1], [0, 5.2, 9.4, 11.4, 12.0])))
    sc = [(lerp(1, .34, (i / n) ** .8), lerp(1, .30, (i / n) ** .8)) for i in range(n + 1)]
    g.sweep(pts, [(-.24, -.16), (0, -.34), (.24, -.16), (.24, .16), (0, .30), (-.24, .16)], "White", up=(0, 1, 0), scale=sc, caps="White")
    # Luminaire blade.
    rings = []
    for x, w, h in ((-3.9, .16, .10), (-4.6, .42, .16), (-6.0, .46, .14), (-7.0, .22, .06)):
        z = 12.02 + (-(x + 5.2)) * .10
        rings.append([(x, -w, z), (x, -w * .8, z - h * .6), (x, w * .8, z - h * .6), (x, w, z), (x, w * .5, z + h), (x, -w * .5, z + h)])
    g.loft(rings, lambda i, j: "LightWarm" if j == 1 and i == 1 else "White", caps="White")
    g.box((0, 0, .35), (1.0, 1.2, .9), "Graphite", ch=.25, tt=.7)
    g.box((-.0, 0, .92), (.75, .9, .12), "LightCool", ch=.2)
    finish("lamp", g, ao=1.5, rays=64)


def fin():
    g = Geo()
    rings = []
    for t in np.linspace(0, 1, 10):
        z = 9.2 * t
        c = interp(t, [0, .25, .6, .9, 1], [4.4, 3.6, 2.7, 1.5, .5])
        y = 2.6 * t ** 1.8
        x = .9 * t * t
        w = lerp(.62, .10, t ** .8)
        rings.append([(x + a * w, y + b * c - .15 * c, z) for a, b in
                      ((-.10, -.5), (.10, -.5), (.42, -.22), (.5, .05), (.22, .42), (.08, .5), (-.08, .5), (-.22, .42), (-.5, .05), (-.42, -.22))])
    g.loft(rings, lambda i, j: "LightAccent" if j == 0 and 1 <= i < 8 else ("Graphite" if i == 0 or j == 5 else "White"), caps="White")
    g.box((0, -.5, .0), (1.1, 4.9, .7), "Graphite", ch=.45, tt=.8)
    # Raised accent spar on both faces.
    for s in (-1, 1):
        g.sweep([(.9 * t * t + s * lerp(.31, .05, t ** .8), 2.6 * t ** 1.8 - .1 * (4.4 - 3 * t), 9.2 * t) for t in np.linspace(.12, .8, 6)],
                [(-.05, -.14), (.05, -.14), (.05, .14), (-.05, .14)], "Metal", up=(0, 1, 0), caps="Metal")
    finish("fin", g, ao=2, rays=64)


# ---------------------------------------------------------------- air traffic
def airship():
    g = Geo()
    ys = np.linspace(-60, 60, 33)

    def prof(t):          # t 0 tail .. 1 nose
        return max(.02, (math.sin(math.pi * min(1, .5 * (1 - t) / .42)) if t > .58 else (1 - .62 * ((.58 - t) / .58) ** 2.0)))
    # Twin lifting hulls blended into one wide body.
    sec = []
    for k in range(28):
        a = k / 28 * TAU
        c, s = math.cos(a), math.sin(a)
        sec.append((np.sign(c) * abs(c) ** .8, np.sign(s) * abs(s) ** .9 * (1 + .16 * math.cos(2 * a - math.pi) if s > 0 else .85)))
    sec = np.array(sec)
    rings = []
    for y in ys:
        t = (y + 60) / 120
        p = prof(t)
        rings.append(np.column_stack([sec[:, 0] * 16 * p ** .8, np.full(28, y), sec[:, 1] * 8.2 * p + 1.2 * (1 - p)]))
    g.loft(rings, lambda i, j: ("Facade" if 8 < i < 27 else "Graphite") if j in (0, 13) and 4 < i < 30 else ("Graphite" if i in (0, 1, 6, 7) else "White"), caps=("LightCool", "White"))
    # Spine and keel ribs.
    for y in np.linspace(-44, 36, 9):
        p = prof((y + 60) / 120)
        q = [(sec[j, 0] * 16 * p ** .8, y, sec[j, 1] * 8.2 * p + 1.2 * (1 - p)) for j in range(1, 14)]
        g.rib(q, [norm(np.array([a[0] / 16, 0, a[2] / 8])) for a in q], 1.1, .35, "White", caps="White")
    # Gondola: glazed promenade deck.
    rings = []
    for y in np.linspace(-26, 34, 13):
        t = (y - 4) / 30
        w = 6.4 * max(.08, 1 - abs(t) ** 3.2) ** .6
        h = 4.2 * max(.15, 1 - abs(t) ** 4) ** .5
        rings.append([(w * .7, y, -6.0), (w * 1.05, y, -6.8), (w, y, -7.0 - h * .5), (w * .55, y, -7.0 - h), (-w * .55, y, -7.0 - h), (-w, y, -7.0 - h * .5), (-w * 1.05, y, -6.8), (-w * .7, y, -6.0)])
    g.loft(rings, lambda i, j: "Facade" if j in (1, 5) else ("LightWarm" if j == 3 and i in (3, 6, 9) else "White"), caps="White")
    # Fins, nacelles.
    for s in (-1, 1):
        g.loft([[(s * lerp(6, 21, t) , y0 + 4 * 0, lerp(2, 15, t) + h) for y0, h in
                 ((-42 - 13 * t, 0), (-44 - 13 * t, .45 * (1 - t) + .1), (-57 - 6 * t, .1), (-57 - 6 * t, -.1), (-44 - 13 * t, -.45 * (1 - t) - .1))]
                for t in (0, .33, .66, 1)], lambda i, j: "White" if j != 2 else "LightAccent", caps="White")
        for y in (-30, 14):
            c = np.array([s * 22.5, y, -2.5])
            g.sweep([(s * 14, y - 1, -.5), (s * 18.5, y - .5, -1.8), (s * 22, y, -2.4)], [(-2.6, -.25), (2.0, -.35), (2.6, 0), (2.0, .35), (-2.6, .25)], "Graphite", scale=[1.3, 1, .9])
            a = np.arange(14) / 14 * TAU
            rr = [(-7, 1.0), (-6.8, 1.5), (-3, 2.5), (2, 2.9), (5, 2.7), (5.6, 2.35), (5.2, 2.0), (2, 1.6)]
            g.loft([[(c[0] + r * math.cos(t), c[1] + q, c[2] + r * math.sin(t)) for t in a] for q, r in rr],
                   lambda i, j: "LightCool" if i == 6 else ("Graphite" if i in (0, 5) else "White"), caps=("LightCool", "Graphite"))
    g.loft([[(x, y, z) for y, z in ((-38, 6), (-41, 7), (-57, 16.5), (-60, 16.5), (-55, 5))] for x in (-.35, .35)], "White", caps="White")
    g.sweep([(0, y, 8.2 * prof((y + 60) / 120) * .86 + 1.2 * (1 - prof((y + 60) / 120))) for y in np.linspace(-36, 40, 12)],
            [(-.8, -.6), (.8, -.6), (.5, .35), (-.5, .35)], "Graphite", caps="Graphite")
    finish("airship", g, ao=7, rays=64)


def skiff():
    g = Geo()
    S = [(-7, 1.0, .35, .5), (-6.2, 1.5, .7, .62), (-3, 1.9, .95, .6), (0, 1.75, .9, .45), (3.5, 1.15, .62, .2), (6, .55, .3, 0), (7, .12, .08, -.1)]
    rings = [[(w, y, z), (w * .82, y, z + h * .55), (w * .4, y, z + h), (-w * .4, y, z + h), (-w * .82, y, z + h * .55), (-w, y, z),
              (-w * .6, y, z - h * .7), (w * .6, y, z - h * .7)] for y, w, h, z in S]
    g.loft(rings, lambda i, j: "Graphite" if j in (5, 6, 7) else "White", caps=("LightCool", "White"))
    can = [(-2.4, .5, .25, 1.35), (-1.2, .8, .85, 1.2), (.8, .75, .95, 1.0), (2.6, .45, .55, .75), (3.8, .12, .1, .55)]
    g.loft([[(w, y, z), (w * .75, y, z + h * .65), (w * .2, y, z + h), (-w * .2, y, z + h), (-w * .75, y, z + h * .65), (-w, y, z)] for y, w, h, z in can],
           "Facade", caps="Graphite")
    for s in (-1, 1):
        P = [(-6.6, .42, .1), (-5.8, .55, .1), (-1.5, .62, 0), (1.6, .45, -.1), (3.2, .12, -.15)]
        g.loft([[(s * 2.9 + r * math.cos(a), y, z + r * .85 * math.sin(a)) for a in np.arange(8) / 8 * TAU] for y, r, z in P],
               lambda i, j: "Graphite" if i == 0 else "White", caps=("LightCool", "White"))
        g.loft([[(s * 1.5, y, .45 + q) for y, q in ((-4.5, 0), (-3.8, .14), (.4, .05), (.4, -.1), (-3.8, -.14))],
                [(s * 2.6, y, .05 + q) for y, q in ((-4.8, 0), (-4.0, .1), (-1.2, .05), (-1.2, -.05), (-4.0, -.1))]], "Graphite")
        g.loft([[(s * lerp(2.9, 3.7, t) + e, y - 1.5 * t, lerp(.5, 2.5, t)) for y, e in ((-6.4, 0), (-5.4, .09), (-3.6 - 1.2 * t, .03), (-3.6 - 1.2 * t, -.03), (-5.4, -.09))] for t in (0, .5, 1)],
               lambda i, j: "LightAccent" if j == 4 and i == 1 and s < 0 else "White", caps="White")
    g.box((0, 1.8, -.42), (.5, 3.4, .14), "LightWarm")
    finish("skiff", g, ao=1.6, rays=64)


BUILDERS = {f.__name__: f for f in (wall, girder, tunnel, gantry, gate_start, pylon, grandstand, billboard, lamp, fin, airship, skiff)}


def build(want):
    for n, f in BUILDERS.items():
        if want(n):
            f()
