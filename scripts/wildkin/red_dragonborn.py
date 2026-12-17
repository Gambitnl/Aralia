"""Build the Red Dragonborn study in Blender 5.2.

blender -b --factory-startup -P scripts/wildkin/red_dragonborn.py -- .agent/scratch/wildkin-dragonborn
The mesh is authored in millimeters about the M5 head pivot. Positive Y in
the design tables points toward the nose. Exported glTF faces positive Z.
"""

import bpy
import bmesh
import math
import sys
import random
from mathutils import Vector as V
from math import sin, cos, pi
from pathlib import Path

out = Path(sys.argv[sys.argv.index("--") + 1]).resolve()
out.mkdir(parents=True, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
rng = random.Random(6811)
verts, faces, colors = [], [], []


def pigment(hexcode):
    return V(tuple((int(hexcode[i : i + 2], 16) / 255) ** 2.2 for i in (0, 2, 4)))


wine, red, copper, ember, gold, ash, char, ivory, black = map(
    pigment,
    [
        "551e22",
        "962d23",
        "ba4b30",
        "dd7742",
        "e6ae6e",
        "513d39",
        "241c21",
        "e6c691",
        "150e14",
    ],
)


def point(p, c):
    x, y, z = p
    verts.append((x * 0.001, -y * 0.001, z * 0.001))
    variation = (
        0.92
        + 0.052 * cos(x * 0.29 + sin(y * 0.17) + z * 0.43)
        + 0.038 * sin(y * 0.72 - x * 0.31)
    )
    colors.append((*(c * variation), 1.0))
    return len(verts) - 1


def join(a, b):
    for i in range(len(a)):
        faces.append((a[i - 1], a[i], b[i], b[i - 1]))


def solid(rows):
    faces.append(tuple(reversed(rows[0])))
    for a, b in zip(rows, rows[1:]):
        join(a, b)
    faces.append(tuple(rows[-1]))


def spline(table, v):
    # Interpolate anatomical landmarks, keeping designated corners exact.
    i = max(0, min(int(v), len(table) - 2))
    t = v - i
    a, b, c, d = [
        V(table[max(0, min(j, len(table) - 1))]) for j in (i - 1, i, i + 1, i + 2)
    ]
    return b + (
        (c - a) + ((a * 2 - b * 5 + c * 4 - d) + (b * 3 - a - c * 3 + d) * t) * t
    ) * (0.5 * t)


def mirror(p, s):
    return V((s * p[0], p[1], p[2]))


def spine(path, tones, side=1, n=10, steps=3, ridges=0, flat=0.87):
    # Carry one fluted cross section along the curve without twisting its frame.
    prev = V((1, 0, 0))
    rows = []
    end = (len(path) - 1) * steps
    for i in range(end + 1):
        t = i / steps
        p = spline(path, t)
        axis = (spline(path, t + 0.01) - spline(path, t - 0.01)).to_3d().normalized()
        prev = (prev - axis * axis.dot(prev)).normalized()
        up = axis.cross(prev)
        tone = spline(tones, i / end * (len(tones) - 1))
        ring = []
        growth = (1 - i / end) * sin(2 * pi * ridges * i / end)
        for k in range(n):
            angle = 2 * pi * k / n
            r = max(0.24, p.w) * (1 + 0.072 * growth + 0.045 * cos(angle * 5 + t))
            pos = p.to_3d() + (prev * cos(angle) + up * sin(angle) * flat) * r
            ring.append(
                point(
                    mirror(pos, side),
                    tone * (0.91 + 0.12 * growth + 0.087 * cos(angle * 5 + t)),
                )
            )
        rows.append(ring)
    solid(rows)


# One continuous surface from occiput to nose. Each station defines the
# forehead, orbital recess, cheek, lip fold, lower jaw and throat separately.
# y, width, crown, brow, eye, cheek, lip, chin, temple inset
stations = [
    (-81, 15, 68, 61, 50, 30, 7, -19, 0.90),
    (-68, 61, 100, 84, 55, 25, -10, -52, 0.94),
    (-32, 90, 122, 94, 53, 16, -19, -74, 0.94),
    (10, 101, 128, 99, 50, 14, -24, -84, 0.93),
    (48, 101, 119, 90, 50, 11, -28, -82, 0.89),
    (79, 91, 103, 78, 42, 8, -22, -76, 0.81),
    (104, 76, 80, 60, 34, 6, -27, -73, 0.78),
    (123, 61, 62, 46, 26, 3, -34, -74, 0.85),
    (153, 55, 46, 34, 17, -2, -33, -75, 0.96),
    (183, 54, 43, 35, 18, -3, -28, -71, 0.98),
    (205, 51, 49, 39, 21, -2, -31, -66, 0.97),
    (220, 42, 44, 36, 20, -4, -34, -60, 0.98),
    (229, 25, 30, 26, 14, -5, -33, -51, 0.95),
    (232, 2, 15, 13, 5, -10, -34, -42, 0.94),
]


def skull(t):
    y, w, h, b, e, c, lip, j, f = [
        spline([row[i : i + 3] for row in stations], t)[k]
        for i in (0, 3, 6)
        for k in range(3)
    ]
    return [
        (0, y, h),
        (0.36 * w, y, h - 4),
        (0.7 * w, y, (h + b) * 0.5),
        (0.92 * w, y, b),
        (f * w, y, e),
        (0.98 * w, y, c),
        (w, y, lip + 7),
        (0.96 * w, y, lip + 2),
        (0.85 * w, y, lip),
        (0.945 * w, y, lip - 4),
        (0.92 * w, y, lip - 10),
        (0.78 * w, y, j + 10),
        (0.46 * w, y, j + 2),
        (0, y, j),
    ]


profiles = [skull(i / 4) for i in range(53)]
rows = []
tints = [red, red, red, red, wine, red, red, wine, black, wine, copper, red, wine, wine]
for i, profile in enumerate(profiles):
    ring = []
    for k in range(52):
        f = min(k, 52 - k) * 0.5
        p = spline(profile, f)
        if f == 8:
            p.y -= max(0, (i - 44) * 1.3)
        if f > 8:
            p.y -= max(0, (i - 39) * 0.42)
        shade = 1 - 0.52 * math.exp(-(((i - 22) / 5) ** 2) - ((f - 4) / 0.82) ** 2)
        ring.append(point(mirror(p, 1 if k < 26 else -1), spline(tints, f) * shade))
    rows.append(ring)
solid(rows)


def plate(boundary, normal, height, side, base=red, light=copper, tip=0):
    # A recessed skirt and a raised keel give each shield scale a dark seam.
    pts = list(map(V, boundary))
    center = sum(pts, V()) / len(pts)
    peak = center.lerp(pts[tip], 0.25)
    normal = V(normal).normalized()
    rows = []
    dye = rng.uniform(0.87, 1.08)
    for size, rise, tone in [
        (1, -0.60, wine),
        (0.97, 0.22, base * 0.67),
        (0.81, 0.59, base),
        (0.22, 1, light),
    ]:
        row = []
        for j, p in enumerate(pts):
            q = peak.lerp(p, size) + normal * height * rise
            row.append(point(mirror(q, side), tone * dye * (1.15 if j == tip else 1)))
        rows.append(row)
    solid(rows)


def patch(t, u, side):
    return mirror(
        spline(profiles[int(t)], u).lerp(spline(profiles[int(t) + 1], u), t % 1), side
    )


# Staggered fields of small scutes follow the jaw and dorsal planes.
for s in (-1, 1):
    for line, (a, b, lo, hi, step) in enumerate(
        [
            (0.05, 1.25, 4, 43, 4),
            (1.2, 2.25, 6, 42, 3),
            (2.24, 3.15, 26, 38, 3),
            (3.25, 4.85, 29, 38, 3),
            (4.9, 6.65, 22, 46, 3),
            (6.56, 7.3, 18, 46, 2),
            (9.6, 11.1, 14, 46, 4),
            (11.1, 12.55, 14, 46, 4),
        ]
    ):
        for i in range(lo, hi - step + 1, step):
            v = (a + b) / 2
            pts = [
                patch(i, v, 1),
                patch(i + 0.25 * step, a, 1),
                patch(i + 0.83 * step, a, 1),
                patch(i + step, v, 1),
                patch(i + 0.85 * step, b, 1),
                patch(i + 0.31 * step, b, 1),
            ]
            norm = (pts[3] - pts[0]).cross(pts[1] - pts[-1]).normalized()
            if norm.x < 0:
                norm = -norm
            plate(
                pts,
                norm,
                3.9 if a < 2.5 else 2.45,
                s,
                red if a < 9 else red.lerp(copper, 0.32),
                copper,
            )

    # Paired nasal shields and a single central rostral scale.
    plate(
        [
            (12, 234, -22),
            (10, 234, -1),
            (27, 231, 15),
            (41, 222, 10),
            (47, 216, -7),
            (33, 228, -15),
        ],
        (0.34, 1, 0.1),
        4,
        s,
        red,
        copper,
    )
    plate(
        [
            (18, 234, -26),
            (33, 228, -16),
            (47, 216, -10),
            (46, 217, -24),
            (35, 227, -28),
        ],
        (0.56, 1, 0),
        3,
        s,
        red,
        copper,
    )
    plate(
        [
            (14, 225, -58),
            (12, 230, -44),
            (28, 226, -40),
            (46, 213, -40),
            (40, 216, -52),
            (29, 222, -58),
        ],
        (0.3, 0.96, -0.24),
        5,
        s,
        red,
        copper,
    )
    # Nuchal scales interrupt the smooth rear plane of the skull.
    for i in range(4):
        z = 75 - 25 * i
        plate(
            [
                (15, -91, z - 26),
                (0, -83, z + 5),
                (39, -78, z + 26),
                (76, -59, z + 5),
                (61, -72, z - 13),
            ],
            (0.35, -1, 0.1),
            10,
            s,
            red,
            copper,
        )
        plate(
            [
                (95, -68, z - 20),
                (42, -81, z + 3),
                (70, -56, z + 28),
                (94, -31, z + 19),
                (107, -34, z + 4),
            ],
            (0.7, -0.7, 0.1),
            10,
            s,
            red,
            copper,
        )
    plate(
        [(126, -75, 10), (87, -48, 66), (85, 12, 70), (105, 10, 37), (106, 6, 9)],
        (1, -0.3, 0),
        14,
        s,
        red,
        copper,
    )
    # Winged cheek and jaw flanges grow from the same zygomatic ridge.
    for i in range(4):
        y = 81 - i * 9
        z = 26 - i * 22
        x = 89 + i * 3 if i < 2 else 94 - i * 3
        tip = (136 - 6 * i, -85 + i * 12, 56 - i * 43)
        plate(
            [
                tip,
                (x + 8, 2, z + 22),
                (x, y - 27, z + 17),
                (x - 3, y, z + 1),
                (x + 5, y - 15, z - 16),
                (x + 13, -8, z - 16),
            ],
            (1, 0.08, 0.2),
            17,
            s,
            red,
            copper,
        )
        spine(
            [
                (x - 7, y, z, 8),
                (x + 13, 26, z + 6, 10),
                (x + 20, -6, z + 5, 9),
                (*tip, 1),
            ],
            [red, copper, red, ash],
            s,
            9,
        )
    # Fluted crown horns with weathered bone at the worn tips.
    spine(
        [
            (51, 49, 80, 40),
            (71, 9, 119, 35),
            (92, -42, 147, 29),
            (108, -100, 159, 21),
            (112, -148, 180, 13),
            (108, -182, 207, 6),
            (103, -198, 230, 0.4),
        ],
        [wine, ash, char, ash, ash, gold, ivory],
        s,
        16,
        12,
        17,
        0.92,
    )
    spine(
        [
            (84, 32, 55, 26),
            (110, -13, 75, 23),
            (136, -68, 88, 14),
            (149, -108, 113, 6),
            (151, -121, 128, 0.5),
        ],
        [wine, red, ash, ash, gold],
        s,
        12,
        7,
        9,
    )
    spine(
        [(69, 4, -33, 17), (90, -26, -55, 13), (95, -52, -83, 5), (93, -59, -98, 0.4)],
        [wine, red, ash, gold],
        s,
        10,
        5,
        4,
    )
    for k in range(3):
        y = 41 - k * 21
        plate(
            [
                (95 + k * 6, y - 54, 132 + k * 8),
                (46 + k * 7, y - 42, 129 + k * 7),
                (36 + k * 7, y, 106 + k * 7),
                (71 + k * 7, y + 16, 87 + k * 6),
                (100 + k * 5, y, 88 + k * 6),
            ],
            (0.58, 0.55, 0.72),
            10,
            s,
            red,
            copper,
        )

    # Exposed eye is an oblique almond set into a hollow. The eyelids
    # follow the same canthus line and shade the upper part of the iris.
    def eye(u, v, d):
        return V(
            (72 + 0.62 * u + 0.775 * d, 100 - 0.775 * u + 0.62 * d, 38 + 0.31 * u + v)
        )

    outline = [
        (-24, -1),
        (-13, 8),
        (0, 11),
        (14, 9),
        (24, 3),
        (12, -7),
        (0, -10),
        (-13, -8),
    ]

    def lens(path, depth, tone, amount):
        rings = []
        for k, r in enumerate([1, 0.76, 0.29]):
            rings.append(
                [
                    point(
                        mirror(eye(u * r, v * r, depth + (1 - r * r) * amount), s),
                        tone[k] * (0.72 if v > 0 else 1.2),
                    )
                    for u, v in path
                ]
            )
        solid(rings)

    lens(outline, 1, [black, black, black], 4)
    lens([(u * 0.86, v * 0.88) for u, v in outline], 3, [ash, ember, gold], 4)
    lens(
        [
            (9 * cos(k * pi / 8), 8.6 * sin(k * pi / 8) - 2.7 * cos(k * pi / 8))
            for k in range(16)
        ],
        6.7,
        [pigment("df6712"), pigment("ffb221") * 1.6, pigment("ffdd58") * 2],
        1.6,
    )
    lens(
        [(-2.2, -4), (0, -9), (2.2, -5), (2.2, 4), (0, 9), (-2.2, 4)],
        8.5,
        [black] * 3,
        1,
    )
    lens(
        [(-3 + 1.6 * cos(k * pi / 4), 4 + 1.6 * sin(k * pi / 4)) for k in range(8)],
        10,
        [ivory * 2] * 3,
        1,
    )
    for arc, thickness in [
        (outline[:5], 5.4),
        ([outline[i] for i in [0, 7, 6, 5, 4]], 3.8),
    ]:
        spine(
            [(*eye(u, v, 3), thickness) for u, v in arc], [red, wine, copper, red], s, 8
        )
    for k in range(4):
        x, y, z = 53 + 12 * k, 118 - 22 * k, 49 + 13 * k
        plate(
            [
                (x + 20, y - 29, z + 14),
                (x - 8, y - 22, z + 23),
                (x - 12, y + 7, z + 5),
                (x + 3, y + 11, z - 7),
                (x + 18, y - 5, z - 5),
            ],
            (0.53, 0.44, 0.79),
            12,
            s,
            red,
            copper,
        )
    spine(
        [
            (39, 133, 40, 9),
            (53, 120, 48, 11),
            (75, 99, 61, 15),
            (97, 58, 80, 17),
            (105, 12, 92, 16),
            (111, -18, 108, 0.5),
        ],
        [red, copper, red, copper, red, wine],
        s,
        12,
        5,
    )
    plate(
        [
            (118, -21, 112),
            (63, 29, 121),
            (40, 84, 93),
            (35, 132, 51),
            (66, 113, 62),
            (101, 67, 81),
        ],
        (0.34, 0.32, 0.94),
        12,
        s,
        red,
        ember,
    )
    spine(
        [
            (49, 123, 24, 4),
            (67, 106, 17, 7),
            (89, 79, 22, 10),
            (107, 27, 42, 14),
            (121, -26, 66, 1),
        ],
        [wine, red, copper, red, ash],
        s,
    )
    # Raised nasal rim with a recessed dark opening.
    rings = []
    for r, h, col in [
        (1.48, -9, red),
        (1.22, 0, copper),
        (1, 3, ember),
        (0.76, 2, black),
        (0.64, 1.8, black),
        (0.2, 1.6, black),
    ]:
        ring = []
        for k in range(16):
            u, v = 13 * r * cos(k * pi / 8), 7 * r * sin(k * pi / 8)
            ring.append(
                point(
                    mirror(
                        (
                            38 + 0.75 * u - 0.24 * v + 0.66 * h,
                            220 - 0.56 * u - 0.4 * v + 0.64 * h,
                            34 + 0.89 * v - 0.24 * u + 0.44 * h,
                        ),
                        s,
                    ),
                    col,
                )
            )
        rings.append(ring)
    solid(rings)
    for x, y, z in [(51, 182, -32), (53, 160, -36), (56, 138, -37)]:
        spine(
            [
                (x - 4, y, z - 15, 4),
                (x, y, z - 6, 4),
                (x + 1, y + 2, z + 4, 2.6),
                (x, y + 5, z + 10, 0.25),
            ],
            [ash, gold, ivory],
            s,
            8,
            2,
        )

# A line of keeled central plates follows the break of the nose up to the crest.
for i in range(6, 43, 4):
    a, b, c = profiles[i], profiles[i + 2], profiles[i + 4]
    pts = [a[0], b[1], c[0], mirror(b[1], -1)]
    plate(pts, (0, 0.24, 1), 10 if i < 26 else 6, 1, red, copper)
for i in range(3):
    spine(
        [
            (0, 50 - i * 41, 105 - i * 6, 17),
            (0, 24 - i * 41, 138 - i * 6, 12),
            (0, -12 - i * 41, 158 - i * 10, 0.3),
        ],
        [wine, red, ash, gold],
        1,
        10,
        5,
        4,
    )

plate(
    [
        (0, 237, -30),
        (-16, 234, -14),
        (-19, 232, 10),
        (0, 228, 27),
        (19, 232, 10),
        (16, 234, -14),
    ],
    (0, 1, 0.15),
    5,
    1,
    red,
    copper,
)
plate(
    [
        (0, 223, -67),
        (-21, 224, -56),
        (-23, 228, -41),
        (0, 229, -39),
        (23, 228, -41),
        (21, 224, -56),
    ],
    (0, 1, -0.28),
    6,
    1,
    red,
    copper,
)
# The collar tapers inside the tunic. Throat plates overlap like shingles.
rows = []
for k in range(13):
    y, z, w, r = spline(
        [
            (8, -168, 85, 87),
            (18, -138, 76, 82),
            (26, -96, 73, 88),
            (20, -44, 74, 72),
            (25, 13, 78, 83),
        ],
        k / 3,
    )
    rows.append(
        [
            point(
                (w * sin(i * pi / 16), y + r * cos(i * pi / 16), z),
                red.lerp(wine, 0.6 - 0.36 * cos(i * pi / 16)),
            )
            for i in range(32)
        ]
    )
solid(rows)
for i in range(6):
    z = -60 - i * 16
    y = [114, 118, 120, 117, 112, 107][i]
    plate(
        [
            (0, y, z - 16),
            (-44, y - 11, z - 3),
            (-52, y - 18, z + 16),
            (0, y, z + 7),
            (52, y - 18, z + 16),
            (44, y - 11, z - 3),
        ],
        (0, 1, -0.16),
        7,
        1,
        red,
        copper,
    )
    for s in (-1, 1):
        for j in range(5):

            def neck(u, v):
                angle = 0.64 + (j + u) * 0.5
                return (
                    (76 + i * 0.85) * sin(angle),
                    23 - i * 1.7 + (89 - i * 0.42) * cos(angle),
                    z + v,
                )

            plate(
                [
                    neck(0.6, -18),
                    neck(0, -5),
                    neck(0.04, 16),
                    neck(0.65, 13),
                    neck(1.13, 7),
                    neck(1.05, -6),
                ],
                (sin(0.9 + j * 0.5), cos(0.9 + j * 0.5), -0.14),
                6,
                s,
                red,
                copper,
            )


# Follow the fighter's hip socket and its clearance curve. Widen the dorsum
# into interlocking ridges, tapering to a dark keratin tip.
def tail():
    path = [
        (0, -30, 8, 72),
        (0, -190, -65, 68),
        (18, -310, -220, 54),
        (75, -450, -345, 38),
        (153, -610, -375, 19),
        (206, -750, -316, 0.5),
    ]

    def frame(t):
        p = spline(path, t)
        axis = (spline(path, t + 0.02) - spline(path, t - 0.02)).to_3d().normalized()
        normal = axis.cross(V((1, 0, 0))).normalized()
        right = normal.cross(axis)
        return p.to_3d(), normal, right, max(p.w, 0.5)

    def skin(t, a, h=0):
        pos, up, right, r = frame(t)
        return pos + (up * cos(a) + right * sin(a) * 0.94) * (r + h)

    rows = []
    for i in range(61):
        ring = []
        for j in range(20):
            a = j * pi / 10
            c = red.lerp(copper, max(0, -cos(a)) * 0.8).lerp(ash, max(0, (i - 52) / 8))
            ring.append(point(skin(i / 12, a), c))
        rows.append(ring)
    solid(rows)
    for i in range(20):
        t = 0.32 + i * 0.217
        p, up, right, r = frame(t)
        for j in (-2, -1, 0, 1, 2):
            a = j * 0.70
            v = t + abs(j) * 0.036
            pts = [
                skin(v + dt, a + da)
                for dt, da in [
                    (0.25, 0),
                    (0.14, -0.38),
                    (0.02, -0.35),
                    (-0.03, 0),
                    (0.02, 0.35),
                    (0.14, 0.38),
                ]
            ]
            plate(pts, up * cos(a) + right * sin(a), 0.18 * r, 1, red, copper)
        if i % 2 == 0 and i > 1:
            spine(
                [
                    (*skin(t, 0, -0.08 * r), 0.24 * r),
                    (*skin(t + 0.07, 0, 0.26 * r), 0.18 * r),
                    (*skin(t + 0.2, 0, 0.51 * r), 0.4),
                ],
                [red, ash, gold],
                1,
                8,
                3,
            )


scene = bpy.context.scene


def finish(name):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    bmesh.ops.triangulate(bm, faces=list(bm.faces))
    assert all(e.is_manifold for e in bm.edges)
    assert all(math.isfinite(c) for v in bm.verts for c in v.co)
    print(
        "mesh",
        len(bm.verts),
        len(bm.faces),
        "open edges",
        sum(not e.is_manifold for e in bm.edges),
    )
    # Short rays bake shadows between overlapping scales into the vertex dye.
    # This travels with glTF and requires no extra runtime shaders.
    from mathutils.bvhtree import BVHTree

    bm.normal_update()
    bm.verts.ensure_lookup_table()
    tree = BVHTree.FromBMesh(bm)
    for vertex in bm.verts:
        n = vertex.normal
        if n.length < 0.01:
            continue
        tangent = n.orthogonal().normalized()
        bitangent = n.cross(tangent)
        origin = vertex.co + n * 0.00045
        occ = 0
        for i in range(16):
            a = 2.399963 * i
            h = math.sqrt((i + 0.5) / 16)
            direction = n * h + (tangent * cos(a) + bitangent * sin(a)) * math.sqrt(
                1 - h * h
            )
            hit = tree.ray_cast(origin, direction, 0.026)[3]
            if hit is not None:
                occ += 1 - hit / 0.026
        shade = 1 - 0.70 * occ / 16
        rgba = colors[vertex.index]
        colors[vertex.index] = (*(c * shade for c in rgba[:3]), 1)
    bm.to_mesh(mesh)
    bm.free()
    attr = mesh.color_attributes.new(name="Surface", type="FLOAT_COLOR", domain="POINT")
    for target, color in zip(attr.data, colors):
        target.color = [max(0, c) for c in color]
    mesh.color_attributes.active_color = attr
    for p in mesh.polygons:
        p.use_smooth = True
    head = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(head)
    bpy.context.view_layer.objects.active = head
    head.select_set(True)
    mat = bpy.data.materials.new("Burnished scales")
    nodes = mat.node_tree.nodes
    bsdf = nodes.get("Principled BSDF")
    bsdf.inputs["Roughness"].default_value = 0.59
    color = nodes.new("ShaderNodeVertexColor")
    color.layer_name = "Surface"
    mat.node_tree.links.new(color.outputs["Color"], bsdf.inputs["Base Color"])
    mesh.materials.append(mat)
    return head


head = finish("Ember")
verts, faces, colors = [], [], []
tail()
plume = finish("Scales")
bpy.ops.export_scene.gltf(
    filepath=str(out / "ember.glb"), use_selection=True, export_vertex_color="ACTIVE"
)
plume.hide_render = True
plume.hide_set(True)
bpy.context.view_layer.objects.active = head
scene.render.engine = "BLENDER_WORKBENCH"
d = scene.display.shading
d.show_specular_highlight = True
d.light = "STUDIO"
d.color_type = "VERTEX"
d.show_cavity = True
d.cavity_type = "BOTH"
d.show_object_outline = False
scene.display.render_aa = "8"
scene.world = bpy.data.worlds.new("Slate")
scene.world.color = (0.055, 0.073, 0.105)
scene.view_settings.view_transform = "Standard"
scene.view_settings.exposure = 0.33
cam = bpy.data.cameras.new("Study")
camera = bpy.data.objects.new("Camera", cam)
scene.collection.objects.link(camera)
scene.camera = camera
cam.type = "ORTHO"
cam.ortho_scale = 1.51
camera.location = (0, -6, 0.025)
camera.rotation_euler.x = pi / 2
scene.render.resolution_x = 1500
scene.render.resolution_y = 480
scene.render.resolution_percentage = 100
copies = []
for i, angle in enumerate([0, 0.78, 1.57]):
    ob = head.copy()
    scene.collection.objects.link(ob)
    ob.rotation_euler.z = angle
    ob.location.x = (i - 1) * 0.49
    copies.append(ob)
head.hide_render = True
scene.render.filepath = str(out / "study.png")
bpy.ops.render.render(write_still=True)
for ob in copies:
    bpy.data.objects.remove(ob, do_unlink=True)
head.hide_render = False
cam.ortho_scale = 0.5
scene.render.resolution_x = scene.render.resolution_y = 960
# Serve this directory through Aralia's Vite server for the live rig comparison.
(out / "review.html").write_bytes(
    Path(__file__).with_name("red_dragonborn_review.html").read_bytes()
)
bpy.ops.wm.save_as_mainfile(filepath=str(out / "ember.blend"))
