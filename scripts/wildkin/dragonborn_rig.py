"""Run in Blender after dragonborn_body.py with the same -- output directory.

Keep the reference GLB unchanged. Tailor only this costume, retain the original
bone names and export both interchangeable parts and a dressed preview for UE.
"""

from pathlib import Path
import math
import sys
import json
import struct
import shutil
import bpy
import bmesh
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

out = Path(sys.argv[sys.argv.index("--") + 1]).resolve()
source = (
    Path(__file__).resolve().parents[2]
    / "public/assets/character-atelier/wildkin-male-3817-fitted.glb"
)
bpy.ops.wm.open_mainfile(filepath=str(out / "continuous.blend"))
scene = bpy.context.scene
body = bpy.data.objects["Dragonborn"]
bpy.ops.import_scene.gltf(filepath=str(source))
rig = next(o for o in scene.objects if o.type == "ARMATURE")
assert len(rig.data.bones) == 163 and all(
    g.name in rig.data.bones for g in body.vertex_groups
)
rig.name = "Armature"
body.parent = rig
body.modifiers.new("Fitted skin", "ARMATURE").object = rig
parts = {
    "Body": body,
    **{
        key: bpy.data.objects[label]
        for key, label in [
            ("Tunic", "Viking tunic"),
            ("Belt", "Belt and clasp"),
            ("Trousers", "Viking pants"),
            ("BootL", "Left boot"),
            ("BootR", "Right boot"),
        ]
    },
}
for ob in list(scene.objects):
    if ob.type == "MESH" and ob not in parts.values():
        bpy.data.objects.remove(ob, do_unlink=True)


def opening(ob):
    # Intersect the actual rear cloth panels with a polygonal ellipse. BMesh
    # interpolates the cut vertices' skin weights and UVs from each edge.
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    remaining = [
        f
        for f in bm.faces
        if any(
            v.co.y > 0.09 and abs(v.co.x) < 0.16 and 0.66 < v.co.z < 1.02
            for v in f.verts
        )
    ]
    for i in range(32):
        a = i * math.tau / 32
        normal = Vector((math.cos(a) / 0.080, 0, math.sin(a) / 0.087))
        pt = Vector((0.080 * math.cos(a), 0, 0.845 + 0.087 * math.sin(a)))
        elements = set(remaining)
        for f in remaining:
            elements.update(f.edges)
            elements.update(f.verts)
        result = bmesh.ops.bisect_plane(
            bm,
            geom=list(elements),
            plane_co=pt,
            plane_no=normal.normalized(),
            dist=0.000001,
        )
        remaining = [
            f
            for f in result["geom"]
            if isinstance(f, bmesh.types.BMFace)
            and f.is_valid
            and (f.calc_center_median() - pt).dot(normal) < 0
        ]
    assert remaining, ob.name
    bmesh.ops.delete(bm, geom=remaining, context="FACES")
    bmesh.ops.triangulate(bm, faces=list(bm.faces))
    bm.to_mesh(ob.data)
    bm.free()
    ob.data.update()
    print("TAIL OPENING", ob.name, len(remaining))


tunic = parts["Tunic"]
opening(tunic)
opening(parts["Trousers"])


# Rolled leather binding at the tail root. The inner lip hugs the tail and
# the outer welt follows the back of the tunic. It belongs to the tunic.
def bind_edge():
    mesh = tunic.data
    coords = [v.co.copy() for v in mesh.vertices]
    faces = [tuple(f.vertices) for f in mesh.polygons]
    tree = BVHTree.FromPolygons(coords, faces, all_triangles=True)
    profile = [
        (0.064, 0.066, 0.235),
        (0.069, 0.073, 0.249),
        (0.075, 0.080, 0.252),
        (0.078, 0.084, 0.249),
        (0.081, 0.087, 0.251),
        (0.089, 0.095, 0.242),
        (0.092, 0.098, 0.224),
    ]
    rings = 48
    verts = []
    colors = []
    quads = []
    for i in range(rings):
        a = math.tau * i / rings
        for j, (rx, rz, y) in enumerate(profile):
            x = rx * math.cos(a)
            z = 0.845 + rz * math.sin(a)
            verts.append(
                (
                    x,
                    y
                    - 0.021 * max(0, math.sin(a)) ** 2
                    - 0.013 * max(0, -math.sin(a)) ** 2,
                    z,
                )
            )
            colors.append(
                (0.53, 0.28, 0.066, 1) if j in (2, 3) else (0.071, 0.028, 0.011, 1)
            )
            if j:
                k = i * len(profile) + j
                q = ((i + 1) % rings) * len(profile) + j
                quads.append((k - 1, q - 1, q, k))
    m = bpy.data.meshes.new("Tail binding")
    m.from_pydata(verts, [], quads)
    ob = bpy.data.objects.new("Binding", m)
    scene.collection.objects.link(ob)
    ob.parent = rig
    for group in tunic.vertex_groups:
        ob.vertex_groups.new(name=group.name)
    attr = m.color_attributes.new(name="Surface", type="FLOAT_COLOR", domain="POINT")
    m.color_attributes.active_color = attr
    for v in m.vertices:
        attr.data[v.index].color = colors[v.index]
        _, _, f, _ = tree.find_nearest(v.co)
        nearest = min(faces[f], key=lambda n: (coords[n] - v.co).length)
        for g in mesh.vertices[nearest].groups:
            ob.vertex_groups[g.group].add([v.index], g.weight, "REPLACE")
    for p in m.polygons:
        p.use_smooth = True
    m.materials.append(body.data.materials[0])
    bpy.context.view_layer.update()
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    tunic.select_set(True)
    bpy.context.view_layer.objects.active = tunic
    bpy.ops.object.join()


bind_edge()

raw = source.read_bytes()
n = struct.unpack_from("<I", raw, 12)[0]
gl = json.loads(raw[20 : 20 + n])
for i, name in [(3, "Mail"), (4, "Canvas"), (5, "Leather")]:
    image = gl["images"][gl["textures"][i]["source"]]
    buf = gl["bufferViews"][image["bufferView"]]
    start = 28 + n + buf.get("byteOffset", 0)
    (out / ("T_" + name + ".png")).write_bytes(raw[start : start + buf["byteLength"]])
# A UV channel is required by some importers even for solid vertex color.
uv = body.data.uv_layers.new(name="Planar")
for loop in body.data.loops:
    v = body.data.vertices[loop.vertex_index].co
    uv.data[loop.index].uv = (v.x * 0.8 + 0.5, v.z * 0.55 + 0.03)
for name, ob in parts.items():
    ob.name = "SK_Red_" + name
    ob.data.name = ob.name
    for m in ob.data.materials:
        if m == body.data.materials[0]:
            m.name = "Scales"
        else:
            m.name = {
                "Tunic": "Mail",
                "Belt": "Belt",
                "Trousers": "Canvas",
                "BootL": "Leather",
                "BootR": "Leather",
            }[name]
    assert all(v.groups for v in ob.data.vertices), name
    print("PART", name, len(ob.data.vertices), [m.name for m in ob.data.materials])
# Put the dressed character in a separate editable file, in meters.
bpy.ops.object.select_all(action="DESELECT")
body.select_set(True)
bpy.context.view_layer.objects.active = body
scene.camera.location = (0, -6, 0.90)
scene.camera.data.ortho_scale = 2.06
scene.display.shading.color_type = "TEXTURE"
scene.render.resolution_x = scene.render.resolution_y = 820
bpy.ops.wm.save_as_mainfile(filepath=str(out / "fitted.blend"))
# Bake centimeters into the export copy only. This prevents a scale-100
# root joint when swapping garments on the same Unreal skeleton.
scene.unit_settings.system = "METRIC"
scene.unit_settings.scale_length = 0.01
rig.data.transform(Matrix.Scale(100, 4))
rig.location *= 100
for ob in parts.values():
    ob.data.transform(Matrix.Scale(100, 4))
    ob.data.update()
bpy.context.view_layer.update()
for key, group in [
    ("Study", list(parts.values())),
    *((k, [v]) for k, v in parts.items()),
]:
    bpy.ops.object.select_all(action="DESELECT")
    rig.select_set(True)
    bpy.context.view_layer.objects.active = rig
    for o in group:
        o.select_set(True)
    bpy.ops.export_scene.fbx(
        filepath=str(out / ("SK_Red_" + key + ".fbx")),
        use_selection=True,
        object_types={"ARMATURE", "MESH"},
        add_leaf_bones=False,
        bake_anim=False,
        use_mesh_modifiers=False,
        use_armature_deform_only=False,
        mesh_smooth_type="FACE",
        colors_type="SRGB",
        prioritize_active_color=True,
        path_mode="STRIP",
    )
shutil.copyfile(
    Path(__file__).with_name("dragonborn_body_review.html"), out / "wardrobe.html"
)
