"""The kitchen: walnut and Statuario, three cooking stations under their hoods on
the left, three Carysil Waltz workstations under reeded glass on the right, and
an island of four quartz sinks between them.

    blender -b -P blender/kitchen.py -- look <folder>     pictures to judge it by
    blender -b -P blender/kitchen.py -- bake <folder>     what the website loads
"""
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *  # noqa: F401,F403
import common as c

W = 3.6      # half the width
L = 14.6     # length
H = 3.9      # ceiling
SOFFIT = 2.86
TOP = 0.92   # worktop
DEEP = 0.65  # counters
COOK = [5.55, 8.55, 11.55]
WASH = [4.1, 7.6, 11.1]
SINKS = [4.75, 6.65, 8.55, 10.45]
ISLAND = (3.5, 11.7)

reset()
M = lambda name: os.path.join(MEDIA, name)
material('walnut', '#ffffff', 0.45, image=M('tex-walnut.webp'))
material('stone-statuario', '#ffffff', 0.18, image=M('slab-04.webp'))
material('stone-nero', '#ffffff', 0.3, image=M('tex-nero.webp'))
material('floor', '#ffffff', 0.25, image=M('floor-01.webp'))
material('plaster', '#e9e2d6', 0.9)
material('trim', '#e9e2d6', 0.9)  # the same plaster, given a finer share of the light picture
material('bronze', '#6e5236', 0.35, 1)
material('black', '#121214', 0.4)
material('blackglass', '#050506', 0.05, clear=1)
material('steel', '#c9ccd0', 0.25, 1)
material('rosegold', '#d09a80', 0.2, 1)
material('brass', '#c79a52', 0.25, 1)
material('iron', '#17171a', 0.65)
material('quartz-black', '#2a2a2c', 0.55, image=M('tex-quartz.webp'))
material('quartz-grey', '#8a8783', 0.5, image=M('tex-quartz.webp'))
material('quartz-white', '#ffffff', 0.5, image=M('tex-quartz.webp'))
# The island's four, in the colours of the makers' own photographs (public/media/sink-01, 02, 03 and 05).
material('quartz-crater', '#d5dcd8', 0.5, image=M('tex-quartz.webp'))
material('quartz-concrete', '#77776a', 0.5, image=M('tex-quartz.webp'))
material('quartz-espresso', '#2e2927', 0.5, image=M('tex-quartz.webp'))
material('quartz-croma', '#a9acaa', 0.5, image=M('tex-quartz.webp'))
material('ceramic', '#f1ece2', 0.35, clear=0.4)
material('clay', '#b98a68', 0.8)
material('sage', '#7d8570', 0.6)
material('oak', '#c09a6b', 0.6)
material('red', '#a5281c', 0.3, clear=0.6)
material('green', '#5d7a35', 0.45)
material('leaf', '#3d5a30', 0.6)
material('lemon', '#e2b93a', 0.45)
material('bread', '#b9793d', 0.8)
material('linen', '#d9cfbf', 0.95)
material('screen', '#d8cfc2', 0.2, glow=1.2)
material('led', '#ffd9a6', glow=14)
material('ovenglow', '#ff9a48', glow=3.2)
material('lamp', '#ffeed2', glow=26)
material('clear', '#ffffff', 0.02, glass=True)
material('reeded', '#f2e8da', 0.12, glass=True)
material('smoked', '#d8c8b6', 0.05, glass=True)

STONE = (1.2, 2.7)
WOOD = (0.62, 2.4)


def wall(side, along):
    """A place on a side wall: x to the viewer's left along it, y out from it, z up."""
    return move(side * W, along, 0, 90 if side > 0 else -90)


# ------------------------------------------------------------------ shell
box('floor', -W, W, 0, L, -0.05, 0, 0, uv=(1.8, 1.2))
box('floor', -1.5, 1.5, L, L + 0.51, -0.05, 0, 0, uv=(1.8, 1.2))
box('plaster', -W, W, 0, L, H, H + 0.05, 0)
for s in (-1, 1): box('plaster', s * W, s * (W + 0.1), 0, L, 0, H, 0)
# Way in and way out, with a deep walnut reveal.
for y0, y1, inner in ((-0.25, 0.0, 1), (L, L + 0.5, -1)):
    for s in (-1, 1): box('plaster', s * 1.5, s * W, y0, y1, 0, H, 0)
    box('plaster', -1.5, 1.5, y0, y1, 3.3, H, 0)
for s in (-1, 1): box('walnut', s * 1.44, s * 1.5, L - 0.06, L + 0.5, 0, 3.3, 0.003, uv=WOOD)
box('walnut', -1.5, 1.5, L - 0.06, L + 0.5, 3.24, 3.3, 0.003, uv=WOOD, spin=True)
# Ceiling: a lower band over the counters, its edge lit so the middle seems to float.
for s in (-1, 1):
    box('trim', s * (W - 1.0), s * W, 0, L, SOFFIT, SOFFIT + 0.12, 0)
    box('trim', s * (W - 1.0), s * (W - 1.03), 0, L, SOFFIT + 0.12, SOFFIT + 0.2, 0)
    box('led', s * (W - 0.96), s * (W - 0.92), 0.1, L - 0.1, SOFFIT + 0.125, SOFFIT + 0.14, 0)
    for i in range(12):
        y = 0.8 + i * (L - 1.6) / 11
        lathe('bronze', [(0.036, 0), (0.05, 0), (0.05, -0.004), (0.038, -0.006), (0.034, 0.012)], s * (W - 0.72), y, SOFFIT, 32)
        lathe('lamp', [(0, 0.004), (0.03, 0.004)], s * (W - 0.72), y, SOFFIT, 24)
        spot(s * (W - 0.72), y, SOFFIT - 0.02, 62, 82, aim=(s * 0.12, 0, -1))
# A raft of walnut battens over the island.
for i in range(13): box('walnut', -0.96 + i * 0.16 - 0.022, -0.96 + i * 0.16 + 0.022, 2.6, 12.6, H - 0.17, H - 0.05, 0.003, uv=WOOD, spin=True)
for y in (2.9, 5.3, 7.6, 9.9, 12.3): box('black', -1.02, 1.02, y - 0.015, y + 0.015, H - 0.05, H, 0)
area(0, 7.6, H - 0.02, 1.8, 9.4, 230, (1, 0.95, 0.89))


# ---------------------------------------------------------------- cabinets
def fronts(x0, x1, z0, z1, n, depth, mat='walnut', drawers=0):
    """A run of doors with a thumb channel in bronze along the top."""
    step = (x1 - x0) / n
    for i in range(n):
        a, b = x0 + i * step + 0.0015, x0 + (i + 1) * step - 0.0015
        rows = [(z0, z1)] if not drawers or i % drawers else [(z0, z0 + (z1 - z0) * 0.4), (z0 + (z1 - z0) * 0.4, z0 + (z1 - z0) * 0.72), (z0 + (z1 - z0) * 0.72, z1)]
        for lo, hi in rows: box(mat, a, b, depth - 0.022, depth, lo + 0.0015, hi - 0.0015, 0.0015, uv=WOOD)


def base_run(side, y0, y1, holes=(), doors=0.6):
    with at(wall(side, (y0 + y1) / 2)):
        half = (y1 - y0) / 2
        n = round((y1 - y0) / doors)
        box('black', -half, half, 0.02, DEEP - 0.08, 0, 0.1, 0)
        box('led', -half + 0.05, half - 0.05, DEEP - 0.085, DEEP - 0.075, 0.088, 0.098, 0)
        box('black', -half, half, 0.0, DEEP - 0.045, 0.1, TOP - 0.23, 0)
        fronts(-half, half, 0.1, TOP - 0.085, n, DEEP - 0.02, drawers=3)
        box('black', -half, half, DEEP - 0.06, DEEP - 0.045, TOP - 0.09, TOP - 0.028, 0)
        slab_with_holes('stone-statuario', -half, half, 0, DEEP + 0.015, TOP - 0.03, TOP, holes, uv=STONE)


def splash(side, y0, y1, top):
    with at(wall(side, (y0 + y1) / 2)):
        half = (y1 - y0) / 2
        box('stone-statuario', -half, half, 0, 0.018, TOP, top, 0, uv=(1.36, 2.7))


# ------------------------------------------------------------- small things
def bowl(mat, x, y, z, r=0.13, h=0.07):
    lathe(mat, [(0, 0), (r * 0.42, 0), (r * 0.44, 0.006), (r * 0.8, h * 0.45), (r, h), (r * 0.965, h), (r * 0.76, h * 0.5), (r * 0.4, 0.014), (0, 0.012)], x, y, z, soft=True)


def plates(mat, x, y, z, n=5, r=0.125):
    # Seen from the side a stack is its rims, so it is one outline with a step for each plate.
    outline = [(0, 0), (r * 0.6, 0)]
    for i in range(n): outline += [(r, 0.012 + i * 0.0085), (r, 0.0165 + i * 0.0085), (r * 0.9, 0.0165 + i * 0.0085)]
    lathe(mat, outline + [(r * 0.62, (n - 1) * 0.0085 + 0.006), (0, (n - 1) * 0.0085 + 0.006)], x, y, z, 36)


def cup(mat, x, y, z, r=0.038, h=0.075, turn=0):
    lathe(mat, [(0, 0), (r * 0.7, 0), (r * 0.95, h * 0.3), (r, h), (r * 0.93, h), (r * 0.86, h * 0.32), (0, 0.008)], x, y, z, 28)
    a = math.radians(turn)
    pts = [(x + math.cos(a) * (r * 0.96 + o), y + math.sin(a) * (r * 0.96 + o), z + h * k) for o, k in ((0, 0.8), (0.02, 0.76), (0.024, 0.5), (0.0, 0.28))]
    tube(mat, pts, 0.0038, 8, steps=5)


def vase(mat, x, y, z, s=1.0, kind=0):
    shapes = [[(0, 0), (0.045, 0), (0.075, 0.05), (0.085, 0.11), (0.06, 0.18), (0.026, 0.215), (0.024, 0.26), (0.034, 0.275), (0.028, 0.272), (0.018, 0.24)],
              [(0, 0), (0.05, 0), (0.062, 0.02), (0.062, 0.2), (0.05, 0.235), (0.05, 0.245), (0.044, 0.245), (0.05, 0.2), (0.05, 0.02)],
              [(0, 0), (0.06, 0), (0.1, 0.045), (0.105, 0.085), (0.07, 0.13), (0.045, 0.14), (0.045, 0.15), (0.038, 0.15), (0.06, 0.12)]]
    lathe(mat, [(r * s, h * s) for r, h in shapes[kind]], x, y, z, soft=kind != 1)


def branch(x, y, z, h=0.55, n=5, leaf='leaf'):
    for i in range(n):
        a, lean = rng.random() * math.tau, 0.1 + rng.random() * 0.2
        tip = (x + math.cos(a) * lean * h, y + math.sin(a) * lean * h, z + h * (0.75 + rng.random() * 0.3))
        mid = (x + math.cos(a) * lean * h * 0.3, y + math.sin(a) * lean * h * 0.3, z + h * 0.45)
        tube('oak', [(x, y, z), mid, tip], lambda t: 0.0032 * (1 - t * 0.6), 6, steps=5, caps=False)
        for k in range(8):
            t = 0.35 + 0.65 * k / 8
            p = Vector(mid).lerp(Vector(tip), (t - 0.35) / 0.65)
            b = rng.random() * math.tau
            with at(Matrix.Translation(p) @ Matrix.Rotation(b, 4, 'Z') @ Matrix.Rotation(math.radians(35 + rng.random() * 40), 4, 'Y')):
                ball(leaf, 0.03, 0, 0, 0.032, 0.013, 0.0016, 8)


def jar(x, y, z, fill, r=0.05, h=0.17):
    lathe(fill, [(0, 0.006), (r * 0.9, 0.006), (r * 0.9, h * 0.7), (0, h * 0.72)], x, y, z, 32)
    lathe('clear', [(0, 0), (r, 0), (r, h), (r * 0.9, h * 1.04)], x, y, z, 32)
    lathe('oak', [(0, h * 1.0), (r * 0.94, h * 1.0), (r * 0.94, h * 1.16), (0, h * 1.16)], x, y, z, 32)


def boards(x, y, z):
    for i, (w, h, lean) in enumerate(((0.24, 0.38, 9), (0.19, 0.3, 13))):
        with at(move(x + i * 0.12, y + 0.03 + i * 0.03, z, 0, (lean, 0))): box('oak', -w / 2, w / 2, -0.011, 0.011, 0, h, 0.009, 4, uv=(0.3, 0.6))


def fruit(x, y, z):
    bowl('ceramic', x, y, z, 0.17, 0.08)
    for i in range(9):
        a = i / 6 * math.tau if i < 6 else (i - 6) / 3 * math.tau + 0.4
        r, up = (0.088, 0.06) if i < 6 else (0.042, 0.115)
        mat = ('lemon', 'green', 'red')[i % 3]
        ball(mat, x + math.cos(a) * r, y + math.sin(a) * r, z + up, 0.04, 0.036 if mat == 'lemon' else 0.04, 0.034 if mat == 'lemon' else 0.037, 24)


def kettle(x, y, z):
    lathe('steel', [(0, 0), (0.092, 0), (0.1, 0.012), (0.1, 0.05), (0.085, 0.115), (0.05, 0.15), (0.045, 0.152)], x, y, z, 56)
    lathe('steel', [(0.048, 0.15), (0.044, 0.16), (0.012, 0.17), (0, 0.17)], x, y, z, 40)
    ball('oak', x, y, z + 0.182, 0.014)
    tube('steel', [(x - 0.085, y, z + 0.07), (x - 0.13, y, z + 0.1), (x - 0.155, y, z + 0.142)], lambda t: 0.018 - 0.008 * t, 16)
    tube('oak', [(x - 0.06, y, z + 0.145), (x - 0.045, y, z + 0.235), (x + 0.045, y, z + 0.235), (x + 0.06, y, z + 0.145)], 0.0085, 12)


def pot(mat, x, y, z, r=0.115, h=0.12, lid=True):
    lathe(mat, [(0, 0), (r * 0.93, 0), (r, 0.012), (r, h), (r * 1.03, h + 0.003), (r * 1.03, h + 0.007), (r * 0.95, h + 0.006), (r * 0.94, 0.012), (0, 0.01)], x, y, z, 64)
    for s in (-1, 1): tube(mat, [(x + s * r * 0.98, y - 0.034, z + h * 0.8), (x + s * (r + 0.036), y - 0.027, z + h * 0.84), (x + s * (r + 0.036), y + 0.027, z + h * 0.84), (x + s * r * 0.98, y + 0.034, z + h * 0.8)], 0.0068, 12)
    if lid:
        lathe(mat, [(r * 1.02, h + 0.007), (r * 1.0, h + 0.014), (r * 0.6, h + 0.032), (0.016, h + 0.04), (0, h + 0.04)], x, y, z, 64)
        lathe('brass', [(0, h + 0.04), (0.008, h + 0.04), (0.008, h + 0.052), (0.021, h + 0.057), (0.021, h + 0.066), (0, h + 0.069)], x, y, z, 32)


def pan(x, y, z, turn=0):
    with at(move(x, y, z, turn)):
        r = 0.142
        lathe('steel', [(0, 0), (r * 0.78, 0), (r * 0.86, 0.008), (r, 0.052), (r * 1.02, 0.055), (r * 0.99, 0.056), (r * 0.84, 0.012), (0, 0.007)], seg=64)
        lathe('iron', [(0, 0.0085), (r * 0.82, 0.0085), (r * 0.86, 0.018), (r * 0.965, 0.05)], seg=64)
        tube('steel', [(r * 0.96, 0, 0.043), (r + 0.06, 0, 0.07), (r + 0.22, 0, 0.083)], lambda t: 0.009 + 0.003 * math.sin(t * 3.1), 14)
        for i in range(7):
            a = i * 0.9; q = 0.03 + 0.055 * ((i * 37 % 10) / 10)
            ball('red' if i % 2 else 'green', math.cos(a) * q, math.sin(a) * q, 0.02, 0.019, 0.019, 0.013, 16)


# ------------------------------------------------------------ hob and hood
def burner(x, y, r, support=0.088):
    lathe('brass', [(0, 0.0), (r * 1.28, 0.0), (r * 1.3, 0.003), (r * 1.1, 0.006), (r * 1.02, 0.009), (r * 1.0, 0.02), (r * 0.9, 0.023), (r * 0.72, 0.02), (r * 0.62, 0.02), (r * 0.58, 0.029), (0, 0.03)], x, y, TOP + 0.008, 64)
    lathe('black', [(0, 0.03), (r * 0.46, 0.03), (r * 0.5, 0.033), (r * 0.42, 0.037), (0, 0.038)], x, y, TOP + 0.008, 40)
    z = TOP + 0.008
    s = support
    # A square cast grate with its four fingers.
    pts = round_rect(2 * s, 2 * s, 0.03, 6)
    ring = [(x + px, y + py, z + 0.034) for px, py in pts]
    tube('iron', ring + [ring[0]], 0.0052, 8, soft=False, caps=False)
    for a in range(4):
        dx, dy = math.cos(a * math.pi / 2), math.sin(a * math.pi / 2)
        with at(move(x, y, z, a * 90)): box('iron', r * 0.62, s + 0.003, -0.0045, 0.0045, 0.031, 0.045, 0.002, 2)
        with at(move(x, y, z, a * 90 + 45)): rod('iron', (s * 1.24, 0, 0), (s * 1.24, 0, 0.034), 0.005, 8)


def hob(along, width, burners, lit, ware):
    with at(wall(-1, along)):
        mid = 0.335
        box('blackglass', -width / 2, width / 2, mid - 0.26, mid + 0.26, TOP, TOP + 0.008, 0.003, 3)
        box('steel', -width / 2 - 0.0025, width / 2 + 0.0025, mid - 0.2625, mid + 0.2625, TOP - 0.001, TOP + 0.003, 0.001)
        for i, (bx, by, r) in enumerate(burners):
            burner(bx, mid + by, r, 0.105 if r > 0.05 else 0.088)
            if i == lit: anchor(f'flame{COOK.index(along)}', bx, mid + by, TOP + 0.022)
            if ware and ware[0] == i:
                if ware[1] == 'pan': pan(bx, mid + by, TOP + 0.053, 62)
                else: pot(ware[1], bx, mid + by, TOP + 0.053)
        n = len(burners)
        for i in range(n):
            x = (i - (n - 1) / 2) * 0.062
            lathe('steel', [(0, 0), (0.021, 0), (0.021, 0.003), (0.018, 0.005), (0.0165, 0.024), (0.0145, 0.027), (0, 0.027)], x, mid + 0.222, TOP + 0.008, 40)
            box('black', x - 0.001, x + 0.001, mid + 0.222, mid + 0.236, TOP + 0.0348, TOP + 0.0356, 0)


def hood_lamps(y, bottom):
    for x in (-0.28, 0.28):
        lathe('lamp', [(0, -0.001), (0.022, -0.001)], x, y, bottom, 24)
        lathe('steel', [(0.022, 0), (0.03, 0), (0.03, -0.003), (0.023, -0.003)], x, y, bottom, 32)
        spot(x, y, bottom - 0.02, 16, 88, (1, 0.9, 0.76))


def prism(mat, outline, width, r=0.004, **more):
    """An outline in (out, up) drawn along the wall."""
    bm = bmesh.new()
    a = [bm.verts.new((-width / 2, y, z)) for y, z in outline]
    b = [bm.verts.new((width / 2, y, z)) for y, z in outline]
    n = len(outline)
    bm.faces.new(a); bm.faces.new(b[::-1])
    for i in range(n): bm.faces.new((a[i], b[i], b[(i + 1) % n], a[(i + 1) % n]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bevel(bm, r, 3)
    return add(bm, mat, **more)


def filters(y0, y1, z):
    for s in (-1, 1):
        for i in range(14):
            x = s * (0.03 + i * 0.026)
            box('steel', x - 0.009, x + 0.009, y0, y1, z - 0.004, z + 0.002, 0.003, 1)


def hood(along, kind):
    base = 1.66
    with at(wall(-1, along)):
        if kind == 'miracle':
            # Miracle: one tall pane of black glass leaning out from the wall over a slim steel box.
            box('black', -0.45, 0.45, 0.02, 0.33, base, base + 0.05, 0.004, 3)
            box('steel', -0.4505, 0.4505, 0.33, 0.336, base + 0.002, base + 0.012, 0.001)
            prism('black', [(0.02, base + 0.05), (0.3, base + 0.05), (0.09, base + 0.5), (0.02, base + 0.5)], 0.84)
            with at(move(0, 0.327, base + 0.03, 0, (25, 0))):
                box('blackglass', -0.45, 0.45, 0, 0.008, 0, 0.55, 0.003, 3)
                box('screen', -0.055, 0.055, 0.008, 0.0086, 0.05, 0.062, 0)
            filters(0.05, 0.3, base); hood_lamps(0.2, base); neck = (0.17, 0.2, base + 0.45)
        elif kind == 'tune':
            # Tune T: a slim matt black bar with its controls in the front edge.
            box('black', -0.45, 0.45, 0.02, 0.5, base, base + 0.06, 0.006, 4)
            box('blackglass', -0.44, 0.44, 0.5, 0.503, base + 0.007, base + 0.053, 0.001)
            box('screen', -0.055, 0.055, 0.503, 0.5036, base + 0.024, base + 0.036, 0)
            filters(0.06, 0.44, base); hood_lamps(0.34, base); neck = (0.16, 0.27, base + 0.05)
        else:
            # Crysta Plus: a canopy that folds back to its chimney, its face in black glass.
            prism('black', [(0.02, base), (0.48, base), (0.48, base + 0.055), (0.29, base + 0.28), (0.02, base + 0.28)], 0.9, 0.006)
            with at(move(0, 0.482, base + 0.062, 0, (40.2, 0))): box('blackglass', -0.44, 0.44, 0, 0.004, 0, 0.275, 0.002)
            box('screen', -0.055, 0.055, 0.48, 0.4812, base + 0.022, base + 0.034, 0)
            filters(0.06, 0.42, base); hood_lamps(0.3, base); neck = (0.16, 0.27, base + 0.26)
        half, out, z = neck
        box('black', -half, half, 0.02, out, z, SOFFIT, 0.004, 3)
        anchor(f'hood{COOK.index(along)}', 0, 0.45, 1.4)


# ------------------------------------------------------------ taps and sinks
def pull_down(mat, x, y, z, reach, h=0.4, turn=0):
    """A pull-down kitchen faucet: slim body, tall arch, spray head, side lever. Points out along +y."""
    with at(move(x, y, z, turn)):
        lathe(mat, [(0, 0), (0.027, 0), (0.027, 0.006), (0.0235, 0.01), (0.0235, 0.105), (0.0215, 0.112), (0.0145, 0.118), (0, 0.118)], seg=48)
        top = h - reach / 2
        arch = [(0, 0, 0.115), (0, 0, top * 0.7), (0, 0, top)] + [(0, reach / 2 - math.cos(a) * reach / 2, top + math.sin(a) * reach / 2) for a in [math.pi * k / 10 for k in range(1, 10)]] + [(0, reach, top), (0, reach, top - 0.035)]
        tube(mat, arch, 0.0125, 18, steps=2)
        lathe(mat, [(0, 0), (0.0135, 0), (0.016, 0.004), (0.0175, 0.03), (0.0155, 0.095), (0.014, 0.1), (0, 0.1)], 0, reach, top - 0.13, 40)
        lathe('black', [(0, -0.0008), (0.0128, -0.0008)], 0, reach, top - 0.13, 32)
        rod(mat, (0.02, 0, 0.075), (0.043, 0, 0.075), 0.0125, 28)
        tube(mat, [(0.04, 0, 0.078), (0.046, 0, 0.1), (0.058, 0.0, 0.165)], lambda t: 0.0062 - 0.002 * t, 14)
        return top - 0.13


def soap(mat, x, y, z):
    lathe(mat, [(0, 0), (0.021, 0), (0.021, 0.005), (0.012, 0.009), (0.0095, 0.014), (0.0095, 0.062), (0.0145, 0.066), (0.0145, 0.078), (0, 0.081)], x, y, z, 32)
    tube(mat, [(x, y, z + 0.072), (x, y + 0.04, z + 0.075), (x, y + 0.062, z + 0.064)], 0.0048, 12)


def basin(mat, x, y, w, d, depth, corner=0.03, rim=None, waste='steel', ledge=0.0, z=TOP):
    """A quartz bowl let into the stone: soft corners, a coved floor and its waste. `rim` is the flange (width, depth)."""
    rw, rd = rim or (w + 0.004, d + 0.004)
    top = z + 0.005 if rim else z - 0.03
    rings = [(rw, rd, corner + 0.012, z - 0.002), (rw, rd, corner + 0.012, top - 0.002), (rw - 0.004, rd - 0.004, corner + 0.011, top)] if rim else [(rw + 0.03, rd + 0.03, corner + 0.015, top)]
    rings += [(w + 0.006, d + 0.006, corner + 0.003, top), (w, d, corner, top - 0.004)]
    if ledge: rings += [(w, d, corner, z - 0.026), (w - 0.002, d - 2 * ledge, corner, z - 0.03)]
    e = 2 * ledge
    rings += [(w - 0.012, d - e - 0.012, corner, z - depth + 0.03), (w - 0.022, d - e - 0.022, corner, z - depth + 0.01), (w - 0.046, d - e - 0.046, corner * 0.9, z - depth + 0.001), (w * 0.4, d * 0.4, corner * 0.5, z - depth - 0.002), (0.1, 0.1, 0.05, z - depth - 0.004)]
    loft(mat, rings, x, y, close_last=True, uv=0.35)
    lathe(waste, [(0.056, 0), (0.056, 0.003), (0.05, 0.0045), (0.043, 0.001), (0.04, -0.006), (0, -0.007)], x, y, z - depth, 48)
    lathe(waste, [(0.03, -0.004), (0.03, 0.001), (0.024, 0.003), (0.007, 0.004), (0.006, 0.012), (0, 0.013)], x, y, z - depth, 40)


def waltz(i, along, mat, w, d, bw, bd, kit):
    with at(wall(1, along)):
        mid = 0.35
        basin(mat, 0, mid, bw, bd, 0.215, 0.022, (w, d), 'rosegold', 0.014)
        reach = 0.21
        fy = mid - bd / 2 - 0.052
        tip = pull_down('rosegold', 0, fy, TOP + (0.005 if d - bd > 0.13 else 0), reach)
        soap('rosegold', -0.15, fy, TOP + (0.005 if d - bd > 0.13 else 0))
        anchor(f'tap{i}', 0, fy + reach, TOP + tip)
        anchor(f'pool{i}', 0, fy + reach, TOP - 0.205)
        anchor(f'waltz{i}', 0, mid, TOP + 0.05)
        z = TOP - 0.028
        span = bd - 0.006
        if 'board' in kit:
            x = -bw / 2 + 0.15
            box('oak', x - 0.135, x + 0.135, mid - span / 2, mid + span / 2, z, z + 0.022, 0.006, 3, uv=(0.3, 0.6))
            for k in range(6): lathe('red', [(0, 0), (0.021, 0), (0.0215, 0.003), (0.021, 0.006), (0, 0.006)], x - 0.04 + k * 0.016, mid + 0.05 + (k % 2) * 0.012, z + 0.022 + k * 0.0012, 24)
            box('steel', x + 0.03, x + 0.062, mid - 0.1, mid + 0.07, z + 0.0225, z + 0.0245, 0.0008, 1)
            box('black', x + 0.034, x + 0.058, mid + 0.07, mid + 0.17, z + 0.0225, z + 0.038, 0.005, 3)
        if 'colander' in kit:
            x = bw / 2 - 0.135
            loft('steel', [(0.23, span, 0.02, z + 0.004), (0.215, span - 0.03, 0.02, z + 0.004), (0.212, span - 0.033, 0.02, z), (0.19, span - 0.06, 0.025, z - 0.08), (0.17, span - 0.08, 0.02, z - 0.086)], x, mid, close_last=True)
            for k in range(8): ball(('red', 'green', 'lemon')[k % 3], x + ((k % 3) - 1) * 0.055, mid + (k // 3 - 1) * 0.065, z - 0.045 + (k % 2) * 0.016, 0.029, seg=20)
        if 'mat' in kit:
            x0 = bw / 2 - 0.245 if 'colander' not in kit else -bw / 2 + 0.02
            for k in range(12): rod('steel', (x0 + k * 0.02, mid - span / 2, z + 0.005), (x0 + k * 0.02, mid + span / 2, z + 0.005), 0.0048, 10)
            for e in (-0.38, 0.38): box('black', x0 - 0.006, x0 + 0.226, mid + e * span - 0.009, mid + e * span + 0.009, z + 0.0005, z + 0.0095, 0.002)


# ------------------------------------------------------------- left: cooking
TALL = (0.35, 3.95)
with at(wall(-1, sum(TALL) / 2)):
    half = (TALL[1] - TALL[0]) / 2
    box('black', -half, half, 0, DEEP - 0.06, 0, 0.1, 0)
    box('walnut', -half - 0.02, -half, 0, DEEP + 0.0, 0, SOFFIT, 0.002, uv=WOOD)
    box('walnut', half, half + 0.02, 0, DEEP + 0.0, 0, SOFFIT, 0.002, uv=WOOD)
    unit = 0.6
    # From the viewer's left: a display cabinet, larder doors, the oven column, larder doors.
    for k in range(6):
        x1 = half - k * unit; x0 = x1 - unit
        if k == 3:
            z = 0.1
            box('walnut', x0 + 0.0015, x1 - 0.0015, DEEP - 0.042, DEEP - 0.02, z, 0.415, 0.0015, uv=WOOD); box('walnut', x0 + 0.0015, x1 - 0.0015, DEEP - 0.042, DEEP - 0.02, 0.43, 0.75, 0.0015, uv=WOOD)
            box('walnut', x0 + 0.0015, x1 - 0.0015, DEEP - 0.042, DEEP - 0.02, 1.86, SOFFIT - 0.01, 0.0015, uv=WOOD)
            m = (x0 + x1) / 2
            box('black', x0 + 0.002, x1 - 0.002, 0.05, 0.1, 0.75, 1.86, 0)
            for a, b in ((0.75, 0.772), (1.366, 1.392), (1.835, 1.86)): box('black', x0 + 0.002, x1 - 0.002, 0.05, DEEP - 0.03, a, b, 0)
            for s in (-1, 1): box('black', m + s * 0.298, m + s * 0.27, 0.05, DEEP - 0.03, 0.76, 1.85, 0)
            f = DEEP - 0.02
            # Oven: glass front with a window on to the lit cavity, the screen above, a steel bar handle.
            for a, b, p, q in ((-0.297, 0.297, 0.774, 0.852), (-0.297, 0.297, 1.18, 1.365), (-0.297, -0.225, 0.852, 1.18), (0.225, 0.297, 0.852, 1.18)): box('blackglass', m + a, m + b, f - 0.02, f + 0.004, p, q, 0.001)
            box('screen', m - 0.12, m + 0.12, f + 0.004, f + 0.0048, 1.275, 1.335, 0, uv=(0.24, 0.06))
            rod('steel', (m - 0.24, f + 0.045, 1.225), (m + 0.24, f + 0.045, 1.225), 0.0085, 20)
            for s in (-1, 1): rod('steel', (m + s * 0.2, f, 1.225), (m + s * 0.2, f + 0.045, 1.225), 0.006, 12)
            box('smoked', m - 0.225, m + 0.225, f - 0.006, f - 0.002, 0.852, 1.18, 0)
            box('iron', m - 0.235, m + 0.235, 0.12, 0.13, 0.84, 1.19, 0)
            for s in (-1, 1): box('iron', m + s * 0.235, m + s * 0.227, 0.13, f - 0.02, 0.84, 1.19, 0)
            box('iron', m - 0.235, m + 0.235, 0.13, f - 0.02, 0.832, 0.84, 0); box('iron', m - 0.235, m + 0.235, 0.13, f - 0.02, 1.19, 1.198, 0)
            box('ovenglow', m - 0.16, m + 0.16, 0.2, 0.26, 1.183, 1.189, 0); area(m, 0.35, 1.18, 0.3, 0.2, 5, (1, 0.62, 0.3))
            for k2 in range(11): rod('steel', (m - 0.2 + k2 * 0.04, 0.15, 0.965), (m - 0.2 + k2 * 0.04, f - 0.05, 0.965), 0.0022, 6)
            box('iron', m - 0.19, m + 0.19, 0.18, f - 0.08, 0.968, 0.976, 0.002)
            for k2 in range(3):
                ball('bread', m - 0.12 + k2 * 0.12, 0.38, 1.0, 0.05, 0.13, 0.042)
            # Microwave above it.
            box('blackglass', m - 0.297, m + 0.297, f - 0.02, f + 0.004, 1.394, 1.833, 0.002)
            box('screen', m + 0.17, m + 0.27, f + 0.004, f + 0.0046, 1.74, 1.765, 0, uv=(0.24, 0.06))
            box('smoked', m - 0.27, m + 0.14, f + 0.0042, f + 0.0048, 1.44, 1.79, 0)
            rod('steel', (m + 0.155, f + 0.032, 1.46), (m + 0.155, f + 0.032, 1.77), 0.0075, 16)
            for e in (1.49, 1.74): rod('steel', (m + 0.155, f, e), (m + 0.155, f + 0.032, e), 0.005, 10)
            anchor('oven', m, f, 1.3)
        elif k in (0, 5):
            # A tall display cabinet behind smoked glass, each shelf lit.
            box('walnut', x0, x1, 0, 0.02, 0.1, SOFFIT, 0, uv=WOOD)
            for s in (x0, x1 - 0.018): box('walnut', s, s + 0.018, 0.02, DEEP - 0.04, 0.1, SOFFIT, 0, uv=WOOD)
            for j, z in enumerate((0.1, 0.72, 1.2, 1.66, 2.12, SOFFIT - 0.02)):
                box('walnut', x0 + 0.018, x1 - 0.018, 0.02, DEEP - 0.05, z, z + 0.018, 0.001, uv=WOOD, spin=True)
                if j: box('led', x0 + 0.05, x1 - 0.05, 0.08, 0.09, z - 0.006, z - 0.001, 0)
            m = (x0 + x1) / 2
            for z, kind in ((0.738, 'plates'), (1.218, 'cups'), (1.678, 'vase'), (2.138, 'bowls'), (0.118, 'pots')):
                y = 0.34
                if kind == 'plates': plates('ceramic', m - 0.13, y, z, 8); plates('sage', m + 0.14, y, z, 5, 0.1); bowl('ceramic', m + 0.14, y, z + 0.05, 0.09, 0.05)
                if kind == 'cups':
                    for q in range(4): cup('ceramic', m - 0.19 + q * 0.125, y + 0.04 * (q % 2), z, turn=40 + q * 20)
                if kind == 'vase': vase('clay', m - 0.12, y, z, 1.1, 0); vase('ceramic', m + 0.1, y, z, 1.0, 2)
                if kind == 'bowls': bowl('sage', m - 0.12, y, z, 0.12, 0.07); bowl('sage', m - 0.12, y, z + 0.022, 0.12, 0.07); vase('ceramic', m + 0.13, y, z, 1.15, 1)
                if kind == 'pots': pot('red', m, y, z, 0.15, 0.17)
            box('smoked', x0 + 0.004, x1 - 0.004, DEEP - 0.026, DEEP - 0.021, 0.102, SOFFIT - 0.012, 0)
            for a, b, p, q in ((x0 + 0.002, x0 + 0.018, 0.1, SOFFIT - 0.01), (x1 - 0.018, x1 - 0.002, 0.1, SOFFIT - 0.01), (x0 + 0.018, x1 - 0.018, 0.1, 0.116), (x0 + 0.018, x1 - 0.018, SOFFIT - 0.026, SOFFIT - 0.01)): box('bronze', a, b, DEEP - 0.032, DEEP - 0.016, p, q, 0.001)
        else:
            box('walnut', x0 + 0.0015, x1 - 0.0015, DEEP - 0.042, DEEP - 0.02, 0.1, SOFFIT - 0.01, 0.0015, uv=WOOD)
            hx = x0 + 0.05 if k in (1, 4) else x1 - 0.05
            box('bronze', hx - 0.006, hx + 0.006, DEEP - 0.02, DEEP + 0.006, 1.0, 1.7, 0.003, 3)

base_run(-1, 3.97, 13.55)
splash(-1, 3.97, 13.55, SOFFIT)
hob(COOK[0], 0.9, [(-0.31, -0.11, 0.04), (-0.31, 0.1, 0.034), (0, -0.02, 0.058), (0.31, -0.11, 0.04), (0.31, 0.1, 0.04)], 2, (2, 'pan'))
hob(COOK[1], 0.78, [(-0.24, -0.11, 0.04), (0.06, -0.11, 0.04), (-0.24, 0.1, 0.034), (0.24, 0.05, 0.056)], 3, (0, 'red'))
hob(COOK[2], 0.75, [(-0.24, 0.02, 0.036), (0, -0.09, 0.056), (0.24, 0.02, 0.042)], 1, (1, 'steel'))
for along, kind in zip(COOK, ('miracle', 'tune', 'crysta')): hood(along, kind)


def shelf(side, along, width, z, things):
    with at(wall(side, along)):
        box('walnut', -width / 2, width / 2, 0.018, 0.26, z, z + 0.032, 0.002, uv=WOOD, spin=True)
        box('led', -width / 2 + 0.04, width / 2 - 0.04, 0.05, 0.06, z - 0.004, z + 0.0005, 0)
        things(z + 0.032)


def shelf_a(z):
    plates('ceramic', -0.42, 0.14, z, 7, 0.115); cup('ceramic', -0.2, 0.14, z, turn=60); cup('ceramic', -0.1, 0.12, z, turn=30)
    vase('clay', 0.2, 0.14, z, 0.9, 2); jar(0.42, 0.13, z, 'bread'); jar(0.55, 0.13, z, 'oak', 0.045, 0.14)


def shelf_b(z):
    bowl('sage', -0.4, 0.14, z, 0.115, 0.065); bowl('sage', -0.4, 0.14, z + 0.02, 0.115, 0.065)
    vase('ceramic', 0.0, 0.14, z, 1.0, 1); branch(0.0, 0.14, z + 0.2, 0.42, 4); vase('clay', 0.4, 0.14, z, 0.85, 0)


for i, along in enumerate((7.05, 10.05)):
    shelf(-1, along, 1.5, 1.5, shelf_a if i == 0 else shelf_b)
    shelf(-1, along, 1.5, 1.98, shelf_b if i == 0 else shelf_a)
with at(wall(-1, 7.05)): boards(0.35, 0.02, TOP); kettle(-0.35, 0.3, TOP); jar(0.02, 0.14, TOP, 'bread', 0.055, 0.2)
with at(wall(-1, 10.05)):
    boards(-0.45, 0.02, TOP); lathe('ceramic', [(0, 0), (0.06, 0), (0.065, 0.01), (0.065, 0.15), (0.058, 0.15), (0.058, 0.012), (0, 0.01)], 0.3, 0.18, TOP)
    for k in range(5): rod('oak' if k % 2 else 'steel', (0.3 + (k - 2) * 0.01, 0.18, TOP + 0.02), (0.3 + (k - 2) * 0.03, 0.18 + 0.02 * (k % 2), TOP + 0.31), 0.006, 10)
with at(wall(-1, 12.85)): vase('sage', 0, 0.25, TOP, 1.25, 0); branch(0, 0.25, TOP + 0.3, 0.6, 6)
with at(wall(-1, 4.45)): jar(-0.1, 0.16, TOP, 'oak', 0.055, 0.21); jar(0.04, 0.15, TOP, 'bread', 0.055, 0.17); jar(0.17, 0.16, TOP, 'green', 0.05, 0.14)

# -------------------------------------------------------------- right: water
specs = [('quartz-black', 0.56, 0.51, 0.5, 0.36, ('mat',)), ('quartz-grey', 0.61, 0.508, 0.572, 0.387, ('colander', 'mat')), ('quartz-white', 0.78, 0.51, 0.72, 0.37, ('board', 'mat'))]
RUN = (0.35, 13.55)
centre = sum(RUN) / 2
base_run(1, *RUN, holes=[(y - centre, 0.35, s[3] + 0.012, s[4] + 0.012, 0.03) for y, s in zip(WASH, specs)])
splash(1, *RUN, 1.62)
for i, (y, s) in enumerate(zip(WASH, specs)): waltz(i, y, *s)
# Wall units in reeded glass and bronze, lit inside so the crockery glows through.
UP0, UP1 = 1.62, SOFFIT
with at(wall(1, centre)):
    half = (RUN[1] - RUN[0]) / 2
    box('walnut', -half, half, 0.0, 0.36, UP0 - 0.02, UP0, 0.001, uv=WOOD, spin=True)
    box('led', -half + 0.05, half - 0.05, 0.3, 0.312, UP0 - 0.026, UP0 - 0.02, 0)
    box('walnut', -half, half, 0.0, 0.015, UP0, UP1, 0, uv=WOOD)
    n = 22
    step = 2 * half / n
    for k in range(n + 1): box('walnut', -half + k * step - 0.009, -half + k * step + 0.009, 0.015, 0.34, UP0, UP1, 0, uv=WOOD)
    for z in (UP0 + 0.42, UP0 + 0.83):
        box('walnut', -half, half, 0.015, 0.31, z, z + 0.016, 0, uv=WOOD, spin=True)
        box('led', -half + 0.02, half - 0.02, 0.03, 0.038, z - 0.005, z, 0)
    box('led', -half + 0.02, half - 0.02, 0.03, 0.038, UP1 - 0.008, UP1 - 0.002, 0)
    for k in range(n):
        m = -half + (k + 0.5) * step
        with far(0.36):
          for j, z in enumerate((UP0, UP0 + 0.436, UP0 + 0.846)):
              what = (k * 5 + j * 3) % 7
              if what == 0: plates('ceramic', m, 0.17, z, 9, 0.12)
              if what == 1: vase('clay', m - 0.08, 0.17, z, 0.95, 0); vase('ceramic', m + 0.1, 0.17, z, 0.9, 1)
              if what == 2: bowl('sage', m, 0.17, z, 0.13, 0.08); bowl('sage', m, 0.17, z + 0.024, 0.13, 0.08)
              if what == 3: [cup('ceramic', m - 0.15 + q * 0.1, 0.17, z, turn=q * 50) for q in range(4)]
              if what == 4: pot('ceramic', m, 0.17, z, 0.11, 0.12)
              if what == 5: vase('sage', m, 0.17, z, 1.1, 2)
              if what == 6: [jar(m - 0.12 + q * 0.12, 0.17, z, ('bread', 'oak', 'green')[q], 0.045, 0.16) for q in range(3)]
        a, b = m - step / 2 + 0.002, m + step / 2 - 0.002
        for p, q, r, t in ((a, a + 0.014, UP0 + 0.002, UP1 - 0.004), (b - 0.014, b, UP0 + 0.002, UP1 - 0.004), (a, b, UP0 + 0.002, UP0 + 0.016), (a, b, UP1 - 0.018, UP1 - 0.004)): box('bronze', p, q, 0.34, 0.358, r, t, 0.001)
        box('reeded', a + 0.014, b - 0.014, 0.346, 0.35, UP0 + 0.016, UP1 - 0.018, 0, uv=(1, 1))
with at(wall(1, 5.85)): fruit(0, 0.36, TOP); boards(-0.4, 0.02, TOP)
with at(wall(1, 9.35)): vase('ceramic', 0.1, 0.24, TOP, 1.2, 0); branch(0.1, 0.24, TOP + 0.29, 0.5, 5); pot('red', -0.35, 0.3, TOP, 0.13, 0.13)
with at(wall(1, 2.4)): kettle(0.2, 0.3, TOP); [cup('ceramic', -0.1 - q * 0.11, 0.28 + 0.03 * (q % 2), TOP, turn=30 + q * 60) for q in range(3)]
with at(wall(1, 12.6)): jar(0, 0.18, TOP, 'bread', 0.055, 0.2); jar(0.14, 0.18, TOP, 'oak', 0.055, 0.16); bowl('sage', -0.25, 0.3, TOP, 0.15, 0.08)
# Closing panels at the far ends of both runs.
for s in (-1, 1): box('walnut', s * W, s * (W - DEEP - 0.02), 13.55, 13.6, 0, SOFFIT, 0.002, uv=WOOD)

# --------------------------------------------------------------- the island
i0, i1 = ISLAND
HALF = 0.62
cz = (i0 + i1) / 2
quartz = [('quartz-crater', 0.76, 0.42), ('quartz-concrete', 0.76, 0.42), ('quartz-espresso', 0.76, 0.42), ('quartz-croma', 0.7, 0.42)]
with at(move(0, cz, 0, 90)):
    # x now runs along the island, y across it.
    ln = (i1 - i0) / 2
    slab_with_holes('stone-nero', -ln, ln, -HALF, HALF, TOP - 0.04, TOP, [(y - cz, -0.1, w, d, 0.045) for y, (_, w, d) in zip(SINKS, quartz)], 0.004, uv=(1.8, 1.8))
    for s in (-1, 1): box('stone-nero', s * ln, s * (ln - 0.04), -HALF, HALF, 0, TOP - 0.04, 0.002, uv=(1.8, 1.8))
    box('black', -ln + 0.05, ln - 0.05, -HALF + 0.12, HALF - 0.12, 0, 0.09, 0)
    box('black', -ln + 0.05, ln - 0.05, -HALF + 0.08, HALF - 0.08, 0.09, TOP - 0.25, 0)
    for s in (-1, 1):
        box('led', -ln + 0.08, ln - 0.08, s * (HALF - 0.11), s * (HALF - 0.12), 0.075, 0.085, 0)
        box('black', -ln + 0.04, ln - 0.04, s * (HALF - 0.055), s * (HALF - 0.075), TOP - 0.1, TOP - 0.04, 0)
        box('walnut', -ln + 0.04, ln - 0.04, s * (HALF - 0.075), s * (HALF - 0.055), 0.09, TOP - 0.1, 0, uv=WOOD)
        # Fluted walnut: half-round ribs standing on the panel.
        ribs = bmesh.new()
        count = int((2 * ln - 0.1) / 0.034)
        for k in range(count):
            x = -ln + 0.05 + (k + 0.5) * (2 * ln - 0.1) / count
            prof = [(x - math.cos(a) * 0.0155, s * (HALF - 0.055 + math.sin(a) * 0.0155)) for a in [math.pi * q / 4 for q in range(5)]]
            lo = [ribs.verts.new((px, py, 0.092)) for px, py in prof]; hi = [ribs.verts.new((px, py, TOP - 0.1)) for px, py in prof]
            for q in range(4): ribs.faces.new((lo[q], lo[q + 1], hi[q + 1], hi[q]) if s > 0 else (lo[q + 1], lo[q], hi[q], hi[q + 1]))
        bmesh.ops.recalc_face_normals(ribs, faces=ribs.faces)
        ob = add(ribs, 'walnut', uv=WOOD)
        for f in ob.data.polygons:
            if f.normal @ (c.frame.to_3x3() @ Vector((0, s, 0))) < -0.2: f.flip()
    for k, (y, (mat, w, d)) in enumerate(zip(SINKS, quartz)):
        x = y - cz
        basin(mat, x, -0.1, w, d, 0.23, 0.045)
        tap = 'rosegold' if k in (0, 2) else 'steel'
        tip = pull_down(tap, x, 0.2, TOP, 0.24, 0.42, 180)
        soap(tap, x + 0.17, 0.2, TOP) if False else None
        anchor(f'island{k}', x, -0.1, TOP)
        anchor(f'isletap{k}', x, -0.04, TOP + tip); anchor(f'islepool{k}', x, -0.04, TOP - 0.232)
    fruit(SINKS[0] - cz + 0.95, 0.12, TOP)
    bowl('clay', SINKS[2] - cz + 0.95, 0.2, TOP, 0.16, 0.06)
    vase('ceramic', SINKS[1] - cz + 0.92, 0.22, TOP, 1.3, 0); branch(SINKS[1] - cz + 0.92, 0.22, TOP + 0.32, 0.6, 6)
    with at(move(SINKS[1] - cz + 1.0, -0.25, TOP, 24)):
        box('oak', -0.2, 0.2, -0.13, 0.13, 0, 0.022, 0.008, 3, uv=(0.3, 0.6)); ball('bread', -0.04, 0, 0.055, 0.12, 0.055, 0.042)
        box('steel', 0.05, 0.18, 0.08, 0.1, 0.0225, 0.0245, 0.0006, 1)
    with at(move(-ln + 0.3, -0.1, TOP, 8)): box('linen', -0.14, 0.14, -0.2, 0.2, 0, 0.006, 0.002); plates('ceramic', 0, 0, 0.006, 3, 0.13); bowl('sage', 0, 0, 0.03, 0.085, 0.045)
    # Two long bronze pendants over the island, light along their whole length.
    for x in (-ln / 2 - 0.1, ln / 2 + 0.1):
        box('bronze', x - 1.6, x + 1.6, -0.03, 0.03, 2.12, 2.165, 0.004, 3)
        box('lamp', x - 1.58, x + 1.58, -0.018, 0.018, 2.114, 2.12, 0)
        area(x, 0, 2.11, 3.1, 0.05, 60, (1, 0.84, 0.64))
        for e in (-1.3, 1.3): rod('black', (x + e, 0, 2.165), (x + e, 0, H - 0.1), 0.0022, 6)

# -------------------------------------------------------------------- output
mode, out = c.ARGS[0], c.ARGS[1]
os.makedirs(out, exist_ok=True)
if mode == 'look':
    views = {'enter': ((0.2, 0.3, 1.6), (0, 7, 1.25), 20), 'cook': ((-0.95, 7.6, 1.55), (-3.6, 8.55, 1.45), 22), 'oven': ((-0.8, 2.9, 1.5), (-3.6, 2.1, 1.35), 22),
             'wash': ((1.05, 8.4, 1.6), (3.6, 7.6, 1.2), 24), 'island': ((1.4, 4.2, 1.9), (0, 6.65, 0.9), 26), 'hob': ((-1.9, 5.0, 1.55), (-3.3, 5.6, 0.95), 30), 'sink': ((2.0, 10.6, 1.5), (3.25, 11.1, 0.9), 32), 'end': ((0.6, 9.5, 1.65), (-0.4, 14.6, 1.6), 20)}
    wanted = c.ARGS[2].split(',') if len(c.ARGS) > 2 else list(views)
    for name in wanted:
        eye, target, lens = views[name]
        look(os.path.join(out, f'{name}.png'), eye, target, lens, (1100, 700), 48)
else:
    surroundings(os.path.join(out, 'kitchen-around.png'), (0.9, 7.6, 1.5))
    finish('kitchen', out, int(c.ARGS[2]) if len(c.ARGS) > 2 else 4096, int(c.ARGS[3]) if len(c.ARGS) > 3 else 512,
           {'plaster': 0.5, 'trim': 1.1, 'black': 0.35, 'walnut': 0.8, 'floor': 0.8, 'stone-statuario': 1.3, 'iron': 0.6, 'bronze': 0.5, 'leaf': 0.5, 'steel': 0.8})
