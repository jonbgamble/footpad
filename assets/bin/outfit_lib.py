"""Reusable headless-Blender helpers for generating skinned Mixamo outfit overlays.

Imported by outfit generator scripts under assets/bin/ (e.g. generate-scout-corset.py).
Provides procedural grayscale swatch generation, BVH surface queries, anatomical
body-shell extraction, weight transfer, hardware builders, glTF export, and
studio EEVEE verification renders.
"""

from __future__ import annotations

import math
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

FEMALE_ARCHETYPES = ("human-female", "human-female-athletic")


def shape_transfer(reference, target):
    """Interpolate paired T-pose displacements, retaining the receiving mesh's offsets and weights."""
    tree = KDTree(len(reference))
    for index, point in enumerate(reference):
        tree.insert(point, index)
    tree.balance()
    deltas = [end - start for start, end in zip(reference, target, strict=True)]

    def displacement(point):
        total = 0
        offset = Vector()
        for _, index, distance in tree.find_n(point, 8):
            weight = 1 / max(distance, .0001) ** 2
            offset += deltas[index] * weight
            total += weight
        return offset / total

    return displacement


def fit_fixed_parts(body, reference_path, parts):
    """Move authored profiles as a set. Body shells and target BVH hits already fit."""
    with bpy.data.libraries.load(str(reference_path)) as (source, loaded):
        loaded.meshes = ["human-female"]
    reference = loaded.meshes[0]
    try:
        if reference is None or len(reference.vertices) != len(body.data.vertices) or any(
            tuple(left.vertices) != tuple(right.vertices)
            for left, right in zip(reference.polygons, body.data.polygons, strict=True)
        ):
            raise ValueError("Profile fitting requires matching reference topology")
        displacement = shape_transfer([vert.co for vert in reference.vertices], [vert.co for vert in body.data.vertices])
        for part in parts:
            for vertex in part.data.vertices:
                vertex.co += displacement(vertex.co)
            part.data.update()
    finally:
        if reference is not None:
            bpy.data.meshes.remove(reference)


# ---------------------------------------------------------------------------
# Procedural Texture Helpers (numpy -> Blender Image -> .webp)
# ---------------------------------------------------------------------------

def hash_noise(h: int, w: int, scale: int, seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    gh = max(2, h // scale)
    gw = max(2, w // scale)
    grid = rng.random((gh, gw), dtype=np.float32)
    y = np.linspace(0, gh - 1, h, dtype=np.float32)
    x = np.linspace(0, gw - 1, w, dtype=np.float32)
    yi = np.clip(np.floor(y).astype(np.int32), 0, gh - 2)
    xi = np.clip(np.floor(x).astype(np.int32), 0, gw - 2)
    yf = (y - yi)[:, None]
    xf = (x - xi)[None, :]
    yf = yf * yf * (3.0 - 2.0 * yf)
    xf = xf * xf * (3.0 - 2.0 * xf)
    top = grid[yi[:, None], xi[None, :]] * (1.0 - xf) + grid[yi[:, None], xi[None, :] + 1] * xf
    bot = grid[yi[:, None] + 1, xi[None, :]] * (1.0 - xf) + grid[yi[:, None] + 1, xi[None, :] + 1] * xf
    return top * (1.0 - yf) + bot * yf


def fbm(h: int, w: int, seed: int, octaves=((64, 0.45), (32, 0.28), (16, 0.16), (8, 0.11))) -> np.ndarray:
    acc = np.zeros((h, w), dtype=np.float32)
    for idx, (sc, wt) in enumerate(octaves):
        acc += hash_noise(h, w, sc, seed + idx * 31) * wt
    return acc


def save_gray_webp(val: np.ndarray, path: Path, quality: int = 90) -> Path:
    rgb = np.repeat(np.clip(val, 0.0, 1.0)[..., None], 3, axis=2)
    h, w, _ = rgb.shape
    rgba = np.ones((h, w, 4), dtype=np.float32)
    rgba[:, :, :3] = rgb
    img = bpy.data.images.new(path.stem, width=w, height=h, alpha=False)
    img.pixels.foreach_set(rgba.ravel())
    img.filepath_raw = str(path)
    img.file_format = "WEBP"
    scene = bpy.context.scene
    old_fmt = scene.render.image_settings.file_format
    old_q = scene.render.image_settings.quality
    try:
        scene.render.image_settings.file_format = "WEBP"
        scene.render.image_settings.quality = quality
        img.save_render(str(path), scene=scene)
    finally:
        scene.render.image_settings.file_format = old_fmt
        scene.render.image_settings.quality = old_q
        bpy.data.images.remove(img)
    return path


def make_material(name: str, tex_path: Path, roughness: float, metallic: float = 0.0):
    mat = bpy.data.materials.new(name=name)
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    img_node = nt.nodes.new("ShaderNodeTexImage")
    img_node.image = bpy.data.images.load(str(tex_path), check_existing=True)
    nt.links.new(img_node.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    return mat


# ---------------------------------------------------------------------------
# Skeleton Landmarks & BVH Surface Queries
# ---------------------------------------------------------------------------

def get_landmarks(arm_obj) -> dict[str, Vector]:
    lm = {}
    for b in arm_obj.data.bones:
        lm[b.name] = arm_obj.matrix_world @ b.head_local
        lm[b.name + ".tail"] = arm_obj.matrix_world @ b.tail_local
    return lm


def ensure_object_mode():
    if bpy.context.object and bpy.context.object.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")


def make_bvh(obj, face_filter=None) -> BVHTree:
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.transform(obj.matrix_world)
    if face_filter is not None:
        to_del = [f for f in bm.faces if not face_filter(f.calc_center_median())]
        if to_del:
            bmesh.ops.delete(bm, geom=to_del, context="FACES")
    bvh = BVHTree.FromBMesh(bm)
    bm.free()
    return bvh


def raycast_front(bvh: BVHTree, x: float, z: float, offset: float = 0.0) -> tuple[Vector, Vector] | None:
    hit, norm, _, _ = bvh.ray_cast(Vector((x, -1.0, z)), Vector((0.0, 1.0, 0.0)), 2.0)
    if hit is None:
        return None
    if norm.y > 0:
        norm = -norm
    return hit + norm * offset, norm


def raycast_radial(
    bvh: BVHTree,
    center: Vector,
    angle: float,
    z: float,
    offset: float = 0.0,
    start_r: float = 0.28,
) -> tuple[Vector, Vector]:
    dx = math.cos(angle)
    dy = math.sin(angle)
    origin = Vector((center.x + dx * start_r, center.y + dy * start_r, z))
    direction = Vector((-dx, -dy, 0.0)).normalized()
    hit, norm, _, _ = bvh.ray_cast(origin, direction, start_r + 0.12)
    if hit is not None:
        if norm.dot(direction) > 0:
            norm = -norm
        return hit + norm * offset, norm
    loc, norm, _, _ = bvh.find_nearest(Vector((center.x + dx * 0.09, center.y + dy * 0.09, z)))
    if loc is not None:
        return loc + norm * offset, norm
    return Vector((center.x + dx * 0.09, center.y + dy * 0.09, z)), Vector((dx, dy, 0.0))


# ---------------------------------------------------------------------------
# Modifiers, UVs, Weight Transfer & Shell Extraction
# ---------------------------------------------------------------------------

def apply_solidify(obj, thickness: float, offset: float = 1.0):
    """Apply Solidify cleanly BEFORE the Armature modifier so vertex weights stay intact."""
    ensure_object_mode()
    arm_mod = obj.modifiers.get("Armature")
    if arm_mod:
        obj.modifiers.remove(arm_mod)
    mod = obj.modifiers.new(name="Solidify", type="SOLIDIFY")
    mod.thickness = thickness
    mod.offset = offset
    mod.use_rim = True
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=mod.name)


def attach_armature(obj, arm_obj):
    obj.parent = arm_obj
    arm_mod = obj.modifiers.get("Armature") or obj.modifiers.new(name="Armature", type="ARMATURE")
    arm_mod.object = arm_obj


def assign_uvs(obj, mode: str = "cyl"):
    mesh = obj.data
    if not mesh.uv_layers:
        mesh.uv_layers.new(name="UVMap")
    uv_layer = mesh.uv_layers[0]
    coords = [v.co for v in mesh.vertices]
    if not coords:
        return
    zs = [c.z for c in coords]
    z_min, z_max = min(zs), max(zs)
    z_span = max(z_max - z_min, 1e-4)
    xs = [c.x for c in coords]
    ys = [c.y for c in coords]
    cx = (min(xs) + max(xs)) * 0.5
    cy = (min(ys) + max(ys)) * 0.5
    x_span = max(max(xs) - min(xs), 1e-4)
    for poly in mesh.polygons:
        for li in poly.loop_indices:
            v = mesh.vertices[mesh.loops[li].vertex_index].co
            if mode == "arm":
                # Mixamo T-pose arms extend along ±X: U along length, V around (Y, Z).
                u = abs(v.x) * 2.4
                z_mid = (z_min + z_max) * 0.5
                w = (math.atan2(v.y - cy, v.z - z_mid) / (2.0 * math.pi) + 0.5) * 1.25
            elif mode == "planar_y":
                u = (v.x - min(xs)) / x_span
                w = (v.z - z_min) / z_span
            else:
                u = (math.atan2(v.y - cy, v.x - cx) / (2.0 * math.pi) + 0.5) * 2.0
                w = (v.z - z_min) / z_span * 2.0
            uv_layer.data[li].uv = (u, w)


def extract_body_shell(
    body_obj,
    arm_obj,
    name: str,
    face_pred,
    offset: float,
    solidify: float,
    mat,
    smooth_iters: int = 3,
    uv_mode: str = "cyl",
    post_deform=None,
):
    """Extract an anatomical shell from the rigged base body, preserving Mixamo weights."""
    ensure_object_mode()
    src = body_obj.copy()
    src.data = body_obj.data.copy()
    src.name = name
    bpy.context.collection.objects.link(src)
    src.data.materials.clear()
    src.data.materials.append(mat)

    bm = bmesh.new()
    bm.from_mesh(src.data)
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()

    to_del = [f for f in bm.faces if not face_pred(f.calc_center_median(), f.normal, f)]
    bmesh.ops.delete(bm, geom=to_del, context="FACES")

    orphan = [v for v in bm.verts if not v.link_faces]
    if orphan:
        bmesh.ops.delete(bm, geom=orphan, context="VERTS")

    if len(bm.faces) == 0:
        bm.free()
        bpy.data.objects.remove(src, do_unlink=True)
        return None

    if post_deform is not None:
        for v in bm.verts:
            post_deform(v)

    bm.normal_update()
    for v in bm.verts:
        v.co += v.normal * offset

    for i in range(smooth_iters):
        factor = 0.35 if i == 0 else 0.25
        bmesh.ops.smooth_vert(bm, verts=list(bm.verts), factor=factor, use_axis_x=True, use_axis_y=True, use_axis_z=True)

    bm.normal_update()
    bm.to_mesh(src.data)
    bm.free()
    src.data.update()

    for p in src.data.polygons:
        p.use_smooth = True

    assign_uvs(src, mode=uv_mode)
    if solidify > 0.0:
        apply_solidify(src, solidify, offset=1.0)
    attach_armature(src, arm_obj)
    return src


def transfer_weights_from_body(target_obj, body_obj, arm_obj):
    ensure_object_mode()
    for vg in body_obj.vertex_groups:
        if vg.name not in target_obj.vertex_groups:
            target_obj.vertex_groups.new(name=vg.name)

    mod = target_obj.modifiers.new(name="WeightTransfer", type="DATA_TRANSFER")
    mod.object = body_obj
    mod.use_vert_data = True
    mod.data_types_verts = {"VGROUP_WEIGHTS"}
    mod.vert_mapping = "POLYINTERP_NEAREST"
    bpy.context.view_layer.objects.active = target_obj
    bpy.ops.object.modifier_apply(modifier=mod.name)
    attach_armature(target_obj, arm_obj)


def make_mesh_object(name: str, bm: bmesh.types.BMesh, mat, uv_mode: str = "cyl"):
    mesh = bpy.data.meshes.new(name)
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    for p in mesh.polygons:
        p.use_smooth = True
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    assign_uvs(obj, mode=uv_mode)
    return obj


# ---------------------------------------------------------------------------
# Hardware & Strap Builders
# ---------------------------------------------------------------------------

def add_fitted_strap(
    bm: bmesh.types.BMesh,
    bvh: BVHTree,
    center: Vector,
    z_base: float,
    height: float,
    offset: float,
    thickness: float,
    tilt_y: float = 0.0,
    tilt_x: float = 0.0,
    segs: int = 32,
):
    """Build a strap/belt whose outer surface and rims hug the body BVH (inner wall omitted)."""
    ring_in_bot, ring_in_top, ring_out_bot, ring_out_top = [], [], [], []
    for i in range(segs):
        a = (i / segs) * math.pi * 2.0
        z = z_base + math.sin(tilt_x) * math.sin(a) * 0.12 - math.sin(tilt_y) * math.cos(a) * 0.15
        pt_b, n_b = raycast_radial(bvh, center, a, z - height * 0.5, offset, start_r=0.30)
        pt_t, n_t = raycast_radial(bvh, center, a, z + height * 0.5, offset, start_r=0.30)
        ring_in_bot.append(bm.verts.new(pt_b))
        ring_in_top.append(bm.verts.new(pt_t))
        ring_out_bot.append(bm.verts.new(pt_b + n_b * thickness))
        ring_out_top.append(bm.verts.new(pt_t + n_t * thickness))
    for i in range(segs):
        j = (i + 1) % segs
        bm.faces.new((ring_out_bot[i], ring_out_bot[j], ring_out_top[j], ring_out_top[i]))
        bm.faces.new((ring_out_top[i], ring_out_top[j], ring_in_top[j], ring_in_top[i]))
        bm.faces.new((ring_in_bot[i], ring_in_bot[j], ring_out_bot[j], ring_out_bot[i]))


def add_rivet(bm: bmesh.types.BMesh, pos: Vector, normal: Vector, radius: float = 0.0055, height: float = 0.0045):
    """Low-profile 6-sided stud cap (6 tris, no hidden backface)."""
    rot = normal.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
    mat = Matrix.Translation(pos) @ rot
    base = [
        bm.verts.new(mat @ Vector((math.cos(i * math.tau / 6) * radius, math.sin(i * math.tau / 6) * radius, -height * 0.25)))
        for i in range(6)
    ]
    tip = bm.verts.new(mat @ Vector((0.0, 0.0, height)))
    for i in range(6):
        bm.faces.new((base[i], base[(i + 1) % 6], tip))


def add_buckle(
    bm: bmesh.types.BMesh,
    pos: Vector,
    normal: Vector,
    width: float = 0.048,
    height: float = 0.042,
    bar: float = 0.007,
    depth: float = 0.008,
):
    rot = normal.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
    mat = Matrix.Translation(pos) @ rot
    parts = [
        (Vector((0, height * 0.5 - bar * 0.5, 0)), Vector((width, bar, depth))),
        (Vector((0, -height * 0.5 + bar * 0.5, 0)), Vector((width, bar, depth))),
        (Vector((-width * 0.5 + bar * 0.5, 0, 0)), Vector((bar, height, depth))),
        (Vector((width * 0.5 - bar * 0.5, 0, 0)), Vector((bar, height, depth))),
        (Vector((0, 0, depth * 0.2)), Vector((bar * 0.65, height * 0.85, depth * 0.6))),
    ]
    for offset, size in parts:
        scale_m = Matrix.Diagonal((size.x, size.y, size.z, 1.0))
        bmesh.ops.create_cube(bm, size=1.0, matrix=mat @ Matrix.Translation(offset) @ scale_m)


# ---------------------------------------------------------------------------
# Export & Studio Verification Renders
# ---------------------------------------------------------------------------

def export_overlay_glb(glb_out: Path, arm_obj, parts: list[bpy.types.Object]) -> tuple[int, int]:
    glb_out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    arm_obj.select_set(True)
    for p in parts:
        p.select_set(True)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.export_scene.gltf(
        filepath=str(glb_out),
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=False,
        export_skins=True,
        export_materials="EXPORT",
        export_image_format="NONE",  # external .webp textures assigned via AppearanceCatalog
        export_animations=False,
        export_cameras=False,
        export_lights=False,
    )
    total_tris = sum(sum(len(poly.vertices) - 2 for poly in p.data.polygons) for p in parts)
    return len(parts), total_tris


def render_verification(render_dir: Path, prefix: str = "female"):
    render_dir.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 768
    scene.render.resolution_y = 1024
    scene.render.film_transparent = False
    world = scene.world or bpy.data.worlds.new("World")
    scene.world = world
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.16, 0.17, 0.19, 1.0)
        bg.inputs["Strength"].default_value = 0.9

    temp_objs: list[bpy.types.Object] = []
    try:
        for name, loc, energy, size in (
            ("KeyLight", (2.2, -2.8, 2.6), 280.0, 2.0),
            ("FillLight", (-2.6, -2.0, 1.8), 110.0, 2.5),
            ("RimLight", (0.2, 2.6, 2.2), 200.0, 2.0),
        ):
            ld = bpy.data.lights.new(name, type="AREA")
            ld.energy = energy
            ld.size = size
            lo = bpy.data.objects.new(name, ld)
            bpy.context.collection.objects.link(lo)
            lo.location = loc
            lo.rotation_euler = (Vector((0, 0, 1.0)) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
            temp_objs.append(lo)

        cam_data = bpy.data.cameras.new("VerifyCam")
        cam_obj = bpy.data.objects.new("VerifyCam", cam_data)
        bpy.context.collection.objects.link(cam_obj)
        scene.camera = cam_obj
        temp_objs.append(cam_obj)

        shots = (
            ("front", (0.0, -3.1, 0.95), (0.0, 0.0, 0.92), 50.0),
            ("portrait", (0.45, -1.35, 1.48), (0.0, -0.02, 1.40), 58.0),
            ("threequarter", (1.6, -2.6, 1.15), (0.0, 0.0, 0.92), 50.0),
            ("back", (0.0, 3.0, 0.98), (0.0, 0.0, 0.92), 50.0),
        )
        for shot_name, loc, tgt, lens in shots:
            cam_data.lens = lens
            cam_obj.location = loc
            cam_obj.rotation_euler = (Vector(tgt) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
            out = render_dir / f"{prefix}-{shot_name}.png"
            scene.render.filepath = str(out)
            bpy.ops.render.render(write_still=True)
            print(f"Rendered: {out}")
    finally:
        for obj in temp_objs:
            if obj.name in bpy.data.objects:
                bpy.data.objects.remove(obj, do_unlink=True)
