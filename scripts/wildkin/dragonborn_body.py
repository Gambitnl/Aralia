"""One skinned, connected Red Dragonborn for the fitted M5 male skeleton.
Run after red_dragonborn.py. Both scripts take an output directory after --.
"""

from pathlib import Path
import bpy
import bmesh
import numpy as np
import sys
import json
import struct
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.geometry import barycentric_transform

out = Path(sys.argv[sys.argv.index("--") + 1]).resolve()
out.mkdir(exist_ok=True, parents=True)
base = (
    Path(__file__).resolve().parents[2]
    / "public/assets/character-atelier/wildkin-male-3817-fitted.glb"
)
raw = base.read_bytes()
n = struct.unpack_from("<I", raw, 12)[0]
gl = json.loads(raw[20 : 20 + n])


def read(i):
    a = gl["accessors"][i]
    b = gl["bufferViews"][a["bufferView"]]
    dtype = {5121: "u1", 5123: "<u2", 5125: "<u4", 5126: "<f4"}[a["componentType"]]
    size = {"VEC3": 3, "VEC4": 4, "SCALAR": 1}[a["type"]]
    start = 28 + n + b.get("byteOffset", 0) + a.get("byteOffset", 0)
    return np.ndarray(
        (a["count"], size),
        dtype,
        raw,
        start,
        strides=(
            b.get("byteStride", np.dtype(dtype).itemsize * size),
            np.dtype(dtype).itemsize,
        ),
    ).copy()


p = gl["meshes"][0]["primitives"][0]
pos, joints, weights = [
    read(p["attributes"][key]) for key in ("POSITION", "JOINTS_0", "WEIGHTS_0")
]
pos = pos[:, [0, 2, 1]] * [1, -1, 1]
tri = read(p["indices"]).reshape(-1, 3)
names = [gl["nodes"][i]["name"] for i in gl["skins"][0]["joints"]]
assert np.allclose(weights.sum(axis=1), 1, atol=0.001)
bpy.ops.wm.open_mainfile(filepath=str(out / "ember.blend"))
scene = bpy.context.scene
head = bpy.data.objects["Ember"]
tail = bpy.data.objects["Scales"]
tail.hide_set(False)
tail.hide_render = False
skin = bpy.data.meshes.new("M5 skin")
skin.from_pydata(pos.tolist(), [], tri.tolist())
body = bpy.data.objects.new("Dragonborn", skin)
scene.collection.objects.link(body)
bm = bmesh.new()
bm.from_mesh(skin)
bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=0.000001)
bmesh.ops.bisect_plane(
    bm,
    geom=list(bm.verts) + list(bm.edges) + list(bm.faces),
    plane_co=(0, 0, 1.375),
    plane_no=(0, 0, 1),
    clear_outer=True,
)
bounds = [e for e in bm.edges if e.is_boundary]
print(
    "body bounds", len(bounds), "nonmanifold", sum(not e.is_manifold for e in bm.edges)
)
bmesh.ops.holes_fill(bm, edges=bounds, sides=0)
bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
print("closed", sum(not e.is_manifold for e in bm.edges))
bm.to_mesh(skin)
bm.free()


def active(obj):
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)


def outside(obj):
    # Voxel union may leave enclosed air pockets. Keep only the exterior.
    mesh = obj.data
    bm = bmesh.new()
    bm.from_mesh(mesh)
    pool = set(bm.verts)
    islands = []
    while pool:
        q = [pool.pop()]
        for v in q:
            for e in v.link_edges:
                w = e.other_vert(v)
                if w in pool:
                    pool.remove(w)
                    q.append(w)
        islands.append(q)
    islands.sort(key=len, reverse=True)
    print(obj.name, "components", len(islands), [len(q) for q in islands[:6]])
    if len(islands) > 1:
        bmesh.ops.delete(bm, geom=[v for q in islands[1:] for v in q], context="VERTS")
    bmesh.ops.triangulate(bm, faces=list(bm.faces))
    bad = sum(not e.is_manifold for e in bm.edges)
    print("nonmanifold", bad, "triangles", len(bm.faces))
    assert bad == 0
    bm.to_mesh(mesh)
    bm.free()
    return len(islands)


outside(body)


def smooth(t):
    t = min(1, max(0, t))
    return t * t * (3 - 2 * t)


def fit(obj, center, scale):
    for v in obj.data.vertices:
        x, y, z = v.co * scale
        if obj == head:
            # Tuck the bottom of the neck inside the natural M5 collar.
            blend = smooth((-z - 0.048) / 0.10)
            x *= 1 - 0.38 * blend
            y = y * (1 - 0.45 * blend) + 0.043 * blend
        v.co = Vector((x, y, z)) + Vector(center)
    obj.data.update()


fit(head, (0, 0.079, 1.49), 0.966)
fit(tail, (0, 0.132, 0.866), 0.94)
sources = []
for obj, voxel, limit in [(head, 0.00115, 29300), (tail, 0.00185, 9300)]:
    mesh = obj.data
    colors = np.empty((len(mesh.vertices), 4), np.float32)
    mesh.color_attributes.active_color.data.foreach_get("color", colors.ravel())
    coords = [v.co.copy() for v in mesh.vertices]
    faces = [tuple(f.vertices) for f in mesh.polygons]
    sources.append(
        (BVHTree.FromPolygons(coords, faces, all_triangles=True), coords, faces, colors)
    )
    active(obj)
    mesh.remesh_voxel_size = voxel
    mesh.remesh_voxel_adaptivity = 0
    mesh.use_remesh_preserve_volume = False
    bpy.ops.object.voxel_remesh()
    # Do expensive work only on the new anatomy. The M5 torso, fingers,
    # limbs and feet keep their original garment reference positions.
    mod = obj.modifiers.new("Reduce", "DECIMATE")
    mod.ratio = min(1, limit / (2 * len(obj.data.polygons)))
    bpy.ops.object.modifier_apply(modifier=mod.name)
    outside(obj)
    active(body)
    mod = body.modifiers.new("Skin union", "BOOLEAN")
    mod.operation = "UNION"
    mod.solver = "MANIFOLD"
    mod.object = obj
    bpy.ops.object.modifier_apply(modifier=mod.name)
    bpy.data.objects.remove(obj, do_unlink=True)
    assert outside(body) == 1, "Anatomy did not join the body"
# Transfer colors and skin influences to the actual union vertices. New
# vertices at either junction interpolate through a band of shared weights.
original = BVHTree.FromPolygons(pos.tolist(), tri.tolist(), all_triangles=True)
uv = [Vector(v) for v in [(1, 0, 0), (0, 1, 0), (0, 0, 1)]]


def bary(hit, coords, indices):
    return barycentric_transform(hit, *(Vector(coords[i]) for i in indices), *uv)


mesh = body.data
for a in list(mesh.color_attributes):
    mesh.color_attributes.remove(a)
dye = mesh.color_attributes.new(name="Surface", type="FLOAT_COLOR", domain="POINT")
mesh.color_attributes.active_color = dye
base_color = np.array([0.301, 0.023, 0.019, 1.0])
indices = []
influences = []
for name in names:
    body.vertex_groups.new(name=name)
for v in mesh.vertices:
    q = v.co
    x, y, z = q
    hit, _, f, d = original.find_nearest(q)
    group = {}

    def add(i, w):
        group[i] = group.get(i, 0) + w

    for i, k in zip(tri[f], bary(hit, pos, tri[f])):
        for j, w in zip(joints[i], weights[i]):
            if w > 0:
                add(int(j), float(w) * k)
    color = base_color
    skull = z > 1.30
    if skull or (0.39 < z < 0.99 and y > 0.117 and abs(x) < 0.31):
        tree, coords, faces, colors = sources[0 if skull else 1]
        nearest, _, fi, dist = tree.find_nearest(q)
        if dist < 0.004 or d > 0.003:
            col = sum(
                colors[i] * w
                for i, w in zip(faces[fi], bary(nearest, coords, faces[fi]))
            )
            mix = smooth(0.55 + (d - dist) * 350)
            color = base_color * (1 - mix) + col * mix
        if skull:
            amount = smooth((z - 1.355) / 0.088)
            # Muzzle and throat have different motion even at the same height.
            amount = max(
                amount, smooth((0.014 - y) / 0.046) * smooth((z - 1.335) / 0.033)
            )
            if amount > 0:
                group = {i: w * (1 - amount) for i, w in group.items()}
                add(names.index("head"), amount)
        else:
            amount = smooth(d / 0.045) * smooth((y - 0.18) / 0.06)
            if amount > 0:
                group = {i: w * (1 - amount) for i, w in group.items()}
                add(names.index("spine05"), amount)
    dye.data[v.index].color = np.clip(color, 0, 1)
    pairs = sorted([(w, i) for i, w in group.items() if w > 0.00001], reverse=True)[:4]
    total = sum(w for w, i in pairs)
    assert total > 0
    for w, i in pairs:
        body.vertex_groups[i].add([v.index], w / total, "REPLACE")
    pairs.extend([(0, 0)] * (4 - len(pairs)))
    indices.append([i for w, i in pairs])
    influences.append([w / total for w, i in pairs])
assert np.isfinite(influences).all() and np.allclose(np.sum(influences, axis=1), 1)
mesh.update()
for poly in mesh.polygons:
    poly.use_smooth = True
mesh.materials.clear()
mesh.materials.append(bpy.data.materials["Burnished scales"])
# Retain a single index for every shared edge, including UV seams. Use the
# fitted template's bone names at load time rather than assuming GLB ordering.
data = np.array([(v.co.x, v.co.z, -v.co.y) for v in mesh.vertices], "<f4")
rgb = np.array([c.color[:3] for c in dye.data], "<f4")
faces = np.array([list(f.vertices) for f in mesh.polygons], "<u4")
assert np.isfinite(data).all() and np.isfinite(rgb).all()
assert data[:, 1].max() > 1.65 and data[:, 2].min() < -0.75
header = json.dumps(dict(names=names, count=len(data), triangles=len(faces))).encode()
header += b" " * (-len(header) % 4)
with open(out / "body.bin", "wb") as stream:
    stream.write(struct.pack("<I", len(header)))
    stream.write(header)
    for array in [
        data,
        rgb,
        np.array(indices, "<u2"),
        np.array(influences, "<f4"),
        faces,
    ]:
        stream.write(array.tobytes())
print("weighted", len(data), "triangles", len(faces))
scene.camera.location = (0, -6, 1.52)
scene.camera.data.ortho_scale = 0.63
scene.render.resolution_x = scene.render.resolution_y = 650
scene.render.filepath = str(out / "face.png")
bpy.ops.render.render(write_still=True)
bpy.ops.wm.save_as_mainfile(filepath=str(out / "continuous.blend"))
