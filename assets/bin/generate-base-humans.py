"""Generate clean, unrigged T-pose male & female base meshes (for Mixamo auto-rigging)
via MPFB2 with named material slots (body, sclera, iris, pupil, brows).

With -- --archetype human-female-athletic, morph the rigged female source instead.

Default outputs:
  assets/scratch/human-female.obj (+ .mtl)
  assets/scratch/human-male.obj (+ .mtl)

Run via:
  blender --background --python assets/bin/generate-base-humans.py
"""

import argparse
from pathlib import Path
import math
import sys
import bmesh
import bpy
from mathutils import Matrix, Vector

from bl_ext.blender_org.mpfb.services.humanservice import HumanService
from bl_ext.blender_org.mpfb.services.targetservice import TargetService

REPO_ROOT = Path(__file__).resolve().parents[2]
INBOX_DIR = REPO_ROOT / "assets" / "scratch"

SPECS = [
    {
        "name": "human-female",
        "macro": {
            "gender": 0.0,
            "age": 0.50,
            "muscle": 0.42,
            "weight": 0.24,
            "proportions": 0.72,
            "height": 0.62,
            "cupsize": 0.55,
            "firmness": 0.65,
        },
        "skin_color": (0.78, 0.59, 0.47, 1.0),
        "iris_color": (0.20, 0.36, 0.30, 1.0),
        "brow_color": (0.22, 0.15, 0.11, 1.0),
        "target_tris": 6500,
    },
    {
        "name": "human-male",
        "macro": {
            "gender": 1.0,
            "age": 0.50,
            "muscle": 0.80,
            "weight": 0.40,
            "proportions": 0.70,
            "height": 0.62,
            "cupsize": 0.5,
            "firmness": 0.5,
        },
        "skin_color": (0.73, 0.54, 0.42, 1.0),
        "iris_color": (0.18, 0.28, 0.42, 1.0),
        "brow_color": (0.16, 0.12, 0.09, 1.0),
        "target_tris": 6500,
    },
]

ATHLETIC = {
    **SPECS[0],
    "name": "human-female-athletic",
    "macro": {**SPECS[0]["macro"], "muscle": .68, "proportions": .86, "cupsize": .62, "firmness": .84},
}


def rotate_pose_bone_to_world_dir(rig, bone_name: str, target_dir: Vector):
    bpy.context.view_layer.update()
    pb = rig.pose.bones.get(bone_name)
    if not pb:
        return
    cur_dir = (pb.tail - pb.head).normalized()
    quat = cur_dir.rotation_difference(target_dir.normalized())
    rot_mat = quat.to_matrix().to_4x4()
    loc = pb.head.copy()
    m = pb.matrix.copy()
    m.translation = Vector((0, 0, 0))
    m = rot_mat @ m
    m.translation = loc
    pb.matrix = m
    bpy.context.view_layer.update()


def bake_tpose_and_remove_rig(rig, mesh_obj):
    # Pose arms into clean horizontal T-pose for Mixamo auto-rigger.
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="POSE")
    for side, sign in (("Left", 1.0), ("Right", -1.0)):
        target = Vector((sign, 0.0, 0.0))
        for part in ("Arm", "ForeArm", "Hand"):
            rotate_pose_bone_to_world_dir(rig, f"mixamorig:{side}{part}", target)
    bpy.ops.object.mode_set(mode="OBJECT")

    # Bake posed vertices onto mesh and remove armature completely.
    bpy.ops.object.select_all(action="DESELECT")
    mesh_obj.select_set(True)
    bpy.context.view_layer.objects.active = mesh_obj
    arm_mod = next((m for m in mesh_obj.modifiers if m.type == "ARMATURE"), None)
    if arm_mod:
        bpy.ops.object.modifier_apply(modifier=arm_mod.name)

    mesh_obj.parent = None
    bpy.data.objects.remove(rig, do_unlink=True)

    # Ground lowest vertex to Z = 0.
    bpy.context.view_layer.update()
    min_z = min(v.co.z for v in mesh_obj.data.vertices)
    for v in mesh_obj.data.vertices:
        v.co.z -= min_z
    mesh_obj.data.update()
    return -min_z


def make_mat(name: str, color, roughness: float, specular: float = 0.5):
    mat = bpy.data.materials.new(name=name)
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = color
        bsdf.inputs["Roughness"].default_value = roughness
        if "Specular IOR Level" in bsdf.inputs:
            bsdf.inputs["Specular IOR Level"].default_value = specular
    return mat


def measure_helper_eyes(mesh_obj):
    eyes = []
    for gname in ("helper-l-eye", "helper-r-eye"):
        vg = mesh_obj.vertex_groups.get(gname)
        if not vg:
            continue
        verts = [
            v.co.copy()
            for v in mesh_obj.data.vertices
            if any(g.group == vg.index and g.weight > 0.5 for g in v.groups)
        ]
        if not verts:
            continue
        center = sum(verts, Vector()) / len(verts)
        radius = sum((v - center).length for v in verts) / len(verts)
        eyes.append((gname, center, radius))
    return eyes


def decimate_mesh(mesh_obj, target_tris: int):
    cur_tris = sum(len(p.vertices) - 2 for p in mesh_obj.data.polygons)
    if cur_tris <= target_tris:
        return
    bpy.ops.object.select_all(action="DESELECT")
    mesh_obj.select_set(True)
    bpy.context.view_layer.objects.active = mesh_obj
    dec = mesh_obj.modifiers.new(name="Decimate", type="DECIMATE")
    dec.decimate_type = "COLLAPSE"
    dec.ratio = max(0.08, target_tris / cur_tris)
    dec.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier=dec.name)


def add_eyes_and_eyebrows(mesh_obj, eyes, iris_color, brow_color, z_shift: float):
    mesh = mesh_obj.data
    mat_sclera = len(mesh.materials)
    mesh.materials.append(make_mat("sclera", (0.92, 0.90, 0.87, 1.0), 0.18, 0.7))
    mat_iris = len(mesh.materials)
    mesh.materials.append(make_mat("iris", iris_color, 0.15, 0.8))
    mat_pupil = len(mesh.materials)
    mesh.materials.append(make_mat("pupil", (0.02, 0.02, 0.025, 1.0), 0.10, 0.85))
    mat_brows = len(mesh.materials)
    mesh.materials.append(make_mat("brows", brow_color, 0.82, 0.25))

    bm = bmesh.new()
    bm.from_mesh(mesh)

    rot_forward = Matrix.Rotation(math.radians(-90.0), 4, "X")
    for _, raw_center, radius in eyes:
        center = Vector((raw_center.x, raw_center.y, raw_center.z + z_shift))
        r = radius * 0.94
        ret = bmesh.ops.create_uvsphere(
            bm,
            u_segments=16,
            v_segments=10,
            radius=r,
            matrix=Matrix.Translation(center) @ rot_forward,
        )
        sphere_verts = set(ret["verts"])
        for f in bm.faces:
            if all(v in sphere_verts for v in f.verts):
                d = (f.calc_center_median() - center).normalized()
                front = -d.y
                if front > 0.955:
                    f.material_index = mat_pupil
                elif front > 0.835:
                    f.material_index = mat_iris
                else:
                    f.material_index = mat_sclera
                f.smooth = True

    for gname, raw_center, radius in eyes:
        side = 1.0 if "l-eye" in gname else -1.0
        center = Vector((raw_center.x, raw_center.y, raw_center.z + z_shift))
        samples = 7
        upper_row, lower_row = [], []
        for i in range(samples):
            t = i / (samples - 1)
            x = center.x + side * ((-0.85 + 1.95 * t) * radius)
            arch = math.sin(t * math.pi) * 0.34 * radius
            z_mid = center.z + radius * (1.28 + 0.14 * t) + arch
            half_h = radius * (0.22 - 0.10 * t)
            probe_top = Vector((x, center.y - radius * 1.4, z_mid + half_h))
            probe_bot = Vector((x, center.y - radius * 1.4, z_mid - half_h))
            ok_t, loc_t, norm_t, _ = mesh_obj.closest_point_on_mesh(probe_top)
            ok_b, loc_b, norm_b, _ = mesh_obj.closest_point_on_mesh(probe_bot)
            upper_row.append(bm.verts.new((loc_t + norm_t * 0.0022) if ok_t else probe_top))
            lower_row.append(bm.verts.new((loc_b + norm_b * 0.0022) if ok_b else probe_bot))

        for i in range(samples - 1):
            verts = (
                (lower_row[i], lower_row[i + 1], upper_row[i + 1], upper_row[i])
                if side > 0
                else (lower_row[i + 1], lower_row[i], upper_row[i], upper_row[i + 1])
            )
            f = bm.faces.new(verts)
            f.material_index = mat_brows
            f.smooth = True

    bm.to_mesh(mesh)
    bm.free()


def build_human(spec: dict):
    name = spec["name"]
    bpy.ops.wm.read_factory_settings(use_empty=True)

    macro = TargetService.get_default_macro_info_dict()
    macro.update(spec["macro"])

    basemesh = HumanService.create_human(
        mask_helpers=True,
        detailed_helpers=True,
        extra_vertex_groups=False,
        feet_on_ground=False,
        scale=0.1,
        macro_detail_dict=macro,
    )
    basemesh.name = name
    rig = HumanService.add_builtin_rig(basemesh, "mixamo_unity", import_weights=True)

    bpy.context.view_layer.objects.active = basemesh
    bpy.ops.object.shape_key_remove(all=True, apply_mix=True)
    eyes = measure_helper_eyes(basemesh)
    for mod in list(basemesh.modifiers):
        if mod.type == "MASK":
            bpy.ops.object.modifier_apply(modifier=mod.name)

    z_shift = bake_tpose_and_remove_rig(rig, basemesh)
    basemesh.vertex_groups.clear()
    return basemesh, eyes, z_shift


def export_obj(spec):
    name = spec["name"]
    basemesh, eyes, z_shift = build_human(spec)
    decimate_mesh(basemesh, spec["target_tris"])

    basemesh.data.materials.clear()
    basemesh.data.materials.append(make_mat("body", spec["skin_color"], 0.65))
    add_eyes_and_eyebrows(basemesh, eyes, spec["iris_color"], spec["brow_color"], z_shift)

    for poly in basemesh.data.polygons:
        poly.use_smooth = True

    tris = sum(len(p.vertices) - 2 for p in basemesh.data.polygons)
    zs = [v.co.z for v in basemesh.data.vertices]
    print(f"Built {name}: verts={len(basemesh.data.vertices)} tris={tris} height={max(zs)-min(zs):.3f}m")

    INBOX_DIR.mkdir(parents=True, exist_ok=True)
    obj_out = INBOX_DIR / f"{name}.obj"
    bpy.ops.object.select_all(action="DESELECT")
    basemesh.select_set(True)
    bpy.ops.wm.obj_export(
        filepath=str(obj_out),
        export_selected_objects=True,
        export_uv=True,
        export_normals=True,
        export_materials=True,
        export_triangulated_mesh=True,
    )
    print(f"wrote {obj_out.relative_to(REPO_ROOT)} ({obj_out.stat().st_size / 1024:.1f} KB)")


def narrow_shoulders(body, inset):
    """Translate the arm chains without rotating Mixamo's local rest axes."""
    rig = body.find_armature()
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    for side in ("Left", "Right"):
        arm = rig.data.edit_bones[f"mixamorig:{side}Arm"]
        shoulder = arm.parent
        offset = Vector((-math.copysign(inset, arm.head.x), 0, 0))
        arm.use_connect = False
        chain = [(bone, bone.head + offset, bone.tail + offset) for bone in [arm, *arm.children_recursive]]
        for bone, head, tail in chain:
            bone.head, bone.tail = head, tail
        shoulder.length *= (arm.head.x - shoulder.head.x) / (shoulder.tail.x - shoulder.head.x)
    bpy.ops.object.mode_set(mode="OBJECT")

    for vertex in body.data.vertices:
        pos = vertex.co
        lateral = max(0, min(1, (abs(pos.x) - .055) / .13))
        height = max(0, min(1, (pos.z - 1.26) / .11, (1.50 - pos.z) / .04))
        pos.x -= math.copysign(inset, pos.x) * lateral * height * height * (3 - 2 * height)


def build_athletic():
    from outfit_lib import export_overlay_glb, shape_transfer

    def sample(spec):
        mesh = build_human(spec)[0].data
        return [vert.co.copy() for vert in mesh.vertices], [tuple(face.vertices) for face in mesh.polygons]

    reference, topology = sample(SPECS[0])
    target, faces = sample(ATHLETIC)
    if faces != topology:
        raise ValueError("MPFB T-pose topology changed before decimation")
    for pos in target:
        waist = math.exp(-((pos.z - 1.135) / .092) ** 2)
        hip = math.exp(-((pos.z - .91) / .115) ** 2)
        pos.x *= 1 - .115 * waist + .09 * hip
        pos.y += (pos.y + .045) * (.08 * hip - .08 * waist)
        pos.z += .012 * math.exp(-((pos.z - 1.29) / .065) ** 2) * max(0, min(1, (-pos.y - .07) / .08))

    name = ATHLETIC["name"]
    folder = Path("mesh") / f"unit.{name}"
    source = REPO_ROOT / "assets" / "mesh" / "unit.human-female" / "unit.human-female.mesh.blend"
    bpy.ops.wm.open_mainfile(filepath=str(source))
    body = bpy.data.objects["human-female"]
    body.name = name
    body.data.name = name
    displacement = shape_transfer(reference, target)
    for vertex in body.data.vertices:
        pos = vertex.co
        influence = min(1, (pos.z - .55) / .2, (1.48 - pos.z) / .10, (.36 - abs(pos.x)) / .16)
        if influence > 0:
            vertex.co += displacement(pos) * influence
    narrow_shoulders(body, .03)
    body.data.update()
    (REPO_ROOT / "assets" / folder).mkdir(parents=True, exist_ok=True)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(REPO_ROOT / "assets" / folder / f"unit.{name}.mesh.blend"))
    print(export_overlay_glb(REPO_ROOT / "www" / folder / f"unit.{name}.mesh.glb", bpy.data.objects["Armature"], [body]))


def main():
    parser = argparse.ArgumentParser()
    specs = {spec["name"]: spec for spec in [*SPECS, ATHLETIC]}
    parser.add_argument("--archetype", choices=specs)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
    if args.archetype == ATHLETIC["name"]:
        sys.path.insert(0, str(Path(__file__).parent))
        build_athletic()
    else:
        for spec in [specs[args.archetype]] if args.archetype else SPECS:
            export_obj(spec)


if __name__ == "__main__":
    main()