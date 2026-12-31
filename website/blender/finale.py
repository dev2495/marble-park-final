"""The last room: a full wall of cast panels with arches stepping one inside the
other, brass in some and light at the foot of others, washed from a dark ceiling,
with a dark slab in the middle for the Marble Park sign (the website hangs the sign itself, the same one as outside).

    blender -b -P blender/finale.py -- look <folder>
    blender -b -P blender/finale.py -- bake <folder>
"""
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *  # noqa: F401,F403
import common as c

W, D, H = 5.4, 15.5, 6.3
reset()
M = lambda name: os.path.join(MEDIA, name)
material('cast', '#b09c86', 0.85, image=M('tex-cast.webp'))
material('stone-floor', '#c9c2ba', 0.2, image=M('slab-14.webp'))
material('stone-nero', '#ffffff', 0.3, image=M('tex-nero.webp'))
material('walnut', '#ffffff', 0.45, image=M('tex-walnut.webp'))
material('dark', '#16130f', 0.9)
material('black', '#0e0e10', 0.4)
material('brass', '#d6a85c', 0.42, 1)
material('ember', '#ffa23f', glow=16)
material('lamp', '#ffeed2', glow=30)
material('led', '#ffd9a6', glow=8)
material('pot', '#8b8378', 0.8, image=M('tex-cast.webp'))
material('soil', '#2b2119', 1)
material('stem', '#5b6b35', 0.6)
material('leaf', '#4c6b34', 0.55)
WOOD = (0.62, 2.4)

box('stone-floor', -W, W, 0, D, -0.05, 0, 0, uv=(1.2, 2.4))
box('dark', -W, W, 0, D, H, H + 0.05, 0)

# --------------------------------------------------------------- the wall
# After Hey Concrete's Toran 2.0: 300 x 900 x 25 mm panels, plain ones between pairs of arches
# that step inward one inside the other, the two of a pair facing each other. Some carry a brass
# strip in the innermost arch, some are lit from the foot.
CW, CH, THICK = 0.3, 0.9, 0.032
cols, rows = 36, 7
SX, S0, S1 = 2.7, 1.8, 4.5  # the dark slab the sign hangs on
STEPS = 4
box('dark', -W, W, D + THICK, D + THICK + 0.03, 0, H, 0)


def arch_line(k, hand):
    """The k-th arch of a panel, foot to foot: each is narrower and lower, drawn in toward one side."""
    left, right = -0.12 + k * 0.036, 0.12 - k * 0.011
    r = (right - left) / 2
    cx, spring = (left + right) / 2, 0.84 - k * 0.034 - r
    pts = [(left, 0.0)] + [(cx - math.cos(t) * r, spring + math.sin(t) * r) for t in [math.pi * q / 24 for q in range(25)]] + [(right, 0.0)]
    return [(x * hand, z) for x, z in pts]


def arch_panel(x0, z0, hand, brass, lit):
    cx = x0 + CW / 2
    gap = 0.0014
    deep = 0.0072
    bm = bmesh.new()
    put = lambda pts, y: [bm.verts.new((cx + x, D + y, z0 + z)) for x, z in pts]
    edge = [(-CW / 2 + gap, 0.0), (-CW / 2 + gap, CH - gap), (CW / 2 - gap, CH - gap), (CW / 2 - gap, 0.0)]
    if hand < 0: edge = [(-x, z) for x, z in edge]
    outer = put(edge, 0)
    lines = [arch_line(k, hand) for k in range(STEPS)]
    before = outer
    for k, line in enumerate(lines):
        rim = put(line, k * deep)
        bm.faces.new(before + rim[::-1])
        low = put([(x * (1 - 0.004), z - (0.0012 if z > 0 else 0)) for x, z in line], (k + 1) * deep)
        for q in range(len(rim) - 1): bm.faces.new((rim[q], rim[q + 1], low[q + 1], low[q]))
        before = low
    last = bm.faces.new(before)
    # The panel's own edge, so the joint reads as a shadow.
    back = put(edge, 0.012)
    for q in range(3): bm.faces.new((outer[q], back[q], back[q + 1], outer[q + 1]))
    if brass: bm.faces.remove(last)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for f in bm.faces:
        if f.normal.y > 0.5: f.normal_flip()
    add(bm, 'cast', smooth=False, uv=1.4)
    if brass:
        line = arch_line(STEPS - 1, hand)
        bm = bmesh.new()
        face = bm.faces.new([bm.verts.new((cx + x, D + STEPS * deep - 0.0004, z0 + z)) for x, z in line])
        bm.normal_update()
        if face.normal.y > 0: face.normal_flip()
        add(bm, 'brass', smooth=False)
    if lit:
        area(cx + 0.012 * hand, D - 0.022, z0 + 0.004, 0.19, 0.016, 2.1, (1, 0.62, 0.3), aim=(0, 0.34, 1))
        box('ember', cx + 0.012 * hand - 0.09, cx + 0.012 * hand + 0.09, D + 0.001, D + 0.006, z0 + 0.001, z0 + 0.006, 0)


for j in range(rows):
    for i in range(cols):
        x0, z0 = -W + i * CW, j * CH
        if x0 > -SX + 0.01 and x0 + CW < SX - 0.01 and S0 + 0.01 < z0 + CH and z0 < S1 - 0.01 and not (z0 + CH <= S0 + 0.02 or z0 >= S1 - 0.02): continue
        beat = (i + (j % 2) * 2) % 4
        if beat in (1, 2):
            pair = (i + (j % 2) * 2) // 4
            arch_panel(x0, z0, 1 if beat == 1 else -1, (pair * 3 + j * 2) % 5 in (0, 3), (pair * 2 + j * 3) % 5 in (1, 2))
        else: box('cast', x0 + 0.0014, x0 + CW - 0.0014, D, D + THICK, z0 + 0.0014, z0 + CH - 0.0014, 0.0012, uv=1.4)
box('led', -W + 0.02, W - 0.02, D - 0.03, D - 0.012, 0.004, 0.012, 0)
# One dark slab for the sign, floating off the wall with light behind its edges.
box('stone-nero', -SX, SX, D - 0.1, D - 0.075, S0, S1, 0.002, uv=(1.35, 1.35))
box('dark', -SX + 0.12, SX - 0.12, D - 0.075, D, S0 + 0.12, S1 - 0.12, 0)
for z in (S0 + 0.1, S1 - 0.108): box('led', -SX + 0.1, SX - 0.1, D - 0.06, D - 0.03, z, z + 0.008, 0)
for x in (-SX + 0.1, SX - 0.108): box('led', x, x + 0.008, D - 0.06, D - 0.03, S0 + 0.1, S1 - 0.1, 0)

# --------------------------------------------------- sides, ceiling, plinths
for s in (-1, 1):
    box('dark', s * W, s * (W + 0.05), 0, D, 0, H, 0)
    for k in range(int(D / 0.16)):
        y = 0.08 + k * 0.16
        box('walnut', s * W, s * (W - 0.055), y - 0.026, y + 0.026, 0.0, H, 0.004, uv=WOOD)
    for k in range(5): spot(s * (W - 0.45), 1.6 + k * 3, H - 0.1, 130, 46, aim=(s * 0.16, 0, -1))
    box('led', s * (W - 0.07), s * (W - 0.08), 0.1, D - 0.1, 0.002, 0.012, 0)
for s in (-1, 1): box('dark', s * 1.5, s * W, -0.02, 0, 0, H, 0)
box('dark', -1.5, 1.5, -0.02, 0, 3.3, H, 0)
# Track lights, black on black, washing the wall in soft overlapping pools.
for y, power in ((D - 1.35, 250), (D - 5.4, 300)):
    box('black', -W + 0.5, W - 0.5, y - 0.018, y + 0.018, H - 0.05, H - 0.015, 0.002)
    for k in range(7):
        x = -W + 1.2 + k * (2 * W - 2.4) / 6
        with at(move(x, y, H - 0.13, 0, (-24, 0))):
            lathe('black', [(0, 0.1), (0.045, 0.1), (0.045, -0.06), (0.038, -0.06), (0.036, -0.02), (0, -0.02)], seg=32)
            lathe('lamp', [(0, -0.024), (0.034, -0.024)], seg=24)
        rod('black', (x, y, H - 0.05), (x, y, H - 0.1), 0.01, 10)
        spot(x, y + 0.03, H - 0.22, power, 104 if y > D - 3 else 74, (1, 0.83, 0.64), aim=(0, 0.5 if y > D - 3 else 1.1, -1), blend=1)
area(0, D / 2, H - 0.1, 4, 8, 60, (1, 0.88, 0.76))


def palm(x, y, height, seed):
    lathe('pot', [(0, 0), (0.24, 0), (0.29, 0.03), (0.33, 0.5), (0.325, 0.53), (0.3, 0.53), (0.29, 0.47), (0, 0.47)], x, y, 0, 64, uv=0.8)
    lathe('soil', [(0, 0.475), (0.292, 0.475)], x, y, 0, 40)
    for k in range(15):
        a = rng.random() * math.tau
        reach = 0.28 + rng.random() * 0.5
        top = height * (0.62 + rng.random() * 0.38)
        base = (x + math.cos(a) * 0.09 * rng.random(), y + math.sin(a) * 0.09, 0.47)
        pts = [base, (x + math.cos(a) * reach * 0.25, y + math.sin(a) * reach * 0.25, 0.47 + top * 0.6), (x + math.cos(a) * reach * 0.7, y + math.sin(a) * reach * 0.7, 0.47 + top * 0.92), (x + math.cos(a) * reach * 1.15, y + math.sin(a) * reach * 1.15, 0.47 + top * 0.86)]
        tube('stem', pts, lambda t: 0.009 * (1 - 0.75 * t), 6, steps=5, caps=False)
        line = smoothed(pts, 8)
        for q in range(10, len(line) - 1):
            p = line[q]; way = (line[q + 1] - line[q - 1]).normalized()
            side = way.cross(Vector((0, 0, 1))).normalized()
            span = 0.26 * math.sin((q - 8) / (len(line) - 8) * math.pi) + 0.07
            for s in (-1, 1):
                tip = p + (side * s * 0.82 + way * 0.55).normalized() * span + Vector((0, 0, -0.1 * span / 0.3))
                mid = p.lerp(tip, 0.45) + Vector((0, 0, 0.022))
                across = way * 0.014
                bm = bmesh.new()
                v = [bm.verts.new(q2) for q2 in (p, mid + across, tip, mid - across)]
                bm.faces.new((v[0], v[1], v[2])); bm.faces.new((v[0], v[2], v[3]))
                add(bm, 'leaf', uv=0.3)


palm(W - 0.95, D - 1.0, 1.9, 1)
palm(-W + 0.95, D - 1.0, 1.6, 2)
# A long low bench facing the wall's corner, in stone and walnut.
for s in (-1, 1):
    box('walnut', s * 2.3, s * 4.05, D - 1.05, D - 0.6, 0.36, 0.42, 0.006, 3, uv=WOOD, spin=True)
    for x in (2.45, 3.9): box('pot', s * (x - 0.1), s * (x + 0.1), D - 1.0, D - 0.65, 0, 0.36, 0.006, uv=0.8)
mode, out = c.ARGS[0], c.ARGS[1]
os.makedirs(out, exist_ok=True)
if mode == 'look':
    look(os.path.join(out, 'finale.png'), (0, 4.0, 1.7), (0, D, 2.75), 24, (1100, 700), 48)
    look(os.path.join(out, 'enquire.png'), (-2.2, D - 4.3, 1.45), (-4.0, D, 2.0), 31, (1200, 1500), 160, 0.35)
    look(os.path.join(out, 'finale-near.png'), (-2.2, D - 2.6, 1.6), (-4.0, D, 1.6), 30, (1100, 700), 48)
else:
    surroundings(os.path.join(out, 'finale-around.png'), (0, D - 5, 1.6))
    finish('finale', out, int(c.ARGS[2]) if len(c.ARGS) > 2 else 2048, int(c.ARGS[3]) if len(c.ARGS) > 3 else 512,
           {'dark': 0.25, 'walnut': 0.45, 'black': 0.4, 'stone-floor': 0.7, 'cast': 1.6, 'pot': 1.2})
