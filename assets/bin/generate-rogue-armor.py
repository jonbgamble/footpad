"""Generate the Rogue Leather armor set as a skinned Mixamo overlay mesh
for Footpad's base human-female model.

Uses BVHTree surface raycasting on the canonical Mixamo body mesh so every
layered panel, strap, belt, buckle, grommet, lace, and rivet hugs the exact
anatomical curvature.

Produces:
  www/tex/unit.rogue-leather-*.tex.webp          (procedural albedo textures)
  www/mesh/unit.rogue-leather-f.mesh.glb         (skinned overlay, female)
  assets/mesh/unit.rogue-leather-f.mesh.blend    (editable source blend)

Optional:
  --render-dir <dir>   Render front/3-4/back/portrait PNG checks.

Run via:
  blender --background --python assets/bin/generate-rogue-armor.py
"""

from __future__ import annotations

import argparse
import math
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector
from mathutils.bvhtree import BVHTree

REPO_ROOT = Path(__file__).resolve().parents[2]
MESH_SRC_DIR = REPO_ROOT / "assets" / "mesh"
OUT_MESH_DIR = REPO_ROOT / "www" / "mesh"
OUT_TEX_DIR = REPO_ROOT / "www" / "tex"

FEMALE_CFG = {
    "src_blend": MESH_SRC_DIR / "unit.human-female.mesh.blend",
    "body_obj": "human-f",
    "out_stem": "unit.rogue-leather-f.mesh",
    "collar_flare": 1.12,
    "pauldron_scale": 1.0,
}


# ---------------------------------------------------------------------------
# Procedural Texture Generation (numpy -> Blender Image -> .webp)
# ---------------------------------------------------------------------------

def _hash_noise(h: int, w: int, scale: int, seed: int) -> np.ndarray:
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
    # Smoothstep interpolation
    yf = yf * yf * (3.0 - 2.0 * yf)
    xf = xf * xf * (3.0 - 2.0 * xf)
    c00 = grid[yi[:, None], xi[None, :]]
    c10 = grid[yi[:, None], xi[None, :] + 1]
    c01 = grid[yi[:, None] + 1, xi[None, :]]
    c11 = grid[yi[:, None] + 1, xi[None, :] + 1]
    top = c00 * (1.0 - xf) + c10 * xf
    bot = c01 * (1.0 - xf) + c11 * xf
    return top * (1.0 - yf) + bot * yf


def _fbm(h: int, w: int, seed: int, octaves=((64, 0.45), (32, 0.28), (16, 0.16), (8, 0.11))) -> np.ndarray:
    acc = np.zeros((h, w), dtype=np.float32)
    for idx, (sc, wt) in enumerate(octaves):
        acc += _hash_noise(h, w, sc, seed + idx * 31) * wt
    return acc


def _save_webp(rgb: np.ndarray, path: Path, quality: int = 90):
    h, w, _ = rgb.shape
    rgba = np.ones((h, w, 4), dtype=np.float32)
    rgba[:, :, :3] = np.clip(rgb, 0.0, 1.0)
    img = bpy.data.images.new(path.stem, width=w, height=h, alpha=False)
    img.pixels.foreach_set(rgba.ravel())
    img.filepath_raw = str(path)
    img.file_format = "WEBP"
    scene = bpy.context.scene
    old_fmt = scene.render.image_settings.file_format
    old_q = scene.render.image_settings.quality
    scene.render.image_settings.file_format = "WEBP"
    scene.render.image_settings.quality = quality
    img.save_render(str(path), scene=scene)
    scene.render.image_settings.file_format = old_fmt
    scene.render.image_settings.quality = old_q
    bpy.data.images.remove(img)


def generate_textures(tex_dir: Path) -> dict[str, Path]:
    tex_dir.mkdir(parents=True, exist_ok=True)
    paths: dict[str, Path] = {}
    sz = 512

    # 1. Warm tan/ochre worn leather (pauldrons, collar, knee cops, boot cuffs)
    n1 = _fbm(sz, sz, seed=101)
    grain = _hash_noise(sz, sz, 4, seed=102)
    base = np.array([0.56, 0.37, 0.21], dtype=np.float32)
    dark = np.array([0.31, 0.19, 0.10], dtype=np.float32)
    t = np.clip((n1 - 0.35) * 1.4, 0.0, 1.0)[..., None]
    tan = dark * (1.0 - t) + base * t
    tan *= (0.88 + 0.20 * grain)[..., None]
    # Subtle edge/seam darkening stripe pattern near border V
    v = np.linspace(0, 1, sz, dtype=np.float32)[:, None]
    edge = np.clip(np.minimum(v, 1.0 - v) * 16.0, 0.0, 1.0)[..., None]
    tan *= (0.72 + 0.28 * edge)
    p = tex_dir / "unit.rogue-leather-tan.tex.webp"
    _save_webp(tan, p)
    paths["rogue_leather_tan"] = p

    # 2. Dark espresso-brown leather (boots, bracers, belt, waist straps)
    n2 = _fbm(sz, sz, seed=201)
    g2 = _hash_noise(sz, sz, 3, seed=202)
    b_lo = np.array([0.19, 0.125, 0.085], dtype=np.float32)
    b_hi = np.array([0.36, 0.235, 0.15], dtype=np.float32)
    t2 = np.clip((n2 - 0.25) * 1.3, 0.0, 1.0)[..., None]
    dk = b_lo * (1.0 - t2) + b_hi * t2
    dk *= (0.88 + 0.22 * g2)[..., None]
    p = tex_dir / "unit.rogue-leather-dark.tex.webp"
    _save_webp(dk, p)
    paths["rogue_leather_dark"] = p

    # 3. Corset dark charcoal woven/pebbled leather
    n3 = _fbm(sz, sz, seed=301)
    yy, xx = np.mgrid[0:sz, 0:sz].astype(np.float32)
    weave = 0.5 + 0.5 * np.sin((xx + yy) * 0.55) * np.sin((xx - yy) * 0.55)
    c_lo = np.array([0.13, 0.12, 0.12], dtype=np.float32)
    c_hi = np.array([0.27, 0.245, 0.23], dtype=np.float32)
    t3 = np.clip(n3 * 0.65 + weave * 0.35, 0.0, 1.0)[..., None]
    corset = c_lo * (1.0 - t3) + c_hi * t3
    p = tex_dir / "unit.rogue-leather-corset.tex.webp"
    _save_webp(corset, p)
    paths["rogue_corset"] = p

    # 4. Uniform lighter charcoal woven linen (sleeves & upper chest shirt peek, no stripes)
    linen_lo = np.array([0.27, 0.26, 0.265], dtype=np.float32)
    linen_hi = np.array([0.42, 0.405, 0.41], dtype=np.float32)
    n4 = _fbm(sz, sz, seed=401)
    linen_weave = 0.90 + 0.14 * (np.sin(xx * 1.15) * 0.5 + np.sin(yy * 1.15) * 0.5)
    t4 = np.clip(n4 * 0.8 + 0.1, 0.0, 1.0)[..., None]
    sleeve = (linen_lo * (1.0 - t4) + linen_hi * t4) * linen_weave[..., None]
    p = tex_dir / "unit.rogue-leather-sleeve.tex.webp"
    _save_webp(sleeve, p)
    paths["rogue_sleeve"] = p

    # 5. Charcoal ribbed trousers
    n5 = _fbm(sz, sz, seed=501)
    rib = 0.5 + 0.5 * np.sin(xx * 0.85)
    tr_lo = np.array([0.14, 0.14, 0.16], dtype=np.float32)
    tr_hi = np.array([0.28, 0.28, 0.31], dtype=np.float32)
    t5 = np.clip(n5 * 0.65 + rib * 0.25, 0.0, 1.0)[..., None]
    trousers = tr_lo * (1.0 - t5) + tr_hi * t5
    p = tex_dir / "unit.rogue-leather-trousers.tex.webp"
    _save_webp(trousers, p)
    paths["rogue_trousers"] = p

    # 6. Brushed steel/silver metal (rivets, buckles, grommets)
    n6 = _fbm(sz, sz, seed=601, octaves=((32, 0.5), (8, 0.3), (4, 0.2)))
    metal = np.array([0.74, 0.73, 0.70], dtype=np.float32)[None, None, :] * (0.80 + 0.28 * n6)[..., None]
    p = tex_dir / "unit.rogue-leather-metal.tex.webp"
    _save_webp(metal, p)
    paths["rogue_metal"] = p

    # 7. Warm golden-brown lacing cord
    n7 = _fbm(sz, sz, seed=701)
    lace = np.array([0.52, 0.32, 0.15], dtype=np.float32)[None, None, :] * (0.82 + 0.30 * n7)[..., None]
    p = tex_dir / "unit.rogue-leather-lace.tex.webp"
    _save_webp(lace, p)
    paths["rogue_lace"] = p

    return paths


def make_material(name: str, tex_path: Path, roughness: float, metallic: float = 0.0):
    mat = bpy.data.materials.new(name=name)
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    img_node = nt.nodes.new("ShaderNodeTexImage")
    img = bpy.data.images.load(str(tex_path), check_existing=True)
    img_node.image = img
    nt.links.new(img_node.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    return mat


# ---------------------------------------------------------------------------
# Skeleton Landmarks, BVH Queries & Geometry Helpers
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


def raycast_radial(bvh: BVHTree, center: Vector, angle: float, z: float, offset: float = 0.0, start_r: float = 0.28) -> tuple[Vector, Vector]:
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
    ring_in_bot = []
    ring_in_top = []
    ring_out_bot = []
    ring_out_top = []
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


def build_uv_planar_cyl(obj, mode: str = "cyl"):
    """Assign clean deterministic UVs to an armor shell mesh."""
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
                # Arms run along ±X in T-pose: wrap V around circumference (Y, Z) and U along arm length (X).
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
    """Extract a clean anatomical shell directly from the rigged base body mesh.
    Preserves exact Mixamo vertex groups so skinning works automatically.
    """
    ensure_object_mode()
    src = body_obj.copy()
    src.data = body_obj.data.copy()
    src.name = name
    bpy.context.collection.objects.link(src)

    # Clear materials and assign target material.
    src.data.materials.clear()
    src.data.materials.append(mat)

    bm = bmesh.new()
    bm.from_mesh(src.data)
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()

    to_del = []
    for f in bm.faces:
        center = f.calc_center_median()
        normal = f.normal
        if not face_pred(center, normal, f):
            to_del.append(f)
    bmesh.ops.delete(bm, geom=to_del, context="FACES")

    # Remove orphaned verts.
    orphan = [v for v in bm.verts if not v.link_faces]
    if orphan:
        bmesh.ops.delete(bm, geom=orphan, context="VERTS")

    if len(bm.faces) == 0:
        bm.free()
        bpy.data.objects.remove(src, do_unlink=True)
        return None

    # Optional anatomical offset/deform before smoothing.
    if post_deform is not None:
        for v in bm.verts:
            post_deform(v)

    bm.normal_update()
    # Inflate along smooth vertex normals so shell clears skin cleanly.
    for v in bm.verts:
        v.co += v.normal * offset

    # Smooth shell slightly to remove jagged low-poly body ridges.
    if smooth_iters > 0:
        bmesh.ops.smooth_vert(bm, verts=list(bm.verts), factor=0.35, use_axis_x=True, use_axis_y=True, use_axis_z=True)
        for _ in range(smooth_iters - 1):
            bmesh.ops.smooth_vert(bm, verts=list(bm.verts), factor=0.25, use_axis_x=True, use_axis_y=True, use_axis_z=True)

    # Ensure minimum clearance along outward normal after smoothing.
    bm.normal_update()
    bm.to_mesh(src.data)
    bm.free()
    src.data.update()

    # Smooth shading for clean silhouette.
    for p in src.data.polygons:
        p.use_smooth = True

    build_uv_planar_cyl(src, mode=uv_mode)

    if solidify > 0.0:
        apply_solidify(src, solidify, offset=1.0)
    attach_armature(src, arm_obj)

    return src


def transfer_weights_from_body(target_obj, body_obj, arm_obj):
    """Copy Mixamo vertex weights from base body mesh onto rigid/sculpted armor parts."""
    ensure_object_mode()
    # Ensure vertex groups exist on target.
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

    target_obj.parent = arm_obj
    arm_mod = target_obj.modifiers.get("Armature") or target_obj.modifiers.new(name="Armature", type="ARMATURE")
    arm_mod.object = arm_obj


def set_single_bone_weight(obj, bone_name: str):
    obj.vertex_groups.clear()
    vg = obj.vertex_groups.new(name=bone_name)
    vg.add(list(range(len(obj.data.vertices))), 1.0, "REPLACE")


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
    build_uv_planar_cyl(obj, mode=uv_mode)
    return obj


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


def add_strap_ring(
    bm: bmesh.types.BMesh,
    center: Vector,
    rx: float,
    ry: float,
    height: float,
    thickness: float,
    tilt_x: float = 0.0,
    tilt_y: float = 0.0,
    segs: int = 36,
    front_y_bulge: float = 0.0,
):
    rot = Euler((tilt_x, tilt_y, 0.0), "XYZ").to_matrix().to_4x4()
    base_mat = Matrix.Translation(center) @ rot
    ring_in_bot = []
    ring_in_top = []
    ring_out_bot = []
    ring_out_top = []
    for i in range(segs):
        a = (i / segs) * math.pi * 2.0
        cx = math.cos(a)
        sy = math.sin(a)
        bulge = front_y_bulge * max(0.0, -sy) ** 2
        px = cx * rx
        py = sy * ry - bulge
        ox = cx * (rx + thickness)
        oy = sy * (ry + thickness) - bulge
        ring_in_bot.append(bm.verts.new(base_mat @ Vector((px, py, -height * 0.5))))
        ring_in_top.append(bm.verts.new(base_mat @ Vector((px, py, height * 0.5))))
        ring_out_bot.append(bm.verts.new(base_mat @ Vector((ox, oy, -height * 0.5))))
        ring_out_top.append(bm.verts.new(base_mat @ Vector((ox, oy, height * 0.5))))
    for i in range(segs):
        j = (i + 1) % segs
        bm.faces.new((ring_out_bot[i], ring_out_bot[j], ring_out_top[j], ring_out_top[i]))
        bm.faces.new((ring_in_bot[j], ring_in_bot[i], ring_in_top[i], ring_in_top[j]))
        bm.faces.new((ring_out_top[i], ring_out_top[j], ring_in_top[j], ring_in_top[i]))
        bm.faces.new((ring_in_bot[i], ring_in_bot[j], ring_out_bot[j], ring_out_bot[i]))


def add_buckle(bm: bmesh.types.BMesh, pos: Vector, normal: Vector, width: float = 0.048, height: float = 0.042, bar: float = 0.007, depth: float = 0.008):
    rot = normal.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
    mat = Matrix.Translation(pos) @ rot
    parts = [
        # top, bottom, left, right, tongue
        (Vector((0, height * 0.5 - bar * 0.5, 0)), Vector((width, bar, depth))),
        (Vector((0, -height * 0.5 + bar * 0.5, 0)), Vector((width, bar, depth))),
        (Vector((-width * 0.5 + bar * 0.5, 0, 0)), Vector((bar, height, depth))),
        (Vector((width * 0.5 - bar * 0.5, 0, 0)), Vector((bar, height, depth))),
        (Vector((0, 0, depth * 0.2)), Vector((bar * 0.65, height * 0.85, depth * 0.6))),
    ]
    for offset, size in parts:
        scale_m = Matrix.Diagonal((size.x, size.y, size.z, 1.0))
        bmesh.ops.create_cube(bm, size=1.0, matrix=mat @ Matrix.Translation(offset) @ scale_m)


def sample_body_cross_section(body_obj, z: float, z_band: float = 0.024):
    """Measure horizontal center and radii (rx, ry) of torso/legs at height z."""
    pts = [v.co for v in body_obj.data.vertices if abs(v.co.z - z) <= z_band and abs(v.co.x) < 0.23]
    if not pts:
        return Vector((0, 0, z)), 0.14, 0.10
    xs = [p.x for p in pts]
    ys = [p.y for p in pts]
    cx = (min(xs) + max(xs)) * 0.5
    cy = (min(ys) + max(ys)) * 0.5
    rx = (max(xs) - min(xs)) * 0.5
    ry = (max(ys) - min(ys)) * 0.5
    return Vector((cx, cy, z)), rx, ry


def sample_front_y(body_obj, x: float, z: float, x_band: float = 0.032, z_band: float = 0.028) -> float:
    """Return the most-forward (minimum Y) surface point near (x, z)."""
    pts = [v.co.y for v in body_obj.data.vertices if abs(v.co.x - x) <= x_band and abs(v.co.z - z) <= z_band]
    if pts:
        return min(pts)
    return -0.10


# ---------------------------------------------------------------------------
# Armor Piece Builders
# ---------------------------------------------------------------------------

def build_rogue_armor(tex_paths: dict[str, Path], render_dir: Path | None = None):
    cfg = FEMALE_CFG
    bpy.ops.wm.open_mainfile(filepath=str(cfg["src_blend"]))
    arm_obj = bpy.data.objects["Armature"]
    body_obj = bpy.data.objects[cfg["body_obj"]]
    lm = get_landmarks(arm_obj)
    body_bvh = make_bvh(body_obj)

    # Clear any stray actions so we work strictly in T-pose.
    for act in list(bpy.data.actions):
        bpy.data.actions.remove(act)
    if arm_obj.animation_data:
        arm_obj.animation_data_clear()

    # Materials
    mats = {
        "rogue_leather_tan": make_material("rogue_leather_tan", tex_paths["rogue_leather_tan"], roughness=0.58),
        "rogue_leather_dark": make_material("rogue_leather_dark", tex_paths["rogue_leather_dark"], roughness=0.52),
        "rogue_corset": make_material("rogue_corset", tex_paths["rogue_corset"], roughness=0.62),
        "rogue_sleeve": make_material("rogue_sleeve", tex_paths["rogue_sleeve"], roughness=0.82),
        "rogue_trousers": make_material("rogue_trousers", tex_paths["rogue_trousers"], roughness=0.68),
        "rogue_metal": make_material("rogue_metal", tex_paths["rogue_metal"], roughness=0.28, metallic=0.88),
        "rogue_lace": make_material("rogue_lace", tex_paths["rogue_lace"], roughness=0.72),
    }

    z_hips = lm["mixamorig:Hips"].z
    z_spine = lm["mixamorig:Spine"].z
    z_spine1 = lm["mixamorig:Spine1"].z
    z_spine2 = lm["mixamorig:Spine2"].z
    z_neck = lm["mixamorig:Neck"].z
    z_knee = lm["mixamorig:LeftLeg"].z
    z_ankle = lm["mixamorig:LeftFoot"].z
    x_sh_l = lm["mixamorig:LeftArm"].x
    x_elbow_l = lm["mixamorig:LeftForeArm"].x
    x_wrist_l = lm["mixamorig:LeftHand"].x

    parts: list[bpy.types.Object] = []

    # 1. Fitted charcoal trousers (single-sided outer shell; inner faces hidden inside body/boots)
    trousers = extract_body_shell(
        body_obj,
        arm_obj,
        "armor_trousers",
        lambda c, n, f: (
            c.z >= z_ankle + 0.08
            and c.z <= z_hips + 0.06
            and abs(c.x) < x_sh_l * 1.15
        ),
        offset=0.012,
        solidify=0.0,
        mat=mats["rogue_trousers"],
        smooth_iters=2,
        uv_mode="cyl",
    )
    if trousers:
        parts.append(trousers)

    # 2. Uniform lighter charcoal shirt (single-sided outer shell extending well into gauntlets)
    sleeves = extract_body_shell(
        body_obj,
        arm_obj,
        "armor_sleeves",
        lambda c, n, f: (
            (c.z >= z_spine2 - 0.03 and c.z <= z_neck + 0.005 and abs(c.x) <= x_sh_l * 0.96)
            or (abs(c.x) >= x_sh_l * 0.78 and abs(c.x) <= x_elbow_l + (x_wrist_l - x_elbow_l) * 0.44 and c.z >= z_spine1)
        ),
        offset=0.010,
        solidify=0.0,
        mat=mats["rogue_sleeve"],
        smooth_iters=2,
        uv_mode="arm",
        post_deform=lambda v: (
            setattr(v, "co", v.co + v.normal * (0.008 * max(0.0, math.sin(max(0.0, min(1.0, (abs(v.co.x) - (x_sh_l + 0.04)) / max(0.05, x_elbow_l - x_sh_l + 0.05))) * math.pi)) + (0.005 if x_elbow_l - 0.06 <= abs(v.co.x) <= x_elbow_l + 0.09 else 0.0)))
            if abs(v.co.x) > x_sh_l + 0.03
            else None
        ),
    )
    if sleeves:
        parts.append(sleeves)

    # 3. Dark textured corset bodice (single-sided outer shell)
    def corset_pred(c, n, f):
        if abs(c.x) > x_sh_l * 0.88:
            return False
        top_z = z_spine2 + 0.052
        if c.y < lm["mixamorig:Spine2"].y:
            top_z -= 0.030 * max(0.0, 1.0 - (abs(c.x) / 0.11) ** 2)
        bot_z = z_hips - 0.015
        return bot_z <= c.z <= top_z

    corset = extract_body_shell(
        body_obj,
        arm_obj,
        "armor_corset",
        corset_pred,
        offset=0.020,
        solidify=0.0,
        mat=mats["rogue_corset"],
        smooth_iters=3,
        uv_mode="cyl",
    )
    if corset:
        parts.append(corset)

    # 3b. Tan leather center corset front panel (raycast smoothly onto body BVH)
    bm_panel = bmesh.new()
    z_p_lo = z_hips + 0.005
    z_p_hi = z_spine2 + 0.012
    p_rows, p_cols = 14, 11
    panel_grid = []
    for ir in range(p_rows):
        zt = ir / (p_rows - 1)
        z = z_p_lo + zt * (z_p_hi - z_p_lo)
        hw = 0.040 + 0.038 * (zt ** 1.2) + 0.014 * ((1.0 - zt) ** 2.5)
        row = []
        for ic in range(p_cols):
            xt = (ic / (p_cols - 1)) * 2.0 - 1.0
            x = xt * hw
            res = raycast_front(body_bvh, x, z, offset=0.022)
            if res is None:
                res = (Vector((x, -0.10, z)), Vector((0, -1, 0)))
            row.append(bm_panel.verts.new(res[0]))
        panel_grid.append(row)
    for ir in range(p_rows - 1):
        for ic in range(p_cols - 1):
            bm_panel.faces.new((
                panel_grid[ir][ic], panel_grid[ir][ic + 1],
                panel_grid[ir + 1][ic + 1], panel_grid[ir + 1][ic],
            ))
    front_panel = make_mesh_object("armor_corset_panel", bm_panel, mats["rogue_leather_tan"], uv_mode="planar_y")
    apply_solidify(front_panel, 0.0045, offset=1.0)
    transfer_weights_from_body(front_panel, body_obj, arm_obj)
    parts.append(front_panel)

    # 3c. Corset brass grommets + criss-cross golden-brown laces (real 3D geometry!)
    bm_grom = bmesh.new()
    bm_lace = bmesh.new()
    lace_rows = 7
    prev_l = None
    prev_r = None
    for i in range(lace_rows):
        zt = 0.08 + (i / (lace_rows - 1)) * 0.84
        z = z_p_lo + zt * (z_p_hi - z_p_lo)
        hw = 0.020 + 0.018 * (zt ** 1.2)
        hl = raycast_front(body_bvh, -hw, z, offset=0.031)
        hr = raycast_front(body_bvh, hw, z, offset=0.031)
        if not hl or not hr:
            continue
        pl, nl = hl
        pr, nr = hr
        add_rivet(bm_grom, pl, nl, radius=0.0054, height=0.0045)
        add_rivet(bm_grom, pr, nr, radius=0.0054, height=0.0045)
        if prev_l is not None and prev_r is not None:
            for a, b in ((prev_l, pr), (prev_r, pl)):
                mid = (a + b) * 0.5 + ((nl + nr) * 0.5).normalized() * 0.0045
                vec = b - a
                length = vec.length
                rot = vec.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
                bmesh.ops.create_cone(
                    bm_lace,
                    cap_ends=True,
                    cap_tris=False,
                    segments=6,
                    radius1=0.0030,
                    radius2=0.0030,
                    depth=length,
                    matrix=Matrix.Translation(mid) @ rot,
                )
        prev_l, prev_r = pl, pr

    grom_obj = make_mesh_object("armor_grommets", bm_grom, mats["rogue_metal"])
    lace_obj = make_mesh_object("armor_laces", bm_lace, mats["rogue_lace"])
    transfer_weights_from_body(grom_obj, body_obj, arm_obj)
    transfer_weights_from_body(lace_obj, body_obj, arm_obj)
    parts.extend([grom_obj, lace_obj])

    # 4. High stand-up collar & shoulder yoke (single-sided outer shell)
    yoke = extract_body_shell(
        body_obj,
        arm_obj,
        "armor_shoulder_yoke",
        lambda c, n, f: (
            c.z >= z_spine2 + 0.055
            and c.z <= z_neck + 0.025
            and abs(c.x) <= x_sh_l * 1.16
            and not (c.y < lm["mixamorig:Neck"].y - 0.04 and abs(c.x) < 0.055 and c.z < z_neck - 0.01)
        ),
        offset=0.027,
        solidify=0.0,
        mat=mats["rogue_leather_tan"],
        smooth_iters=3,
        uv_mode="cyl",
    )
    if yoke:
        parts.append(yoke)

    # Flared stand-up collar wall wrapping back & sides of the neck (open front V)
    bm_col = bmesh.new()
    segs = 28
    rings = 5
    neck_pos = lm["mixamorig:Neck"]
    base_rx = 0.088 * cfg["collar_flare"]
    base_ry = 0.082 * cfg["collar_flare"]
    col_h = 0.115
    grid = []
    # Angle sweeps around the back from front-left (-0.28*pi) through back (+pi/2) to front-right (+1.28*pi)
    a_start = -math.radians(38)
    a_end = math.radians(218)
    for r in range(rings):
        rt = r / (rings - 1)
        flare = 1.0 + rt * 0.42
        row = []
        for s in range(segs):
            st = s / (segs - 1)
            ang = a_start + st * (a_end - a_start)
            # Taper collar slightly lower right at the front opening ends
            end_taper = math.sin(st * math.pi) ** 0.35
            z = neck_pos.z + rt * col_h * (0.55 + 0.45 * end_taper) - 0.02
            x = math.cos(ang) * base_rx * flare
            y = neck_pos.y + math.sin(ang) * base_ry * flare + 0.015
            row.append(bm_col.verts.new(Vector((x, y, z))))
        grid.append(row)
    for r in range(rings - 1):
        for s in range(segs - 1):
            bm_col.faces.new((grid[r][s], grid[r][s + 1], grid[r + 1][s + 1], grid[r + 1][s]))
    collar_obj = make_mesh_object("armor_collar", bm_col, mats["rogue_leather_tan"])
    mod = collar_obj.modifiers.new("Solidify", "SOLIDIFY")
    mod.thickness = 0.010
    mod.offset = 0.0
    bpy.context.view_layer.objects.active = collar_obj
    bpy.ops.object.modifier_apply(modifier=mod.name)
    transfer_weights_from_body(collar_obj, body_obj, arm_obj)
    parts.append(collar_obj)

    # 5. Layered segmented pauldrons (3 overlapping curved lames per side + rivets)
    bm_pauld = bmesh.new()
    bm_rivets = bmesh.new()
    for side_sign, side_name in ((1.0, "Left"), (-1.0, "Right")):
        sh = lm[f"mixamorig:{side_name}Arm"]
        ps = cfg["pauldron_scale"]
        for lame in range(3):
            u_segs = 14
            v_segs = 5
            x_in = sh.x - side_sign * (0.045 - lame * 0.040) * ps
            x_out = sh.x + side_sign * (0.075 + lame * 0.052) * ps
            r_cap = (0.078 - lame * 0.008) * ps
            lame_grid = []
            for iv in range(v_segs):
                vt = iv / (v_segs - 1)
                x = x_in + (x_out - x_in) * vt
                drop = lame * 0.024 * ps + vt * (0.032 + lame * 0.012) * ps
                row = []
                for iu in range(u_segs):
                    ut = iu / (u_segs - 1)
                    ang = -math.radians(82) + ut * math.radians(164)
                    # Wrap over the top of the arm (+Z) from front (-Y) to back (+Y)
                    y = sh.y + math.sin(ang) * r_cap * (1.0 + lame * 0.08)
                    z = sh.z + math.cos(ang) * r_cap * 0.92 + 0.022 * ps - drop
                    row.append(bm_pauld.verts.new(Vector((x, y, z))))
                lame_grid.append(row)
            for iv in range(v_segs - 1):
                for iu in range(u_segs - 1):
                    v00, v01 = lame_grid[iv][iu], lame_grid[iv][iu + 1]
                    v10, v11 = lame_grid[iv + 1][iu], lame_grid[iv + 1][iu + 1]
                    if side_sign > 0:
                        bm_pauld.faces.new((v00, v10, v11, v01))
                    else:
                        bm_pauld.faces.new((v00, v01, v11, v10))
            # Rivets along front & back of each lame
            for r_ang in (math.radians(-62), 0.0, math.radians(62)):
                rx = x_in + (x_out - x_in) * 0.80
                ry = sh.y + math.sin(r_ang) * r_cap * (1.0 + lame * 0.08)
                rz = sh.z + math.cos(r_ang) * r_cap * 0.92 + 0.022 * ps - (lame * 0.024 + 0.026) * ps
                rn = Vector((side_sign * 0.25, math.sin(r_ang), math.cos(r_ang))).normalized()
                add_rivet(bm_rivets, Vector((rx, ry, rz)) + rn * 0.008, rn, radius=0.0065, height=0.0055)

    pauld_obj = make_mesh_object("armor_pauldrons", bm_pauld, mats["rogue_leather_tan"])
    apply_solidify(pauld_obj, 0.009, offset=1.0)
    transfer_weights_from_body(pauld_obj, body_obj, arm_obj)
    parts.append(pauld_obj)

    # 6. Full dark-leather gauntlets (flared elbow cuff down over hands & fingers)
    def bracer_pred(c, n, f):
        ax = abs(c.x)
        x_lo = x_elbow_l + (x_wrist_l - x_elbow_l) * 0.08
        return ax >= x_lo and c.z >= z_spine1

    def bracer_deform(v):
        ax = abs(v.co.x)
        # Keep chunky cuff/forearm clearance, tapering snugly over hands & fingers.
        forearm_t = max(0.0, min(1.0, 1.0 - (ax - x_wrist_l) / 0.045))
        flare = 0.016 * max(0.0, 1.0 - (ax - (x_elbow_l + 0.03)) / 0.08) if ax < x_elbow_l + 0.11 else 0.0
        extra = 0.0065 * forearm_t + flare
        if extra > 0.0:
            v.co += v.normal * extra

    bracers = extract_body_shell(
        body_obj,
        arm_obj,
        "armor_bracers",
        bracer_pred,
        offset=0.008,
        solidify=0.0,
        mat=mats["rogue_leather_dark"],
        smooth_iters=2,
        uv_mode="arm",
        post_deform=bracer_deform,
    )
    if bracers:
        parts.append(bracers)
# Use a torso-only BVH so rays hug the waist/hips tightly and never catch arms or opposite legs.
    torso_bvh = make_bvh(body_obj, lambda c: abs(c.x) < 0.22 and 0.72 <= c.z <= 1.38)
    torso_center = Vector((0.0, lm["mixamorig:Hips"].y, z_hips))
    bm_straps = bmesh.new()
    bm_buckles = bmesh.new()
    for sz, side_x in ((z_spine + 0.055, 0.044), (z_spine + 0.010, 0.048)):
        add_fitted_strap(bm_straps, torso_bvh, torso_center, sz, height=0.019, offset=0.017, thickness=0.007)
        bh = raycast_front(torso_bvh, side_x, sz, offset=0.025)
        if bh:
            add_buckle(bm_buckles, bh[0], bh[1], width=0.026, height=0.024, bar=0.005, depth=0.006)

    # Main heavy hip belt
    belt_z = z_hips - 0.022
    add_fitted_strap(bm_straps, torso_bvh, torso_center, belt_z, height=0.040, offset=0.016, thickness=0.010, tilt_x=0.06)
    mb = raycast_front(torso_bvh, 0.0, belt_z - 0.004, offset=0.029)
    if mb:
        add_buckle(bm_buckles, mb[0], mb[1], width=0.054, height=0.048, bar=0.008, depth=0.009)

    # Diagonal studded hip strap (tan leather, NO scabbards!)
    bm_hip_strap = bmesh.new()
    add_fitted_strap(bm_hip_strap, torso_bvh, torso_center, belt_z - 0.036, height=0.026, offset=0.020, thickness=0.008, tilt_y=0.20)
    for i in range(11):
        a = -math.radians(158) + (i / 10.0) * math.radians(136)
        sz = (belt_z - 0.036) - math.sin(0.20) * math.cos(a) * 0.15
        pt, n = raycast_radial(torso_bvh, torso_center, a, sz, offset=0.029, start_r=0.30)
        add_rivet(bm_rivets, pt, n, radius=0.0052, height=0.0045)

    # Collar closure leather strap + buckle bridging the front chest yoke opening
    bm_collar_strap = bmesh.new()
    strap_z = z_spine2 + 0.088
    p_l = raycast_front(body_bvh, -0.070, strap_z, offset=0.022)
    p_r = raycast_front(body_bvh, 0.070, strap_z, offset=0.022)
    if p_l and p_r:
        segs_s = 10
        row_t = []
        row_b = []
        for i in range(segs_s):
            t = i / (segs_s - 1)
            sx = -0.070 + t * 0.140
            h_t = raycast_front(body_bvh, sx, strap_z + 0.011, offset=0.022)
            h_b = raycast_front(body_bvh, sx, strap_z - 0.011, offset=0.022)
            if h_t and h_b:
                row_t.append(bm_collar_strap.verts.new(h_t[0]))
                row_b.append(bm_collar_strap.verts.new(h_b[0]))
        for i in range(len(row_t) - 1):
            bm_collar_strap.faces.new((row_b[i], row_b[i + 1], row_t[i + 1], row_t[i]))
    collar_strap_obj = make_mesh_object("armor_collar_strap", bm_collar_strap, mats["rogue_leather_tan"])
    apply_solidify(collar_strap_obj, 0.0055, offset=1.0)
    transfer_weights_from_body(collar_strap_obj, body_obj, arm_obj)
    parts.append(collar_strap_obj)

    cb = raycast_front(body_bvh, 0.0, strap_z, offset=0.029)
    if cb:
        add_buckle(bm_buckles, cb[0], cb[1], width=0.028, height=0.024, bar=0.005, depth=0.006)

    straps_obj = make_mesh_object("armor_straps", bm_straps, mats["rogue_leather_dark"])
    hip_strap_obj = make_mesh_object("armor_hip_strap", bm_hip_strap, mats["rogue_leather_tan"])
    buckles_obj = make_mesh_object("armor_buckles", bm_buckles, mats["rogue_metal"])
    rivets_obj = make_mesh_object("armor_rivets", bm_rivets, mats["rogue_metal"])
    for o in (straps_obj, hip_strap_obj, buckles_obj, rivets_obj):
        transfer_weights_from_body(o, body_obj, arm_obj)
        parts.append(o)

    # 8. Articulated tan leather knee cops & thigh cuffs
    def knee_pred(c, n, f):
        if c.z < z_knee - 0.095 or c.z > z_knee + 0.165:
            return False
        if c.z > z_knee + 0.125 and c.y > lm["mixamorig:LeftLeg"].y - 0.02:
            return False
        return True

    knees = extract_body_shell(
        body_obj,
        arm_obj,
        "armor_kneeguards",
        knee_pred,
        offset=0.022,
        solidify=0.0,
        mat=mats["rogue_leather_tan"],
        smooth_iters=3,
        uv_mode="cyl",
    )
    if knees:
        parts.append(knees)

    # 9. Dark espresso boots (single-sided outer shell; extra smoothing softens toe bumps)
    boots = extract_body_shell(
        body_obj,
        arm_obj,
        "armor_boots",
        lambda c, n, f: c.z <= z_knee - 0.085,
        offset=0.018,
        solidify=0.0,
        mat=mats["rogue_leather_dark"],
        smooth_iters=4,
        uv_mode="cyl",
    )
    if boots:
        parts.append(boots)

    # 9b. Scalloped tan upper boot cuffs with studs — per-leg BVH prevents cross-leg rays!
    bm_cuff = bmesh.new()
    bm_cuff_rivets = bmesh.new()
    cuff_z = z_knee - 0.112
    for side_sign in (1.0, -1.0):
        leg_bvh = make_bvh(body_obj, lambda c, s=side_sign: c.x * s > 0.0 and c.z < z_knee + 0.05)
        pts = [v.co for v in body_obj.data.vertices if abs(v.co.z - cuff_z) < 0.03 and (v.co.x * side_sign > 0.02)]
        if not pts:
            continue
        cx = sum(p.x for p in pts) / len(pts)
        cy = sum(p.y for p in pts) / len(pts)
        leg_ctr = Vector((cx, cy, cuff_z))
        segs = 28
        ring_top = []
        ring_bot = []
        for i in range(segs):
            a = (i / segs) * math.pi * 2.0
            point = 0.036 if (i % 2 == 1) else 0.0
            pt_t, n_t = raycast_radial(leg_bvh, leg_ctr, a, cuff_z + 0.024, offset=0.017, start_r=0.14)
            pt_b, _ = raycast_radial(leg_bvh, leg_ctr, a, cuff_z - 0.022 - point, offset=0.017, start_r=0.14)
            ring_top.append(bm_cuff.verts.new(pt_t))
            ring_bot.append(bm_cuff.verts.new(pt_b))
            if i % 2 == 0:
                add_rivet(bm_cuff_rivets, pt_t + n_t * 0.008 - Vector((0, 0, 0.018)), n_t, radius=0.0048, height=0.0042)
        for i in range(segs):
            j = (i + 1) % segs
            bm_cuff.faces.new((ring_bot[i], ring_bot[j], ring_top[j], ring_top[i]))

    cuff_obj = make_mesh_object("armor_boot_cuffs", bm_cuff, mats["rogue_leather_tan"])
    apply_solidify(cuff_obj, 0.007, offset=1.0)
    cuff_riv_obj = make_mesh_object("armor_boot_rivets", bm_cuff_rivets, mats["rogue_metal"])
    for o in (cuff_obj, cuff_riv_obj):
        transfer_weights_from_body(o, body_obj, arm_obj)
        parts.append(o)

    # Clamp any vertices below Z = 0 so boots never sink below the floor.
    for p in parts:
        for v in p.data.vertices:
            if v.co.z < 0.0:
                v.co.z = 0.0
        p.data.update()

    # Keep body visible for Blender verification renders, hide before GLB export.
    if render_dir is not None:
        render_verification(render_dir)

    # Save editable source .blend (with base body kept for future editing).
    blend_out = MESH_SRC_DIR / f"{cfg['out_stem']}.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_out))
    print(f"Saved blend: {blend_out}")

    # Export skinned overlay GLB (armor parts + Mixamo armature ONLY, no base body).
    OUT_MESH_DIR.mkdir(parents=True, exist_ok=True)
    glb_out = OUT_MESH_DIR / f"{cfg['out_stem']}.glb"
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
    print(f"Exported overlay GLB: {glb_out} ({len(parts)} parts, {total_tris} tris)")


def render_verification(render_dir: Path):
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
    # Studio 3-point lighting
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
        direction = Vector((0, 0, 1.0)) - Vector(loc)
        lo.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()

    cam_data = bpy.data.cameras.new("VerifyCam")
    cam_obj = bpy.data.objects.new("VerifyCam", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    shots = [
        ("front", (0.0, -3.1, 0.95), (0.0, 0.0, 0.92), 50.0),
        ("portrait", (0.45, -1.35, 1.48), (0.0, -0.02, 1.40), 58.0),
        ("threequarter", (1.6, -2.6, 1.15), (0.0, 0.0, 0.92), 50.0),
        ("back", (0.0, 3.0, 0.98), (0.0, 0.0, 0.92), 50.0),
    ]
    for shot_name, loc, tgt, lens in shots:
        cam_data.lens = lens
        cam_obj.location = loc
        direction = Vector(tgt) - Vector(loc)
        cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        out = render_dir / f"female-{shot_name}.png"
        scene.render.filepath = str(out)
        bpy.ops.render.render(write_still=True)
        print(f"Rendered: {out}")

    # Clean up temp lights/camera before saving .blend
    for obj in list(bpy.data.objects):
        if obj.type in ("LIGHT", "CAMERA"):
            bpy.data.objects.remove(obj, do_unlink=True)


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--render-dir", type=Path, default=None)
    return p.parse_args(argv)


def main():
    args = parse_args()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    tex_paths = generate_textures(OUT_TEX_DIR)
    print(f"Generated {len(tex_paths)} textures in {OUT_TEX_DIR}")
    build_rogue_armor(tex_paths, args.render_dir)


if __name__ == "__main__":
    main()