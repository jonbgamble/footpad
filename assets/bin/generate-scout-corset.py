"""Generate the Scout Corset armor set as a skinned Mixamo overlay mesh
for Footpad's base human-female model.

Uses BVHTree surface raycasting on the canonical Mixamo body mesh so every
layered panel, strap, belt, buckle, grommet, lace, and rivet hugs the exact
anatomical curvature.

Produces:
  www/tex/unit.scout-corset-*.tex.webp                            (procedural albedo textures)
  www/mesh/unit.human-female/unit.scout-corset.mesh.glb           (skinned overlay)
  assets/mesh/unit.human-female/unit.scout-corset.mesh.blend      (editable source blend)

Optional:
    --archetype NAME     Select the rigged body and its output folder.
  --render-dir <dir>   Render front/3-4/back/portrait PNG checks.

Run via:
  blender --background --python assets/bin/generate-scout-corset.py
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
from outfit_lib import (
    FEMALE_ARCHETYPES,
    add_buckle,
    add_fitted_strap,
    add_rivet,
    apply_solidify,
    ensure_object_mode,
    export_overlay_glb,
    extract_body_shell,
    fbm,
    get_landmarks,
    hash_noise,
    make_bvh,
    make_material,
    make_mesh_object,
    raycast_front,
    raycast_radial,
    render_verification,
    save_gray_webp,
    transfer_weights_from_body,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
OUT_TEX_DIR = REPO_ROOT / "www" / "tex"

FEMALE_CFG = {
    "out_stem": "unit.scout-corset.mesh",
    "collar_flare": 1.12,
    "pauldron_scale": 1.0,
}


def generate_textures(tex_dir: Path) -> dict[str, Path]:
    """Generate neutral grayscale procedural swatches so UnitAppearance.tints multiplies cleanly."""
    tex_dir.mkdir(parents=True, exist_ok=True)
    sz = 512
    yy, xx = np.mgrid[0:sz, 0:sz].astype(np.float32)

    # 1. Primary worn leather (pauldrons, collar, yoke, corset panel, knee guards, boot cuffs)
    n1 = fbm(sz, sz, seed=101)
    grain = hash_noise(sz, sz, 4, seed=102)
    t1 = np.clip((n1 - 0.30) * 1.4, 0.0, 1.0)
    val1 = (0.58 + 0.38 * t1) * (0.88 + 0.20 * grain)
    v = np.linspace(0, 1, sz, dtype=np.float32)[:, None]
    edge = np.clip(np.minimum(v, 1.0 - v) * 16.0, 0.0, 1.0)
    val1 *= 0.74 + 0.26 * edge

    # 2. Secondary worn leather (gauntlets, belts, straps, boots)
    n2 = fbm(sz, sz, seed=201)
    g2 = hash_noise(sz, sz, 3, seed=202)
    val2 = (0.52 + 0.42 * np.clip((n2 - 0.25) * 1.3, 0.0, 1.0)) * (0.88 + 0.22 * g2)

    # 3. Primary woven/pebbled cloth (corset bodice)
    n3 = fbm(sz, sz, seed=301)
    weave = 0.5 + 0.5 * np.sin((xx + yy) * 0.55) * np.sin((xx - yy) * 0.55)
    val3 = 0.50 + 0.46 * np.clip(n3 * 0.65 + weave * 0.35, 0.0, 1.0)

    # 4. Secondary woven linen (shirt & sleeves)
    n4 = fbm(sz, sz, seed=401)
    linen_weave = 0.88 + 0.16 * (np.sin(xx * 1.15) * 0.5 + np.sin(yy * 1.15) * 0.5)
    val4 = (0.64 + 0.32 * np.clip(n4 * 0.8 + 0.1, 0.0, 1.0)) * linen_weave

    # 5. Ribbed trousers
    n5 = fbm(sz, sz, seed=501)
    rib = 0.5 + 0.5 * np.sin(xx * 0.85)
    val5 = 0.50 + 0.46 * np.clip(n5 * 0.65 + rib * 0.25, 0.0, 1.0)

    # 6. Brushed metal (rivets, buckles, grommets)
    val6 = 0.86 * (0.80 + 0.28 * fbm(sz, sz, seed=601, octaves=((32, 0.5), (8, 0.3), (4, 0.2))))

    # 7. Lacing cord
    val7 = 0.84 * (0.82 + 0.30 * fbm(sz, sz, seed=701))

    return {
        "leatherPrimary": save_gray_webp(val1, tex_dir / "unit.scout-corset-leather-primary.tex.webp"),
        "leatherSecondary": save_gray_webp(val2, tex_dir / "unit.scout-corset-leather-secondary.tex.webp"),
        "clothPrimary": save_gray_webp(val3, tex_dir / "unit.scout-corset-cloth-primary.tex.webp"),
        "clothSecondary": save_gray_webp(val4, tex_dir / "unit.scout-corset-cloth-secondary.tex.webp"),
        "trousers": save_gray_webp(val5, tex_dir / "unit.scout-corset-trousers.tex.webp"),
        "metal": save_gray_webp(val6, tex_dir / "unit.scout-corset-metal.tex.webp"),
        "lace": save_gray_webp(val7, tex_dir / "unit.scout-corset-lace.tex.webp"),
    }


def build_scout_corset(archetype, tex_paths: dict[str, Path], render_dir: Path | None = None):
    cfg = FEMALE_CFG
    folder = Path("mesh") / f"unit.{archetype}"
    source = REPO_ROOT / "assets" / folder
    bpy.ops.wm.open_mainfile(filepath=str(source / f"unit.{archetype}.mesh.blend"))
    ensure_object_mode()
    arm_obj = bpy.data.objects["Armature"]
    body_obj = bpy.data.objects[archetype]
    lm = get_landmarks(arm_obj)
    body_bvh = make_bvh(body_obj)

    # Clear any stray actions so we work strictly in T-pose.
    for act in list(bpy.data.actions):
        bpy.data.actions.remove(act)
    if arm_obj.animation_data:
        arm_obj.animation_data_clear()

    # Materials (generic camelCase semantic slot names for multi-dye support)
    mats = {
        "leatherPrimary": make_material("leatherPrimary", tex_paths["leatherPrimary"], roughness=0.58),
        "leatherSecondary": make_material("leatherSecondary", tex_paths["leatherSecondary"], roughness=0.52),
        "clothPrimary": make_material("clothPrimary", tex_paths["clothPrimary"], roughness=0.62),
        "clothSecondary": make_material("clothSecondary", tex_paths["clothSecondary"], roughness=0.82),
        "trousers": make_material("trousers", tex_paths["trousers"], roughness=0.68),
        "metal": make_material("metal", tex_paths["metal"], roughness=0.28, metallic=0.88),
        "lace": make_material("lace", tex_paths["lace"], roughness=0.72),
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
        lambda c, n, f: z_ankle + 0.08 <= c.z <= z_hips + 0.06,
        offset=0.012,
        solidify=0.0,
        mat=mats["trousers"],
        smooth_iters=2,
        uv_mode="cyl",
    )
    if trousers:
        parts.append(trousers)

    def trim_hem(part, height, *, top=False, fold=False, arms=False):
        mesh = bmesh.new()
        mesh.from_mesh(part.data)
        for side in ((1, -1) if fold else (1,)):
            axis = Vector((side, 0, 0) if arms else (0, 0, 1))
            verts = [vertex for vertex in mesh.verts if not fold or vertex.co.x * side > 0]
            edges = [edge for edge in mesh.edges if not fold or edge.verts[0].co.x * side > 0]
            faces = [face for face in mesh.faces if not fold or face.verts[0].co.x * side > 0]
            cut = bmesh.ops.bisect_plane(mesh, geom=[*verts, *edges, *faces], plane_co=axis * height,
                                         plane_no=axis, clear_inner=not top, clear_outer=top)
            if not fold:
                continue
            edges = [item for item in cut["geom_cut"] if isinstance(item, bmesh.types.BMEdge) and item.is_boundary]
            ring = {vertex for edge in edges for vertex in edge.verts}
            center = sum((vertex.co for vertex in ring), Vector()) / len(ring)
            for rise, flare in ((.003, .009), (.023, .002), (.003, -.020)):
                rim = bmesh.ops.extrude_edge_only(mesh, edges=edges)['geom']
                edges = [item for item in rim if isinstance(item, bmesh.types.BMEdge)]
                for vertex in {vert for edge in edges for vert in edge.verts}:
                    radial = vertex.co - center
                    radial -= axis * axis.dot(radial)
                    vertex.co += axis * (-rise if arms else rise) + radial.normalized() * flare
        if top and not fold:
            for vertex in mesh.verts:
                if vertex.is_boundary and vertex.co.z > height - .035:
                    vertex.co.z = height
        mesh.normal_update()
        mesh.to_mesh(part.data)
        mesh.free()
        part.data.update()

    # 2. Uniform lighter charcoal shirt (single-sided outer shell extending well into gauntlets)
    def sleeve_deform(v):
        ax = abs(v.co.x)
        if ax <= x_sh_l + 0.03:
            return
        span = max(0.05, x_elbow_l - x_sh_l + 0.05)
        t = max(0.0, min(1.0, (ax - (x_sh_l + 0.04)) / span))
        # Subtle sleeve puff between shoulder and elbow plus clearance lift across the elbow bend.
        puff = 0.008 * math.sin(t * math.pi)
        elbow_lift = 0.005 if x_elbow_l - 0.06 <= ax <= x_elbow_l + 0.09 else 0.0
        v.co += v.normal * (puff + elbow_lift)

    sleeves = extract_body_shell(
        body_obj,
        arm_obj,
        "armor_sleeves",
        lambda c, n, f: (
            (c.z >= z_spine2 - 0.075 and c.z <= z_neck + 0.005 and abs(c.x) <= x_sh_l * 0.96)
            or (abs(c.x) >= x_sh_l * 0.78 and abs(c.x) <= x_elbow_l + (x_wrist_l - x_elbow_l) * 0.44 and c.z >= z_spine1)
        ),
        offset=0.010,
        solidify=0.0,
        mat=mats["clothSecondary"],
        smooth_iters=2,
        uv_mode="arm",
        post_deform=sleeve_deform,
    )
    if sleeves:
        parts.append(sleeves)

    # 3. Dark textured corset bodice (single-sided outer shell)
    def corset_pred(c, n, f):
        if c.z >= z_spine2 - 0.03 and abs(c.x) > x_sh_l + 0.025:
            return False
        return z_hips - 0.015 <= c.z <= z_spine2 + 0.065

    corset = extract_body_shell(
        body_obj,
        arm_obj,
        "armor_corset",
        corset_pred,
        offset=0.020,
        solidify=0.0,
        mat=mats["clothPrimary"],
        smooth_iters=3,
        uv_mode="cyl",
    )
    if corset:
        trim_hem(corset, z_spine2 + 0.022, top=True)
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
    yoke_hem = z_spine2 + 0.055
    inner_edges = []
    for side in (-1, 1):
        previous = panel_grid[-1][:3] if side < 0 else panel_grid[-1][-3:]
        inner = []
        inner_edges.append(inner)
        for step in range(1, 5):
            progress = step / 4
            z = z_p_hi + (yoke_hem + 0.014 - z_p_hi) * progress
            center = side * (0.0624 + 0.018 * progress)
            row = []
            for column in (-1, 0, 1):
                x = center + column * (0.0156 - 0.004 * progress)
                point, _ = raycast_front(body_bvh, x, z, offset=0.022 - 0.005 * progress ** 3)
                row.append(bm_panel.verts.new(point))
            for index in range(2):
                bm_panel.faces.new((previous[index], previous[index + 1], row[index + 1], row[index]))
            inner.append(row[-1] if side < 0 else row[0])
            previous = row

    previous = panel_grid[-1][2:-2]
    for step, (left, right) in enumerate(zip(*inner_edges), 1):
        if step == 4:
            break
        row = [left]
        for column in range(-2, 3):
            across = column / 3
            x = across * (0.0468 + 0.022 * step / 4)
            z = z_p_hi + (0.019 + 0.024 * abs(across) ** 1.6) * step / 3
            point, _ = raycast_front(body_bvh, x, z, offset=0.022)
            row.append(bm_panel.verts.new(point))
        row.append(right)
        for index in range(len(row) - 1):
            bm_panel.faces.new((previous[index], previous[index + 1], row[index + 1], row[index]))
        previous = row

    front_panel = make_mesh_object("armor_corset_panel", bm_panel, mats["leatherPrimary"], uv_mode="planar_y")
    apply_solidify(front_panel, 0.0045, offset=1.0)
    transfer_weights_from_body(front_panel, body_obj, arm_obj)
    parts.append(front_panel)

    # 3c. Corset brass grommets + criss-cross golden-brown laces (real 3D geometry!)
    bm_grom = bmesh.new()
    bm_lace = bmesh.new()
    lace_rows = 8
    prev_l = None
    prev_r = None
    for i in range(lace_rows):
        zt = 0.08 + i * 0.14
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

    grom_obj = make_mesh_object("armor_grommets", bm_grom, mats["metal"])
    lace_obj = make_mesh_object("armor_laces", bm_lace, mats["lace"])
    transfer_weights_from_body(grom_obj, body_obj, arm_obj)
    transfer_weights_from_body(lace_obj, body_obj, arm_obj)
    parts.extend([grom_obj, lace_obj])

    # 4. High stand-up collar & shoulder yoke (single-sided outer shell)
    yoke = extract_body_shell(
        body_obj,
        arm_obj,
        "armor_shoulder_yoke",
        lambda c, n, f: (
            c.z >= z_spine2 + 0.01
            and c.z <= z_neck + 0.025
            and abs(c.x) <= x_sh_l * 1.16
            and not (c.y < lm["mixamorig:Neck"].y - 0.04 and abs(c.x) < 0.055 and c.z < z_neck - 0.01)
        ),
        offset=0.027,
        solidify=0.0,
        mat=mats["leatherPrimary"],
        smooth_iters=3,
        uv_mode="cyl",
    )
    if yoke:
        trim_hem(yoke, yoke_hem)
        parts.append(yoke)

    # Low, close-fitting leather collar wrapping back & sides of the neck (hides yoke seam cleanly)
    bm_col = bmesh.new()
    segs = 28
    rings = 4
    neck_pos = lm["mixamorig:Neck"]
    base_rx = 0.080 * cfg["collar_flare"]
    base_ry = 0.075 * cfg["collar_flare"]
    col_h = 0.058
    grid = []
    # Angle sweeps around the back from front-left through back (+pi/2) to front-right
    a_start = -math.radians(32)
    a_end = math.radians(212)
    for r in range(rings):
        rt = r / (rings - 1)
        flare = 1.0 + rt * 0.14
        row = []
        for s in range(segs):
            st = s / (segs - 1)
            ang = a_start + st * (a_end - a_start)
            end_taper = math.sin(st * math.pi) ** 0.35
            z = neck_pos.z + rt * col_h * (0.55 + 0.45 * end_taper) - 0.02
            x = math.cos(ang) * base_rx * flare
            y = neck_pos.y + math.sin(ang) * base_ry * flare + 0.012
            row.append(bm_col.verts.new(Vector((x, y, z))))
        grid.append(row)
    for r in range(rings - 1):
        for s in range(segs - 1):
            bm_col.faces.new((grid[r][s], grid[r][s + 1], grid[r + 1][s + 1], grid[r + 1][s]))
    collar_obj = make_mesh_object("armor_collar", bm_col, mats["leatherPrimary"])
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
            x_in = sh.x - side_sign * (0.045 - lame * 0.045) * ps
            x_out = sh.x + side_sign * (0.075 + lame * 0.046) * ps

            def cap_point(t, angle):
                radius = (0.082 - lame * 0.007 - t * 0.006) * ps
                return Vector((x_in + (x_out - x_in) * t,
                               sh.y + math.sin(angle) * radius,
                               sh.z + math.cos(angle) * radius - (0.004 * lame + 0.006 * t) * ps))

            lame_grid = []
            for iv in range(v_segs):
                vt = iv / (v_segs - 1)
                row = []
                for iu in range(u_segs):
                    ut = iu / (u_segs - 1)
                    ang = -math.radians(82) + ut * math.radians(164)
                    row.append(bm_pauld.verts.new(cap_point(vt, ang)))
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
                rn = Vector((side_sign * 0.08, math.sin(r_ang), math.cos(r_ang))).normalized()
                add_rivet(bm_rivets, cap_point(0.85, r_ang) + rn * 0.008, rn, radius=0.0065, height=0.0055)

    pauld_obj = make_mesh_object("armor_pauldrons", bm_pauld, mats["leatherPrimary"])
    apply_solidify(pauld_obj, 0.009, offset=1.0)
    transfer_weights_from_body(pauld_obj, body_obj, arm_obj)
    parts.append(pauld_obj)

    # 6. Full dark-leather gauntlets (flared elbow cuff down over hands & fingers)
    def bracer_pred(c, n, f):
        ax = abs(c.x)
        x_lo = x_elbow_l - 0.025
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
        mat=mats["leatherSecondary"],
        smooth_iters=2,
        uv_mode="arm",
        post_deform=bracer_deform,
    )
    if bracers:
        trim_hem(bracers, x_elbow_l + 0.055, fold=True, arms=True)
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
    collar_strap_obj = make_mesh_object("armor_collar_strap", bm_collar_strap, mats["leatherPrimary"])
    apply_solidify(collar_strap_obj, 0.0055, offset=1.0)
    transfer_weights_from_body(collar_strap_obj, body_obj, arm_obj)
    parts.append(collar_strap_obj)

    cb = raycast_front(body_bvh, 0.0, strap_z, offset=0.029)
    if cb:
        add_buckle(bm_buckles, cb[0], cb[1], width=0.028, height=0.024, bar=0.005, depth=0.006)

    straps_obj = make_mesh_object("armor_straps", bm_straps, mats["leatherSecondary"])
    hip_strap_obj = make_mesh_object("armor_hip_strap", bm_hip_strap, mats["leatherPrimary"])
    buckles_obj = make_mesh_object("armor_buckles", bm_buckles, mats["metal"])
    rivets_obj = make_mesh_object("armor_rivets", bm_rivets, mats["metal"])
    for o in (straps_obj, hip_strap_obj, buckles_obj, rivets_obj):
        transfer_weights_from_body(o, body_obj, arm_obj)
        parts.append(o)

    # 8. Articulated tan leather knee cops & thigh cuffs
    def knee_pred(c, n, f):
        return z_knee - 0.19 <= c.z <= z_knee + 0.20

    knees = extract_body_shell(
        body_obj,
        arm_obj,
        "armor_kneeguards",
        knee_pred,
        offset=0.022,
        solidify=0.0,
        mat=mats["leatherPrimary"],
        smooth_iters=3,
        uv_mode="cyl",
    )
    if knees:
        trim_hem(knees, z_knee + 0.115, top=True, fold=True)
        trim_hem(knees, z_knee - 0.11)
        parts.append(knees)

    # 9. Dark espresso boots: calf shaft from body shell + smooth toe-free convex-hull foot box
    boots = extract_body_shell(
        body_obj,
        arm_obj,
        "armor_boots",
        lambda c, n, f: z_ankle - 0.035 <= c.z <= z_knee - 0.085,
        offset=0.018,
        solidify=0.0,
        mat=mats["leatherSecondary"],
        smooth_iters=3,
        uv_mode="cyl",
    )
    if boots:
        parts.append(boots)

    bm_foot = bmesh.new()
    for side_sign in (1.0, -1.0):
        foot_pts = [
            v.co.copy()
            for v in body_obj.data.vertices
            if v.co.z <= z_ankle + 0.075 and v.co.x * side_sign > 0.02
        ]
        if not foot_pts:
            continue
        f_cx = sum(p.x for p in foot_pts) / len(foot_pts)
        f_cy = sum(p.y for p in foot_pts) / len(foot_pts)
        f_cz = sum(p.z for p in foot_pts) / len(foot_pts)
        f_ctr = Vector((f_cx, f_cy, f_cz))
        tmp = bmesh.new()
        for p in foot_pts:
            d = p - f_ctr
            if d.length > 1e-5:
                d.normalize()
            out = p + Vector((d.x * 0.017, d.y * 0.017, 0.011 if p.z > 0.025 else 0.0))
            out.z = max(0.0, out.z)
            tmp.verts.new(out)
        hull = bmesh.ops.convex_hull(tmp, input=list(tmp.verts))
        # Delete any interior verts not on the hull
        unused = [v for v in tmp.verts if not v.link_faces]
        if unused:
            bmesh.ops.delete(tmp, geom=unused, context="VERTS")
        # Light subdivision/smooth? No, keep crisp low-poly convex boot toe, just merge into bm_foot
        vert_map = {v: bm_foot.verts.new(v.co) for v in tmp.verts}
        for f in tmp.faces:
            bm_foot.faces.new([vert_map[v] for v in f.verts])
        tmp.free()
    bmesh.ops.recalc_face_normals(bm_foot, faces=list(bm_foot.faces))
    foot_obj = make_mesh_object("armor_boot_feet", bm_foot, mats["leatherSecondary"])
    transfer_weights_from_body(foot_obj, body_obj, arm_obj)
    parts.append(foot_obj)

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

    cuff_obj = make_mesh_object("armor_boot_cuffs", bm_cuff, mats["leatherPrimary"])
    apply_solidify(cuff_obj, 0.007, offset=1.0)
    cuff_riv_obj = make_mesh_object("armor_boot_rivets", bm_cuff_rivets, mats["metal"])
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
    blend_out = source / f"{cfg['out_stem']}.blend"
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_out))
    print(f"Saved blend: {blend_out}")

    glb_out = REPO_ROOT / "www" / folder / f"{cfg['out_stem']}.glb"
    part_count, total_tris = export_overlay_glb(glb_out, arm_obj, parts)
    print(f"Exported overlay GLB: {glb_out} ({part_count} parts, {total_tris} tris)")


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--archetype", choices=FEMALE_ARCHETYPES, default="human-female")
    p.add_argument("--render-dir", type=Path, default=None)
    return p.parse_args(argv)


def main():
    args = parse_args()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if args.archetype == "human-female":
        tex_paths = generate_textures(OUT_TEX_DIR)
    else:
        web = REPO_ROOT / "www"
        catalog = json.loads((web / "catalogs/outfits.json").read_text())
        textures = catalog["scout-corset"]["byArchetype"][args.archetype]["textures"]
        tex_paths = {slot: web / path for slot, path in textures.items()}
    build_scout_corset(args.archetype, tex_paths, args.render_dir)


if __name__ == "__main__":
    main()