"""Small modelling kit shared by the rooms that are built in Blender.

A room is a script: it calls these helpers to place solids, then `finish()`
works out the light with Cycles, stores it in one picture per room, and writes
the geometry the website loads. Blender is Z-up: x across, y into the building.
"""
import json
import math
import os
import random
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.dirname(HERE)
MEDIA = os.path.join(SITE, 'public', 'media')
ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
RANGE = 6.0  # brightest value the light picture can hold

rng = random.Random(7)
coarse = 1.0      # below 1, round things get fewer sides (for what stands behind reeded glass)
parts = []       # every solid in the room
anchors = {}     # named points the website needs (taps, flames, products)
frame = Matrix.Identity(4)
materials = {}


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    parts.clear(); anchors.clear(); materials.clear()


class far:
    """with far(0.4): round things built inside are simpler."""
    def __init__(self, share): self.share = share
    def __enter__(self):
        global coarse
        coarse = self.share
    def __exit__(self, *_):
        global coarse
        coarse = 1.0


class at:
    """with at(matrix): everything built inside is placed by it."""
    def __init__(self, matrix): self.matrix = matrix
    def __enter__(self):
        global frame
        self.before = frame
        frame = frame @ self.matrix
    def __exit__(self, *_):
        global frame
        frame = self.before


def move(x=0, y=0, z=0, turn=0, tilt=(0, 0)):
    return Matrix.Translation((x, y, z)) @ Matrix.Rotation(math.radians(turn), 4, 'Z') @ Matrix.Rotation(math.radians(tilt[0]), 4, 'X') @ Matrix.Rotation(math.radians(tilt[1]), 4, 'Y')


def anchor(name, x, y, z):
    p = frame @ Vector((x, y, z))
    anchors[name] = [round(v, 4) for v in p]


# ------------------------------------------------------------- materials

def material(name, colour, rough=0.5, metal=0.0, image=None, glow=None, glass=False, clear=0.0):
    """A look for the renderer. The website has its own version under the same name."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nodes, links = m.node_tree.nodes, m.node_tree.links
    p = next(n for n in nodes if n.type == 'BSDF_PRINCIPLED')
    rgb = [((c / 255) / 12.92 if c / 255 <= 0.04045 else (((c / 255) + 0.055) / 1.055) ** 2.4) for c in bytes.fromhex(colour.lstrip('#'))]
    p.inputs['Base Color'].default_value = (*rgb, 1)
    p.inputs['Roughness'].default_value = rough
    p.inputs['Metallic'].default_value = metal
    p.inputs['Coat Weight'].default_value = clear
    if glass:
        p.inputs['Transmission Weight'].default_value = 1
        p.inputs['IOR'].default_value = 1.1
    if image:
        t = nodes.new('ShaderNodeTexImage')
        t.image = bpy.data.images.load(image, check_existing=True)
        t.extension = 'MIRROR'
        mixer = nodes.new('ShaderNodeMix')
        mixer.data_type = 'RGBA'; mixer.blend_type = 'MULTIPLY'
        mixer.inputs['Factor'].default_value = 1
        mixer.inputs[7].default_value = (*rgb, 1)
        links.new(t.outputs['Color'], mixer.inputs[6])
        links.new(mixer.outputs[2], p.inputs['Base Color'])
    if glow:
        p.inputs['Emission Color'].default_value = (*rgb, 1)
        p.inputs['Emission Strength'].default_value = glow
    m['tone'] = rgb
    m['glow'] = glow or 0
    m['glass'] = glass
    materials[name] = m
    return m


# ------------------------------------------------------------- geometry

def add(bm, mat, smooth=True, uv=1.0, spin=False, bake=True):
    """Turn a bmesh into a placed solid. `uv`: metres one picture covers (across, up)."""
    if not isinstance(uv, tuple): uv = (uv, uv)
    layer = bm.loops.layers.uv.verify()
    bm.normal_update()
    ox, oy = rng.random() * 4, rng.random() * 4
    if mat.startswith(('stone', 'floor')): ox = oy = 0
    for face in bm.faces:
        n = frame.to_3x3() @ face.normal
        axis = max(range(3), key=lambda i: abs(n[i]))
        for loop in face.loops:
            p = frame @ loop.vert.co
            u, v = ((p.y, p.z), (p.x, p.z), (p.x, p.y))[axis]
            if spin: u, v = v, u
            loop[layer].uv = (u / uv[0] + ox, v / uv[1] + oy)
        face.smooth = smooth
    if mat == 'screen':
        # A picture, not a pattern: it fits the face exactly, the right way round for whoever faces it.
        pts = [frame @ v.co for v in bm.verts]
        ys, zs = [p.y for p in pts], [p.z for p in pts]
        for face in bm.faces:
            for loop in face.loops:
                p = frame @ loop.vert.co
                loop[layer].uv = ((p.y - min(ys)) / (max(ys) - min(ys)), (p.z - min(zs)) / (max(zs) - min(zs)))
    mesh = bpy.data.meshes.new(mat)
    bm.to_mesh(mesh); bm.free()
    mesh.transform(frame)
    if frame.determinant() < 0: mesh.flip_normals()
    ob = bpy.data.objects.new(mat, mesh)
    bpy.context.collection.objects.link(ob)
    mesh.materials.append(materials[mat])
    ob['bake'] = bake
    parts.append(ob)
    return ob


def bevel(bm, r, segments=3, edges=None):
    if r > 0:
        bmesh.ops.bevel(bm, geom=list(edges if edges is not None else bm.edges), offset=r, segments=segments, affect='EDGES', profile=0.5, clamp_overlap=True)


def cube(x0, x1, y0, y1, z0, z1):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    bmesh.ops.scale(bm, vec=(abs(x1 - x0), abs(y1 - y0), abs(z1 - z0)), verts=bm.verts)
    bmesh.ops.translate(bm, vec=((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), verts=bm.verts)
    return bm


def box(mat, x0, x1, y0, y1, z0, z1, r=0.002, seg=1, **more):
    bm = cube(x0, x1, y0, y1, z0, z1)
    bevel(bm, min(r, abs(x1 - x0) * 0.45, abs(y1 - y0) * 0.45, abs(z1 - z0) * 0.45), seg)
    return add(bm, mat, **more)


def lathe(mat, profile, x=0, y=0, z=0, seg=40, soft=False, **more):
    """Spin a (radius, height) outline round the upright axis; `soft` rounds the outline off first."""
    if soft and coarse == 1: profile = [(max(0, p.x), p.y) for p in smoothed([(r, h, 0) for r, h in profile], 3)]
    seg = max(10, round(seg * coarse))
    bm = bmesh.new()
    rings = []
    for r, h in profile:
        if r < 1e-5: rings.append([bm.verts.new((x, y, z + h))])
        else: rings.append([bm.verts.new((x + math.cos(i / seg * math.tau) * r, y + math.sin(i / seg * math.tau) * r, z + h)) for i in range(seg)])
    for a, b in zip(rings, rings[1:]):
        for i in range(seg):
            j = (i + 1) % seg
            if len(a) == 1 and len(b) == 1: continue
            if len(a) == 1: bm.faces.new((a[0], b[j], b[i]))
            elif len(b) == 1: bm.faces.new((a[i], a[j], b[0]))
            else: bm.faces.new((a[i], a[j], b[j], b[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return add(bm, mat, **more)


def smoothed(points, steps=8):
    """A soft curve through the points."""
    pts = [Vector(p) for p in points]
    out = []
    for i in range(len(pts) - 1):
        p0, p1, p2, p3 = pts[max(0, i - 1)], pts[i], pts[i + 1], pts[min(len(pts) - 1, i + 2)]
        for k in range(steps):
            t = k / steps
            out.append(0.5 * ((2 * p1) + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t ** 3))
    return out + [pts[-1]]


def tube(mat, points, r, seg=16, soft=True, steps=8, caps=True, **more):
    """A rod along a line of points; `r` may be a function of 0..1."""
    seg = max(5, round(seg * coarse)); steps = max(2, round(steps * coarse))
    pts = smoothed(points, steps) if soft else [Vector(p) for p in points]
    bm = bmesh.new()
    rings = []
    normal = None
    for i, p in enumerate(pts):
        t = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
        if normal is None: normal = t.orthogonal().normalized()
        normal = (normal - t * normal.dot(t)).normalized()
        side = t.cross(normal)
        radius = r(i / (len(pts) - 1)) if callable(r) else r
        rings.append([bm.verts.new(p + (normal * math.cos(k / seg * math.tau) + side * math.sin(k / seg * math.tau)) * radius) for k in range(seg)])
    for a, b in zip(rings, rings[1:]):
        for k in range(seg): bm.faces.new((a[k], a[(k + 1) % seg], b[(k + 1) % seg], b[k]))
    if caps: bm.faces.new(rings[0][::-1]); bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    ob = add(bm, mat, **more)
    if caps:
        for f in ob.data.polygons:
            if len(f.vertices) > 4: f.use_smooth = False
    return ob


def rod(mat, a, b, r, seg=16, **more): return tube(mat, [a, b], r, seg, soft=False, **more)


def ball(mat, x, y, z, rx, ry=None, rz=None, seg=20, **more):
    seg = max(8, round(seg * coarse))
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=seg // 2, radius=1)
    bmesh.ops.scale(bm, vec=(rx, ry or rx, rz or rx), verts=bm.verts)
    bmesh.ops.translate(bm, vec=(x, y, z), verts=bm.verts)
    return add(bm, mat, **more)


def round_rect(w, d, r, seg=8):
    r = min(r, w / 2, d / 2)
    out = []
    for cx, cy, start in ((w / 2 - r, d / 2 - r, 0), (-w / 2 + r, d / 2 - r, 90), (-w / 2 + r, -d / 2 + r, 180), (w / 2 - r, -d / 2 + r, 270)):
        for i in range(seg + 1):
            a = math.radians(start + 90 * i / seg)
            out.append((cx + math.cos(a) * r, cy + math.sin(a) * r))
    return out


def loft(mat, rings, x=0, y=0, close_last=False, close_first=False, **more):
    """Skin over rounded rectangles: each ring is (width, depth, corner, height)."""
    bm = bmesh.new()
    loops = [[bm.verts.new((x + px, y + py, z)) for px, py in round_rect(w, d, r)] for w, d, r, z in rings]
    n = len(loops[0])
    for a, b in zip(loops, loops[1:]):
        for i in range(n): bm.faces.new((a[i], a[(i + 1) % n], b[(i + 1) % n], b[i]))
    if close_last: bm.faces.new(loops[-1])
    if close_first: bm.faces.new(loops[0][::-1])
    return add(bm, mat, **more)


def slab_with_holes(mat, x0, x1, y0, y1, z0, z1, holes, r=0.003, **more):
    """A worktop with rounded openings: (x, y, width, depth, corner). Built as strips so it stays clean."""
    bm = bmesh.new()
    outer = [bm.verts.new((x, y, z1)) for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))]
    edges = [bm.edges.new((outer[i], outer[(i + 1) % 4])) for i in range(4)]
    for hx, hy, w, d, c in holes:
        ring = [bm.verts.new((hx + px, hy + py, z1)) for px, py in round_rect(w, d, c)]
        edges += [bm.edges.new((ring[i], ring[(i + 1) % len(ring)])) for i in range(len(ring))]
    bmesh.ops.triangle_fill(bm, use_beauty=True, use_dissolve=False, edges=edges)
    for f in bm.faces:
        if f.normal.z < 0: f.normal_flip()
    top = list(bm.faces)
    made = bmesh.ops.extrude_face_region(bm, geom=top)
    lower = [g for g in made['geom'] if isinstance(g, bmesh.types.BMVert)]
    bmesh.ops.translate(bm, vec=(0, 0, z0 - z1), verts=lower)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.normal_update()
    sharp = [e for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0) > 1.0 and abs(e.verts[0].co.z - z1) < 1e-5 and abs(e.verts[1].co.z - z1) < 1e-5]
    bevel(bm, r, 2, sharp)
    return add(bm, mat, **more)


# ------------------------------------------------------------- light

def area(x, y, z, w, d, power, colour=(1, 0.86, 0.7), aim=(0, 0, -1)):
    data = bpy.data.lights.new('area', 'AREA')
    data.shape = 'RECTANGLE'; data.size = w; data.size_y = d; data.energy = power; data.color = colour
    ob = bpy.data.objects.new('area', data)
    ob.location = frame @ Vector((x, y, z))
    ob.rotation_euler = (frame.to_3x3() @ Vector(aim)).to_track_quat('-Z', 'Y').to_euler()
    bpy.context.collection.objects.link(ob)
    return ob


def spot(x, y, z, power, angle=70, colour=(1, 0.86, 0.68), aim=(0, 0, -1), soft=0.04, blend=0.7):
    data = bpy.data.lights.new('spot', 'SPOT')
    data.energy = power; data.spot_size = math.radians(angle); data.spot_blend = blend; data.shadow_soft_size = soft; data.color = colour
    ob = bpy.data.objects.new('spot', data)
    ob.location = frame @ Vector((x, y, z))
    ob.rotation_euler = (frame.to_3x3() @ Vector(aim)).to_track_quat('-Z', 'Y').to_euler()
    bpy.context.collection.objects.link(ob)
    return ob


# ------------------------------------------------------------- output

def renderer(samples):
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    prefs = bpy.context.preferences.addons['cycles'].preferences
    prefs.compute_device_type = 'METAL'
    prefs.get_devices()
    for device in prefs.devices: device.use = device.type == 'METAL'
    scene.cycles.device = 'GPU'
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 8
    scene.cycles.sample_clamp_indirect = 6
    scene.cycles.caustics_reflective = False; scene.cycles.caustics_refractive = False
    world = bpy.data.worlds.new('w'); scene.world = world
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs[1].default_value = 0
    scene.view_settings.view_transform = 'AgX'
    return scene


def look(path, eye, target, lens=24, size=(1280, 800), samples=96, exposure=0.0):
    """A picture of the room, to judge it by."""
    scene = renderer(samples)
    data = bpy.data.cameras.new('cam'); data.lens = lens; data.clip_start = 0.02
    cam = bpy.data.objects.new('cam', data)
    cam.location = eye
    cam.rotation_euler = (Vector(target) - Vector(eye)).to_track_quat('-Z', 'Y').to_euler()
    bpy.context.collection.objects.link(cam)
    scene.camera = cam
    scene.render.resolution_x, scene.render.resolution_y = size
    scene.view_settings.exposure = exposure
    scene.render.image_settings.file_format = 'PNG'
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)


def encode(pixels, width, height, path):
    """Square-root coding: keeps the dark end smooth in an 8-bit picture."""
    import numpy as np
    rgb = np.clip(pixels.reshape(height, width, 4), 0, RANGE)
    rgb = np.sqrt(rgb / RANGE); rgb[..., 3] = 1
    out = bpy.data.images.new('out', width, height, alpha=False)
    out.colorspace_settings.name = 'Non-Color'
    out.pixels.foreach_set(rgb.astype('float32').ravel())
    out.file_format = 'PNG'; out.filepath_raw = path
    out.save()


def surroundings(path, eye, samples=256, size=(1024, 512)):
    """The room seen all round from one point: what its polished things reflect."""
    import numpy as np
    scene = renderer(samples)
    data = bpy.data.cameras.new('pano'); data.type = 'PANO'
    data.panorama_type = 'EQUIRECTANGULAR'
    data.clip_start = 0.02
    cam = bpy.data.objects.new('pano', data)
    cam.location = eye; cam.rotation_euler = (math.pi / 2, 0, -math.pi / 2)  # its middle faces +x, as three.js expects
    bpy.context.collection.objects.link(cam)
    scene.camera = cam
    scene.render.resolution_x, scene.render.resolution_y = size
    scene.render.image_settings.file_format = 'OPEN_EXR'
    scene.render.filepath = path + '.exr'
    bpy.ops.render.render(write_still=True)
    image = bpy.data.images.load(path + '.exr')
    pixels = np.empty(size[0] * size[1] * 4, 'float32'); image.pixels.foreach_get(pixels)
    encode(pixels, *size, path)
    os.remove(path + '.exr')


def cleaned(image, size):
    """Take the grain out of the light picture with the same denoiser Blender uses for renders."""
    import numpy as np
    raw = os.path.join(bpy.app.tempdir, 'raw.exr')
    image.filepath_raw = raw; image.file_format = 'OPEN_EXR'; image.save()
    scene = bpy.data.scenes.new('clean')
    tree = bpy.data.node_groups.new('clean', 'CompositorNodeTree')
    tree.interface.new_socket('Image', in_out='OUTPUT', socket_type='NodeSocketColor')
    source = tree.nodes.new('CompositorNodeImage'); source.image = bpy.data.images.load(raw)
    source.image.colorspace_settings.name = 'Linear Rec.709'
    denoise = tree.nodes.new('CompositorNodeDenoise')
    end = tree.nodes.new('NodeGroupOutput')
    tree.links.new(source.outputs['Image'], denoise.inputs['Image'])
    tree.links.new(denoise.outputs['Image'], end.inputs[0])
    scene.compositing_node_group = tree
    scene.render.use_compositing = True
    scene.render.resolution_x = scene.render.resolution_y = size
    scene.render.resolution_percentage = 100
    scene.camera = bpy.data.objects.new('none', bpy.data.cameras.new('none')); scene.collection.objects.link(scene.camera)
    scene.render.engine = 'CYCLES'; scene.cycles.samples = 1
    scene.render.image_settings.file_format = 'OPEN_EXR'; scene.render.image_settings.color_depth = '32'
    path = os.path.join(bpy.app.tempdir, 'clean.exr')
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True, scene=scene.name)
    done = bpy.data.images.load(path)
    pixels = np.empty(size * size * 4, 'float32'); done.pixels.foreach_get(pixels)
    return pixels


def finish(name, out, size=2048, samples=384, share=None):
    """Join by material, work out the light that falls on every surface, and write the lot."""
    import numpy as np
    scene = renderer(samples)
    scene.cycles.use_denoising = False
    groups = {}
    for ob in parts: groups.setdefault(ob.data.materials[0].name, []).append(ob)
    joined = []
    for mat, obs in groups.items():
        bpy.ops.object.select_all(action='DESELECT')
        for ob in obs: ob.select_set(True)
        bpy.context.view_layer.objects.active = obs[0]
        if len(obs) > 1: bpy.ops.object.join()
        obs[0].name = mat
        joined.append(obs[0])
    lit = [ob for ob in joined if not materials[ob.name]['glow'] and not materials[ob.name]['glass']]
    # One light picture for the room: every surface gets its own patch, larger things more of it.
    bpy.ops.object.select_all(action='DESELECT')
    for ob in lit:
        ob.data.uv_layers.new(name='light'); ob.data.uv_layers.active = ob.data.uv_layers['light']
        ob.select_set(True)
    bpy.context.view_layer.objects.active = lit[0]
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.0, area_weight=0.0, correct_aspect=True, scale_to_bounds=False)
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.average_islands_scale()
    # Broad plain surfaces need less of the picture than the things people look at.
    bpy.ops.object.mode_set(mode='OBJECT')
    for ob in lit:
        k = (share or {}).get(ob.name, 1)
        uv = np.empty(len(ob.data.loops) * 2, 'float32'); layer = ob.data.uv_layers['light']
        layer.uv.foreach_get('vector', uv); layer.uv.foreach_set('vector', uv * k)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.pack_islands(rotate=True, margin_method='FRACTION', margin=3.0 / size, shape_method='AABB')
    bpy.ops.object.mode_set(mode='OBJECT')
    image = bpy.data.images.new('light', size, size, alpha=False, float_buffer=True)
    image.colorspace_settings.name = 'Linear Rec.709'
    # Bake with every surface matt: what is wanted is the light arriving, not each material's reply to it.
    for ob in lit:
        m = materials[ob.name]
        nodes = m.node_tree.nodes
        p = next(n for n in nodes if n.type == 'BSDF_PRINCIPLED')
        p.inputs['Metallic'].default_value = 0; p.inputs['Coat Weight'].default_value = 0
        p.inputs['Roughness'].default_value = 1; p.inputs['Specular IOR Level'].default_value = 0
        t = nodes.new('ShaderNodeTexImage'); t.image = image
        uv = nodes.new('ShaderNodeUVMap'); uv.uv_map = 'light'
        m.node_tree.links.new(uv.outputs[0], t.inputs[0])
        nodes.active = t
        for n in nodes: n.select = n == t
    for ob in joined:
        if materials[ob.name]['glass']: ob.hide_render = True
    # One solid while it bakes (each one costs a full pass), and one per material again afterwards.
    others = [ob for ob in joined if ob not in lit]
    bpy.ops.object.select_all(action='DESELECT')
    for ob in lit: ob.select_set(True)
    whole = lit[0]
    bpy.context.view_layer.objects.active = whole
    bpy.ops.object.join()
    whole.data.uv_layers.active = whole.data.uv_layers['light']
    scene.render.bake.use_pass_direct = True; scene.render.bake.use_pass_indirect = True; scene.render.bake.use_pass_color = False
    scene.render.bake.margin = 6
    scene.render.bake.margin_type = 'EXTEND'
    scene.render.bake.use_clear = True
    bpy.ops.object.bake(type='DIFFUSE')
    pixels = cleaned(image, size)
    print('LIGHT', name, 'mean', float(pixels.reshape(-1, 4)[:, :3].mean()), 'p99', float(np.percentile(pixels.reshape(-1, 4)[:, :3], 99)))
    encode(pixels, size, size, os.path.join(out, f'{name}-light.png'))
    bpy.ops.object.select_all(action='DESELECT')
    whole.select_set(True); bpy.context.view_layer.objects.active = whole
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.mesh.separate(type='MATERIAL'); bpy.ops.object.mode_set(mode='OBJECT')
    joined = list(bpy.context.selected_objects) + others
    bpy.ops.object.select_all(action='DESELECT')
    for ob in joined:
        ob.select_set(True)
        ob.data.uv_layers.active_index = 0
    bpy.ops.export_scene.gltf(filepath=os.path.join(out, f'{name}.glb'), use_selection=True, export_yup=True, export_apply=True, export_materials='EXPORT', export_image_format='NONE', export_normals=True, export_tangents=False, export_animations=False, export_cameras=False, export_lights=False)
    with open(os.path.join(out, f'{name}-points.json'), 'w') as f: json.dump(anchors, f, indent=0, sort_keys=True)
    print('BUILT', name, sum(len(ob.data.polygons) for ob in joined), 'faces', len(joined), 'materials')
